export type WorkoutResult = 'success' | 'failure'

export type WorkoutResultStreak = {
  result: WorkoutResult | undefined
  count: number
}

// Tapping the already-selected result clears it; tapping the other one switches.
export function toggleResult(current: WorkoutResult | undefined, requested: WorkoutResult) {
  return current === requested ? undefined : requested
}

// Count the latest run of matching results. Results are newest-first and only include past
// attempts where this exercise was actually logged. A baseline can supply guidance on the
// first visit, but older starter plans also supplied one. Never count it as another workout.
export function resultStreak(
  results: WorkoutResult[],
  baseline: WorkoutResult | undefined,
): WorkoutResultStreak {
  const latest = results[0] ?? baseline
  if (!latest) {
    return { result: undefined, count: 0 }
  }

  let count = 0
  for (const result of results) {
    if (result !== latest) {
      break
    }
    count += 1
  }

  return { result: latest, count: count || 1 }
}

export function resultGuidance(
  streak: WorkoutResultStreak,
  entry?: { weight: number; increaseResolved?: boolean; increaseBase?: number },
  signedChange = false,
) {
  if (!streak.result) return 'First attempt. Choose your weight.'
  const done = streak.result === 'success'
  const attempts = streak.count > 1 ? `${streak.count} attempts` : 'attempt'
  const previous = `Last ${attempts} ${done ? 'done' : 'failed'}.`
  if (done && !entry?.increaseResolved) return `${previous} Increase today.`
  // Older sessions can have a saved decision without a starting weight.
  if (entry?.increaseBase === undefined) return `${previous} ${done ? 'Weight set.' : 'Repeat today.'}`
  const change = Math.round(entry.weight * 100) - Math.round(entry.increaseBase * 100)
  if (!change) return `${previous} ${done ? 'No increase.' : 'Repeat today.'}`
  const direction = signedChange
    ? (change > 0 ? '+' : '−')
    : (change > 0 ? 'Increased by ' : 'Decreased by ')
  return `${previous} ${direction}${Math.abs(change) / 100} kg.`
}

// The next unfinished item after the current one, in display order (used by auto-advance).
export function nextPendingId(
  itemIds: string[],
  currentItemId: string,
  isComplete: (itemId: string) => boolean,
) {
  const currentIndex = itemIds.indexOf(currentItemId)
  return itemIds.slice(currentIndex + 1).find((itemId) => !isComplete(itemId))
}

export const MIN_REST_SECONDS = 10
export const MAX_REST_SECONDS = 600
export const REST_STEP_SECONDS = 10
export const MIN_WORKOUT_DURATION_SECONDS = 10 * 60
export const MAX_WORKOUT_DURATION_SECONDS = 3 * 60 * 60
export const WORKOUT_DURATION_STEP_SECONDS = 10 * 60

export function workoutDurationSeconds(hours: number, minutes: number) {
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null
  }
  const total = hours * 60 * 60 + minutes * 60
  return total >= MIN_WORKOUT_DURATION_SECONDS && total <= MAX_WORKOUT_DURATION_SECONDS ? total : null
}

// A clock correction can put the finish before the start. Keep a valid end
// timestamp, but don't count the one-millisecond placeholder as elapsed time.
export function workoutFinishTime(createdAt: number, now: number) {
  return Math.max(createdAt + 1, now)
}

export function recordedWorkoutDurationMilliseconds(createdAt: number, finishedAt?: number) {
  if (finishedAt === undefined || finishedAt <= createdAt + 1) return null
  const duration = finishedAt - createdAt
  return duration <= MAX_WORKOUT_DURATION_SECONDS * 1000 ? duration : null
}

// Clamp a rest length to the supported range.
export function clampRestValue(value: number) {
  if (!Number.isFinite(value)) {
    return MIN_REST_SECONDS
  }
  return Math.min(MAX_REST_SECONDS, Math.max(MIN_REST_SECONDS, Math.round(value)))
}

// Remaining whole seconds until the wall-clock end time (never negative).
export function restSecondsRemaining(endsAt: number, now: number) {
  return Math.max(0, Math.ceil((endsAt - now) / 1000))
}
