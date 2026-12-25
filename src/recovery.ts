import { isRecord, isValidSessions, isValidTemplates } from './dataValidation.ts'
import { getInitializedRecoveryStore, getRecoveryStoreRaw, initializeRecoveryStorage, persistRecoveryStoreValue } from './recoveryStorage.ts'

export const RECOVERY_STORAGE_KEY = 'fitness-hub-recovery-v1'
export const MAX_AUTOMATIC_RECOVERY_COPIES = 3
export const MAX_RECOVERY_COPY_BYTES = 10 * 1024 * 1024
export const MAX_ROLLING_RECOVERY_COPIES = 20
export const MAX_ROLLING_RECOVERY_BYTES = 20 * 1024 * 1024

export const RECOVERY_REASONS = [
  'automatic',
  'manual',
  'before-workout-edit',
  'before-workout-delete',
  'before-program-change',
  'before-import',
  'before-reset',
  'before-restore',
  'before-cloud-replace',
] as const

export type RecoveryReason = (typeof RECOVERY_REASONS)[number]

export type RecoverySnapshot = {
  id: string
  createdAt: number
  reason: RecoveryReason
  // Local routing only. An absent owner means this copy stays on this device.
  owner?: string
  hash: string
  data: unknown
  // Missing on older copies, which keep their original protected-until-deleted promise.
  retention?: 'rolling' | 'protected'
}

export type RecoveryStore = {
  copies: RecoverySnapshot[]
  deletedIds: string[]
  pendingDeletes?: Record<string, string>
  removedProofs?: Record<string, string>
}

const RECOVERY_REASON_SET = new Set<RecoveryReason>(RECOVERY_REASONS)
const copyInfo = new WeakMap<RecoverySnapshot, { hash: string; serialized: string; bytes: number; rollingBytes: number }>()

export const emptyRecoveryStore = (): RecoveryStore => ({ copies: [], deletedIds: [] })

export function recoveryReasonLabel(reason: RecoveryReason) {
  const labels: Record<RecoveryReason, string> = {
    automatic: 'Automatic copy',
    manual: 'Manual copy',
    'before-workout-edit': 'Before workout edit',
    'before-workout-delete': 'Before workout deletion',
    'before-program-change': 'Before program change',
    'before-import': 'Before backup import',
    'before-reset': 'Before data reset',
    'before-restore': 'Before recovery restore',
    'before-cloud-replace': 'Before cloud replacement',
  }
  return labels[reason]
}

export function isProtectedRecoveryReason(reason: RecoveryReason) {
  return reason !== 'automatic'
}

export function isProtectedRecoveryCopy(copy: Pick<RecoverySnapshot, 'reason' | 'retention'>) {
  return copy.reason === 'manual' || (copy.retention ?? (copy.reason === 'automatic' ? 'rolling' : 'protected')) === 'protected'
}

export function canonicalRecoveryJson(value: unknown): string {
  const serialized = JSON.stringify(value, (_key, entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
  if (serialized === undefined) throw new Error('Workout data could not be copied.')
  return serialized
}

function serializedByteLength(value: string) {
  return new TextEncoder().encode(value).byteLength
}

// jsonb::text separates keys and elements with one space. Count those separators without
// touching commas, quotes or colons in user text. The individual export limit stays compact.
export function recoveryRollingBytes(serialized: string, compact = serializedByteLength(serialized)) {
  let quoted = false
  let bytes = compact
  for (let i = 0; i < serialized.length; i++) {
    const char = serialized[i]
    if (quoted && char === '\\') i++
    else if (char === '"') quoted = !quoted
    else if (!quoted && (char === ',' || char === ':')) bytes++
  }
  return bytes
}

function fingerprint(value: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${value.length}-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export function recoveryDataHash(data: unknown) {
  const serialized = canonicalRecoveryJson(data)
  const bytes = serializedByteLength(serialized)
  if (bytes > MAX_RECOVERY_COPY_BYTES) {
    throw new Error('Workout data is too large for a recovery copy.')
  }
  return { hash: `v2:${fingerprint(serialized)}`, serialized, bytes, rollingBytes: recoveryRollingBytes(serialized, bytes) }
}

function info(copy: RecoverySnapshot) {
  let value = copyInfo.get(copy)
  if (!value) { value = recoveryDataHash(copy.data); copyInfo.set(copy, value) }
  return value
}

function sameData(first: RecoverySnapshot, second: RecoverySnapshot) {
  if (first.owner !== second.owner) return false
  const a = info(first)
  const b = info(second)
  return a.hash === b.hash && a.serialized === b.serialized
}

export function createRecoverySnapshot(
  data: unknown,
  reason: RecoveryReason,
  options: { id: string; now: number; retention?: 'rolling' | 'protected' },
): RecoverySnapshot {
  const details = recoveryDataHash(data)
  const { hash, serialized } = details

  const snapshot: RecoverySnapshot = {
    id: options.id,
    createdAt: options.now,
    reason,
    hash,
    data: JSON.parse(serialized) as unknown,
    retention: reason === 'manual' ? 'protected' : options.retention ??
      (['before-import', 'before-reset', 'before-restore'].includes(reason) ? 'protected' : 'rolling'),
  }
  copyInfo.set(snapshot, details)
  return snapshot
}

function uniqueIds(ids: string[]) {
  // A deletion record must outlive every offline device that could still hold the old copy.
  // Truncating this list can resurrect an older cloud copy, so tombstones are intentionally kept.
  return [...new Set(ids.filter((id) => id.trim().length > 0))]
}

function compareId(a: RecoverySnapshot, b: RecoverySnapshot) {
  return b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function keepNewest(copies: RecoverySnapshot[]) {
  // Rolling and automatic limits are independent for each account and the device-only archive.
  const buckets = new Map<string, RecoverySnapshot[]>()
  for (const copy of copies) {
    const key = copy.owner ?? ''
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key)!.push(copy)
  }
  const retained = [...buckets.values()].map(keepForOwner)
  return { copies: retained.flatMap(r => r.copies).sort(compareId), prunedIds: retained.flatMap(r => r.prunedIds) }
}

function keepForOwner(copies: RecoverySnapshot[]) {
  const byId = new Map<string, RecoverySnapshot>()
  for (const copy of copies) {
    const current = byId.get(copy.id)
    if (current && current.hash === copy.hash && (isProtectedRecoveryCopy(current) || isProtectedRecoveryCopy(copy))) {
      const newer = copy.createdAt > current.createdAt ? copy : current
      byId.set(copy.id, isProtectedRecoveryCopy(newer) ? newer : { ...newer, retention: 'protected' })
    } else if (!current || copy.createdAt > current.createdAt) byId.set(copy.id, copy)
  }
  const sorted = [...byId.values()].sort(compareId)
  const automaticIds = new Set(
    sorted
      .filter((copy) => copy.reason === 'automatic' && !isProtectedRecoveryCopy(copy))
      .slice(0, MAX_AUTOMATIC_RECOVERY_COPIES)
      .map((copy) => copy.id),
  )
  let rollingCount = 0
  let rollingBytes = 0
  const kept = sorted.filter((copy) => {
    if (isProtectedRecoveryCopy(copy)) return true
    if (copy.reason === 'automatic' && !automaticIds.has(copy.id)) return false
    const bytes = info(copy).rollingBytes
    rollingCount += 1
    rollingBytes += bytes
    return rollingCount <= MAX_ROLLING_RECOVERY_COPIES && rollingBytes <= MAX_ROLLING_RECOVERY_BYTES
  })
  const keptIds = new Set(kept.map((copy) => copy.id))
  return {
    copies: kept,
    prunedIds: sorted.filter((copy) => !keptIds.has(copy.id)).map((copy) => copy.id),
  }
}

export function addRecoverySnapshot(store: RecoveryStore, snapshot: RecoverySnapshot) {
  const latest = store.copies[0]
  // Retention must preserve the backup being created even if the phone clock moved backwards.
  if (latest && snapshot.createdAt <= latest.createdAt) {
    const details = info(snapshot)
    snapshot = { ...snapshot, createdAt: latest.createdAt + 1 }
    copyInfo.set(snapshot, details)
  }
  if (latest && sameData(latest, snapshot)) {
    if (isProtectedRecoveryCopy(snapshot) && !isProtectedRecoveryCopy(latest)) {
      const kept = keepNewest([snapshot, ...store.copies.slice(1)])
      return {
        created: true,
        store: {
          ...store,
          copies: kept.copies,
          deletedIds: uniqueIds([...store.deletedIds, latest.id, ...kept.prunedIds]),
        },
      }
    }
    return { store, created: false }
  }

  // Rechecking an older account state should reuse its durable copy, not create another full backup.
  if (store.copies.some((copy) =>
    (!isProtectedRecoveryCopy(snapshot) || isProtectedRecoveryCopy(copy)) &&
    sameData(copy, snapshot),
  )) return { store, created: false }

  const kept = keepNewest([snapshot, ...store.copies])
  return {
    created: true,
    store: {
      ...store,
      copies: kept.copies,
      deletedIds: uniqueIds([...store.deletedIds, ...kept.prunedIds]),
    },
  }
}

export function deleteRecoverySnapshot(store: RecoveryStore, id: string, owner?: string): RecoveryStore {
  return {
    ...store,
    ...(owner ? { pendingDeletes: { ...store.pendingDeletes, [id]: owner } } : {}),
    copies: store.copies.filter((copy) => copy.id !== id),
    deletedIds: uniqueIds([...store.deletedIds, id]),
  }
}

export function mergeRecoverySnapshots(
  localCopies: RecoverySnapshot[],
  remoteCopies: RecoverySnapshot[],
  deletedIds: string[],
) {
  const deleted = new Set(deletedIds)
  const kept = keepNewest([...remoteCopies, ...localCopies].filter((copy) => !deleted.has(copy.id)))
  return {
    copies: kept.copies,
    prunedIds: kept.prunedIds,
  }
}

// In 1.0, viewing History marked even a finished session as current. Starting
// B also left A marked current. Only adapt that old navigation map, after
// checking the original checksum. Every pointer must resolve to its own workout.
function legacyResumeState(data: unknown): unknown {
  if (!isRecord(data) || data.programs !== undefined || data.activeProgramId !== undefined ||
      !isRecord(data.currentSessionByWorkout)) return data
  const pointers = Object.entries(data.currentSessionByWorkout)
  if (!pointers.length || pointers.length > 2 || !isValidSessions(data.sessions)) return data
  const sessions = data.sessions as Array<{
    id: string; workoutId: string; createdAt: number; finishedAt?: number; programId?: string; workoutSnapshot?: unknown
  }>
  if (sessions.some(s => s.programId !== undefined || s.workoutSnapshot !== undefined ||
      (s.workoutId !== 'workout-a' && s.workoutId !== 'workout-b'))) return data
  let latest: typeof sessions[number] | undefined
  for (const [workoutId, id] of pointers) {
    const session = sessions.find(s => s.id === id && s.workoutId === workoutId)
    if (!session) return data
    if (session.finishedAt === undefined && (!latest || session.createdAt > latest.createdAt)) latest = session
  }
  if (latest && pointers.length === 1) return data
  return { ...data, currentSessionByWorkout: latest ? { [latest.workoutId]: latest.id } : {} }
}

// Keep the archived payload and its hash intact. The compatibility view is
// also subject to full backup validation, including all sessions and results.
export function recoveryBackupData(copy: RecoverySnapshot): unknown {
  const data = legacyResumeState(copy.data)
  if (!isRecord(data) || !isRecord(data.variantPrefs) || !isValidTemplates(data.templates)) return data
  type Template = { groups: Array<{ id: string; variants: Array<{ id: string }> }> }
  const groupByVariant = new Map((data.templates as Template[]).flatMap(t =>
    t.groups.flatMap(g => g.variants.map(v => [v.id, g.id] as const))))
  const prefs = Object.entries(data.variantPrefs)
  const active: Array<[string, string]> = []
  for (const [group, id] of prefs) {
    // Leave malformed and cross-group selections for strict validation to reject.
    if (!group.trim() || typeof id !== 'string' || !id.trim()) return data
    const currentGroup = groupByVariant.get(id)
    if (currentGroup === undefined) continue
    if (currentGroup !== group) return data
    active.push([group, id])
  }
  return active.length === prefs.length ? data : { ...data, variantPrefs: Object.fromEntries(active) }
}

export function verifiedRecoverySnapshot(
  value: unknown,
  isValidData: (data: unknown) => boolean,
  witness?: RecoverySnapshot,
): RecoverySnapshot | null {
  if (!isRecord(value)) return null
  const { id, createdAt, owner, reason, hash, retention, data } = value
  if (typeof id !== 'string' || !id.trim() ||
    typeof createdAt !== 'number' || createdAt <= 0 || !Number.isFinite(new Date(createdAt).getTime()) ||
    (owner !== undefined && (typeof owner !== 'string' || !owner.trim())) ||
    typeof reason !== 'string' || !RECOVERY_REASON_SET.has(reason as RecoveryReason) ||
    typeof hash !== 'string' || !hash ||
    (retention !== undefined && retention !== 'rolling' && retention !== 'protected')) return null
  const copy: RecoverySnapshot = { id, createdAt, reason: reason as RecoveryReason, hash, data }
  if (owner !== undefined) copy.owner = owner
  if (retention !== undefined) copy.retention = retention
  try {
    const details = recoveryDataHash(data)
    if (details.hash !== hash) {
      if (!/^\d+-[0-9a-f]{8}$/.test(hash)) return null
      if (fingerprint(JSON.stringify(data)) !== hash) {
        // PostgreSQL jsonb can reorder an old snapshot's keys. Require a separately
        // verifiable original, compare every field and keep its verifiable order on disk.
        if (!witness || witness.id !== id || witness.hash !== hash ||
          (owner && witness.owner && owner !== witness.owner)) return null
        const original = verifiedRecoverySnapshot(witness, isValidData)
        if (!original || info(original).serialized !== details.serialized) return null
        copy.data = original.data
      }
    }
    if (!isValidData(copy.data)) {
      const usable = recoveryBackupData(copy)
      if (usable === copy.data || !isValidData(usable)) return null
    }
    copyInfo.set(copy, details)
    return copy
  } catch {
    return null
  }
}

export function isRecoverySnapshot(
  value: unknown,
  isValidData: (data: unknown) => boolean,
): value is RecoverySnapshot {
  const verified = verifiedRecoverySnapshot(value, isValidData)
  if (!verified) return false
  copyInfo.set(value as RecoverySnapshot, info(verified))
  return true
}

// For newly queued uploads only. Never rehash an unchecked payload or change the device original.
export function recoveryUploadCopy(copy: RecoverySnapshot, isValidData: (data: unknown) => boolean): RecoverySnapshot {
  const verified = verifiedRecoverySnapshot(copy, isValidData)
  if (!verified) throw new Error('Recovery copy could not be verified.')
  const data = recoveryBackupData(verified)
  if (data !== verified.data && !isValidData(data)) throw new Error('Recovery copy could not be verified.')
  const details = data === verified.data ? info(verified) : recoveryDataHash(data)
  const uploaded = { ...verified, data, hash: details.hash }
  copyInfo.set(uploaded, details)
  return uploaded
}

export function normalizeRecoverySnapshots(
  value: unknown,
  isValidData: (data: unknown) => boolean,
) {
  if (!Array.isArray(value)) return []
  return keepNewest(value.filter((copy) => isRecoverySnapshot(copy, isValidData))).copies
}

export function parseRecoveryStore(
  raw: string | null,
  isValidData: (data: unknown) => boolean,
): RecoveryStore {
  if (!raw) return emptyRecoveryStore()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return emptyRecoveryStore()
    const kept = keepNewest(Array.isArray(parsed.copies)
      ? parsed.copies.filter(copy => isRecoverySnapshot(copy, isValidData)) : [])
    const deletedIds = Array.isArray(parsed.deletedIds)
      ? uniqueIds(parsed.deletedIds.filter((id): id is string => typeof id === 'string'))
      : []
    const allDeletedIds = uniqueIds([...deletedIds, ...kept.prunedIds])
    return { copies: kept.copies.filter((copy) => !allDeletedIds.includes(copy.id)), deletedIds: allDeletedIds }
  } catch {
    return emptyRecoveryStore()
  }
}

export function loadRecoveryStore(isValidData: (data: unknown) => boolean) {
  return getInitializedRecoveryStore() ?? parseRecoveryStore(getRecoveryStoreRaw(), isValidData)
}

export function initializeRecoveryStore(isValidData: (data: unknown) => boolean) {
  return initializeRecoveryStorage(
    (copy): copy is RecoverySnapshot => isRecoverySnapshot(copy, isValidData),
    (copies, deletedIds) => {
      const merged = mergeRecoverySnapshots(copies, [], deletedIds)
      return { copies: merged.copies, deletedIds: uniqueIds([...deletedIds, ...merged.prunedIds]) }
    },
  )
}

export function persistRecoveryStore(store: RecoveryStore) {
  return persistRecoveryStoreValue(store)
}

export function automaticRecoveryDue(copies: RecoverySnapshot[], now: number) {
  const today = new Date(now).toDateString()
  return !copies.some(
    (copy) => copy.reason === 'automatic' && new Date(copy.createdAt).toDateString() === today,
  )
}
