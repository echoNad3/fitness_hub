import { expect, type Page } from '@playwright/test'
import { test } from './phone'

const account = '11111111-1111-4111-8111-111111111111'
const api = 'https://jrsowjbxenkrmzzknnab.supabase.co/**'
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })

async function read(page: Page) {
  return page.evaluate(async () => {
    const store = await import('/src/workoutStorage.ts')
    await store.waitForWorkoutWrites()
    return JSON.parse(store.getWorkoutDataRaw() ?? 'null')
  })
}

test.beforeEach(async ({ context, page }) => {
  await context.route('**/android-release.json*', route => route.fulfill({ json: { build: 79, publishedAt: 1_700_000_000_000 } }))
  await context.route(api, route => route.fulfill({ json: [] }))
  await page.goto('/')
  await expect(button(page, /Start workout/)).toBeVisible()
  await expect.poll(() => read(page)).toBeTruthy()
})

async function start(page: Page) {
  await button(page, /Start workout/).click()
  await button(page, /Up next Workout A/).click()
  await expect(button(page, 'Edit workout')).toBeVisible()
}

test('editing never writes the draft, long notes wrap, click-only steppers work, and Stay reopens one workout', async ({ page }) => {
  await start(page)
  await button(page, 'Edit workout').click()
  const editor = page.locator('.ws-item.editing.open')
  const note = editor.getByRole('textbox', { name: 'Note' })
  const weight = editor.getByRole('spinbutton', { name: 'Weight (kg)' })
  await note.fill('z'.repeat(240))
  await weight.fill('-5')
  await button(page, 'Save changes').click()
  await expect(page.getByRole('alert')).toContainText('valid weight')
  expect(JSON.stringify(await read(page))).not.toContain('z'.repeat(200))
  await weight.fill('0')
  await weight.blur()
  const sets = editor.getByRole('spinbutton', { name: 'Sets', exact: true })
  const count = Number(await sets.inputValue())
  await button(page, 'Increase sets').evaluate(el => el.click())
  await expect(sets).toHaveValue(String(count + 1))
  await button(page, 'Increase sets').press('Enter')
  await expect(sets).toHaveValue(String(count + 2))
  await button(page, 'Increase sets').click()
  await expect(sets).toHaveValue(String(count + 3))
  await button(page, 'Save changes').click()
  await expect(page.locator('.ws-note').first()).toHaveText('z'.repeat(240))
  const failed = page.locator('.ws-item.open').getByRole('button', { name: 'Failed', exact: true })
  const bounds = await failed.boundingBox()
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width)
  await button(page, /Rest timer Start/).click()
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fitness-hub-rest-timer')!).sessionId))
    .toBe((await read(page)).sessions[0].id)
  const total = await page.locator('.ws-list > .ws-item').count()
  const done = page.locator('.ws-item.open').getByRole('button', { name: 'Done', exact: true })
  for (let i = 0; i < total; i++) {
    const keep = page.locator('.ws-item.open').getByRole('button', { name: 'Keep weight' })
    if (await keep.isVisible()) await keep.click()
    await done.click()
  }
  await button(page, 'Stay').click()
  expect(await page.evaluate(() => localStorage.getItem('fitness-hub-rest-timer'))).toBeNull()
  await done.click()
  await button(page, 'Back').click()
  await expect(button(page, /Resume workout/)).toBeVisible()
  const saved = await read(page)
  expect(saved.currentSessionByWorkout['workout-a']).toBe(saved.sessions[0].id)
  expect(saved.sessions[0].finishedAt).toBeUndefined()
  await button(page, /Program Workout plan/).click()
  await expect(page.getByText('Finish the current workout to change programs.')).toBeVisible()
})

async function endEarly(page: Page) {
  await button(page, 'End workout early').click()
  await button(page, 'End workout').click()
  await button(page, 'Home').click()
}

test('only recorded results count, and an empty workout can be discarded', async ({ page }) => {
  await start(page)
  const active = page.locator('.ws-item.open')
  await expect(active.locator('.ws-guide')).toContainText('No previous attempt')
  await button(page, 'Increase weight').click()
  await button(page, 'End workout early').click()
  await button(page, 'Discard empty workout').click()
  await expect(button(page, /History 0 workouts/)).toBeVisible()
  expect((await read(page)).sessions).toHaveLength(0)
  await start(page)
  await button(page, 'Increase weight').click()
  await expect(active.locator('.ws-weight')).toContainText('33.25 kg')
  await page.locator('.ws-item-head').filter({ hasText: 'Machine Row' }).click()
  await active.getByRole('button', { name: 'Failed', exact: true }).click()
  await button(page, 'End workout early').click()
  await expect(button(page, 'Discard empty workout')).toHaveCount(0)
  await button(page, 'End workout').click()
  await button(page, 'Home').click()
  await button(page, /Start workout/).click()
  await button(page, 'Workout A').click()
  await expect(active.locator('.ws-weight')).toContainText('32 kg')
  await page.locator('.ws-item-head').filter({ hasText: 'Machine Row' }).click()
  await expect(active.locator('.ws-guide')).toHaveText('Last attempt: failed. Repeat today.')
  await active.locator('.ws-guide').click()
  await button(page, 'Clear last result').click()
  await expect(button(page, 'Clear result')).toBeVisible()
})

test('applying or keeping a weight survives a restart and does not prompt twice', async ({ page }) => {
  await start(page)
  const active = page.locator('.ws-item.open')
  for (let i = 0; i < 2; i++) await active.getByRole('button', { name: 'Done', exact: true }).click()
  await endEarly(page)
  await button(page, /Start workout/).click()
  await button(page, 'Workout A').click()
  await active.getByRole('button', { name: 'Increase amount' }).click()
  await button(page, 'Apply').click()
  await page.locator('.ws-item-head').filter({ hasText: 'Machine Row' }).click()
  await button(page, 'Keep weight').click()
  await expect(active.locator('.ws-guide')).toHaveText('Weight kept.')
  await read(page)
  await page.reload()
  await button(page, /Resume workout/).click()
  await expect(active.locator('.ws-guide')).toHaveText('Weight kept.')
  await page.locator('.ws-item-head').filter({ hasText: 'Incline Dumbbell Press' }).click()
  await expect(active.locator('.ws-guide')).toHaveText('Increased by 1.25 kg.')
  await expect(active.locator('.ws-weight')).toContainText('33.25 kg')
})

test('replacing a lift starts its own history and blank exercise drafts cannot be saved', async ({ page }) => {
  await start(page)
  const active = page.locator('.ws-item.open')
  await active.getByRole('button', { name: 'Failed', exact: true }).click()
  await endEarly(page)
  await button(page, /Start workout/).click()
  await button(page, 'Workout A').click()
  await button(page, 'Edit workout').click()
  await button(page, 'Replace exercise').click()
  await button(page, 'Replace').click()
  const name = active.getByRole('textbox', { name: 'Name' })
  await expect(name).toBeFocused()
  await expect(name).toBeInViewport()
  await name.fill('   ')
  await button(page, 'Save changes').click()
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await name.fill('Machine chest press')
  await button(page, 'Save changes').click()
  await expect(active.locator('.ws-guide')).toContainText('No previous attempt')
  await active.getByRole('button', { name: 'Done', exact: true }).click()
  await endEarly(page)
  await button(page, /Progress Stats/).click()
  await expect(page.locator('.progress-row')).toHaveCount(2)
  await expect(button(page, /Machine chest press/)).toHaveAccessibleName(/0 kg · Done/)
  await button(page, /Incline Dumbbell Press/).click()
  await page.locator('.progress-latest-attempt').click()
  await expect(active.locator('.ws-item-head')).toContainText('Failed')
  await expect(active.locator('.ws-name')).toHaveText('Incline Dumbbell Press')
})

test('swapping a logged exercise requires explicitly clearing its result', async ({ page }) => {
  await button(page, /Start workout/).click()
  await button(page, 'Workout B').click()
  const cable = page.locator('.ws-item-head').filter({ hasText: 'Cable Fly' }).first()
  await cable.click()
  await page.locator('.ws-item.open').getByRole('button', { name: 'Failed', exact: true }).click()
  await cable.click()
  await button(page, 'Swap with Machine Fly').click()
  await button(page, 'Keep result').click()
  await expect(page.locator('.ws-head-title')).toContainText('1/6 logged')
  await button(page, 'Swap with Machine Fly').click()
  await button(page, 'Clear and swap').click()
  await expect(page.locator('.ws-head-title')).toContainText('0/6 logged')
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText('Machine Fly')
  await page.locator('.ws-item.open').getByRole('button', { name: 'Done', exact: true }).click()
  await endEarly(page)
  await button(page, /Progress Stats/).click()
  await expect(page.locator('.progress-row')).toHaveCount(1)
  await button(page, /Machine Fly/).click()
  await page.locator('.progress-latest-attempt').click()
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText('Machine Fly')
  await expect(page.locator('.ws-item.open .ws-item-head')).toContainText('Done')
})

async function saveExerciseAboveTimer(page: Page, delayBack = false) {
  await start(page)
  await button(page, 'Edit workout').click()
  await button(page, 'Add exercise').click()
  const name = page.locator('.ws-item.open .ex-name')
  await expect(name).toBeFocused()
  await expect(name).toBeInViewport()
  await button(page, 'Save changes').click()
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await name.fill('Lat pulldown')
  if (delayBack) {
    // Let the workout position its new row before the browser finishes closing the editor.
    await page.evaluate(() => {
      const back = history.back.bind(history)
      history.back = () => {
        history.back = back
        window.setTimeout(back, 150)
      }
      window.addEventListener('popstate', () => { document.body.dataset.editorClosed = 'true' }, { once: true })
    })
  }
  await button(page, 'Save changes').click()
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText('Lat pulldown')
  await button(page, /Rest timer Start/).click()
  if (delayBack) await expect(page.locator('body')).toHaveAttribute('data-editor-closed', 'true')
  await expect.poll(() => page.evaluate(() => {
    const buttons = document.querySelector('.ws-item.open .ws-result')!.getBoundingClientRect()
    const dock = document.querySelector('.ws-dock')!.getBoundingClientRect()
    return dock.top - buttons.bottom
  })).toBeGreaterThan(0)
  await expect(button(page, '+10s')).toBeInViewport({ ratio: 1 })
  await expect(button(page, 'Stop')).toBeInViewport({ ratio: 1 })
}

test('a newly saved exercise stays above the timer and its controls fit', async ({ page }) => {
  await saveExerciseAboveTimer(page)
})

test('a late Back event cannot hide saved exercise buttons behind the timer', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await saveExerciseAboveTimer(page, true)
})

test('old WebView can clone and start, changing a program without saving is harmless', async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(globalThis, 'structuredClone') })
  await page.reload()
  await button(page, /Program Workout plan/).click()
  await button(page, /Current program 2 days Active/).click()
  await button(page, /Workout A .*exercises/).first().click()
  await page.locator('.ws-edit-open').first().click()
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await name.fill('UNSAVED')
  await name.blur()
  expect(JSON.stringify(await read(page))).not.toContain('UNSAVED')
  await button(page, 'Cancel').click()
  await button(page, 'Discard').click()
  await page.reload()
  await start(page)
  expect(JSON.stringify(await read(page))).not.toContain('UNSAVED')
})

test('a stale tab never overwrites a workout, even when another exercise is expanded', async ({ page, context }) => {
  await start(page)
  const other = await context.newPage()
  await other.goto('/')
  await button(other, /Resume workout/).click()
  await expect(button(other, 'Edit workout')).toBeVisible()
  await expect(page.locator('.storage-warning')).toHaveCount(0)
  await page.locator('.ws-item.open').getByRole('button', { name: 'Done', exact: true }).click()
  await expect(other.locator('.storage-warning')).toContainText('Another tab')
  await other.locator('.ws-item.open').getByRole('button', { name: 'Failed', exact: true }).click()
  await other.reload()
  await expect(button(other, /Resume workout/)).toBeVisible()
  expect(JSON.stringify((await read(other)).sessions[0].groupEntries)).toContain('"result":"success"')
})

test('failed primary commit keeps the old workout and never claims reset succeeded', async ({ page }) => {
  await start(page)
  await button(page, 'Back').click()
  await button(page, /Settings Backups/).click()
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      const request = put.apply(this, args)
      if (this.name === 'state' && args[1] === 'snapshot') request.addEventListener('success', () => this.transaction.abort())
      return request
    }
  })
  await button(page, /Reset programs and history/).click()
  await button(page, 'Reset').click()
  await expect(page.getByRole('dialog')).toContainText('Could not save')
  expect((await read(page)).sessions).toHaveLength(1)
  await page.reload()
  await expect(button(page, /Resume workout/)).toBeVisible()
})

async function connectAccount(page: Page, known: boolean) {
  await page.evaluate(({ account, known }) => {
    if (known) localStorage.setItem('fitness-hub-v1-synced-account', account)
    localStorage.setItem('sb-jrsowjbxenkrmzzknnab-auth-token', JSON.stringify({
      access_token: 'test-token', refresh_token: 'test-refresh', token_type: 'bearer',
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: account, email: 'test@example.com' },
    }))
  }, { account, known })
  await page.reload()
}

test('read-only sign-in waits for data choice, cancels locally and keeps drafts and backup owners separate', async ({ page }) => {
  await start(page)
  const writes: string[] = []
  const version = new Date(Date.now() + 60_000).toISOString()
  let logoutScope = ''
  await page.route(api, route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/logout')) {
      logoutScope = url.searchParams.get('scope') ?? ''
      return route.fulfill({ status: 204 })
    }
    if (request.method() !== 'GET') writes.push(url.pathname)
    return route.fulfill({ json: url.pathname.endsWith('/app_state') ?
      { data: { sessions: [], restSeconds: 120 }, updated_at: version } : [] })
  })
  await connectAccount(page, false)
  const dialog = page.getByRole('dialog', { name: 'Choose data' })
  const dates = dialog.locator('.copy-summary')
  await expect(dates).toHaveText([/^Updated .*\d+:\d+:\d+/, /^Updated .*\d+:\d+:\d+/])
  expect(await dates.first().innerText()).not.toBe(await dates.last().innerText())
  await expect(dialog.locator('.choice.done')).toHaveCount(0)
  await button(page, 'Cancel and sign out').click()
  await expect.poll(() => logoutScope).toBe('local')
  expect(writes).toEqual([])
  await expect(button(page, /Resume workout/)).toBeVisible()
})

test('a different account revision is compared again before a device choice can commit', async ({ page }) => {
  await start(page)
  const version = new Date(Date.now() + 3_600_000).toISOString()
  let remoteVersion = version
  let patch: { date: string; filter: string[] } | null = null
  await page.route(api, route => {
    const request = route.request()
    const url = new URL(request.url())
    if (!url.pathname.endsWith('/app_state')) return route.fulfill({ json: [] })
    if (request.method() === 'PATCH') {
      patch = { date: request.postDataJSON().updated_at, filter: url.searchParams.getAll('updated_at') }
      return route.fulfill({ json: { updated_at: patch.date } })
    }
    return route.fulfill({ json: { data: { sessions: [], restSeconds: 120 }, updated_at: remoteVersion } })
  })
  await connectAccount(page, false)
  await expect(button(page, /Use this device/)).toBeVisible()
  remoteVersion = new Date(Date.parse(version) + 1_000).toISOString()
  await button(page, /Use this device/).click()
  await expect(button(page, /Use this device/)).toBeVisible()
  expect(patch).toBeNull()
  await button(page, /Use this device/).click()
  await expect.poll(() => patch).toBeTruthy()
  expect(Date.parse(patch!.date)).toBeGreaterThan(Date.parse(remoteVersion))
  expect(patch!.filter).toContain('eq.' + remoteVersion)
})

test('a damaged account is never silently replaced', async ({ page }) => {
  await start(page)
  let writes = 0
  await page.route(api, route => {
    const request = route.request()
    if (request.method() !== 'GET') writes++
    return route.fulfill({ json: request.url().includes('/app_state') ?
      { data: { sessions: 'broken' }, updated_at: new Date(1000).toISOString() } : [] })
  })
  await connectAccount(page, true)
  await button(page, /^Account/).click()
  await expect(button(page, 'Repair account data')).toBeVisible()
  expect(writes).toBe(0)
})

test('History resumes only the active workout and ending early locks it immediately', async ({ page }, info) => {
  await start(page)
  await page.locator('.ws-item.open').getByRole('button', { name: 'Failed', exact: true }).click()
  await button(page, 'Back').click()
  await expect(button(page, /Resume workout/)).toContainText('1 of 6 logged')
  await button(page, /History 1 workout/).click()
  await page.locator('.hist-open').click()
  await button(page, 'Resume workout').click()
  await expect(button(page, 'Edit workout')).toBeVisible()
  await button(page, 'End workout early').click()
  await button(page, 'End workout').click()
  await button(page, 'Review workout').click()
  await expect(page.locator('.ws-screen.readonly')).toBeVisible()
  await expect(page.getByText('Not logged', { exact: true })).toHaveCount(5)
  await expect(button(page, 'Edit workout')).toHaveCount(0)
  await page.locator('.ws-item-head').nth(1).click()
  await expect(page.locator('.ws-item.open .ws-weight')).not.toBeVisible()
  await expect(button(page, 'Done')).toHaveCount(0)
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 440 })
  const bottom = info.project.name === 'pixel-9-pro-xl' ? 24 : 0
  await expect.poll(async () => page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight)
    return innerHeight - document.querySelector('.ws-item:last-child')!.getBoundingClientRect().bottom
  })).toBeGreaterThan(bottom)
  await button(page, 'Back').click()
  await page.locator('.hist-open').click()
  await expect(button(page, 'View workout')).toBeVisible()
  await expect(button(page, 'Resume workout')).toHaveCount(0)
})

test('adding a workout is a draft and removing a named day preserves old attempts', async ({ page }) => {
  await start(page)
  await page.locator('.ws-item.open').getByRole('button', { name: 'Failed', exact: true }).click()
  await endEarly(page)
  await button(page, /Program Workout plan/).click()
  await button(page, /Current program 2 days Active/).click()
  await button(page, 'Add workout').click()
  const title = page.getByRole('textbox', { name: 'Workout name' })
  await expect(title).toHaveValue('Workout C')
  await button(page, 'Cancel').click()
  await expect(page.locator('.program-workout-row')).toHaveCount(2)
  await button(page, 'Add workout').click()
  await title.fill('Workout A')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Squat')
  await button(page, 'Save').click()
  await expect(page.getByRole('alert')).toHaveText('Use a different workout name.')
  await title.fill('Leg day')
  await button(page, 'Save').click()
  await expect(button(page, /Leg day 1 exercise Edit/)).toBeVisible()
  await button(page, /Workout A .* Edit/).click()
  await page.locator('.ws-edit-open').nth(1).click()
  await button(page, 'Set alternative').click()
  await expect(page.getByRole('dialog')).toContainText('stays visible')
  await page.getByRole('dialog', { name: 'Set alternative' }).getByRole('button', { name: 'Cancel' }).click()
  await button(page, 'Remove workout').click()
  await page.getByRole('dialog', { name: 'Remove Workout A?' }).getByRole('button', { name: 'Remove' }).click()
  await expect(page.locator('.program-workout-row')).toHaveCount(2)
  const saved = await read(page)
  expect(saved.programs[0].workoutIds).not.toContain('workout-a')
  expect(saved.sessions[0].workoutSnapshot.name).toBe('Workout A')
  await page.reload()
  await button(page, /Progress Stats/).click()
  await button(page, /Incline Dumbbell Press/).click()
  await expect(page.locator('.progress-latest-attempt')).toContainText('32 kg per hand · Failed')
})
