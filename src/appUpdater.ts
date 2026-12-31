import { registerPlugin } from '@capacitor/core'

export type AppUpdateStatus =
  | 'idle'
  | 'waiting'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'permission-required'
  | 'failed'

export interface AppUpdateState {
  status: AppUpdateStatus
  progress: number
  detail?: string
  build?: number
}

type Release = { build: number; sha256?: string }
type DownloadRequest = Release & { url: string }

interface AppUpdaterPlugin {
  prepare(options: DownloadRequest): Promise<AppUpdateState>
  download(options: DownloadRequest): Promise<AppUpdateState>
  getStatus(options?: DownloadRequest & { prepare: true }): Promise<AppUpdateState>
  install(options: Release): Promise<AppUpdateState>
}

export const APK_DOWNLOAD_URL = 'https://github.com/echoNad3/fitness_hub/releases/latest/download/app-debug.apk'
export const AppUpdater = registerPlugin<AppUpdaterPlugin>('AppUpdater')
