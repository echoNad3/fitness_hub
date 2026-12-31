import { readFileSync } from 'node:fs'
import { expect, type Page } from '@playwright/test'
import type { AppUpdateState } from '../../src/appUpdater'
import { test } from './phone'

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true })
const ready: AppUpdateState = { status: 'ready', build: 82, progress: 100 }

async function openAndroid(page: Page, {
  installed = 81, legacy = false, staleHeaders = false, sha256, initial, notes, getBuild = () => 82, denyOnce = false,
}: {
  installed?: number, legacy?: boolean, staleHeaders?: boolean, sha256?: string, initial?: AppUpdateState, notes?: string
  getBuild?: () => number | Promise<number>, denyOnce?: boolean
} = {}) {
  const calls: { method: string, build?: number, sha256?: string }[] = []
  const state: AppUpdateState = initial ?? { status: 'idle', progress: 0 }
  await page.route('**/android-release.json*', async route => route.fulfill({
    json: { build: await getBuild(), publishedAt: 1_798_024_196_000, sha256, notes },
  }))
  await page.exposeFunction('nativeUpdate', (method: string, options?: { prepare?: boolean, build?: number }) => {
    if (method !== 'getStatus') calls.push({ method, ...options })
    if (method === 'getStatus' && staleHeaders && options?.prepare) {
      calls.push({ method: 'prepareViaStatus', ...options })
      return ready
    }
    if (method === 'install' && denyOnce) {
      denyOnce = false
      return { ...state, status: 'permission-required', detail: 'Allow installs from Fitness Hub to continue.' }
    }
    if (method === 'install') return { ...state, status: 'installing' }
    if (method === 'download' || (method === 'prepare' && state.status === 'idle')) {
      Object.assign(state, { status: 'downloading', progress: 30, build: options?.build })
    }
    return state
  })
  await page.addInitScript(({ installed, legacy }) => {
    const methods = ['download', 'install', 'getStatus']
    if (!legacy) methods.push('prepare')
    const bridge = window as typeof window & { nativeUpdate(method: string, options: object): Promise<unknown> }
    Object.assign(window, { androidBridge: {}, Capacitor: {
      nativeCallback: () => 1,
      PluginHeaders: [
        { name: 'App', methods: [{ name: 'getInfo', rtype: 'promise' }, { name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'promise' }] },
        { name: 'AppUpdater', methods: methods.map(name => ({ name, rtype: 'promise' })) },
      ],
      nativePromise: async (plugin: string, method: string, options: object) => {
        if (method === 'getInfo') return { build: String(installed) }
        if (plugin === 'AppUpdater') return bridge.nativeUpdate(method, options)
        return {}
      },
    } })
  }, { installed, legacy: legacy || staleHeaders })
  await page.goto('/')
  return { calls, state, tile: button(page, /^Android /) }
}

test('Home follows the Wi-Fi download without a dialog and installs only on request', async ({ page }) => {
  const sha256 = 'a'.repeat(64)
  const { calls, state, tile } = await openAndroid(page, { sha256 })
  await expect(tile).toContainText('Downloading')
  Object.assign(state, ready)
  await expect(tile).toContainText('Update ready')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await tile.click()
  await button(page, 'Close').click()
  await tile.click()
  expect(calls).toEqual([expect.objectContaining({ method: 'prepare', build: 82, sha256 })])
  await button(page, 'Update now').click()
  await expect.poll(() => calls.at(-1)).toMatchObject({ method: 'install', build: 82, sha256 })
})

test('a cached Android 12 bridge can still prepare updates after an in-place upgrade', async ({ page }) => {
  const sha256 = 'cb'.repeat(32)
  const { calls, tile } = await openAndroid(page, { staleHeaders: true, sha256 })
  await expect(tile).toContainText('Update ready')
  expect(calls).toEqual([expect.objectContaining({ method: 'prepareViaStatus', build: 82, sha256 })])
})

test('returning from Android Settings preserves the permission hint until retry', async ({ page }) => {
  await page.clock.install()
  const { calls, tile } = await openAndroid(page, { initial: { ...ready }, denyOnce: true })
  await expect(tile).toContainText('Update ready')
  await tile.click()
  const update = button(page, 'Update now')
  await update.click()
  const hint = page.getByText('Allow installs from Fitness Hub to continue.')
  await expect(hint).toBeVisible()
  // The Settings callback can arrive before WebView resumes and polls the ready file.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.clock.runFor(500)
  await expect(hint).toBeVisible()
  await update.click()
  await expect(hint).toHaveCount(0)
  expect(calls.map(call => call.method)).toEqual(['prepare', 'install', 'install'])
})

test('a slow first manifest check never starts a download for a superseded cached release', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('fitness-hub-latest-apk', JSON.stringify({
    build: 83, publishedAt: 1_798_024_196_000,
  })))
  let release!: (build: number) => void
  const pending = new Promise<number>(resolve => { release = resolve })
  const { calls, tile } = await openAndroid(page, { installed: 82, getBuild: () => pending })
  await tile.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  release(84)
  await expect(page.getByRole('dialog')).toContainText('Build 84')
  await expect.poll(() => calls.at(-1)?.build).toBe(84)
  expect(calls).toEqual([expect.objectContaining({ method: 'prepare', build: 84 })])
})

test('an APK ahead of the manifest offers Check again without another download', async ({ page }) => {
  let advertised = 84
  const { calls, tile } = await openAndroid(page, {
    installed: 82, legacy: true, initial: { ...ready, build: 85 }, getBuild: () => advertised,
  })
  await tile.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Build 84')
  await expect(button(page, 'Check again')).toBeEnabled()
  await expect(button(page, 'Download now')).toHaveCount(0)
  await expect(button(page, 'Update now')).toHaveCount(0)
  advertised = 85
  await button(page, 'Check again').click()
  await expect(dialog).toContainText('Build 85')
  await expect(button(page, 'Update now')).toBeEnabled()
  expect(calls).toEqual([])
})

test('only the update dialog shows the release notes, including on an older shell', async ({ page }) => {
  const { text: notes } = JSON.parse(readFileSync('android/release-note.json', 'utf8'))
  const { tile } = await openAndroid(page, { notes, legacy: true })
  await expect(tile).toContainText('Update available')
  await expect(page.getByText(notes)).toHaveCount(0)
  await tile.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(notes, { exact: true })).toBeVisible()
  await expect(dialog.getByText('What’s new', { exact: true })).toBeVisible()
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(button(page, 'Download now')).toBeInViewport()
  await button(page, 'Close').click()
  await expect(page.getByText(notes)).toHaveCount(0)
})

test('an installed release has no download or reinstall action', async ({ page }) => {
  const notes = 'We added a status for account sync.'
  const { calls, tile } = await openAndroid(page, { installed: 82, notes })
  await expect(tile).toContainText('Up to date')
  await tile.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Up to date')
  await expect(dialog).not.toContainText(notes)
  await expect(dialog).not.toContainText('What’s new')
  await expect(dialog.getByRole('button')).toHaveText(['Close'])
  await expect(dialog.getByRole('link')).toHaveCount(0)
  expect(calls).toEqual([])
})

test('waiting for Wi-Fi allows an explicit mobile download', async ({ page }) => {
  const { calls, state, tile } = await openAndroid(page, { initial: { status: 'waiting', build: 82, progress: 0 } })
  await expect(tile).toContainText('Waiting for Wi-Fi')
  await tile.click()
  await expect(page.getByRole('dialog')).toContainText(/mobile data/i)
  expect(calls.map(call => call.method)).toEqual(['prepare'])
  await button(page, 'Download now').click()
  await expect(page.getByRole('progressbar')).toBeVisible()
  Object.assign(state, ready)
  await expect(button(page, 'Update now')).toBeEnabled()
  expect(calls.map(call => call.method)).toEqual(['prepare', 'download'])
})

test('an older shell skips a stale APK and cannot interrupt a workout', async ({ page }) => {
  const { calls, state, tile } = await openAndroid(page, { legacy: true, initial: { ...ready, build: 81 } })
  await expect(tile).toContainText('Update available')
  await tile.click()
  await button(page, 'Download now').click()
  await expect(page.getByRole('progressbar')).toBeVisible()
  await button(page, 'Close').click()
  expect(calls.map(call => call.method)).toEqual(['download'])
  await button(page, /Start workout/).click()
  await button(page, /Up next Workout A/).click()
  await expect(button(page, 'Edit workout')).toBeVisible()
  Object.assign(state, ready)
  await button(page, 'Back').click()
  await expect(page.locator('.home-resume')).toBeVisible()
  await expect(tile).toContainText('Update ready')
  await tile.click()
  await expect(page.getByRole('dialog')).toContainText(/workout/i)
  await expect(button(page, 'Update now')).toBeDisabled()
  expect(calls.map(call => call.method)).toEqual(['download'])
})
