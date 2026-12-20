import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from './Dialog'
import { haptics } from './haptics'
import { ProgressChart } from './ProgressChart'
import {
  buildProgressStats, buildProgressSeries, PROGRESS_PERIODS, progressPeriodLabel, type ProgressPoint,
} from './progressAnalysis'
import { loadProgressPreferences, saveProgressPreferences, type ProgressPreferences } from './progressPreferences'
import { formatWorkoutDuration } from './timeFormat'

type ProgressAnalysisScreenProps = {
  templates: Parameters<typeof buildProgressSeries>[0]
  sessions: Parameters<typeof buildProgressSeries>[1]
  completedSessionIds: ReadonlySet<string>
  programs: ReadonlyArray<{ id: string; name: string }>
  activeProgramId: string
  rangeOpen: boolean
  onRangeChange: (open: boolean) => void
  exerciseId?: string
  onOpenExercise: (id: string, name: string) => void
  onOpenWorkout: (point: ProgressPoint) => void
  onBackToWorkout: () => void
}

type ProgressRangeDraft = Pick<ProgressPreferences, 'programId' | 'period'>

export default function ProgressAnalysisScreen({
  templates, sessions, completedSessionIds, programs, activeProgramId, rangeOpen, onRangeChange,
  exerciseId, onOpenExercise,
  onOpenWorkout, onBackToWorkout,
}: ProgressAnalysisScreenProps) {
  const [view, setView] = useState(() => loadProgressPreferences(activeProgramId))
  const [rangeDraft, setRangeDraft] = useState<ProgressRangeDraft | null>(null)
  const listScroll = useRef(0)
  const { metric, period } = view
  const historicalPrograms = sessions.reduce<Array<{ id: string; name: string }>>((items, session) => {
    if (!session.programId || items.some((item) => item.id === session.programId) || programs.some((item) => item.id === session.programId)) return items
    return [...items, { id: session.programId, name: `${session.programName || 'Program'} (deleted)` }]
  }, [])
  const programOptions = [...programs, ...historicalPrograms]
  const programId = view.programId === 'all' || programOptions.some((item) => item.id === view.programId)
    ? view.programId : activeProgramId
  const selectedProgramLabel = programId === 'all'
    ? 'All programs' : programOptions.find((item) => item.id === programId)?.name ?? 'Current program'
  const now = Date.now()
  const options = { period, programId, now }
  const allLoads = buildProgressSeries(templates, sessions, { ...options, period: 'all', metric: 'load' })
  const loads = period === 'all' ? allLoads : buildProgressSeries(templates, sessions, { ...options, metric: 'load' })
  const byExercise = new Map(loads.map(series => [series.exerciseId, series]))
  const selectedOption = allLoads.find(series => series.exerciseId === exerciseId)
  const rangeLoadSeries = exerciseId ? byExercise.get(exerciseId) : undefined
  const selectedSeries = !exerciseId || metric === 'load' ? rangeLoadSeries
    : buildProgressSeries(templates, sessions, { ...options, metric }).find(item => item.exerciseId === exerciseId)

  // Keep the familiar workout order. Replaced and retired lifts remain accessible below it.
  const order = new Map(templates.flatMap(template => template.groups.flatMap(group =>
    group.variants.map(variant => variant.id),
  )).map((id, index) => [id, index]))
  const rank = (series: typeof allLoads[number]) => order.get(series.points[0].variantId) ?? Infinity
  const occurrences = new Map<string, number>()
  for (const series of allLoads) occurrences.set(series.name, (occurrences.get(series.name) ?? 0) + 1)
  allLoads.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))

  const stats = buildProgressStats(sessions, completedSessionIds, period, now, programId)
  const periodLabel = progressPeriodLabel(period)
  const hasAnyAttempts = sessions.some((session) => Object.values(session.groupEntries).some((group) =>
    Object.values(group.entries).some((entry) => entry.result),
  ))
  const emptyText = selectedOption && rangeLoadSeries?.points.length && metric === 'estimated-1rm'
    ? 'No estimated 1RM data in this range. Reps must be 1–30.'
    : selectedOption ? 'No attempts in this range.'
      : hasAnyAttempts ? 'No recorded exercises in this program.' : 'Log an exercise to see progress.'
  const measuredAttempts = selectedSeries?.points.length ?? 0
  const totalAttempts = rangeLoadSeries?.points.length ?? 0
  const attemptLabel = measuredAttempts < totalAttempts
    ? `${measuredAttempts} of ${totalAttempts} attempts`
    : `${totalAttempts} ${totalAttempts === 1 ? 'attempt' : 'attempts'}`
  useLayoutEffect(() => {
    window.scrollTo(0, exerciseId ? 0 : listScroll.current)
  }, [exerciseId])

  useEffect(() => {
    saveProgressPreferences(activeProgramId, { ...view, programId, exerciseId: exerciseId ?? view.exerciseId })
  }, [activeProgramId, view, programId, exerciseId])

  useEffect(() => {
    if (rangeOpen) setRangeDraft({ programId, period })
    else setRangeDraft(null)
  }, [rangeOpen, programId, period])

  const select = (patch: Partial<ProgressPreferences>) => {
    if (Object.entries(patch).every(([key, value]) => view[key as keyof ProgressPreferences] === value)) return
    setView((current) => ({ ...current, ...patch }))
    void haptics.selection()
  }

  const selectRange = (patch: Partial<ProgressRangeDraft>) => {
    const current = rangeDraft ?? { programId, period }
    if (Object.entries(patch).every(([key, value]) => current[key as keyof ProgressRangeDraft] === value)) return
    setRangeDraft({ ...current, ...patch })
    void haptics.selection()
  }

  const applyRange = () => {
    const next = rangeDraft ?? { programId, period }
    if (next.programId !== programId || next.period !== period) {
      setView((current) => ({
        ...current,
        ...next,
        exerciseId: next.programId === programId ? current.exerciseId : '',
      }))
    }
    onRangeChange(false)
  }

  if (exerciseId) {
    return (
      <section className="progress-card" aria-label="Exercise progress">
        <small className="progress-context">{periodLabel} · {attemptLabel}</small>
        {selectedOption && (
          <div className="ex-segment progress-measure" role="group" aria-label="Progress measure">
            {([['load', 'Logged weight'], ['estimated-1rm', 'Estimated 1RM']] as const).map(([item, label]) => (
              <button className={metric === item ? 'sel' : undefined} type="button" key={item}
                aria-pressed={metric === item} onClick={() => select({ metric: item })}>{label}</button>
            ))}
          </div>
        )}

        {selectedSeries ? (
          <ProgressChart key={`${selectedSeries.exerciseId}:${period}:${metric}`} series={selectedSeries} metric={metric} onOpenWorkout={onOpenWorkout} />
        ) : (
          <>
            <div className="progress-empty-chart" role="img" aria-label={emptyText}>
              <span /><span /><span /><span />
              <strong>{emptyText}</strong>
            </div>
            <div className="progress-empty">
              {selectedOption && !rangeLoadSeries && period !== 'all' && (
                <button className="progress-text-action" type="button" onClick={() => select({ period: 'all' })}>Show all history</button>
              )}
            </div>
          </>
        )}
      </section>
    )
  }

  return (
    <>
      {allLoads.length ? (
        <section className="progress-list" aria-label="Exercise progress">
          {allLoads.map(item => (
            <button type="button" className="progress-row" key={item.exerciseId} onClick={() => {
              listScroll.current = window.scrollY
              onOpenExercise(item.exerciseId, item.name)
            }}>
              <span>
                {item.name}
                {(occurrences.get(item.name) ?? 0) > 1 && (
                  <small>{item.workoutName}{programId === 'all' && ` · ${item.programName}`}</small>
                )}
              </span>
              <TrendPreview points={byExercise.get(item.exerciseId)?.points ?? []} />
            </button>
          ))}
        </section>
      ) : (
        <div className="progress-empty">
          <strong>{emptyText}</strong>
          {!hasAnyAttempts && <button className="progress-text-action" type="button" onClick={onBackToWorkout}>Go to Home</button>}
        </div>
      )}

      <section className="progress-summary" aria-label="Workout summary">
        <strong className="progress-section-title">Workout summary</strong>
        <button className="progress-summary-trigger" type="button" aria-label={`Progress range: ${selectedProgramLabel}, ${periodLabel}`}
          aria-haspopup="dialog" aria-expanded={rangeOpen} onClick={() => onRangeChange(true)}>
          <span><strong>Program &amp; date range</strong><small>{selectedProgramLabel} · {periodLabel}</small></span>
          <span className="progress-picker-chevron" aria-hidden="true" />
        </button>
        <div className="hist-stats" aria-label="Workout stats">
          <div className="hist-stat"><strong>{stats.total}</strong><span>Workouts</span></div>
          <div className="hist-stat"><strong className="good">{stats.completionRate}%</strong><span>Completed</span></div>
          <div className="hist-stat"><strong>{stats.perWeek.toFixed(1)}</strong><span>Per week</span></div>
          <div className="hist-stat"><strong>{stats.averageDuration === null ? '—' : formatWorkoutDuration(stats.averageDuration)}</strong><span>Avg duration</span></div>
        </div>
      </section>

      {rangeOpen && (
        <Dialog title="Progress range">
          <div className="progress-range-options">
            <section className="progress-range-section" aria-labelledby="progress-program-label">
              <strong id="progress-program-label">Program</strong>
              <div className="progress-picker-options">
                {[{ id: 'all', name: 'All programs' }, ...programOptions].map((program) => (
                  <button className={`progress-picker-option${program.id === (rangeDraft?.programId ?? programId) ? ' selected' : ''}`} type="button"
                    key={program.id} aria-pressed={program.id === (rangeDraft?.programId ?? programId)}
                    onClick={() => selectRange({ programId: program.id })}><span>{program.name}</span></button>
                ))}
              </div>
            </section>
            <section className="progress-range-section" aria-labelledby="progress-period-label">
              <strong id="progress-period-label">Time period</strong>
              <div className="ex-segment progress-period" role="group" aria-label="Progress time period">
                {PROGRESS_PERIODS.map((item) => (
                  <button className={(rangeDraft?.period ?? period) === item.value ? 'sel' : undefined} key={item.value} type="button"
                    aria-label={item.ariaLabel} aria-pressed={(rangeDraft?.period ?? period) === item.value}
                    onClick={() => selectRange({ period: item.value })}>
                    {item.label}
                  </button>
                ))}
              </div>
            </section>
          </div>
          <div className="dialog-actions">
            <button type="button" onClick={() => onRangeChange(false)}>Cancel</button>
            <button className="primary-action" type="button" onClick={applyRange}>Apply</button>
          </div>
        </Dialog>
      )}
    </>
  )
}

function TrendPreview({ points }: { points: ProgressPoint[] }) {
  if (!points.length) return <span className="progress-context" aria-label="No attempts in this range">—</span>
  const first = points[0]
  const last = points[points.length - 1]
  const weights = points.map(point => point.load)
  const min = Math.min(...weights)
  const max = Math.max(...weights)
  const elapsed = last.createdAt - first.createdAt
  const x = (point: ProgressPoint) => elapsed ? 5 + 78 * (point.createdAt - first.createdAt) / elapsed : 44
  const y = (point: ProgressPoint) => max === min ? 17 : 28 - 22 * (point.load - min) / (max - min)
  const path = points.map((point, index) =>
    `${!index || point.perHand !== points[index - 1].perHand ? 'M' : 'L'}${x(point).toFixed(1)} ${y(point).toFixed(1)}`,
  ).join(' ')
  const label = `${last.load} kg${last.perHand ? ' per hand' : ''} · ${last.result === 'success' ? 'Done' : 'Failed'}`

  return (
    <svg className="progress-preview" viewBox="0 0 88 34" role="img" aria-label={label}>
      <path d={path} className="progress-series-path" />
      <circle cx={x(last)} cy={y(last)} r="3" className={`progress-point${last.result === 'failure' ? ' failed' : ''}`} />
    </svg>
  )
}
