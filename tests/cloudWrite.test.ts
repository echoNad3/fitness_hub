import assert from 'node:assert/strict'
import test from 'node:test'
import { CloudWriteConflictError, saveObservedCloudState } from '../src/cloudWrite.ts'

const version = '2026-09-11T01:02:03.123456+00:00'
for (const observed of [version, null]) {
  for (const success of [true, false]) {
    const operation = observed ? 'update' : 'insert'
    test(`cloud ${operation} ${success ? 'commits once' : 'races require a fresh read before another write'}`, async () => {
      const calls: string[] = []
      const write = saveObservedCloudState({
        update: async expected => { calls.push('update'); assert.equal(expected, version); return success },
        insert: async () => { calls.push('insert'); return success },
      }, observed)
      if (success) await write
      else await assert.rejects(write, CloudWriteConflictError)
      assert.deepEqual(calls, [operation])
    })
  }
}
