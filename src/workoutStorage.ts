import { getStored, removeStored, setStored } from './storage.ts'

const LEGACY_KEY = 'fitness-hub-v1'
// localStorage has no transactions across keys. Keep provenance in the same
// atomic write and strip it before the app sees, exports or syncs a workout.
const LEGACY_OWNER = '_fitnessHubLocalOwner'
const TIMESTAMP_KEY = 'fitness-hub-v1-updated-at'
const DATABASE = 'fitness-hub-workouts'
type Data = Record<string, unknown> & { sessions: Array<{ id: string }> }
type Snapshot = { revision?: number; owner?: string | null; data: Omit<Data, 'sessions'>; sessionIds: string[]; updatedAt: number }
let database: IDBDatabase | null = null
let raw: string | null = null
let current: Data | null = null
let sessions = new Map<string, Data['sessions'][number]>()
let firstSave = true
let legacyOnly = false
let loadedSafely = true
let revision = 0
let timestamp = 0
let owner: string | null | undefined
let stale = false
let channel: BroadcastChannel | null = null

export function workoutTimestamp() { return timestamp }
export function workoutOwner() { return owner }
export function staleWorkoutTab() { return stale }
export function flagDamagedWorkout() { loadedSafely = false }
export function watchWorkoutStorage(onChange: () => void) {
  if (typeof BroadcastChannel === 'undefined') return
  const listener = new BroadcastChannel(DATABASE)
  channel = listener
  listener.onmessage = ({ data }) => {
    if (data > revision) { stale = true; onChange() }
  }
  return () => { listener.close(); if (channel === listener) channel = null }
}
let writeQueue: Promise<unknown> = Promise.resolve()

function complete(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      try { transaction.abort() } catch { /* already settled */ }
      reject(new Error('Workout storage timed out.'))
    }, 5_000)
    transaction.oncomplete = () => { clearTimeout(timeout); resolve() }
    transaction.onabort = () => { clearTimeout(timeout); reject(transaction.error ?? new Error('Workout save failed.')) }
  })
}

function loadLegacyWorkout() {
  raw = getStored(LEGACY_KEY)
  // An orphaned timestamp must never make a starter workout newer than a real account.
  timestamp = raw === null ? 0 : Math.max(0, Number(getStored(TIMESTAMP_KEY)) || 0)
}

export async function initializeWorkoutStorage() {
  legacyOnly = typeof indexedDB === 'undefined'
  if (legacyOnly) {
    loadLegacyWorkout()
    owner = raw === null ? null : undefined
    return
  }
  try {
    database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1)
      let expired = false
      const timer = setTimeout(() => { expired = true; reject(new Error('Workout storage timed out.')) }, 5_000)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('sessions', { keyPath: 'id' })
        request.result.createObjectStore('state')
      }
      request.onsuccess = () => { clearTimeout(timer); if (expired) request.result.close(); else resolve(request.result) }
      request.onerror = request.onblocked = () => { clearTimeout(timer); expired = true; reject(new Error('Workout storage is unavailable.')) }
    })
    database.onversionchange = () => { database?.close(); database = null }
    const transaction = database.transaction(['sessions', 'state'], 'readonly')
    const committed = complete(transaction)
    const saved = transaction.objectStore('state').get('snapshot')
    const legacy = transaction.objectStore('state').get('legacy')
    const legacyTimestamp = transaction.objectStore('state').get('legacyTimestamp')
    const savedSessions = transaction.objectStore('sessions').getAll()
    await committed
    const snapshot = saved.result as Snapshot | undefined
    revision = snapshot?.revision ?? 0
    owner = snapshot?.owner
    const oldRaw = typeof legacy.result === 'string' ? legacy.result : null
    const savedTimestamp = oldRaw !== null ? Number(legacyTimestamp.result) || 0 : snapshot?.updatedAt ?? 0
    // Another tab can still write the old format while IndexedDB opens. Read the
    // bytes and timestamp together only after the asynchronous database read.
    loadLegacyWorkout()
    const localRaw = raw
    const localTimestamp = timestamp
    timestamp = savedTimestamp
    sessions = new Map((savedSessions.result as Data['sessions']).map(session => [session.id, session]))
    if (localRaw !== null && localTimestamp >= savedTimestamp) {
      timestamp = localTimestamp
      owner = undefined
      // First checkpoint the original bytes. App then normalizes them into individual records.
      const migration = database.transaction('state', 'readwrite', { durability: 'strict' })
      const committed = complete(migration)
      const checkpoint = migration.objectStore('state')
      const observed = checkpoint.get('snapshot')
      observed.onsuccess = () => {
        if ((observed.result?.revision ?? 0) !== revision) { stale = true; migration.abort(); return }
        checkpoint.put(localRaw, 'legacy')
        checkpoint.put(localTimestamp, 'legacyTimestamp')
      }

      await committed
    } else if (oldRaw !== null) {
      raw = oldRaw
      setStored(TIMESTAMP_KEY, String(savedTimestamp))
    } else if (snapshot) {
      if (snapshot.sessionIds.some(id => !sessions.has(id))) loadedSafely = false
      current = { ...snapshot.data, sessions: snapshot.sessionIds.flatMap(id => sessions.has(id) ? [sessions.get(id)!] : []) }
      raw = null
      setStored(TIMESTAMP_KEY, String(savedTimestamp))
    } else {
      // A newly created/cleared database must pull the account even if old sync metadata remains.
      setStored(TIMESTAMP_KEY, '0')
    }
    // Drop an older legacy value as well. If it inherits the checkpoint's newer
    // timestamp, it can replace that checkpoint on the very next launch.
    if (localRaw !== null) {
      if (getStored(LEGACY_KEY) !== localRaw) { stale = true; return }
      removeStored(LEGACY_KEY)
    }
  } catch {
    database?.close()
    database = null
    loadLegacyWorkout()
    // No account upload may use an empty placeholder when existing device data was unreadable.
    loadedSafely = !stale && raw !== null && timestamp > 0
  }
}

export async function preserveDamagedAccount(id: string, record: { updatedAt: string; data: unknown }) {
  if (!database || stale || !loadedSafely) return false
  try {
    const tx = database.transaction('state', 'readwrite', { durability: 'strict' })
    const done = complete(tx)
    tx.objectStore('state').put(record, 'damaged-account-' + id + '-' + record.updatedAt)
    await done
    return true
  } catch { return false }
}

export function getWorkoutDataRaw() {
  return current ? JSON.stringify(current) : raw
}

// IndexedDB already gave us a structured clone. Treat it as immutable, just like
// the committed session objects used by the incremental writer.
export function readWorkoutData(): unknown {
  if (current || raw === null) return current
  const parsed: unknown = JSON.parse(raw)
  // null means no stored bytes to loadData(). A saved JSON null is damaged data.
  if (parsed === null) throw new Error('Stored workout data is invalid.')
  if (typeof parsed === 'object' && LEGACY_OWNER in parsed) {
    const savedOwner = parsed[LEGACY_OWNER]
    if (savedOwner !== null && (typeof savedOwner !== 'string' || !savedOwner)) {
      throw new Error('Stored workout owner is invalid.')
    }
    owner = savedOwner
    Reflect.deleteProperty(parsed, LEGACY_OWNER)
  }
  return parsed
}

export function workoutDataLoadedSafely() { return loadedSafely }
export function waitForWorkoutWrites() { return writeQueue }

export function persistWorkoutData(value: unknown, updatedAt: number, account = owner,
  canCommit: () => boolean = () => true, repair = false): Promise<boolean> {
  const operation = writeQueue.then(async () => {
    if (!value || typeof value !== 'object' || !Array.isArray((value as Data).sessions)) return false
    if (stale || !canCommit() || (!loadedSafely && !repair)) return false
    const data = value as Data
    if (firstSave) {
      firstSave = false
      if (current && !repair && updatedAt === timestamp && account === owner && JSON.stringify({ ...current, sessions: undefined }) === JSON.stringify({ ...data, sessions: undefined }) &&
          current.sessions.length === data.sessions.length &&
          current.sessions.every((session, index) => session === data.sessions[index] ||
            JSON.stringify(session) === JSON.stringify(data.sessions[index]))) {
        current = data
        sessions = new Map(data.sessions.map(session => [session.id, session]))
        return true
      }
    }
    try {
      if (!database) {
        if (!legacyOnly || !setStored(LEGACY_KEY, JSON.stringify({ ...data, [LEGACY_OWNER]: account }))) return false
      } else {
        const nextSessions = new Map(data.sessions.map(session => [session.id, session]))
        if (nextSessions.size !== data.sessions.length) return false
        const transaction = database.transaction(['sessions', 'state'], 'readwrite', { durability: 'strict' })
        const committed = complete(transaction)
        try {
          const state = transaction.objectStore('state')
          const saved = state.get('snapshot')
          saved.onsuccess = () => {
            if ((saved.result?.revision ?? 0) !== revision) stale = true
            if (stale || !canCommit()) { transaction.abort(); return }
            if (repair && !loadedSafely) {
              // Keep the original including invalid records. Never turn partial salvage into a reset.
              const key = 'damaged-' + revision
              if (saved.result) state.put(saved.result, key + '-metadata')
              state.put([...sessions.values()], key + '-sessions')
              if (raw !== null) state.put(raw, key + '-legacy')
            }
            const store = transaction.objectStore('sessions')
            for (const id of sessions.keys()) if (!nextSessions.has(id)) store.delete(id)
            for (const session of data.sessions) if (sessions.get(session.id) !== session) store.put(session)
            const { sessions: _sessions, ...metadata } = data
            state.put({ data: metadata, sessionIds: data.sessions.map(session => session.id), updatedAt,
              revision: revision + 1, owner: account } satisfies Snapshot, 'snapshot')
            state.delete('legacy')
            state.delete('legacyTimestamp')
          }
        } catch (error) {
          transaction.abort()
          await committed.catch(() => undefined)
          throw error
        }
        await committed
        sessions = nextSessions
      }
      revision++
      owner = account
      timestamp = updatedAt
      loadedSafely = true
      setStored(TIMESTAMP_KEY, String(timestamp))
      channel?.postMessage(revision)
      current = data
      raw = null
      return true
    } catch { return false }
  })
  writeQueue = operation.catch(() => undefined)
  return operation
}
