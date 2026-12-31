import {
  canonicalRecoveryJson, isProtectedRecoveryCopy, recoveryUploadCopy, verifiedRecoverySnapshot,
  type RecoverySnapshot,
} from './recovery.ts'

export type RecoveryIndex = Pick<RecoverySnapshot, 'id' | 'createdAt' | 'reason' | 'hash' | 'retention'>
export type RecoveryDeletion = { id: string; expected: RecoverySnapshot | null }

export function missingRecoveryIds(local: RecoverySnapshot[], remote: RecoveryIndex[], deletedIds: string[]) {
  const known = new Map(local.map(copy => [copy.id, copy.hash]))
  const deleted = new Set(deletedIds)
  return remote.filter(copy => !deleted.has(copy.id) && known.get(copy.id) !== copy.hash).map(copy => copy.id)
}

export type RecoveryIssue = {
  copy: RecoveryIndex
  problem: 'missing' | 'changed' | 'unverified' | 'conflict'
}

// Removing a phone copy can remove the only verifiable field order for a pre-v2 account row.
// Retain only an account-bound content digest alongside its deletion record, never the workout.
export async function removedCopyProof(owner: string, copy: RecoveryIndex, data: unknown, legacy = false) {
  const contents = [owner, copy.id, copy.hash, copy.reason, copy.createdAt, data]
  // A second device may have pinned a rolling copy while the first was offline.
  // Unprefixed proofs from older versions covered only the original contents.
  if (!legacy) contents.push(isProtectedRecoveryCopy(copy))
  const bytes = new TextEncoder().encode(canonicalRecoveryJson(contents))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  return legacy ? hex : 'v2:' + hex
}

// Verify the entire read before allowing a write. Even one insertion can rotate other rows.
export async function checkRecoveryIndex(options: {
  owner: string
  archive: RecoverySnapshot[]
  index: RecoveryIndex[]
  deleted: string[]
  pending: string[]
  read: (ids: string[]) => Promise<unknown[]>
  validate: (data: unknown) => boolean
  canUse?: (copy: RecoverySnapshot) => boolean
  removedProofs?: Record<string, string>
}) {
  const { owner, archive, index, pending, deleted, read, validate } = options
  const local = archive.filter(c => c.owner === owner)
  const byId = new Map(archive.map(c => [c.id, c]))
  const missing = new Set(missingRecoveryIds(local, index, [...deleted, ...pending]))
  const removing = new Set(pending)
  const foreign = new Set(archive.filter(c => c.owner && c.owner !== owner).map(c => c.id))
  const inspect = new Set(index.filter(meta => {
    if (foreign.has(meta.id)) return false
    const previous = byId.get(meta.id)
    return missing.has(meta.id) || removing.has(meta.id) ||
      (previous?.owner === owner && isProtectedRecoveryCopy(previous) && !isProtectedRecoveryCopy(meta))
  }).map(meta => meta.id))
  const raw = await read([...inspect])
  const verified = new Map<string, RecoverySnapshot>()
  const removed = new Map<string, RecoverySnapshot>()
  const metadata = new Map(index.map(row => [row.id, row]))
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' || !inspect.has(item.id)) continue
    const proof = options.removedProofs?.[item.id]
    const meta = metadata.get(item.id)
    if (typeof proof === 'string' && !byId.has(item.id) && meta &&
        'data' in item && 'hash' in item && item.hash === meta.hash &&
        'createdAt' in item && item.createdAt === meta.createdAt && 'reason' in item && item.reason === meta.reason &&
        (!('owner' in item) || item.owner === undefined || item.owner === owner) &&
        ('retention' in item ? item.retention : undefined) === meta.retention &&
        await removedCopyProof(owner, meta, item.data, !proof.startsWith('v2:')) === proof) {
      removed.set(item.id, { ...meta, data: item.data })
      continue
    }
    // Neither a valid replacement nor an older pending ID without a proof authorizes a deletion.
    if (removing.has(item.id)) continue
    const copy = verifiedRecoverySnapshot(item, validate, byId.get(item.id))
    if (copy && (!copy.owner || copy.owner === owner)) verified.set(copy.id, copy)
  }
  const issues: RecoveryIssue[] = []
  const confirmed = new Map<string, string>()
  const remote: RecoverySnapshot[] = []
  const gone = new Set(deleted)
  // Null means "still absent", never "delete whatever is there". A lost response can
  // leave a pending ID already covered by an account deletion record.
  const deletions: RecoveryDeletion[] = pending.filter(id => !metadata.has(id) && !gone.has(id))
    .map(id => ({ id, expected: null }))
  for (const meta of index) {
    const expected = removed.get(meta.id)
    if (expected) {
      if (removing.has(meta.id)) deletions.push({ id: meta.id, expected })
      continue
    }
    if (gone.has(meta.id) && !removing.has(meta.id)) continue
    if (foreign.has(meta.id)) {
      issues.push({ copy: meta, problem: 'conflict' })
      continue
    }
    const previous = byId.get(meta.id)
    const copy = inspect.has(meta.id) ? verified.get(meta.id) : previous
    if (!copy) {
      const received = raw.some(r => r && typeof r === 'object' && 'id' in r && r.id === meta.id)
      issues.push({ copy: meta, problem: received ? 'unverified' : 'missing' })
      continue
    }
    if (copy.hash !== meta.hash || copy.reason !== meta.reason || copy.createdAt !== meta.createdAt ||
        (inspect.has(meta.id) && copy.retention !== meta.retention)) {
      issues.push({ copy: meta, problem: 'changed' })
      continue
    }
    if (previous && copy !== previous) {
      // The app may have closed after uploading a portable copy but before saving it locally.
      const expected = previous.owner === owner && previous.hash !== copy.hash
        ? recoveryUploadCopy(previous, validate) : previous
      if (expected.hash !== copy.hash || canonicalRecoveryJson(expected.data) !== canonicalRecoveryJson(copy.data)) {
        issues.push({ copy: meta, problem: 'conflict' })
        continue
      }
    }
    confirmed.set(copy.id, copy.hash)
    // A verified match doesn't transfer ownership of a device-only original.
    if (previous && !previous.owner) continue
    const accountCopy: RecoverySnapshot = { ...copy, owner, retention: isProtectedRecoveryCopy(meta) ||
      (previous && isProtectedRecoveryCopy(previous)) ? 'protected' : 'rolling' }
    if (options.canUse && !options.canUse(accountCopy)) {
      confirmed.delete(copy.id)
      issues.push({ copy: meta, problem: 'conflict' })
      continue
    }
    remote.push(accountCopy)
  }
  return { local, remote, confirmed, issues, deletions }
}

export function pendingRecoveryUploads(copies: RecoverySnapshot[], remote: RecoveryIndex[]) {
  const known = new Map(remote.map(copy => [copy.id, copy]))
  return copies.filter(copy => {
    const existing = known.get(copy.id)
    // An existing ID with different bytes must be inspected, never upserted over.
    return !existing || (existing.hash === copy.hash && isProtectedRecoveryCopy(copy) && !isProtectedRecoveryCopy(existing))
  })
}

// A committed local or verified cloud copy is sufficient; failure in both locations blocks replacement.
export async function preserveBeforeCloudReplacement(options: {
  data: unknown
  saveLocal: () => Promise<boolean>
  saveCloud: () => Promise<RecoverySnapshot>
  readCloud: (id: string) => Promise<unknown[]>
  isValidSnapshot: (value: unknown) => value is RecoverySnapshot
}) {
  if (await options.saveLocal()) return
  const saved = await options.saveCloud()
  const verified = (await options.readCloud(saved.id)).find(options.isValidSnapshot)
  if (!verified || verified.id !== saved.id || canonicalRecoveryJson(verified.data) !== canonicalRecoveryJson(options.data)) {
    throw new Error('Recovery copy could not be verified. Nothing was replaced.')
  }
}
