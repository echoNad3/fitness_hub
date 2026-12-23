import assert from 'node:assert/strict'
import test from 'node:test'
import { getStored, removeStored, setStored } from '../src/storage.ts'
import { getWorkoutDataRaw, initializeWorkoutStorage, readWorkoutData, workoutTimestamp } from '../src/workoutStorage.ts'

test('legacy-only startup distinguishes a missing workout from damaged JSON null', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const values = new Map([['fitness-hub-v1-updated-at', '1700000000000']])
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => values.get(key) ?? null },
  })
  try {
    await initializeWorkoutStorage()
    assert.equal(readWorkoutData(), null)
    assert.equal(workoutTimestamp(), 0, 'a stale timestamp cannot make starter data win sync')

    values.set('fitness-hub-v1', 'null')
    await initializeWorkoutStorage()
    assert.throws(readWorkoutData)
    assert.equal(getWorkoutDataRaw(), 'null')

    values.set('fitness-hub-v1', '{"sessions":[]}')
    await initializeWorkoutStorage()
    assert.deepEqual(readWorkoutData(), { sessions: [] })
    assert.equal(workoutTimestamp(), 1700000000000)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

test('storage failures never throw and are reported to the caller', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    },
  })

  try {
    assert.equal(getStored('key'), null)
    assert.equal(setStored('key', 'value'), false)
    assert.equal(removeStored('key'), false)
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, 'localStorage', previous)
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  }
})

test('successful storage writes are confirmed', () => {
  const values = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  })

  try {
    assert.equal(setStored('key', 'value'), true)
    assert.equal(getStored('key'), 'value')
    assert.equal(removeStored('key'), true)
    assert.equal(getStored('key'), null)
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, 'localStorage', previous)
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  }
})
