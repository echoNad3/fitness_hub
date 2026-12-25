import { getStored, removeStored, setStored } from './storage.ts'
import type { RecoverySnapshot, RecoveryStore } from './recovery.ts'

export const RECOVERY_DATABASE = 'fitness-hub-recovery'
export const LEGACY_RECOVERY_KEY = 'fitness-hub-recovery-v1'
const LEGACY_STORE = 'recovery'
const COPIES = 'copies'
const META = 'metadata'
const STORAGE_TIMEOUT_MS = 5_000

type StoredCopy = { id: string; encoding: 'gzip' | 'json'; payload: Blob; signature: string }
let database: IDBDatabase | null = null
let initialRaw: string | null = null
let currentStore: RecoveryStore | null = null
let legacyOnly = false
let records = new Map<string, StoredCopy>()
let lastDeletedIds = ''
let storeRevision = 0
let damaged = 0
const unreadable = new Set<string>()
let loading: Promise<void> = Promise.resolve()
export function recoveryReady() { return loading }
export function getInitializedRecoveryStore() { return currentStore }
// An intact server copy can repair an unreadable local payload only when the separately
// stored metadata identifies that same account and snapshot. Never infer ownership.
export function canRepairRecoveryRecord(copy: RecoverySnapshot) {
  if (!unreadable.has(copy.id)) return true
  try {
    const original = JSON.parse(records.get(copy.id)!.signature)
    return Boolean(copy.owner) && Array.isArray(original) && original[0] === copy.id &&
      original[1] === copy.createdAt && original[2] === copy.reason && original[3] === copy.hash &&
      original[5] === copy.owner && (original[4] !== 'protected' || copy.retention === 'protected')
  } catch { return false }
}
let issue: 'full' | 'unavailable' | null = null

function recordIssue(error: unknown) {
  issue = error instanceof DOMException && error.name === 'QuotaExceededError' ? 'full' : 'unavailable'
}

function signature(copy: RecoverySnapshot) {
  return JSON.stringify([copy.id, copy.createdAt, copy.reason, copy.hash, copy.retention, copy.owner])
}

async function encode(copy: RecoverySnapshot): Promise<StoredCopy> {
  const raw = new Blob([JSON.stringify(copy)], { type: 'application/json' })
  if (typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined') {
    const compressed = await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob()
    if (compressed.size < raw.size) return { id: copy.id, signature: signature(copy), encoding: 'gzip', payload: compressed }
  }
  return { id: copy.id, signature: signature(copy), encoding: 'json', payload: raw }
}

async function decode(record: StoredCopy): Promise<RecoverySnapshot> {
  const raw = record.encoding === 'gzip'
    ? await new Response(record.payload.stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : await record.payload.text()
  return JSON.parse(raw) as RecoverySnapshot
}

function commit(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { transaction.abort() } catch { /* already settled */ }
      reject(new Error('Recovery storage timed out.'))
    }, STORAGE_TIMEOUT_MS)
    transaction.oncomplete = () => { clearTimeout(timer); resolve() }
    transaction.onabort = () => { clearTimeout(timer); reject(transaction.error ?? new Error('Recovery save failed.')) }
  })
}

async function writeStore(store: RecoveryStore, clearLegacy = false) {
  const nextRecords = new Map<string, StoredCopy>()
  const changed: StoredCopy[] = []
  const repairing: StoredCopy[] = []
  for (const id of unreadable) {
    const original = records.get(id)
    if (original) nextRecords.set(id, original)
  }
  // Compress before opening the transaction: awaiting inside it can close it.
  for (const copy of store.copies) {
    if (!canRepairRecoveryRecord(copy)) throw new Error('A damaged copy must be recovered first.')
    const existing = records.get(copy.id)
    const damagedRecord = unreadable.has(copy.id)
    if (damagedRecord && existing) repairing.push(existing)
    const record = !damagedRecord && existing && existing.signature === signature(copy) ? existing : await encode(copy)
    nextRecords.set(copy.id, record)
    if (record !== existing) changed.push(record)
  }
  const deleted = [...records.keys()].filter(id => !nextRecords.has(id) && !unreadable.has(id))
  const deletedIds = JSON.stringify([store.deletedIds, store.pendingDeletes ?? {}, store.removedProofs ?? {}])
  if (!clearLegacy && !changed.length && !deleted.length && deletedIds === lastDeletedIds) return
  const transaction = database!.transaction(clearLegacy ? [COPIES, META, LEGACY_STORE] : [COPIES, META], 'readwrite', { durability: 'strict' })
  const completed = commit(transaction)
  try {
    const meta = transaction.objectStore(META)
    const previous = meta.get('revision')
    previous.onsuccess = () => {
      if ((previous.result ?? 0) !== storeRevision) { transaction.abort(); return }
      const copies = transaction.objectStore(COPIES)
      // Preserve the original bytes in the very same transaction as the replacement.
      for (const original of repairing) meta.add(original, ['unreadable', original.id, storeRevision])
      for (const id of deleted) copies.delete(id)
      for (const record of changed) copies.put(record)
      meta.put(store.deletedIds, 'deletedIds')
      meta.put(store.pendingDeletes ?? {}, 'pendingDeletes')
      meta.put(store.removedProofs ?? {}, 'removedProofs')
      meta.put(storeRevision + 1, 'revision')
      if (clearLegacy) transaction.objectStore(LEGACY_STORE).delete('store')
    }
  } catch (error) {
    transaction.abort()
    await completed.catch(() => undefined)
    throw error
  }
  await completed
  for (const original of repairing) {
    unreadable.delete(original.id)
    damaged--
  }
  storeRevision++
  records = nextRecords
  lastDeletedIds = deletedIds
}

// Read/migrate before App or auth starts. Old copies survive until the replacement commits.
export async function initializeRecoveryStorage(
  valid: (copy: unknown) => copy is RecoverySnapshot,
  merge: (copies: RecoverySnapshot[], deleted: string[]) => RecoveryStore,
) {
  initialRaw = getStored(LEGACY_RECOVERY_KEY)
  legacyOnly = typeof indexedDB === 'undefined'
  if (legacyOnly) return
  try {
    database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(RECOVERY_DATABASE, 2)
      let settled = false
      const timer = setTimeout(() => {
        settled = true
        reject(new Error('Recovery storage timed out.'))
      }, STORAGE_TIMEOUT_MS)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(LEGACY_STORE)) request.result.createObjectStore(LEGACY_STORE)
        if (!request.result.objectStoreNames.contains(COPIES)) request.result.createObjectStore(COPIES, { keyPath: 'id' })
        if (!request.result.objectStoreNames.contains(META)) request.result.createObjectStore(META)
      }
      request.onsuccess = () => {
        clearTimeout(timer)
        if (settled) request.result.close()
        else resolve(request.result)
      }
      request.onerror = request.onblocked = () => {
        clearTimeout(timer)
        settled = true
        reject(request.error ?? new Error('Recovery storage is busy. Close other app tabs and retry.'))
      }
    })
    database.onversionchange = () => { database?.close(); database = null }
    const transaction = database.transaction([COPIES, META, LEGACY_STORE], 'readonly')
    const completed = commit(transaction)
    const copiesRequest = transaction.objectStore(COPIES).getAll()
    const deletedRequest = transaction.objectStore(META).get('deletedIds')
    const pending = transaction.objectStore(META).get('pendingDeletes')
    const proofs = transaction.objectStore(META).get('removedProofs')
    const revision = transaction.objectStore(META).get('revision')
    const legacyRequest = transaction.objectStore(LEGACY_STORE).get('store')
    await completed
    records = new Map((copiesRequest.result as StoredCopy[]).map(record => [record.id, record]))
    storeRevision = revision.result ?? 0
    const load = async () => {
      const copies: RecoverySnapshot[] = []
      const deletedIds = Array.isArray(deletedRequest.result) ? deletedRequest.result as string[] : []
      lastDeletedIds = JSON.stringify([deletedIds, pending.result ?? {}, proofs.result ?? {}])
      // A broken payload must never prevent access to the other copies. Leave its bytes in place.
      const values = [...records.values()]
      for (let i = 0; i < values.length; i += 4) {
        const batch = await Promise.all(values.slice(i, i + 4).map(async record => {
          try {
            const copy = await decode(record)
            if (copy.id === record.id && valid(copy)) return copy
          } catch { /* kept in IndexedDB for repair */ }
          unreadable.add(record.id)
          damaged++
        }))
        for (const copy of batch) if (copy) copies.push(copy)
        if (i + 4 < values.length) await new Promise(resolve => setTimeout(resolve, 0))
      }
      const original = initialRaw
      const addLegacy = (source: unknown) => {
        if (source == null) return true
        const before = damaged
        try {
          const parsed = JSON.parse(String(source))
          if (!Array.isArray(parsed.copies) || (parsed.deletedIds !== undefined && !Array.isArray(parsed.deletedIds))) throw Error()
          for (const copy of parsed.copies) {
            if (valid(copy)) copies.push({ ...copy, owner: undefined })
            else damaged++
          }
          for (const id of parsed.deletedIds ?? []) {
            if (typeof id === 'string') deletedIds.push(id)
            else damaged++
          }
        } catch { damaged++ }
        return damaged === before
      }
      const clearOld = addLegacy(legacyRequest.result)
      const clearLocal = addLegacy(original)
      currentStore = { ...merge(copies, deletedIds), pendingDeletes: pending.result ?? {}, removedProofs: proofs.result ?? {} }
      await writeStore(currentStore, clearOld && legacyRequest.result != null)
      if (clearLocal && original !== null && getStored(LEGACY_RECOVERY_KEY) === original) removeStored(LEGACY_RECOVERY_KEY)
      initialRaw = null
    }
    // Existing archives can inflate after the main screen paints. Legacy migration must free
    // localStorage before the auth client tries to save anything.
    if (initialRaw === null && legacyRequest.result == null && records.size > 8) {
      loading = new Promise<void>(resolve => setTimeout(resolve, 0)).then(load).catch(error => {
        recordIssue(error)
        database?.close()
        database = null
      })
    } else await load()
  } catch (error) {
    recordIssue(error)
    database?.close()
    database = null
    // Never overwrite an unreadable archive with an empty store.
  }
}

export function getRecoveryStoreRaw() {
  return currentStore ? JSON.stringify(currentStore) : initialRaw ?? getStored(LEGACY_RECOVERY_KEY)
}

export async function persistRecoveryStoreValue(store: RecoveryStore) {
  try {
    if (database) await writeStore(store)
    else if (!legacyOnly || !setStored(LEGACY_RECOVERY_KEY, JSON.stringify(store))) return false
    issue = null
    currentStore = store
    return true
  } catch (error) {
    recordIssue(error)
    return false
  }
}

export function recoveryStorageUsage() {
  return {
    damaged,
    available: database !== null || legacyOnly,
    issue,
    bytes: [...records.values()].reduce((total, record) => total + (record.payload instanceof Blob ? record.payload.size : 0), 0),
  }
}
