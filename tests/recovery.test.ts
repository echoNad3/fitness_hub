import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { isValidBackup } from '../src/dataValidation.ts'
import {
  MAX_AUTOMATIC_RECOVERY_COPIES,
  MAX_ROLLING_RECOVERY_COPIES,
  MAX_ROLLING_RECOVERY_BYTES,
  RECOVERY_REASONS,
  addRecoverySnapshot,
  automaticRecoveryDue,
  createRecoverySnapshot,
  deleteRecoverySnapshot,
  emptyRecoveryStore,
  mergeRecoverySnapshots,
  normalizeRecoverySnapshots,
  parseRecoveryStore,
  isRecoverySnapshot,
  isProtectedRecoveryCopy,
  verifiedRecoverySnapshot,
  recoveryBackupData,
  recoveryUploadCopy,
} from '../src/recovery.ts'

const recoverySql = await readFile('supabase/recovery_snapshots.sql', 'utf8')

const validData = (value: unknown) =>
  Boolean(value) && typeof value === 'object' && Array.isArray((value as { sessions?: unknown }).sessions)

function copy(
  id: string,
  createdAt: number,
  sessions = createdAt,
  reason: Parameters<typeof createRecoverySnapshot>[1] = 'manual',
) {
  return createRecoverySnapshot(
    { sessions: [{ id: sessions }] },
    reason,
    { id, now: createdAt },
  )
}

test('manual copies stay until they are explicitly deleted', () => {
  let store = emptyRecoveryStore()
  for (let index = 1; index <= 4; index += 1) {
    store = addRecoverySnapshot(store, copy(`copy-${index}`, index)).store
  }

  assert.deepEqual(store.copies.map((entry) => entry.id), ['copy-4', 'copy-3', 'copy-2', 'copy-1'])
  assert.deepEqual(store.deletedIds, [])

  const duplicate = createRecoverySnapshot(store.copies[0].data, 'manual', { id: 'duplicate', now: 5 })
  const result = addRecoverySnapshot(store, duplicate)
  assert.equal(result.created, false)
  assert.equal(result.store, store)
})

test('only automatic copies rotate out after the newest three', () => {
  let store = emptyRecoveryStore()
  store = addRecoverySnapshot(store, copy('manual', 1)).store
  for (let index = 2; index <= 5; index += 1) {
    store = addRecoverySnapshot(store, copy(`auto-${index}`, index, index, 'automatic')).store
  }

  assert.equal(MAX_AUTOMATIC_RECOVERY_COPIES, 3)
  assert.deepEqual(store.copies.map((entry) => entry.id), [
    'auto-5',
    'auto-4',
    'auto-3',
    'manual',
  ])
  assert.deepEqual(store.deletedIds, ['auto-2'])
})

test('a manual copy upgrades an identical automatic copy to protected', () => {
  const automatic = copy('automatic', 1, 1, 'automatic')
  const manual = copy('manual', 2, 1, 'manual')
  const result = addRecoverySnapshot({ copies: [automatic], deletedIds: [] }, manual)

  assert.equal(result.created, true)
  assert.deepEqual(result.store.copies.map((entry) => entry.id), ['manual'])
  assert.deepEqual(result.store.deletedIds, ['automatic'])
})

test('offline deletions stay deleted when cloud copies merge later', () => {
  const first = copy('first', 1)
  const second = copy('second', 2)
  const deleted = deleteRecoverySnapshot({ copies: [second, first], deletedIds: [] }, 'second')
  const merged = mergeRecoverySnapshots(deleted.copies, [second], deleted.deletedIds)

  assert.deepEqual(merged.copies.map((entry) => entry.id), ['first'])
})

test('offline deletion records are never truncated', () => {
  let store = emptyRecoveryStore()
  for (let index = 1; index <= 50; index += 1) {
    store = deleteRecoverySnapshot(store, `deleted-${index}`)
  }

  assert.equal(store.deletedIds.length, 50)
  assert.equal(store.deletedIds[0], 'deleted-1')
  assert.equal(store.deletedIds.at(-1), 'deleted-50')
})

test('local and cloud copies merge while only old automatic copies are pruned', () => {
  const merged = mergeRecoverySnapshots(
    [copy('local-new', 4), copy('shared', 2)],
    [
      copy('cloud-new', 6, 6, 'automatic'),
      copy('cloud-auto', 5, 5, 'automatic'),
      copy('cloud-auto-2', 3, 3, 'automatic'),
      copy('shared', 2),
      copy('cloud-old', 1, 1, 'automatic'),
    ],
    [],
  )

  assert.deepEqual(merged.copies.map((entry) => entry.id), [
    'cloud-new',
    'cloud-auto',
    'local-new',
    'cloud-auto-2',
    'shared',
  ])
  assert.deepEqual(merged.prunedIds, ['cloud-old'])
})

test('invalid local or cloud recovery data is ignored', () => {
  const valid = copy('valid', 1)
  const invalid = { ...valid, data: { sessions: 'broken' } }
  const corrupted = { ...valid, hash: 'wrong' }
  assert.deepEqual(normalizeRecoverySnapshots([invalid, corrupted, valid], validData), [valid])
  assert.deepEqual(parseRecoveryStore('{bad json', validData), emptyRecoveryStore())
})

test('only one automatic copy is due each local day', () => {
  const morning = new Date(2026, 6, 13, 8).getTime()
  const evening = new Date(2026, 6, 13, 20).getTime()
  const tomorrow = new Date(2026, 6, 14, 8).getTime()
  const automatic = createRecoverySnapshot({ sessions: [] }, 'automatic', { id: 'daily', now: morning })

  assert.equal(automaticRecoveryDue([], morning), true)
  assert.equal(automaticRecoveryDue([automatic], evening), false)
  assert.equal(automaticRecoveryDue([automatic], tomorrow), true)
})

test('Supabase accepts every client recovery reason', () => {
  for (const reason of RECOVERY_REASONS) {
    assert.equal(recoverySql.includes(`'${reason}'`), true, `Missing SQL recovery reason: ${reason}`)
  }
  assert.equal(recoverySql.includes('offset 20'), false)
  assert.equal(recoverySql.includes('create trigger trim_app_recovery_deletions_after_write'), false)
})

test('years of routine copies stay bounded while manual and legacy protected copies survive', () => {
  const legacy = copy('legacy', 1, 1, 'before-cloud-replace')
  delete legacy.retention
  let store = addRecoverySnapshot(emptyRecoveryStore(), legacy).store
  store = addRecoverySnapshot(store, copy('manual', 2)).store
  for (let index = 3; index < 2003; index++) {
    store = addRecoverySnapshot(store, copy(`routine-${index}`, index, index, 'before-workout-edit')).store
  }
  assert.equal(store.copies.filter(entry => !isProtectedRecoveryCopy(entry)).length, MAX_ROLLING_RECOVERY_COPIES)
  assert.equal(store.copies.some(entry => entry.id === 'legacy'), true)
  assert.equal(store.copies.some(entry => entry.id === 'manual'), true)
  assert.equal(store.deletedIds.length, 2000 - MAX_ROLLING_RECOVERY_COPIES)
})

test('large routine copies obey the byte budget and preserve the newest state', () => {
  let store = emptyRecoveryStore()
  for (let index = 1; index <= 4; index++) {
    store = addRecoverySnapshot(store, createRecoverySnapshot(
      { sessions: [index], padding: 'x'.repeat(7 * 1024 * 1024) },
      'before-cloud-replace', { id: `large-${index}`, now: index },
    )).store
  }
  assert.equal(store.copies.length, 2)
  assert.equal(store.copies[0].id, 'large-4')
  assert.ok(store.copies.reduce((sum, entry) => sum + Buffer.byteLength(JSON.stringify(entry.data)), 0) <= MAX_ROLLING_RECOVERY_BYTES)
  assert.deepEqual(store.deletedIds, ['large-1', 'large-2'])
})

test('cloud JSON key reordering preserves validation and deduplication', () => {
  const original = createRecoverySnapshot({ sessions: [{ id: 1, weight: 5 }], rest: 90 }, 'before-cloud-replace', { id: 'original', now: 1 })
  const reordered = { ...original, data: { rest: 90, sessions: [{ weight: 5, id: 1 }] } }
  assert.equal(isRecoverySnapshot(reordered, validData), true)
  const second = copy('different-state', 2, 2, 'before-cloud-replace')
  const duplicate = createRecoverySnapshot(reordered.data, 'before-cloud-replace', { id: 'repeat', now: 3 })
  const result = addRecoverySnapshot({ copies: [second, original], deletedIds: [] }, duplicate)
  assert.equal(result.created, false)
})

// Generated by the pre-October 23 build (f51d9a5). The original key order is significant.
const session = {
  id: 's', workoutId: 'workout-a', createdAt: 100, finishedAt: 200,
  groupEntries: { g: { activeVariantId: 'v', entries: { v: { weight: 20, result: 'success' } } } },
}
const original = {
  id: 'old', createdAt: 1, reason: 'before-cloud-replace' as const, hash: '193-79bbd7a7',
  data: { restSeconds: 60, sessions: [session] },
}

test('a matching original verifies a reordered legacy row without changing its hash or workouts', () => {
  const remote = { ...original, data: { sessions: [{ ...session, groupEntries: {
    g: { activeVariantId: 'v', entries: { v: { result: 'success', weight: 20 } } },
  } }], restSeconds: 60 } }
  assert.equal(isRecoverySnapshot(original, isValidBackup), true)
  assert.equal(isRecoverySnapshot(remote, isValidBackup), false)
  const verified = verifiedRecoverySnapshot(remote, isValidBackup, original)
  assert.deepEqual(verified, original)
  assert.equal(isRecoverySnapshot(JSON.parse(JSON.stringify(verified)), isValidBackup), true)
  assert.equal(verifiedRecoverySnapshot(remote, isValidBackup), null)
  assert.equal(verifiedRecoverySnapshot(remote, isValidBackup, { ...original, id: 'other' }), null)
  assert.equal(verifiedRecoverySnapshot(remote, isValidBackup, { ...original, hash: 'bogus' }), null)
  assert.equal(verifiedRecoverySnapshot(remote, isValidBackup, remote), null)
  assert.equal(verifiedRecoverySnapshot({ ...remote, reason: 'bogus' }, isValidBackup, original), null)
  assert.equal(verifiedRecoverySnapshot({ ...remote, data: { ...remote.data, sessions: [] } }, isValidBackup, original), null)
  assert.equal(verifiedRecoverySnapshot({ ...remote, data: { ...remote.data, restSeconds: 61 } }, isValidBackup, original), null)
  assert.equal(verifiedRecoverySnapshot({ ...remote, owner: 'A' }, isValidBackup, { ...original, owner: 'B' }), null)
  const tampered = { ...original, hash: 'v2:193-79bbd7a7' }
  assert.equal(verifiedRecoverySnapshot(tampered, isValidBackup, tampered), null)
})

test('a queued legacy upload uses a portable hash without modifying the original', () => {
  const queued = { ...original, owner: 'A', untrustedField: true }
  const uploaded = recoveryUploadCopy(queued, isValidBackup)
  assert.equal(uploaded.owner, 'A')
  assert.equal(uploaded.id, original.id)
  assert.equal(uploaded.createdAt, original.createdAt)
  assert.equal(isProtectedRecoveryCopy(uploaded), true)
  assert.equal('untrustedField' in uploaded, false)
  assert.match(uploaded.hash, /^v2:/)
  assert.deepEqual(uploaded.data, original.data)
  assert.equal(isRecoverySnapshot({ ...uploaded, data: { sessions: [session], restSeconds: 60 } }, isValidBackup), true)
  assert.equal(queued.hash, '193-79bbd7a7')
  assert.throws(() => recoveryUploadCopy({ ...queued, hash: 'wrong' }, isValidBackup))
})

const templates = [{
  id: 'workout-a', name: 'Workout A', groups: [{
    id: 'g', activeVariantId: 'v', variants: [{
      id: 'v', name: 'Row', category: 'BACK', setup: '', sets: 3, reps: 10,
      weight: 20, perHand: false, lastResult: 'success',
    }],
  }],
}]

test('1.0 backups keep completed and unfinished A/B workouts while resuming only the newest open one', () => {
  const a = { ...session, finishedAt: undefined }
  const b = { ...a, id: 'later', workoutId: 'workout-b', createdAt: 300 }
  const both = { 'workout-a': a.id, 'workout-b': b.id }
  const cases = [
    { sessions: [session], pointers: { 'workout-a': session.id }, resume: {} },
    { sessions: [b, session], pointers: both, resume: { 'workout-b': b.id } },
    { sessions: [a, b], pointers: both, resume: { 'workout-b': b.id } },
  ]
  for (const { sessions, pointers, resume } of cases) {
    const data = { sessions, currentSessionByWorkout: pointers }
    const copy = createRecoverySnapshot(data, 'before-workout-edit', { id: 'old-ab', now: 500 })
    delete copy.retention
    copy.hash = copy.hash.slice(3)
    const raw = JSON.stringify(copy)
    assert.equal(isValidBackup(copy.data), false)
    assert.equal(isRecoverySnapshot(copy, isValidBackup), true)
    const expected = { ...JSON.parse(raw).data, currentSessionByWorkout: resume }
    assert.deepEqual(recoveryBackupData(copy), expected)
    assert.deepEqual(recoveryUploadCopy(copy, isValidBackup).data, expected)
    assert.equal(isValidBackup(expected), true)
    const remote = { ...copy, data: { sessions: expected.sessions, currentSessionByWorkout: pointers } }
    assert.deepEqual(verifiedRecoverySnapshot(remote, isValidBackup, copy), copy)
    assert.equal(verifiedRecoverySnapshot({ ...remote, data: expected }, isValidBackup, copy), null)
    assert.equal(JSON.stringify(copy), raw)
  }
})

test('obsolete resume pointers cannot excuse broken history, unknown IDs, modern records or mismatched checksums', () => {
  const data = { sessions: [session], currentSessionByWorkout: { 'workout-a': session.id } }
  for (const bad of [
    { ...data, sessions: [{ ...session, finishedAt: 1 }] },
    { ...data, sessions: [session, session] },
    { ...data, currentSessionByWorkout: { 'workout-b': session.id } },
    { ...data, currentSessionByWorkout: { 'workout-a': 'missing' } },
    { ...data, currentSessionByWorkout: { 'workout-a': 1 } },
    { ...data, templates, programs: [{ id: 'p', name: 'Plan', workoutIds: ['workout-a'], createdAt: 1 }], activeProgramId: 'p' },
    { ...data, sessions: [{ ...session, workoutSnapshot: templates[0] }] },
  ]) {
    const copy = createRecoverySnapshot(bad, 'manual', { id: 'bad', now: 500 })
    assert.equal(isRecoverySnapshot(copy, isValidBackup), false)
    assert.throws(() => recoveryUploadCopy(copy, isValidBackup))
  }
  const badHash = { ...createRecoverySnapshot(data, 'manual', { id: 'bad', now: 500 }), hash: '10-12345678' }
  assert.equal(isRecoverySnapshot(badHash, isValidBackup), false)
})

test('verified old copies with removed preferences keep the original snapshot and every session', () => {
  const data = { ...original.data, templates, variantPrefs: { g: 'v', removed: 'retired' } }
  const snapshot = createRecoverySnapshot(data, 'before-workout-edit', { id: 'archive', now: 1 })
  const raw = JSON.stringify({ copies: [snapshot] })
  assert.equal(isValidBackup(data), false)
  const store = parseRecoveryStore(raw, isValidBackup)
  assert.deepEqual(store.copies, [snapshot])
  const clean = { ...data, variantPrefs: { g: 'v' } }
  assert.deepEqual(recoveryBackupData(store.copies[0]), clean)
  const upload = recoveryUploadCopy(store.copies[0], isValidBackup)
  assert.deepEqual(upload.data, clean)
  assert.equal(isRecoverySnapshot(upload, isValidBackup), true)
  assert.equal(isValidBackup(upload.data), true)
  assert.deepEqual(store.copies[0], JSON.parse(raw).copies[0])
  assert.equal(isRecoverySnapshot({ ...snapshot, data: clean }, isValidBackup), false)
})

test('compatibility cannot discard invalid workouts or malformed preference data to pass validation', () => {
  const data = { ...original.data, templates, variantPrefs: { g: 'v', removed: 'retired' } }
  for (const bad of [
    { ...data, sessions: [{ ...session, finishedAt: 1 }] },
    { ...data, sessions: [session, session] },
    { ...data, sessions: [{ ...session, groupEntries: { g: {
      activeVariantId: 'unknown', entries: { unknown: { weight: 20, result: 'success' } },
    } } }] },
    { ...data, variantPrefs: { removed: 1 } },
    { ...data, variantPrefs: { removed: ' ' } },
    { ...data, variantPrefs: { removed: 'v' } },
    { ...data, templates: [{}] },
  ]) {
    const snapshot = createRecoverySnapshot(bad, 'before-workout-edit', { id: 'bad', now: 1 })
    assert.equal(isRecoverySnapshot(snapshot, isValidBackup), false)
    assert.throws(() => recoveryUploadCopy(snapshot, isValidBackup))
  }
})

test('startup rotation retains deletion records instead of allowing old copies to return', () => {
  const copies = Array.from({ length: 25 }, (_, index) => copy(`copy-${index}`, index + 1, index, 'before-cloud-replace'))
  const store = parseRecoveryStore(JSON.stringify({ copies, deletedIds: ['deleted-offline'] }), validData)
  assert.equal(store.copies.length, 20)
  assert.equal(store.deletedIds.length, 6)
  assert.equal(store.deletedIds.includes('copy-0'), true)
})

test('a backwards phone clock cannot rotate away the backup being created', () => {
  let store = emptyRecoveryStore()
  for (let index = 1; index <= 20; index++) store = addRecoverySnapshot(store, copy(`copy-${index}`, index + 100, index, 'before-cloud-replace')).store
  store = addRecoverySnapshot(store, copy('newest-with-old-clock', 1, 999, 'before-cloud-replace')).store
  assert.equal(store.copies[0].id, 'newest-with-old-clock')
  assert.equal(store.copies.length, 20)
  assert.equal(store.deletedIds.includes('copy-1'), true)
})

test('protection wins over a delayed rolling copy and never crosses owner boundaries', () => {
  const local = { ...createRecoverySnapshot({ sessions: [] }, 'automatic', { id: 'keep', now: 1 }), owner: 'A' }
  const pinned = { ...local, retention: 'protected' as const }
  for (const [first, second] of [[local, pinned], [pinned, local]]) {
    assert.equal(mergeRecoverySnapshots([first], [second], []).copies[0].retention, 'protected')
  }
  assert.equal(mergeRecoverySnapshots([local], [pinned], ['keep']).copies.length, 0)
  let store = emptyRecoveryStore()
  for (const owner of ['A', 'B', undefined]) {
    for (let n = 0; n < 4; n++) {
      const copy = createRecoverySnapshot({ sessions: [n] }, 'automatic', { id: String(owner) + n, now: n + 1 })
      store = addRecoverySnapshot(store, { ...copy, owner }).store
    }
    assert.equal(store.copies.filter(copy => copy.owner === owner).length, 3)
  }
  assert.equal(store.copies.length, 9)
  const deleted = deleteRecoverySnapshot(store, 'A3', 'A')
  assert.deepEqual(deleted.pendingDeletes, { A3: 'A' })
})
