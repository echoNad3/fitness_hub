import { Capacitor, ExceptionCode } from '@capacitor/core'
import { useEffect, useRef, useState } from 'react'
import type { LatestApk } from './apkVersion'
import { APK_DOWNLOAD_URL, AppUpdater, type AppUpdateState } from './appUpdater'
import { isDownloadedBuildInstallable } from './appUpdateLogic'
import { haptics } from './haptics'

type UpdateState = AppUpdateState | {
  status: 'checking' | 'unsupported'
  progress: number
  build?: number
  detail?: string
}
type Operation = 'prepare' | 'status' | 'download' | 'install'
const checking: UpdateState = { status: 'checking', progress: 0 }

// DownloadManager owns the transfer even when Home closes. Only Home watches it, and
// only an explicit tap in the Android dialog can ever launch the system installer.
export function useAndroidUpdate(
  latest: LatestApk | null, installed: number | null, home: boolean, workoutOpen: boolean,
  releaseChecked: boolean,
) {
  const native = Capacitor.isNativePlatform()
  const build = latest?.build ?? null
  const sha256 = latest?.sha256
  const [state, setState] = useState<UpdateState>(checking)
  const action = useRef<((operation: 'download' | 'install') => void) | null>(null)
  const upToDate = native && build !== null && installed !== null && build <= installed

  useEffect(() => {
    if (!native || !home || installed === null || upToDate) return
    let active = true
    let timer: number | undefined
    let request = 0
    let busy = false
    // Poll existing files at startup, but don't enqueue a cached release while
    // the initial network check for a newer one is still in flight.
    const automatic = releaseChecked && !workoutOpen && build !== null
    let current: UpdateState = checking
    setState(checking)

    const show = (next: UpdateState) => {
      current = next
      setState(next)
    }
    const schedule = (operation: Operation, delay: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void run(operation), delay)
    }
    const run = async (operation: Operation) => {
      if (!active || document.visibilityState !== 'visible' || busy) return
      const manual = operation === 'install' || operation === 'download'
      const target = build ?? current.build
      if (manual && (workoutOpen || !target || target <= installed || (current.build ?? 0) > target)) return
      if (operation === 'install' && !isDownloadedBuildInstallable(current, build, installed)) return
      window.clearTimeout(timer)
      const id = ++request
      busy = manual
      try {
        let next: AppUpdateState
        if (operation === 'install' && target) {
          show({ status: 'installing', build: target, progress: 100 })
          next = await AppUpdater.install({ build: target, sha256 })
        } else if (operation === 'download' && target) {
          show({ status: 'downloading', build: target, progress: 0 })
          next = await AppUpdater.download({ url: APK_DOWNLOAD_URL, build: target, sha256 })
        } else if (operation === 'prepare' && automatic && build) {
          const release = { url: APK_DOWNLOAD_URL, build, sha256 }
          try {
            next = await AppUpdater.prepare(release)
          } catch (error) {
            // Android 12 can cache the old list of bridge methods across an APK upgrade.
            // New shells handle this through getStatus. Old ones ignore the options and
            // stay manual. Never invoke their metered downloader as a fallback.
            if ((error as { code?: string })?.code !== ExceptionCode.Unimplemented) throw error
            next = await AppUpdater.getStatus({ ...release, prepare: true })
          }
        } else {
          next = await AppUpdater.getStatus()
        }
        if (!active || id !== request) return
        // Android may resume the WebView just after the Settings callback. A file
        // status poll confirms the download, not the permission the user declined.
        if (next.status === 'ready' && current.status === 'permission-required' && current.build === next.build) return
        show(next)
        if (manual) {
          if (next.status === 'failed' || next.status === 'permission-required') void haptics.reject()
          else void haptics.confirm()
        }
        if (next.status === 'downloading') schedule('status', 400)
        if (next.status === 'waiting' && automatic) schedule('prepare', 15_000)
        if (next.status === 'installing') schedule('status', 1500)
      } catch (error) {
        if (!active || id !== request) return
        if (manual) void haptics.reject()
        if ((error as { code?: string })?.code === ExceptionCode.Unimplemented) {
          show({ status: 'unsupported', progress: 0 })
          return
        }
        show({
          status: 'failed', progress: 0, build: target,
          detail: operation === 'install' ? 'Could not open the installer.'
            : operation === 'download' ? 'Could not start the download.' : 'Could not check the download.',
        })
      } finally {
        if (id === request) busy = false
      }
    }

    action.current = operation => void run(operation)
    const resume = () => {
      window.clearTimeout(timer)
      if (document.visibilityState === 'visible') {
        schedule(current.status === 'waiting' || current.status === 'checking' ? 'prepare' : 'status', 0)
      }
    }
    schedule('prepare', 0)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      active = false
      action.current = null
      window.clearTimeout(timer)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [native, home, installed, upToDate, build, sha256, workoutOpen, releaseChecked])

  const ready = native && isDownloadedBuildInstallable(state, build, installed)
  const available = ready || (native && installed !== null && build !== null && build > installed)
  // Older shells download GitHub's latest APK, which can get ahead of Pages during a rollout.
  const needsRefresh = available && build !== null && (state.build ?? 0) > build
  const label = ready ? 'Update ready'
    : state.status === 'downloading' ? 'Downloading'
    : state.status === 'waiting' ? 'Waiting for Wi-Fi'
    : state.status === 'failed' ? 'Download failed'
    : 'Update available'
  return {
    native, build, upToDate, ready, available, label, state, needsRefresh,
    start: () => action.current?.(ready ? 'install' : 'download'),
  }
}
