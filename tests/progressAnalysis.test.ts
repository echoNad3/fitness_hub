import assert from 'node:assert/strict'
import test from 'node:test'
import { loadProgressPreferences, saveProgressPreferences } from '../src/progressPreferences.ts'
import {
  buildProgressSeries,
  buildProgressStats,
  estimatedSeries,
  estimateOneRepMax,
  progressInRange,
  ONE_REP_MAX_PERCENTAGES,
  totalExerciseLoad,
} from '../src/progressAnalysis.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 7, 1)

test('Progress preferences survive navigation, reject invalid values, and reset for another active plan', () => {
  const values = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } })
  try {
    const preferences = { metric: 'estimated-1rm' as const,
      period: '3-months' as const, exerciseId: 'row', programId: 'all' }
    saveProgressPreferences('plan-a', preferences)
    assert.deepEqual(loadProgressPreferences('plan-a'), preferences)
    assert.equal(loadProgressPreferences('plan-b').programId, 'plan-b')
    assert.equal(loadProgressPreferences('plan-b').exerciseId, '')
    const key = [...values.keys()][0]
    values.set(key, JSON.stringify({ activeProgramId: 'plan-a', category: 'invalid', metric: 9, period: 'bad', exerciseId: {} }))
    assert.deepEqual(loadProgressPreferences('plan-a'), {
      metric: 'load', period: 'all', exerciseId: '', programId: 'plan-a',
    })
    values.set(key, 'broken JSON')
    assert.equal(loadProgressPreferences('plan-a').period, 'all')
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

const templates = [
  {
    id: 'workout-a',
    groups: [
      {
        id: 'press-group',
        variants: [
          {
            id: 'press',
            name: 'Dumbbell Press',
            category: 'CHEST' as const,
            reps: 7,
            perHand: true,
          },
        ],
      },
    ],
  },
]

function session(
  id: string,
  ageDays: number,
  weight: number,
  reps: number,
  result: 'success' | 'failure',
  perHand?: boolean,
) {
  return {
    id,
    workoutId: 'workout-a',
    createdAt: NOW - ageDays * DAY,
    groupEntries: {
      'press-group': {
        entries: {
          press: { weight, reps, result, perHand },
        },
      },
    },
  }
}

test('filtering indexed loads matches rebuilding each chart and leaves all attempts intact', () => {
  const sessions = [
    session('older', 361, 25, 10, 'success', false),
    session('boundary', 90, 30, 7, 'failure', true),
    session('bad-reps', 1, 35, 31, 'success'),
    session('future', -1, 40, 8, 'success'),
  ]
  const [loads] = buildProgressSeries(templates, sessions, { metric: 'load', period: 'all', now: NOW })
  for (const period of ['3-months', '6-months', '1-year', 'all'] as const) {
    const range = progressInRange(loads, period, NOW)!
    assert.deepEqual(range, buildProgressSeries(templates, sessions, { metric: 'load', period, now: NOW })[0])
    assert.deepEqual(estimatedSeries(range), buildProgressSeries(templates, sessions, {
      metric: 'estimated-1rm', period, now: NOW,
    })[0])
  }
  assert.equal(estimatedSeries(progressInRange(loads, '3-months', NOW + DAY)!), undefined)
  assert.equal(progressInRange(loads, '3-months', NOW + 100 * DAY), undefined)
  assert.deepEqual(loads.points.map(p => p.sessionId), ['older', 'boundary', 'bad-reps'])
})

test('the supplied 1RM percentage table is complete and exact at key points', () => {
  assert.equal(ONE_REP_MAX_PERCENTAGES.length, 30)
  assert.equal(ONE_REP_MAX_PERCENTAGES[0], 1)
  assert.equal(ONE_REP_MAX_PERCENTAGES[9], 0.75)
  assert.equal(ONE_REP_MAX_PERCENTAGES[19], 0.6)
  assert.equal(ONE_REP_MAX_PERCENTAGES[29], 0.5)
  assert.equal(estimateOneRepMax(100, 1), 100)
  assert.equal(estimateOneRepMax(75, 10), 100)
  assert.equal(estimateOneRepMax(50, 30), 100)
  assert.equal(estimateOneRepMax(50, 0), null)
  assert.equal(estimateOneRepMax(50, 31), null)
})

test('progress always uses the entered weight without doubling per-hand exercises', () => {
  assert.equal(totalExerciseLoad(32, true), 32)
  assert.equal(totalExerciseLoad(32, false), 32)

  const series = buildProgressSeries(
    templates,
    [session('saved-total', 1, 32, 7, 'success', false)],
    { category: 'CHEST', metric: 'load', period: 'all', now: NOW },
  )
  assert.equal(series[0].points[0].value, 32)
})

test('load and estimated 1RM keep the same logged 1–30 rep attempts, including failures', () => {
  const sessions = [
    session('old-success', 200, 30, 7, 'success'),
    session('recent-success', 20, 32, 8, 'success'),
    session('recent-failure', 10, 35, 8, 'failure'),
    session('too-many-reps', 5, 20, 31, 'success'),
  ]

  const load = buildProgressSeries(templates, sessions, {
    category: 'CHEST',
    metric: 'load',
    period: 'all',
    now: NOW,
  })
  assert.deepEqual(load[0].points.map((point) => point.value), [30, 32, 35, 20])
  assert.equal(load[0].points[2].result, 'failure')

  const oneRm = buildProgressSeries(templates, sessions, {
    category: 'CHEST',
    metric: 'estimated-1rm',
    period: 'all',
    now: NOW,
  })
  assert.deepEqual(oneRm[0].points.map((point) => point.sessionId), [
    'old-success',
    'recent-success',
    'recent-failure',
  ])
  assert.equal(oneRm[0].points[0].value, 36.14)
  assert.equal(oneRm[0].points[1].value, 39.51)
  assert.equal(oneRm[0].points[2].value, 43.21)
  assert.equal(oneRm[0].points[2].result, 'failure')
})

test('period and optional muscle filters keep only matching history', () => {
  const sessions = [session('old', 200, 30, 7, 'success'), session('recent', 20, 32, 7, 'success')]
  const recent = buildProgressSeries(templates, sessions, {
    category: 'CHEST',
    metric: 'load',
    period: '3-months',
    now: NOW,
  })
  assert.deepEqual(recent[0].points.map((point) => point.sessionId), ['recent'])

  const everyMuscle = buildProgressSeries(templates, sessions, {
    metric: 'load',
    period: 'all',
    now: NOW,
  })
  assert.deepEqual(everyMuscle[0].points.map((point) => point.sessionId), ['old', 'recent'])

  const otherMuscle = buildProgressSeries(templates, sessions, {
    category: 'BACK',
    metric: 'load',
    period: 'all',
    now: NOW,
  })
  assert.deepEqual(otherMuscle, [])
})

test('period boundaries are inclusive and future workouts are ignored', () => {
  const sessions = [
    session('boundary', 90, 30, 7, 'success'),
    session('outside', 90 + 1 / 86_400, 31, 7, 'success'),
    { ...session('future', 0, 32, 7, 'success'), createdAt: NOW + 1 },
  ]
  const recent = buildProgressSeries(templates, sessions, {
    category: 'CHEST',
    metric: 'load',
    period: '3-months',
    now: NOW,
  })

  assert.deepEqual(recent[0].points.map((point) => point.sessionId), ['boundary'])
})

test('summary stats use the selected period for totals, completion, weekly average, and duration', () => {
  const sessions = [
    { ...session('old', 200, 30, 7, 'success'), finishedAt: NOW - 200 * DAY + 60 * 60 * 1000 },
    { ...session('recent-complete', 70, 32, 7, 'success'), finishedAt: NOW - 70 * DAY + 45 * 60 * 1000 },
    { ...session('recent-unfinished', 7, 35, 7, 'failure') },
  ]
  const completed = new Set(['old', 'recent-complete'])

  const recent = buildProgressStats(sessions, completed, '3-months', NOW)
  assert.equal(recent.total, 2)
  assert.equal(recent.completionRate, 50)
  assert.equal(recent.perWeek, 0.16)
  assert.equal(recent.averageDuration, 45 * 60 * 1000)

  const all = buildProgressStats(sessions, completed, 'all', NOW)
  assert.equal(all.total, 3)
  assert.equal(all.completionRate, 67)
  assert.equal(all.perWeek, 0.11)
  assert.equal(all.averageDuration, 52.5 * 60 * 1000)
})

test('56 workouts in 163 days give the same weekly rate for six months, one year and all history', () => {
  const sessions = Array.from({ length: 56 }, (_, i) => {
    const workout = session(String(i), 1 + i * 162 / 55, 32, 8, 'success')
    return { ...workout, finishedAt: workout.createdAt + 78 * 60_000 }
  })
  const completed = new Set(sessions.slice(0, 45).map(workout => workout.id))
  for (const period of ['6-months', '1-year', 'all'] as const) {
    assert.deepEqual(buildProgressStats(sessions, completed, period, NOW), {
      total: 56, completionRate: 80, perWeek: 2.4, averageDuration: 78 * 60_000,
    })
  }
})

test('weekly rate uses the selected program’s history, including later breaks and a one-week minimum', () => {
  const sessions = [
    { ...session('other', 400, 30, 7, 'success'), programId: 'old' },
    { ...session('first', 28, 30, 7, 'success'), programId: 'new' },
    { ...session('future', -7, 30, 7, 'success'), programId: 'new' },
    { ...session('today', 0, 30, 7, 'success'), programId: 'today' },
  ]
  const rate = (programId: string) => buildProgressStats(sessions, new Set(), '3-months', NOW, programId).perWeek
  assert.equal(rate('new'), 0.25)
  assert.equal(rate('today'), 1)
  assert.equal(rate('old'), 0)
  assert.equal(rate('all'), 0.16)
})

test('summary duration ignores workouts over 3 hours while keeping the workout in other stats', () => {
  const createdAt = NOW - DAY
  const sessions = [
    { ...session('three-hours', 1, 30, 7, 'success'), createdAt, finishedAt: createdAt + 3 * 60 * 60 * 1000 },
    { ...session('over-limit', 1, 32, 7, 'success'), createdAt, finishedAt: createdAt + 3 * 60 * 60 * 1000 + 1 },
  ]

  const stats = buildProgressStats(sessions, new Set(['three-hours', 'over-limit']), 'all', NOW)
  assert.equal(stats.total, 2)
  assert.equal(stats.completionRate, 100)
  assert.equal(stats.averageDuration, 3 * 60 * 60 * 1000)
})

test('ended-early workouts include logged attempts without inventing failures for untouched exercises', () => {
  const attempted = {
    ...session('ended-early-attempt', 2, 32, 8, 'failure'),
    finishedAt: NOW - 2 * DAY + 45 * 60 * 1000,
    endedEarly: true,
  }
  const untouched = {
    ...session('ended-early-untouched', 1, 35, 8, 'success'),
    finishedAt: NOW - DAY + 30 * 60 * 1000,
    endedEarly: true,
    groupEntries: {
      'press-group': {
        entries: {
          press: { weight: 35, reps: 8, perHand: true },
        },
      },
    },
  }

  for (const metric of ['load', 'estimated-1rm'] as const) {
    const series = buildProgressSeries(templates, [attempted, untouched], {
      category: 'CHEST',
      metric,
      period: 'all',
      now: NOW,
    })
    assert.deepEqual(series[0].points.map((point) => point.sessionId), ['ended-early-attempt'])
    assert.equal(series[0].points[0].result, 'failure')
  }
})

test('progress comes from history snapshots after a program is deleted and disappears with the workout', () => {
  const historic = {
    ...session('historic', 3, 32, 8, 'success'),
    programId: 'deleted-program',
    programName: 'Old program',
    workoutSnapshot: templates[0],
  }
  const series = buildProgressSeries([], [historic], {
    category: 'CHEST',
    metric: 'load',
    period: 'all',
    programId: 'deleted-program',
    now: NOW,
  })
  assert.equal(series.length, 1)
  assert.equal(series[0].points[0].value, 32)

  assert.deepEqual(buildProgressSeries([], [], {
    category: 'CHEST',
    metric: 'load',
    period: 'all',
    programId: 'deleted-program',
    now: NOW,
  }), [])
})

test('latest attempt supplies the picker name and muscle without changing old loads or units', () => {
  const snapshot = structuredClone(templates[0])
  Object.assign(snapshot.groups[0].variants[0], { name: 'Updated exercise', category: 'BACK' })
  const data = [
    { ...session('new', 1, 42.11, 6, 'success', false), workoutSnapshot: snapshot, workoutName: 'Latest day' },
    { ...session('old', 2, 20, 6, 'failure', true), workoutSnapshot: templates[0], workoutName: 'Old day' },
  ]
  const [series] = buildProgressSeries(templates, data, { period: 'all', metric: 'load', now: NOW })
  assert.equal(series.name, 'Updated exercise')
  assert.equal(series.category, 'BACK')
  assert.equal(series.workoutName, 'Latest day')
  assert.deepEqual(series.points.map(({ load, perHand }) => [load, perHand]), [[20, true], [42.11, false]])
})
