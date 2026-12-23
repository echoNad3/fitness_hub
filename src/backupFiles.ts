import { Capacitor, registerPlugin } from '@capacitor/core'

export const MAX_BACKUP_BYTES = 10 * 1024 * 1024

export type BackupFileResult = {
  cancelled?: boolean
  contents?: string
  name?: string
  saved?: boolean
  bytes?: number
  delivery?: 'download' | 'share'
}

export class BackupExportError extends Error {}

interface BackupFilesPlugin {
  open(): Promise<BackupFileResult>
  cancelOpen(): Promise<void>
  save(options: { contents: string; filename: string }): Promise<BackupFileResult>
}

const BackupFiles = registerPlugin<BackupFilesPlugin>('BackupFiles')

export function backupFilename(now = new Date()): string {
  return `fitness-hub-backup-${now.toISOString().slice(0, 10)}.json`
}

export function backupByteLength(contents: string): number {
  return new TextEncoder().encode(contents).byteLength
}

export function normalizeBackupContents(contents: string): string {
  return contents.charCodeAt(0) === 0xfeff ? contents.slice(1) : contents
}

type WorkoutArchive = {
  sessions: { id: string }[]
  currentSessionByWorkout: Partial<Record<string, string>>
  expandedBySession: Record<string, string>
  scrollBySession: Record<string, number>
}

// An existing device history can outgrow the file limit through ordinary logging.
// Each part is a standalone backup with the full program and intact, ordered sessions.
export function splitBackupFiles(data: WorkoutArchive, limit = MAX_BACKUP_BYTES): string[] {
  const parts: string[] = []
  function append(sessions: WorkoutArchive['sessions']) {
    const ids = new Set(sessions.map(session => session.id))
    const contents = JSON.stringify({
      ...data, sessions, partialHistory: true,
      currentSessionByWorkout: Object.fromEntries(Object.entries(data.currentSessionByWorkout)
        .filter(([, id]) => id !== undefined && ids.has(id))),
      expandedBySession: Object.fromEntries(Object.entries(data.expandedBySession).filter(([id]) => ids.has(id))),
      scrollBySession: Object.fromEntries(Object.entries(data.scrollBySession).filter(([id]) => ids.has(id))),
    })
    if (backupByteLength(contents) <= limit) {
      parts.push(contents)
      return
    }
    if (sessions.length < 2) throw new BackupExportError('A single workout or program exceeds the backup limit.')
    const middle = Math.floor(sessions.length / 2)
    append(sessions.slice(0, middle))
    append(sessions.slice(middle))
  }
  append(data.sessions)
  return parts
}

export function hasNativeBackupFiles(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('BackupFiles')
}

export async function saveBackupFile(contents: string, filename: string): Promise<BackupFileResult> {
  const bytes = backupByteLength(contents)
  if (bytes === 0 || bytes > MAX_BACKUP_BYTES) throw new BackupExportError('Backup is empty or too large to save.')
  if (hasNativeBackupFiles()) {
    try {
      const result = await BackupFiles.save({ contents, filename })
      if (!result.cancelled && (!result.saved || (result.bytes !== undefined && result.bytes !== bytes))) {
        throw new Error('Backup verification failed')
      }
      return result
    } catch {
      throw new BackupExportError('Backup could not be verified. Try saving to Downloads.')
    }
  }

  // A live web update can briefly run inside an older APK without the native file bridge. Android
  // WebViews often ignore blob downloads, so use the system share sheet when it is available.
  if (Capacitor.isNativePlatform() && typeof File !== 'undefined' && navigator.share && navigator.canShare) {
    const file = new File([contents], filename, { type: 'application/json' })
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Fitness Hub backup' })
        return { saved: true, delivery: 'share' }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return { cancelled: true }
        // Native WebViews must not fall back to unreliable blob downloads.
      }
    }
  }

  if (Capacitor.isNativePlatform()) {
    throw new BackupExportError('Update the Android app to export backups.')
  }

  const blob = new Blob([contents], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  try {
    anchor.href = url
    anchor.download = filename
    anchor.hidden = true
    document.body.append(anchor)
    anchor.click()
    return { saved: true, delivery: 'download' }
  } finally {
    // Keep the link and blob alive while mobile browsers confirm and consume the download.
    window.setTimeout(() => { anchor.remove(); URL.revokeObjectURL(url) }, 60_000)
  }
}

export function cancelBackupRead() {
  if (hasNativeBackupFiles()) void BackupFiles.cancelOpen().catch(() => undefined)
}

export async function openNativeBackupFile(): Promise<BackupFileResult> {
  if (!hasNativeBackupFiles()) {
    throw new Error('Native backup files are unavailable.')
  }
  return BackupFiles.open()
}
