import { recordedWorkoutDurationMilliseconds } from './domain.ts'
import type { Category, ResultStatus } from './workoutTypes'

export type ProgressMetric = 'load' | 'estimated-1rm'
export type ProgressPeriod = '3-months' | '6-months' | '1-year' | 'all'

export const PROGRESS_PERIODS: ReadonlyArray<{
  value: ProgressPeriod
  label: string
  ariaLabel: string
}> = [
  { value: '3-months', label: '3 mo', ariaLabel: 'Last 3 months' },
  { value: '6-months', label: '6 mo', ariaLabel: 'Last 6 months' },
  { value: '1-year', label: '1 yr', ariaLabel: 'Last year' },
  { value: 'all', label: 'All', ariaLabel: 'All history' },
]

// The exact repetition percentages supplied for this app. The array index is reps - 1.
export const ONE_REP_MAX_PERCENTAGES = [
  1,
  0.97,
  0.94,
  0.92,
  0.89,
  0.86,
  0.83,
  0.81,
  0.78,
  0.75,
  0.73,
  0.71,
  0.7,
  0.68,
  0.67,
  0.65,
  0.64,
  0.63,
  0.61,
  0.6,
  0.59,
  0.58,
  0.57,
  0.56,
  0.55,
  0.54,
  0.53,
  0.52,
  0.51,
  0.5,
] as const

type ProgressVariant = {
  id: string
  name: string
  category: Category
  reps: number
  perHand: boolean
}

type ProgressTemplate = {
  id: string
  name?: string
  groups: ReadonlyArray<{
    id: string
    variants: readonly ProgressVariant[]
  }>
}

type ProgressEntry = {
  weight: number
  reps?: number
  perHand?: boolean
  result?: ResultStatus
}

type ProgressSession = {
  id: string
  workoutId: string
  programId?: string
  programName?: string
  workoutName?: string
  createdAt: number
  finishedAt?: number
  workoutSnapshot?: ProgressTemplate
  groupEntries: Record<
    string,
    {
      entries: Record<string, ProgressEntry>
    }
  >
}

export type ProgressPoint = {
  sessionId: string
  groupId: string
  variantId: string
  createdAt: number
  value: number
  load: number
  reps: number
  perHand: boolean
  result: ResultStatus
}

export type ProgressSeries = {
  exerciseId: string
  name: string
  category: Category
  programId: string
  programName: string
  workoutId: string
  workoutName: string
  points: ProgressPoint[]
}

type ProgressOptions = {
  category?: Category
  metric: ProgressMetric
  period: ProgressPeriod
  programId?: string | 'all'
  now: number
}

const PERIOD_MILLISECONDS: Record<Exclude<ProgressPeriod, 'all'>, number> = {
  '3-months': 90 * 24 * 60 * 60 * 1000,
  '6-months': 180 * 24 * 60 * 60 * 1000,
  '1-year': 365 * 24 * 60 * 60 * 1000,
}

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000
const WEEK_MILLISECONDS = 7 * DAY_MILLISECONDS
const roundAnalysisValue = (value: number) => Math.round(value * 100) / 100

export function totalExerciseLoad(weight: number, _perHand: boolean) {
  return roundAnalysisValue(weight)
}

export function estimateOneRepMax(load: number, reps: number) {
  const percentage = ONE_REP_MAX_PERCENTAGES[reps - 1]
  if (percentage === undefined || !Number.isFinite(load) || load < 0) {
    return null
  }
  return roundAnalysisValue(load / percentage)
}

function progressCutoff(period: ProgressPeriod, now: number) {
  return period === 'all' ? Number.NEGATIVE_INFINITY : now - PERIOD_MILLISECONDS[period]
}

// The list already has chronological, program-scoped loads with future attempts excluded.
// Reuse those points for range changes, the strength trend and the open exercise chart.
export function progressInRange(series: ProgressSeries, period: ProgressPeriod, now: number) {
  if (period === 'all') return series
  const cutoff = progressCutoff(period, now)
  const first = series.points.findIndex(point => point.createdAt >= cutoff)
  if (first < 0) return undefined
  return first === 0 ? series : { ...series, points: series.points.slice(first) }
}

export function estimatedSeries(loads: ProgressSeries) {
  const points: ProgressPoint[] = []
  for (const point of loads.points) {
    const value = estimateOneRepMax(point.load, point.reps)
    if (value !== null) points.push({ ...point, value })
  }
  return points.length ? { ...loads, points } : undefined
}

type StrengthPoint = { createdAt: number; value: number }

export function buildStrengthTrend(loads: readonly ProgressSeries[], period: ProgressPeriod, now: number) {
  const cutoff = progressCutoff(period, now)
  const lifts: { successes: StrengthPoint[]; index: number }[] = []
  let first = Infinity
  let last = -Infinity
  for (const series of loads) {
    const successes: StrengthPoint[] = []
    let perHand: boolean | undefined
    for (const point of series.points) {
      const { createdAt } = point
      if (point.result !== 'success' || createdAt < cutoff || createdAt > now || !Number.isFinite(createdAt)) continue
      const value = estimateOneRepMax(point.load, point.reps)
      if (value === null || value <= 0 || !Number.isFinite(value)) continue
      if (perHand !== undefined && point.perHand !== perHand) {
        successes.length = 0
        break
      }
      perHand = point.perHand
      successes.push({ createdAt, value })
    }
    if (successes.length < 2) continue
    const start = successes[0].createdAt
    const end = successes[successes.length - 1].createdAt
    if (new Date(start).toDateString() === new Date(end).toDateString()) continue
    first = Math.min(first, start)
    last = Math.max(last, end)
    lifts.push({ successes, index: 0 })
  }

  const points: StrengthPoint[] = []
  if (!lifts.length) return { liftCount: 0, points }
  // Keep the first sample at 100% even if several attempts have the same timestamp.
  points.push({ createdAt: first, value: 100 })
  function sample(createdAt: number) {
    let total = 0
    for (const lift of lifts) {
      // New lifts stay at their baseline until they change. Gaps carry the last success.
      const { successes } = lift
      while (lift.index + 1 < successes.length && successes[lift.index + 1].createdAt <= createdAt) lift.index++
      total += successes[lift.index].value / successes[0].value
    }
    points.push({ createdAt, value: 100 * total / lifts.length })
  }
  // Bound very long histories and replace a sample within two days of the final result.
  const interval = WEEK_MILLISECONDS * Math.ceil((last - first) / WEEK_MILLISECONDS / 1024)
  for (let t = first + interval; t < last - 2 * DAY_MILLISECONDS; t += interval) sample(t)
  sample(last)
  return { liftCount: lifts.length, points }
}

export type ProgressStats = {
  total: number
  completionRate: number
  perWeek: number
  averageDuration: number | null
}

export function buildProgressStats(
  sessions: readonly ProgressSession[],
  completedSessionIds: ReadonlySet<string>,
  period: ProgressPeriod,
  now: number,
  programId: string | 'all' = 'all',
): ProgressStats {
  const cutoff = progressCutoff(period, now)
  const history = sessions.filter(
    session => session.createdAt <= now && (programId === 'all' || session.programId === programId),
  )
  const filtered = period === 'all' ? history : history.filter(session => session.createdAt >= cutoff)
  const completed = filtered.filter((session) => completedSessionIds.has(session.id)).length
  const durations = filtered.flatMap((session) => {
    const duration = recordedWorkoutDurationMilliseconds(session.createdAt, session.finishedAt)
    return duration === null ? [] : [duration]
  })
  // Exclude time before tracking began, but count breaks within the selected period.
  const firstWorkout = history.reduce((first, session) => Math.min(first, session.createdAt), now)
  const span = Math.max(WEEK_MILLISECONDS, now - Math.max(cutoff, firstWorkout))

  return {
    total: filtered.length,
    completionRate: filtered.length > 0 ? Math.round((completed / filtered.length) * 100) : 0,
    perWeek: filtered.length > 0 ? roundAnalysisValue(filtered.length / (span / WEEK_MILLISECONDS)) : 0,
    averageDuration:
      durations.length > 0 ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null,
  }
}

export function buildProgressSeries(
  templates: readonly ProgressTemplate[],
  sessions: readonly ProgressSession[],
  options: ProgressOptions,
): ProgressSeries[] {
  const cutoff = progressCutoff(options.period, options.now)
  const chronologicalSessions = sessions
    .filter(
      (session) =>
        session.createdAt >= cutoff &&
        session.createdAt <= options.now &&
        (!options.programId || options.programId === 'all' || session.programId === options.programId),
    )
    .sort((a, b) => a.createdAt - b.createdAt)
  const templateById = new Map(templates.map((template) => [template.id, template]))
  const series = new Map<string, ProgressSeries>()

  for (const session of chronologicalSessions) {
    const template = session.workoutSnapshot ?? templateById.get(session.workoutId)
    if (!template) continue
    for (const group of template.groups) {
      for (const variant of group.variants) {
        if (options.category && variant.category !== options.category) continue
        const entry = session.groupEntries[group.id]?.entries[variant.id]
        if (!entry?.result) continue
        const reps = entry.reps ?? variant.reps
        const perHand = entry.perHand ?? variant.perHand
        const load = totalExerciseLoad(entry.weight, perHand)
        const value = options.metric === 'load' ? load : estimateOneRepMax(load, reps)
        if (value === null) continue
        const programId = session.programId ?? 'legacy'
        const exerciseId = `${programId}:${session.workoutId}:${variant.id}`
        const current: ProgressSeries = {
          exerciseId,
          name: variant.name,
          category: variant.category,
          programId,
          programName: session.programName ?? 'Current program',
          workoutId: session.workoutId,
          workoutName: session.workoutName ?? template.name ?? 'Workout',
          points: series.get(exerciseId)?.points ?? [],
        }
        current.points.push({
          sessionId: session.id,
          groupId: group.id,
          variantId: variant.id,
          createdAt: session.createdAt,
          value,
          load,
          reps,
          perHand,
          result: entry.result,
        })
        series.set(exerciseId, current)
      }
    }
  }

  return [...series.values()]
}

export function formatProgressValue(value: number) {
  const rounded = Math.round(value * 10) / 10
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} kg`
}
