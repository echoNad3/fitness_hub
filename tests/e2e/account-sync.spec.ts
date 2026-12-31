import { expect, type Page } from '@playwright/test'
import { test } from './phone'

const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
const account = (page: Page) => button(page, /^Account /)

async function localOwner(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open('fitness-hub-workouts')
    return new Promise<string | null>((resolve, reject) => {
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const snapshot = db.transaction('state').objectStore('state').get('snapshot')
        snapshot.onerror = () => reject(snapshot.error)
        snapshot.onsuccess = () => { resolve(snapshot.result?.owner ?? null); db.close() }
      }
    })
  })
}

async function setup(page: Page) {
  const mock = {
    records: new Map<string, { data: { sessions: { id: string }[] }, updated_at: string }>(),
    reads: 0, writes: [] as string[], recovery: 0, busy: 0, readError: 0,
    hold: null as null | Promise<void>, recoveryBusy: false,
  }
  await page.route('**/android-release.json*', route => route.fulfill({ json: { build: 82, publishedAt: 1798024196000 } }))
  await page.route('https://*.supabase.co/**', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const body = req.postData() && req.postDataJSON()
    if (url.pathname.endsWith('/token')) {
      const id = body.email === 'a@example.com' ? first : second
      return route.fulfill({ json: {
        access_token: 'synthetic-' + id, refresh_token: 'synthetic', token_type: 'bearer',
        expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id, email: body.email },
      } })
    }
    if (url.pathname.endsWith('/logout')) return route.fulfill({ status: 204 })
    const busy = () => route.fulfill({
      status: 429, headers: { 'Retry-After': String(mock.busy), 'Access-Control-Expose-Headers': 'Retry-After' },
      json: { message: 'Too many requests' },
    })
    if (!url.pathname.endsWith('/app_state')) {
      mock.recovery++
      return mock.recoveryBusy ? busy() : route.fulfill({ json: [] })
    }
    const owner = url.searchParams.get('user_id')?.slice(3) ?? body.user_id
    if (req.method() === 'GET') {
      mock.reads++
      const row = mock.records.get(owner)
      if (mock.hold) await mock.hold
      if (mock.readError) return route.fulfill({ status: mock.readError, json: { message: 'sensitive failure text' } })
      if (mock.busy && !mock.recoveryBusy) return busy()
      return route.fulfill({ json: row ? [row] : [] })
    }
    mock.writes.push(owner)
    if (req.method() === 'POST' && mock.records.has(owner)) return route.fulfill({ status: 409, json: { code: '23505' } })
    mock.records.set(owner, { data: body.data, updated_at: body.updated_at })
    return route.fulfill(req.method() === 'POST' ? { status: 201 } : { json: [{ updated_at: body.updated_at }] })
  })
  await page.goto('/')
  await expect(account(page)).toContainText('Sign in')
  return mock
}

async function signIn(page: Page, id = first) {
  await account(page).click()
  await expect(page.locator('input[type=email]')).toBeFocused()
  await page.locator('input[type=email]').fill(id === first ? 'a@example.com' : 'b@example.com')
  await page.locator('input[type=password]').fill('synthetic-only')
  await button(page, 'Sign in').click()
}

async function workout(page: Page) {
  await button(page, /Start workout/).click()
  await button(page, /Up next Workout A/).click()
  await button(page, 'Done').click()
  await button(page, 'Back').click()
  await expect(button(page, /Resume workout/)).toContainText('1 of 6 logged')
}

async function signOutWithSavedWorkout(page: Page) {
  const mock = await setup(page)
  await workout(page)
  await signIn(page)
  await expect(account(page)).toContainText('Synced')
  await expect.poll(() => localOwner(page)).toBe(first)
  expect(mock.records.get(first)?.data.sessions).toHaveLength(1)
  await account(page).click()
  await button(page, 'Sign out').click()
  await expect(account(page)).toContainText('Sign in')
  return mock
}

test('switching to an empty account requires consent and cancellation keeps the owner after reload', async ({ page }) => {
  const mock = await signOutWithSavedWorkout(page)
  await signIn(page, second)
  const dialog = page.getByRole('dialog', { name: 'Copy workouts to this account?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).not.toContainText(/a@example|32 kg|Incline/)
  expect(mock.writes).toEqual([first])
  await button(page, 'Cancel and sign out').click()
  await expect(account(page)).toContainText('Sign in')
  await page.reload()
  await expect(button(page, /Resume workout/)).toContainText('1 of 6 logged')
  expect(await localOwner(page)).toBe(first)
  await signIn(page, second)
  await button(page, 'Copy to this account').click()
  await expect(account(page)).toContainText('Synced')
  expect(mock.writes).toEqual([first, second])
  expect(mock.records.get(second)?.data.sessions).toEqual(mock.records.get(first)?.data.sessions)
  expect(await localOwner(page)).toBe(second)
})

test('signed-out edits keep the prior owner and an account change invalidates permission to copy', async ({ page }) => {
  const mock = await signOutWithSavedWorkout(page)
  await button(page, /Resume workout/).click()
  await page.locator('.ws-item.open .ws-resultbtn.failed').click()
  await button(page, 'Back').click()
  await expect(button(page, /Resume workout/)).toContainText('2 of 6 logged')
  await signIn(page, second)
  await expect(button(page, 'Copy to this account')).toBeVisible()
  expect(await localOwner(page)).toBe(first)
  mock.records.set(second, { data: { sessions: [] }, updated_at: new Date().toISOString() })
  await button(page, 'Copy to this account').click()
  await expect(button(page, /Use account data/)).toBeVisible()
  expect(mock.writes).toEqual([first])
  await button(page, 'Cancel and sign out').click()
  await expect(account(page)).toContainText('Sign in')
  expect(await localOwner(page)).toBe(first)
})

async function reconnect(page: Page) {
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.waitForTimeout(100)
  }
}

test('reconnect bursts share an account check and an edit during the read still syncs', async ({ page }) => {
  const mock = await setup(page)
  let release!: () => void
  mock.hold = new Promise<void>(resolve => { release = resolve })
  await signIn(page)
  await expect.poll(() => mock.reads).toBe(1)
  try {
    await reconnect(page)
    expect(mock.reads).toBe(1)
    await workout(page)
    await page.waitForTimeout(1100)
    expect(mock.reads).toBe(1)
  } finally { release() }
  await expect(account(page)).toContainText('Synced')
  expect(mock.records.get(first)?.data.sessions).toHaveLength(1)
  expect(mock.writes).toEqual([first])
  expect(mock.reads).toBe(2)
})

test('a busy account waits across reconnects, reports both save states and retries from a fresh read', async ({ page }) => {
  const mock = await setup(page)
  await workout(page)
  mock.busy = 60
  await page.clock.install()
  await signIn(page)
  await expect(account(page)).toContainText('Waiting')
  await reconnect(page)
  await account(page).click()
  const dialog = page.getByRole('dialog', { name: 'Account' })
  await expect(dialog).toContainText('Saved')
  await expect(dialog).toContainText(/Cloud busy.*retry/i)
  await expect(button(page, 'Sync')).toHaveCount(0)
  expect(mock.reads).toBe(1)
  expect(mock.recovery).toBe(0)
  mock.busy = 0
  await page.clock.fastForward(61_000)
  await expect(dialog).toContainText('Synced')
  expect(mock.reads).toBe(2)
  expect(mock.writes).toEqual([first])
})

test('a recovery throttle also gates account checks without blocking local sign-out', async ({ page }) => {
  const mock = await setup(page)
  mock.busy = 60
  mock.recoveryBusy = true
  await signIn(page)
  await expect(account(page)).toContainText('Synced')
  await expect.poll(() => mock.recovery).toBeGreaterThan(0)
  await reconnect(page)
  expect(mock.reads).toBe(1)
  await account(page).click()
  await expect(page.getByRole('dialog')).toContainText(/Cloud busy/i)
  await button(page, 'Sign out').click()
  await expect(account(page)).toContainText('Sign in')
})

test('diagnostics contain only safe categories and counters, and access errors are actionable', async ({ page }) => {
  const mock = await setup(page)
  mock.readError = 403
  await workout(page)
  await signIn(page)
  await expect(account(page)).toContainText('Sync paused')
  await account(page).click()
  const dialog = page.getByRole('dialog', { name: 'Account' })
  await expect(dialog).toContainText(/access.*sign in/i)
  await dialog.getByText('Sync details', { exact: true }).click()
  const details = dialog.locator('details')
  await expect(details).toContainText('Build')
  await expect(details).toContainText('Last sync')
  await expect(details).toContainText('Pending copies')
  await expect(details).toContainText('Access denied')
  await expect(details).not.toContainText(/example|sensitive|synthetic|Workout A|Incline|32 kg|11111111/)
  await expect(dialog).not.toContainText('sensitive failure text')
  await button(page, 'Sign out').click()
  await expect(account(page)).toContainText('Sign in')
})

async function legacyAccount(page: Page) {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }))
  const mock = await setup(page)
  await workout(page)
  // A finished session exercises owner checks without the open-workout safeguard.
  await button(page, /Resume workout/).click()
  await button(page, 'End workout early').click()
  await button(page, 'End workout').click()
  await button(page, 'Home').click()
  await signIn(page)
  await expect(account(page)).toContainText('Synced')
  expect(mock.records.get(first)?.data.sessions).toHaveLength(1)
  return mock
}

test('without IndexedDB, a signed-out edit and reload still require consent before copying to another account', async ({ page }) => {
  const mock = await legacyAccount(page)
  await account(page).click()
  await button(page, 'Sign out').click()
  await expect(account(page)).toContainText('Sign in')
  await page.reload()
  await button(page, /Start workout/).click()
  await button(page, /Up next Workout B/).click()
  await button(page, 'Done').click()
  await button(page, 'Back').click()
  await expect(button(page, /Resume workout/)).toContainText('1 of 6 logged')
  await page.reload()
  await signIn(page, second)
  await expect(button(page, 'Copy to this account')).toBeVisible()
  expect(mock.writes).toEqual([first])
})

test('without IndexedDB, a signed-out reset cannot erase the prior account after reload', async ({ page }) => {
  const mock = await legacyAccount(page)
  await page.reload()
  await expect(account(page)).toContainText('Synced')
  await account(page).click()
  await button(page, 'Sign out').click()
  await expect(account(page)).toContainText('Sign in')
  await button(page, /Settings Backups/).click()
  await button(page, /Reset programs and history/).click()
  await button(page, 'Reset').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  await expect(button(page, /History 0 workouts/)).toBeVisible()
  await signIn(page)
  await expect(account(page)).toContainText('Synced')
  expect(mock.writes).toEqual([first])
  expect(mock.records.get(first)?.data.sessions).toHaveLength(1)
  await expect(button(page, /History 1 workout/)).toBeVisible()
})

test('a failed local sign-out cannot leave sync stuck waiting after a cooldown', async ({ page }) => {
  const mock = await setup(page)
  mock.busy = 60
  await page.clock.install()
  await signIn(page)
  await expect(account(page)).toContainText('Waiting')
  await page.evaluate(() => {
    const remove = Storage.prototype.removeItem
    Storage.prototype.removeItem = function (key) {
      if (key.endsWith('-auth-token')) throw new Error('Storage unavailable')
      remove.call(this, key)
    }
  })
  await account(page).click()
  await button(page, 'Sign out').click()
  const dialog = page.getByRole('dialog', { name: 'Account' })
  await expect(dialog).toContainText('Sign out failed')
  expect(mock.reads).toBe(1)
  mock.busy = 0
  await page.clock.fastForward(61_000)
  await expect(button(page, 'Sync')).toBeEnabled()
  await expect(dialog).not.toContainText('Retrying in')
})

test('an unexpected account read error never displays raw server text', async ({ page }) => {
  const mock = await setup(page)
  mock.readError = 400
  await signIn(page)
  await expect(account(page)).toContainText('Sync paused')
  await account(page).click()
  const dialog = page.getByRole('dialog', { name: 'Account' })
  await expect(dialog).toBeVisible()
  await expect(dialog).not.toContainText('sensitive failure text')
  expect(mock.writes).toEqual([])
})
