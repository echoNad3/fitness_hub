import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from './Dialog'
import { haptics } from './haptics'
import { ProgressChart } from './ProgressChart'
import {
  buildProgressStats, buildProgressSeries, estimatedSeries, progressInRange, PROGRESS_PERIODS,
  type ProgressPoint,
} from './progressAnalysis'
import { loadProgressPreferences, saveProgressPreferences, type ProgressPreferences } from './progressPreferences'
import { CATEGORIES, categoryLabel, muscleColor } from './workoutPresentation'
import { formatWorkoutDuration } from './timeFormat'

type ProgressAnalysisScreenProps = {
  templates: Parameters<typeof buildProgressSeries>[0]
  sessions: Parameters<typeof buildProgressSeries>[1]
  completedSessionIds: ReadonlySet<string>
  programs: ReadonlyArray<{ id: string; name: string }>
  activeProgramId: string
  programOpen: boolean
  onProgramChange: (open: boolean) => void
  exerciseId?: string
  onOpenExercise: (id: string, name: string) => void
  onOpenWorkout: (point: ProgressPoint) => void
  onBackToWorkout: () => void
}

export default function ProgressAnalysisScreen({
  templates, sessions, completedSessionIds, programs, activeProgramId, programOpen, onProgramChange,
  exerciseId, onOpenExercise,
  onOpenWorkout, onBackToWorkout,
}: ProgressAnalysisScreenProps) {
  const [view, setView] = useState(() => loadProgressPreferences(activeProgramId))
  const listScroll = useRef(0)
  const { metric, period } = view
  const programOptions = useMemo(() => {
    const options = new Map(programs.map(program => [program.id, program]))
    for (const { programId, programName } of sessions) {
      if (programId && !options.has(programId)) {
        options.set(programId, { id: programId, name: `${programName || 'Program'} (deleted)` })
      }
    }
    return [...options.values()]
  }, [programs, sessions])
  const programId = view.programId === 'all' || programOptions.some((item) => item.id === view.programId)
    ? view.programId : activeProgramId
  const selectedProgramLabel = programId === 'all'
    ? 'All programs' : programOptions.find((item) => item.id === programId)?.name ?? 'Current program'
  const now = Date.now()
  // Keep the index across filters, chart navigation and unrelated renders. If the device
  // clock is behind a saved workout, recheck eligibility against the actual time.
  const through = sessions.some(session => session.createdAt > now) ? now : Infinity
  const allLoads = useMemo(() => {
    const loads = buildProgressSeries(templates, sessions, { period: 'all', metric: 'load', programId, now: through })
    // Keep the familiar workout order. Replaced and retired lifts remain accessible below it.
    const order = new Map(templates.flatMap(template => template.groups.flatMap(group =>
      group.variants.map(variant => variant.id),
    )).map((id, index) => [id, index]))
    const rank = (series: typeof loads[number]) => order.get(series.points[0].variantId) ?? Infinity
    // An old lift needs a label only when the replacement looks identical on this day.
    const rowKey = (series: typeof loads[number]) => JSON.stringify([
      series.programId, series.workoutId, series.name, series.workoutName, programId === 'all' && series.programName,
    ])
    const currentRows = new Set(loads.filter(item => rank(item) !== Infinity).map(rowKey))
    return loads.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
      .map(item => ({ ...item, showRetired: rank(item) === Infinity && currentRows.has(rowKey(item)) }))
  }, [templates, sessions, programId, through])
  const selectedOption = allLoads.find(series => series.exerciseId === exerciseId)
  const rangeLoadSeries = selectedOption && progressInRange(selectedOption, period, now)
  const selectedSeries = rangeLoadSeries && metric === 'estimated-1rm' ? estimatedSeries(rangeLoadSeries) : rangeLoadSeries
  const hasAnyAttempts = allLoads.length > 0 || sessions.some((session) => Object.values(session.groupEntries).some((group) =>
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

  const select = (patch: Partial<ProgressPreferences>) => {
    if (Object.entries(patch).every(([key, value]) => view[key as keyof ProgressPreferences] === value)) return
    setView((current) => ({ ...current, ...patch }))
    void haptics.selection()
  }

  const periodFilter = (
    <div className="progress-filters">
      <div className="ex-segment progress-period" role="group" aria-label="Progress time period">
        {PROGRESS_PERIODS.map((item) => (
          <button className={period === item.value ? 'sel' : undefined} key={item.value} type="button"
            aria-label={item.ariaLabel} aria-pressed={period === item.value}
            onClick={() => select({ period: item.value })}>
            {item.label}
          </button>
        ))}
      </div>
    </div>
  )

  if (exerciseId) {
    return (
      <>
        {periodFilter}
        <section className="progress-card" aria-label="Exercise progress">
          {selectedOption && (
            <div className="ex-segment progress-measure" role="group" aria-label="Progress measure">
              {([['load', 'Logged weight'], ['estimated-1rm', 'Estimated 1RM']] as const).map(([item, label]) => (
                <button className={metric === item ? 'sel' : undefined} type="button" key={item}
                  aria-pressed={metric === item} onClick={() => select({ metric: item })}>{label}</button>
              ))}
            </div>
          )}

          <span className="progress-context">{attemptLabel}</span>
          {selectedSeries ? (
            <ProgressChart key={selectedSeries.exerciseId} series={selectedSeries} metric={metric} period={period} onOpenWorkout={onOpenWorkout} />
          ) : (
            <>
              <div className="progress-empty-chart" role="img" aria-label={emptyText}>
                <span /><span /><span /><span />
                <strong>{emptyText}</strong>
              </div>
              {selectedOption && !rangeLoadSeries && period !== 'all' && (
                <div className="progress-empty">
                  <button className="progress-text-action" type="button" onClick={() => select({ period: 'all' })}>Show all history</button>
                </div>
              )}
            </>
          )}
        </section>
      </>
    )
  }

  const stats = buildProgressStats(sessions, completedSessionIds, period, now, programId)
  const occurrences = new Map<string, number>()
  for (const series of allLoads) occurrences.set(series.name, (occurrences.get(series.name) ?? 0) + 1)
  return (
    <>
      {programOptions.length > 1 && (
        <button className="progress-program" type="button" aria-label={`Program: ${selectedProgramLabel}`}
          aria-haspopup="dialog" aria-expanded={programOpen} onClick={() => onProgramChange(true)}>
          <span>{selectedProgramLabel}</span>
          <span className="progress-picker-chevron" aria-hidden="true" />
        </button>
      )}

      {periodFilter}
      <section className="progress-summary" aria-label="Workout summary">
        <div className="hist-stats" aria-label="Workout stats">
          <div className="hist-stat"><strong>{stats.total}</strong><span>Workouts</span></div>
          <div className="hist-stat"><strong className="good">{stats.completionRate}%</strong><span>Completed</span></div>
          <div className="hist-stat"><strong>{stats.perWeek.toFixed(1)}</strong><span>Per week</span></div>
          <div className="hist-stat"><strong>{stats.averageDuration === null ? '—' : formatWorkoutDuration(stats.averageDuration)}</strong><span>Avg duration</span></div>
        </div>
      </section>

      {allLoads.length ? (
        <section className="progress-list" aria-label="Exercise progress">
          {CATEGORIES.map(category => {
            const exercises = allLoads.filter(series => series.category === category)
            if (!exercises.length) return null
            return (
              <section className="progress-group" key={category} aria-labelledby={`progress-${category}`}>
                <h2 id={`progress-${category}`}>
                  <span className="ws-dot" style={{ background: muscleColor(category) }} aria-hidden="true" />
                  {categoryLabel(category)}
                </h2>
                <div className="progress-rows">
                  {exercises.map(item => (
                    <button type="button" className="progress-row" key={item.exerciseId} onClick={() => {
                      listScroll.current = window.scrollY
                      onOpenExercise(item.exerciseId, item.name)
                    }}>
                      <span>
                        {item.name}
                        {(occurrences.get(item.name) ?? 0) > 1 && (
                          <small>{item.workoutName}{programId === 'all' && ` · ${item.programName}`}{item.showRetired && ' · Retired'}</small>
                        )}
                      </span>
                      <TrendPreview points={progressInRange(item, period, now)?.points ?? []} />
                    </button>
                  ))}
                </div>
              </section>
            )
          })}
        </section>
      ) : (
        <div className="progress-empty">
          <strong>{emptyText}</strong>
          {!hasAnyAttempts && <button className="progress-text-action" type="button" onClick={onBackToWorkout}>Go to Home</button>}
        </div>
      )}

      {programOpen && (
        <Dialog title="Program">
          <div className="progress-picker-options">
            {[{ id: 'all', name: 'All programs' }, ...programOptions].map((program) => (
              <button className={`progress-picker-option${program.id === programId ? ' selected' : ''}`} type="button"
                key={program.id} aria-pressed={program.id === programId}
                onClick={() => {
                  if (program.id !== programId) select({ programId: program.id, exerciseId: '' })
                  onProgramChange(false)
                }}>
                <span>{program.name}</span>
              </button>
            ))}
          </div>
          <button type="button" className="choice-cancel" onClick={() => onProgramChange(false)}>Cancel</button>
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
