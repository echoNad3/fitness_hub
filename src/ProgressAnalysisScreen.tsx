import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from './Dialog'
import { haptics } from './haptics'
import { EmptyChart, ProgressChart } from './ProgressChart'
import { TrendLine, TrendPaths } from './TrendLine'
import { trendPaths } from './progressPlot'
import {
  buildProgressStats, buildProgressSeries, buildStrengthTrend, progressInRange, PROGRESS_PERIODS,
  type ProgressPoint, type ProgressPeriod, type ProgressSeries,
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
  dialog: 'program' | 'strength' | null
  onDialogChange: (dialog: 'program' | 'strength' | null) => void
  exerciseId?: string
  onOpenExercise: (id: string, name: string) => void
  onOpenWorkout: (point: ProgressPoint) => void
  onBackToWorkout: () => void
}

export default function ProgressAnalysisScreen({
  templates, sessions, completedSessionIds, programs, activeProgramId, dialog, onDialogChange,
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
  const hasAnyAttempts = allLoads.length > 0 || sessions.some((session) => Object.values(session.groupEntries).some((group) =>
    Object.values(group.entries).some((entry) => entry.result),
  ))
  const emptyText = selectedOption ? 'No attempts in this range.'
    : hasAnyAttempts ? 'No recorded exercises in this program.' : 'Log an exercise to see progress.'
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

          {rangeLoadSeries ? (
            <ProgressChart key={rangeLoadSeries.exerciseId} series={rangeLoadSeries} metric={metric} period={period} onOpenWorkout={onOpenWorkout} />
          ) : (
            <>
              <span className="progress-context">0 attempts</span>
              <EmptyChart message={emptyText} />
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
          aria-haspopup="dialog" aria-expanded={dialog === 'program'} onClick={() => onDialogChange('program')}>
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

      <StrengthTrend key={`${programId}:${period}`} series={allLoads} now={now} period={period}
        open={dialog === 'strength'} onChange={open => onDialogChange(open ? 'strength' : null)} />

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

      {dialog === 'program' && (
        <Dialog title="Program">
          <div className="progress-picker-options">
            {[{ id: 'all', name: 'All programs' }, ...programOptions].map((program) => (
              <button className={`progress-picker-option${program.id === programId ? ' selected' : ''}`} type="button"
                key={program.id} aria-pressed={program.id === programId}
                onClick={() => {
                  if (program.id !== programId) select({ programId: program.id, exerciseId: '' })
                  onDialogChange(null)
                }}>
                <span>{program.name}</span>
              </button>
            ))}
          </div>
          <button type="button" className="choice-cancel" onClick={() => onDialogChange(null)}>Cancel</button>
        </Dialog>
      )}
    </>
  )
}

function StrengthTrend({ series, period, now, open, onChange }: {
  series: ProgressSeries[]
  period: ProgressPeriod
  now: number
  open: boolean
  onChange: (open: boolean) => void
}) {
  const { points, liftCount } = useMemo(() => buildStrengthTrend(series, period, now), [series, period, now])
  const [selected, setSelected] = useState<number | null>(null)
  return (
    <>
      <section className="progress-card strength-trend" aria-label="Strength trend">
        <div className="strength-title">
          <h2>Strength trend</h2>
          <button type="button" aria-label="How strength trend works" aria-haspopup="dialog"
            aria-expanded={open} onClick={() => onChange(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5M12 7.5v.1" />
            </svg>
          </button>
        </div>
        {points.length ? (
          <TrendLine unit="percent" points={points} selected={selected} onSelect={setSelected}
            label={`Overall strength. Starts at 100%, latest ${Math.round(points[points.length - 1].value * 10) / 10}%.`} />
        ) : (
          <div className="progress-empty">Mark the same weighted lift Done on two different days to see your trend.</div>
        )}
      </section>
      {open && (
        <Dialog title="Strength trend">
          <p className="dialog-help">100% is your starting strength for this period. At 105%, your lifts are up 5% on average.</p>
          <p className="dialog-help">Each week, we compare each lift’s latest estimated 1RM with its first in this period. Every lift counts equally.</p>
          <p className="dialog-help">Only attempts marked Done count. A lift needs a positive weight on two different days, 1–30 reps and a consistent weight type.</p>
          <strong>{liftCount} {liftCount === 1 ? 'lift' : 'lifts'} included</strong>
          <button type="button" className="choice-cancel" onClick={() => onChange(false)}>Close</button>
        </Dialog>
      )}
    </>
  )
}

function TrendPreview({ points: attempts }: { points: ProgressPoint[] }) {
  const points = attempts.filter(point => point.result === 'success')
  if (!points.length) return <span className="progress-context" aria-label="No attempts marked Done in this range">—</span>
  const first = points[0]
  const last = points[points.length - 1]
  const label = `${last.load} kg${last.perHand ? ' per hand' : ''} · Done`
  if (!points.some((point, i) => i > 0 && point.perHand === points[i - 1].perHand)) {
    return <span className="progress-context" role="img" aria-label={label}>—</span>
  }
  const weights = points.map(point => point.load)
  const min = Math.min(...weights)
  const max = Math.max(...weights)
  const elapsed = last.createdAt - first.createdAt
  const x = (time: number) => elapsed ? 5 + 78 * (time - first.createdAt) / elapsed : 44
  const y = (value: number) => max === min ? 17 : 28 - 22 * (value - min) / (max - min)

  return (
    <svg className="progress-preview" viewBox="0 0 88 34" role="img" aria-label={label}>
      <TrendPaths {...trendPaths(points, x, y, 33)} />
    </svg>
  )
}
