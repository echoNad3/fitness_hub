type DownloadedUpdate = {
  status: string
  build?: number
}

export function isDownloadedBuildInstallable(
  update: DownloadedUpdate,
  latestBuild: number | null,
  installedBuild: number | null,
) {
  if (update.status !== 'ready' && update.status !== 'permission-required') {
    return false
  }

  // Offline, a native-validated newer download remains usable. Never offer a reinstall.
  return installedBuild !== null && update.build !== undefined && update.build > installedBuild &&
    (latestBuild === null || latestBuild === update.build)
}

export function nextDisplayedDownloadProgress(current: number, reported: number) {
  const safeCurrent = Math.min(100, Math.max(0, Math.round(current)))
  const safeReported = Math.min(100, Math.max(0, Math.round(reported)))
  return safeCurrent >= safeReported ? safeCurrent : Math.min(safeReported, safeCurrent + 4)
}
