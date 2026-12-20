import assert from 'node:assert/strict'
import test from 'node:test'
import { historyVisibleCount } from '../src/historyPagination.ts'

const today = new Date(2026, 3, 5, 15, 30)
const cutoff = new Date(2026, 2, 9).getTime()
const recent = { createdAt: cutoff }
const older = { createdAt: cutoff - 1 }

test('history includes today and the previous 27 local calendar days through midnight', () => {
  assert.equal(historyVisibleCount([{ createdAt: today.getTime() }, recent, older], 0, today), 2)
  assert.equal(historyVisibleCount(Array(73).fill(recent), 0, today), 73)
  assert.equal(historyVisibleCount([], 0, today), 0)
})

test('the first 28 days may be empty and earlier results load in batches of fifty', () => {
  const sessions = Array.from({ length: 111 }, () => older)
  assert.equal(historyVisibleCount(sessions, 0, today), 0)
  assert.equal(historyVisibleCount(sessions, 1, today), 50)
  assert.equal(historyVisibleCount([recent, ...sessions], 2, today), 101)
  assert.equal(historyVisibleCount([recent, ...sessions], 3, today), 112)
})
