import assert from 'node:assert/strict'
import test from 'node:test'
import { createSyncTransport, retryDelay } from '../src/cloudRequests.ts'
import {
  chooseSyncDirection,
  hasMeaningfulLocalData,
  initialLocalTimestamp,
  isMeaningfulChange,
  nextLocalTimestamp,
  parseCloudTimestamp,
} from '../src/cloudSync.ts'

test('cloud timestamps parse safely', () => {
  assert.equal(parseCloudTimestamp('2026-06-27T18:00:00.000Z'), Date.parse('2026-06-27T18:00:00.000Z'))
  assert.equal(parseCloudTimestamp('not-a-date'), null)
  assert.equal(parseCloudTimestamp(null), null)
})

test('the newest copy wins on sign-in', () => {
  assert.equal(chooseSyncDirection(200, 100), 'pull')
  assert.equal(chooseSyncDirection(100, 200), 'push')
  assert.equal(chooseSyncDirection(200, 200), 'none')
  assert.equal(chooseSyncDirection(null, 100), 'push')
})

test('fresh devices do not overwrite meaningful remote data', () => {
  const initial = {
    sessions: [],
    templates: [{ id: 'a' }],
    programs: [{ id: 'program-a', workoutIds: ['a'] }],
    activeProgramId: 'program-a',
    baselineResults: {},
    restSeconds: 90,
  }
  assert.equal(hasMeaningfulLocalData(initial, initial), false)
  assert.equal(initialLocalTimestamp(null, false, 500), 0)
})

test('existing local changes receive a migration timestamp', () => {
  const initial = {
    sessions: [],
    templates: [{ id: 'a' }],
    programs: [{ id: 'program-a', workoutIds: ['a'] }],
    activeProgramId: 'program-a',
    baselineResults: {},
    restSeconds: 90,
  }
  const changed = { ...initial, sessions: [{ id: 'session' }] }
  assert.equal(hasMeaningfulLocalData(changed, initial), true)
  assert.equal(initialLocalTimestamp(null, true, 500), 500)
  assert.equal(initialLocalTimestamp('250', true, 500), 250)
})

test('only real data edits count as meaningful for sync', () => {
  const base = {
    sessions: [] as unknown[],
    templates: [] as unknown[],
    programs: [] as unknown[],
    activeProgramId: 'program-a',
    variantPrefs: {},
    baselineResults: {},
    currentSessionByWorkout: {},
    restSeconds: 90,
  }

  // Untouched slices keep their identity — scroll/expanded bookkeeping changes reuse them.
  assert.equal(isMeaningfulChange(base, { ...base }), false)
  // A real edit replaces its slice with a new object.
  assert.equal(isMeaningfulChange(base, { ...base, sessions: [] }), true)
  assert.equal(isMeaningfulChange(base, { ...base, templates: [] }), true)
  assert.equal(isMeaningfulChange(base, { ...base, programs: [] }), true)
  assert.equal(isMeaningfulChange(base, { ...base, activeProgramId: 'program-b' }), true)
  assert.equal(isMeaningfulChange(base, { ...base, restSeconds: 120 }), true)
})

test('local timestamps always move forward', () => {
  assert.equal(nextLocalTimestamp(100, 200), 200)
  assert.equal(nextLocalTimestamp(200, 200), 201)
  assert.equal(nextLocalTimestamp(250, 200), 251)
})

test('Retry-After accepts seconds and HTTP dates and gives a busy server a safe default', () => {
  const now = Date.parse('2026-12-31T12:00:00Z')
  assert.equal(retryDelay('90', now), 90_000)
  assert.equal(retryDelay('Thu, 31 Dec 2026 12:05:00 GMT', now), 300_000)
  for (const header of [null, '', '0', '-5', '3.2', 'soon', 'Fri, 01 Jan 2021 00:00:00 GMT']) {
    assert.equal(retryDelay(header, now), 60_000)
  }
})

test('cooldown is shared by reads and writes but never interferes with signing out', async () => {
  const calls: string[] = []
  let now = 100
  const transport = createSyncTransport(async input => {
    calls.push(String(input))
    return new Response('{}', { status: 429, headers: { 'Retry-After': '65' } })
  }, () => now)
  const url = 'https://app.test/rest/v1/'
  await transport.fetch(url + 'app_state')
  assert.equal(transport.resumeAt(), 65_100)
  await transport.fetch(url + 'app_recovery_snapshots')
  await transport.fetch(url + 'rpc/remove', { method: 'POST' })
  assert.equal(calls.length, 1)
  await transport.fetch('https://app.test/auth/v1/logout', { method: 'POST' })
  assert.equal(calls.length, 2)
  now += 65_000
  assert.equal(transport.resumeAt(), 0)
  await transport.fetch(url + 'app_state')
  assert.equal(calls.length, 3)
})

test('transient errors allow one additional read and never repeat mutations', async () => {
  let sent = 0
  const transport = createSyncTransport(async () => {
    sent++
    return new Response('{}', { status: 503 })
  }, Date.now, async () => {})
  const url = 'https://app.test/rest/v1/app_state'
  await transport.fetch(url)
  assert.equal(sent, 2)
  for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) await transport.fetch(url, { method })
  assert.equal(sent, 6)
})
