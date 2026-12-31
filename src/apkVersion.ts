// Fetches the latest published Android APK release so the app can show which build is current,
// when it shipped, and — inside the native app — whether it's newer than the installed one.
// CI tags each APK release `android-v<runNumber>` and injects the same number into the APK's
// versionCode (see .github/workflows/android.yml + android/app/build.gradle), so the release
// number and the installed build are directly comparable.

import { getStored, setStored } from './storage.ts'

const LATEST_RELEASE_API = 'https://api.github.com/repos/echoNad3/fitness_hub/releases/latest'
const LATEST_RELEASE_CACHE_KEY = 'fitness-hub-latest-apk'

export type LatestApk = {
  // Release build number (the CI run number).
  build: number
  // When the release was published (epoch ms).
  publishedAt: number
  // Absent on releases cached by the original Android updater.
  sha256?: string
  notes?: string
}

export function readCachedLatestApk(): LatestApk | null {
  return parseCachedLatestApk(getStored(LATEST_RELEASE_CACHE_KEY))
}

export function parseCachedLatestApk(cached: string | null): LatestApk | null {
  if (!cached) {
    return null
  }

  try {
    return parseLatestApk(JSON.parse(cached))
  } catch {
    return null
  }
}

export async function fetchLatestApk(signal?: AbortSignal, minimumBuild = 0): Promise<LatestApk | null> {
  const manifest = await fetchLatestManifest(signal)
  if (signal?.aborted) return readCachedLatestApk()
  // During deployment GitHub can already have a newer release than the Pages manifest.
  if (manifest && manifest.build >= minimumBuild) {
    setStored(LATEST_RELEASE_CACHE_KEY, JSON.stringify(manifest))
    return manifest
  }

  try {
    const response = await fetch(LATEST_RELEASE_API, {
      signal,
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    })
    if (!response.ok) {
      return readCachedLatestApk()
    }
    const latest = parseGitHubApk(await response.json())
    if (signal?.aborted || !latest || latest.build < minimumBuild) {
      return readCachedLatestApk()
    }
    setStored(LATEST_RELEASE_CACHE_KEY, JSON.stringify(latest))
    return latest
  } catch {
    return readCachedLatestApk()
  }
}

// Shared by the Pages manifest writer and the direct GitHub fallback.
// Only the first, explicitly labelled paragraph is meant for the in-app dialog.
export function parseGitHubApk(release: {
  tag_name?: unknown; published_at?: unknown; body?: unknown
  assets?: { name: string; digest?: string }[]
}): LatestApk | null {
  const tag = release?.tag_name
  if (typeof tag !== 'string' || !/^android-v[1-9]\d*$/.test(tag)) return null
  const build = parseBuild(tag)
  const asset = release.assets?.find(file => file.name === 'app-debug.apk')
  const sha256 = asset?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1]
  if (!sha256 || typeof release.published_at !== 'string') return null
  const [heading, text] = typeof release.body === 'string' ? release.body.split(/\r?\n\r?\n/, 2) : []
  const notes = heading === `## What's new in Android build ${build}` ? text : undefined
  return parseLatestApk({ build, publishedAt: Date.parse(release.published_at), sha256, notes })
}

async function fetchLatestManifest(signal?: AbortSignal): Promise<LatestApk | null> {
  if (typeof document === 'undefined') {
    return null
  }

  try {
    const url = new URL('android-release.json', document.baseURI)
    url.searchParams.set('t', String(Date.now()))
    const response = await fetch(url, { cache: 'no-store', signal })
    return response.ok ? parseLatestApk(await response.json()) : null
  } catch {
    return null
  }
}

export function parseLatestApk(value: unknown): LatestApk | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const candidate = value as Partial<LatestApk>
  // Keep the release usable even when its optional note is malformed.
  const notes = typeof candidate.notes === 'string' && candidate.notes.length <= 180 &&
    /^[\p{L}\p{N}.,!?'’ -]+$/u.test(candidate.notes) ? candidate.notes.trim() : ''
  return typeof candidate.build === 'number' &&
    Number.isInteger(candidate.build) &&
    candidate.build > 0 &&
    candidate.build <= 2_100_000_000 &&
    (candidate.sha256 === undefined || (typeof candidate.sha256 === 'string' && /^[a-f0-9]{64}$/.test(candidate.sha256))) &&
    typeof candidate.publishedAt === 'number' &&
    Number.isFinite(candidate.publishedAt)
    ? {
        build: candidate.build, publishedAt: candidate.publishedAt,
        ...(candidate.sha256 && { sha256: candidate.sha256 }), ...(notes && { notes }),
      }
    : null
}

// Pull the trailing build number out of e.g. "android-v42" or "Android APK build 42".
export function parseBuild(value: unknown): number | null {
  if (typeof value !== 'string') {
    return null
  }
  const match = value.match(/(\d+)\s*$/)
  return match ? Number(match[1]) : null
}
