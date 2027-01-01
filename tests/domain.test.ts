import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clampRestValue,
  nextPendingId,
  recordedWorkoutDurationMilliseconds,
  restSecondsRemaining,
  resultGuidance,
  resultStreak,
  REST_STEP_SECONDS,
  toggleResult,
  WORKOUT_DURATION_STEP_SECONDS,
  workoutDurationSeconds,
} from '../src/domain.ts'

test('result buttons toggle, switch, and clear predictably', () => {
  assert.equal(toggleResult(undefined, 'success'), 'success')
  assert.equal(toggleResult('success', 'failure'), 'failure')
  assert.equal(toggleResult('failure', 'failure'), undefined)
})

test('result streak counts matching past attempts and resets when the result changes', () => {
  assert.deepEqual(resultStreak([], undefined), { result: undefined, count: 0 })
  assert.deepEqual(resultStreak(['failure'], undefined), { result: 'failure', count: 1 })
  assert.deepEqual(resultStreak(['failure', 'failure', 'success'], undefined), { result: 'failure', count: 2 })
  assert.deepEqual(resultStreak(['success', 'failure', 'failure'], undefined), { result: 'success', count: 1 })
})

test('baseline guidance never inflates a streak of logged results', () => {
  assert.deepEqual(resultStreak([], 'success'), { result: 'success', count: 1 })
  assert.deepEqual(resultStreak(['success'], 'success'), { result: 'success', count: 1 })
  assert.deepEqual(resultStreak(['failure'], 'failure'), { result: 'failure', count: 1 })
  assert.deepEqual(resultStreak(['failure', 'failure'], 'failure'), { result: 'failure', count: 2 })
  assert.deepEqual(resultStreak(['success', 'failure'], 'success'), { result: 'success', count: 1 })
})

test('result guidance counts the streak only from the second matching result', () => {
  assert.equal(resultGuidance({ result: undefined, count: 0 }), 'First attempt. Choose your weight.')
  assert.equal(resultGuidance({ result: 'success', count: 1 }), 'Last attempt done. Increase today.')
  assert.equal(resultGuidance({ result: 'success', count: 3 }), 'Last 3 attempts done. Increase today.')
  assert.equal(resultGuidance({ result: 'failure', count: 1 }), 'Last attempt failed. Repeat today.')
  assert.equal(resultGuidance({ result: 'failure', count: 2 }), 'Last 2 attempts failed. Repeat today.')
})

test('weight guidance follows the decision and any later manual adjustment', () => {
  const done = { result: 'success' as const, count: 2 }
  const choice = { weight: 33.25, increaseBase: 32, increaseResolved: true }
  assert.equal(resultGuidance(done, choice), 'Last 2 attempts done. Increased by 1.25 kg.')
  assert.equal(resultGuidance(done, { ...choice, weight: 32 }), 'Last 2 attempts done. No increase.')
  assert.equal(resultGuidance(done, { ...choice, weight: 30.75 }), 'Last 2 attempts done. Decreased by 1.25 kg.')
  assert.equal(resultGuidance(done, { ...choice, increaseBase: undefined }), 'Last 2 attempts done. Weight set.')
  assert.equal(resultGuidance(done, { ...choice, increaseResolved: false }), 'Last 2 attempts done. Increase today.')
  assert.equal(resultGuidance(done, choice, true), 'Last 2 attempts done. +1.25 kg.')
})

test('after a failed streak the net change replaces Repeat today until the starting weight is restored', () => {
  const failed = { result: 'failure' as const, count: 12 }
  const entry = { weight: 29.5, increaseBase: 30.75 }
  assert.equal(resultGuidance(failed, entry), 'Last 12 attempts failed. Decreased by 1.25 kg.')
  assert.equal(resultGuidance(failed, entry, true), 'Last 12 attempts failed. −1.25 kg.')
  assert.equal(resultGuidance(failed, { ...entry, weight: 30.75 }), 'Last 12 attempts failed. Repeat today.')
  assert.equal(resultGuidance(failed, { ...entry, weight: 154.5 }), 'Last 12 attempts failed. Increased by 123.75 kg.')
})

test('auto-advance chooses the next unfinished exercise only', () => {
  const completed = new Set(['b'])
  assert.equal(nextPendingId(['a', 'b', 'c'], 'a', (id) => completed.has(id)), 'c')
  assert.equal(nextPendingId(['a', 'b', 'c'], 'c', () => false), undefined)
})

test('rest length stays between 10 seconds and 10 minutes', () => {
  assert.equal(REST_STEP_SECONDS, 10)
  assert.equal(clampRestValue(0), 10)
  assert.equal(clampRestValue(5), 10)
  assert.equal(clampRestValue(105), 105)
  assert.equal(clampRestValue(900), 600)
  assert.equal(clampRestValue(Number.NaN), 10)
})

test('rest countdown follows its wall-clock end time', () => {
  assert.equal(restSecondsRemaining(100_000, 90_000), 10)
  assert.equal(restSecondsRemaining(100_000, 99_001), 1)
  assert.equal(restSecondsRemaining(100_000, 100_000), 0)
  assert.equal(restSecondsRemaining(100_000, 120_000), 0)
})

test('edited workout duration uses minute precision between 10 minutes and 3 hours', () => {
  assert.equal(WORKOUT_DURATION_STEP_SECONDS, 600)
  assert.equal(workoutDurationSeconds(1, 15), 4500)
  assert.equal(workoutDurationSeconds(0, 10), 600)
  assert.equal(workoutDurationSeconds(3, 0), 10_800)
  assert.equal(workoutDurationSeconds(0, 9), null)
  assert.equal(workoutDurationSeconds(3, 1), null)
  assert.equal(workoutDurationSeconds(1, 60), null)
  assert.equal(workoutDurationSeconds(1.5, 0), null)
})

test('recorded workout duration excludes a clock correction or more than 3 hours', () => {
  const createdAt = 1_000
  assert.equal(recordedWorkoutDurationMilliseconds(createdAt, createdAt + 1), null)
  assert.equal(recordedWorkoutDurationMilliseconds(createdAt, createdAt + 1_000), 1_000)
  assert.equal(recordedWorkoutDurationMilliseconds(createdAt, createdAt + 3 * 60 * 60 * 1000), 10_800_000)
  assert.equal(recordedWorkoutDurationMilliseconds(createdAt, createdAt + 3 * 60 * 60 * 1000 + 1), null)
  assert.equal(recordedWorkoutDurationMilliseconds(createdAt, undefined), null)
})
