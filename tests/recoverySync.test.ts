import assert from 'node:assert/strict'
import test from 'node:test'
import { createRecoverySnapshot, isRecoverySnapshot } from '../src/recovery.ts'
import {
  checkRecoveryIndex, missingRecoveryIds, pendingRecoveryUploads, preserveBeforeCloudReplacement, removedCopyProof,
} from '../src/recoverySync.ts'
import { timedCloudFetch } from '../src/cloudRequests.ts'

const snapshot = createRecoverySnapshot({ sessions: [{ id: 'workout' }] }, 'before-cloud-replace', { id: 'backup', now: 1 })
const isValidSnapshot = (value: unknown) => isRecoverySnapshot(value, () => true)

test('a recovery payload must still match its index before an upload, pin or deletion', async () => {
  const updated = createRecoverySnapshot({ sessions: [] }, snapshot.reason, { id: snapshot.id, now: 1 })
  const inspect = (data: unknown[]) => checkRecoveryIndex({
    owner: 'A', archive: [], index: [snapshot], deleted: [], pending: [],
    read: async () => data, validate: () => true,
  })
  for (const payload of [[], [updated], [{ ...snapshot, createdAt: 2 }], [{ ...snapshot, reason: 'manual' }]]) {
    const result = await inspect(payload)
    assert.equal(result.issues.length, 1)
    assert.equal(result.confirmed.size, 0)
    assert.equal(result.remote.length, 0)
  }
  const ok = await inspect([snapshot])
  assert.equal(ok.remote[0].owner, 'A')
  assert.equal(ok.issues.length, 0)
})

test('matching device copies stay private and foreign account copies cannot verify a remote ID', async () => {
  const check = (owner?: string) => checkRecoveryIndex({
    owner: 'A', archive: [{ ...snapshot, owner }], index: [snapshot], deleted: [], pending: [],
    read: async ids => ids.length ? [snapshot] : [], validate: () => true,
  })
  const match = await check()
  assert.equal(match.remote.length, 0)
  assert.equal(match.confirmed.get(snapshot.id), snapshot.hash)
  assert.equal(match.issues.length, 0)
  const mismatch = await check('B')
  assert.equal(mismatch.remote.length, 0)
  assert.equal(mismatch.confirmed.size, 0)
  assert.equal(mismatch.issues.length, 1)
})

test('verification after local removal is limited to the exact original account and contents', async () => {
  const original = { ...snapshot, hash: snapshot.hash.slice(3) }
  const removedProofs = { [original.id]: await removedCopyProof('A', original, original.data) }
  const read = (owner: string, data: unknown) => checkRecoveryIndex({
    owner, index: [original], archive: [], pending: [], deleted: [], removedProofs,
    validate: () => true, read: async () => [{ ...original, data }],
  })
  const same = await read('A', original.data)
  assert.equal(same.remote.length, 0)
  assert.equal(same.issues.length, 0)
  assert.equal((await read('A', { sessions: [] })).issues.length, 1)
  const other = await read('B', original.data)
  assert.equal(other.remote.length, 1)
  assert.equal(other.remote[0].owner, 'B')
  removedProofs[original.id] = await removedCopyProof('A', original, original.data, true)
  assert.deepEqual((await read('A', original.data)).issues, [])
  assert.equal((await read('A', { sessions: [] })).issues.length, 1)
})

test('a pending deletion cannot remove a new payload under the same ID or someone else’s copy', async () => {
  const removedProofs = { [snapshot.id]: await removedCopyProof('A', snapshot, snapshot.data) }
  const check = (payload: typeof snapshot, meta = snapshot) => checkRecoveryIndex({
    owner: 'A', archive: [], index: [meta], deleted: [], pending: [snapshot.id], removedProofs,
    validate: () => true, read: async () => [payload],
  })
  const replacement = createRecoverySnapshot({ sessions: [] }, snapshot.reason, { id: snapshot.id, now: 1 })
  assert.equal((await check(replacement, replacement)).issues.length, 1)
  assert.equal((await check({ ...snapshot, owner: 'B' })).issues.length, 1)
  assert.equal((await check({ ...snapshot, retention: 'protected' })).issues.length, 1)
  const pinned = { ...snapshot, retention: 'protected' as const }
  assert.equal((await check(pinned, pinned)).issues.length, 1)
  const eligible = await check(snapshot)
  assert.equal(eligible.issues.length, 0)
  assert.deepEqual(eligible.deletions, [{ id: snapshot.id, expected: snapshot }])
})

test('a missing copy requires a still-absent check unless its deletion was already recorded', async () => {
  const check = (deleted: string[]) => checkRecoveryIndex({
    owner: 'A', archive: [], index: [], pending: [snapshot.id], deleted,
    validate: () => true, read: async () => [],
  })
  assert.deepEqual((await check([])).deletions, [{ id: snapshot.id, expected: null }])
  assert.deepEqual((await check([snapshot.id])).deletions, [])
})

test('a completed portable upload followed by an interrupted local save reconciles without reupload', async () => {
  const original = { ...snapshot, owner: 'A', hash: snapshot.hash.slice(3) }
  const result = await checkRecoveryIndex({
    owner: 'A', index: [snapshot], archive: [original], pending: [], deleted: [],
    validate: () => true, read: async () => [snapshot],
  })
  assert.deepEqual(result.issues, [])
  assert.equal(result.remote[0].hash, snapshot.hash)
  assert.deepEqual(pendingRecoveryUploads(result.remote, [snapshot]), [])
})

test('a pending ID without a matching removal proof cannot authorize deletion of a valid account row', async () => {
  const result = await checkRecoveryIndex({
    owner: 'A', archive: [], index: [snapshot], pending: [snapshot.id], deleted: [],
    validate: () => true, read: async () => [snapshot],
  })
  assert.deepEqual(result.issues, [{ copy: snapshot, problem: 'unverified' }])
})

test('unchanged backup payloads do not download or upload again; pins still propagate', () => {
  assert.deepEqual(missingRecoveryIds([snapshot], [snapshot], []), [])
  assert.deepEqual(pendingRecoveryUploads([snapshot], [snapshot]), [])
  assert.deepEqual(missingRecoveryIds([], [snapshot], []), ['backup'])
  assert.deepEqual(missingRecoveryIds([], [snapshot], ['backup']), [])
  assert.equal(pendingRecoveryUploads([{ ...snapshot, retention: 'protected' }], [snapshot]).length, 1)
})

test('a committed device backup does not need a cloud fallback', async () => {
  await preserveBeforeCloudReplacement({ data: snapshot.data, saveLocal: async () => true,
    saveCloud: async () => { throw new Error('unexpected cloud write') }, readCloud: async () => [], isValidSnapshot })
})

test('full device storage can use a verified cloud backup', async () => {
  let uploaded = false
  await preserveBeforeCloudReplacement({ data: snapshot.data, saveLocal: async () => false,
    saveCloud: async () => { uploaded = true; return snapshot },
    readCloud: async id => { assert.equal(uploaded, true); assert.equal(id, snapshot.id); return [snapshot] }, isValidSnapshot })
})

test('failed, missing, or corrupted cloud backups block replacement', async () => {
  for (const values of [[], [{ ...snapshot, data: { sessions: ['corrupted'] } }], [{ ...snapshot, id: 'wrong-id' }]]) {
    await assert.rejects(preserveBeforeCloudReplacement({ data: snapshot.data, saveLocal: async () => false,
      saveCloud: async () => snapshot, readCloud: async () => values, isValidSnapshot }), /could not be verified/)
  }
  await assert.rejects(preserveBeforeCloudReplacement({ data: snapshot.data, saveLocal: async () => false,
    saveCloud: async () => { throw new Error('Cloud full') }, readCloud: async () => [], isValidSnapshot }), /Cloud full/)
})

test('the cloud deadline covers stalled response bodies as well as headers', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_input, init) => new Response(new ReadableStream({
    start(controller) { init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError'))) },
  }))
  try {
    await assert.rejects(timedCloudFetch('https://example.test', undefined, 10), /timed out/)
  } finally { globalThis.fetch = originalFetch }
})
