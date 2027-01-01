import { expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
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

test('large text fits inside the idle rest button on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addStyleTag({ content: 'html { font-size: 150% !important }' })
  await start(page)
  await page.locator('.ws-item-head').last().click()
  const timer = button(page, /Rest timer Start/)
  await expect(timer).toBeInViewport({ ratio: 1 })
  const fits = await timer.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    return Array.from(el.children).every(child => {
      const label = child.getBoundingClientRect()
      return label.top >= bounds.top && label.bottom <= bounds.bottom &&
        label.left >= bounds.left && label.right <= bounds.right
    })
  })
  expect(fits).toBe(true)
  await timer.click()
  await expect(button(page, 'Stop')).toBeInViewport({ ratio: 1 })
})

test('the rest bar animates without layout and resumes at the right time after visiting Progress', async ({ page }) => {
  await start(page)
  const now = new Date()
  await page.clock.setFixedTime(now)
  await button(page, /Rest timer Start/).click()
  const bar = page.locator('.ws-dock-bar i')
  const timer = await page.evaluate(() => JSON.parse(localStorage.getItem('fitness-hub-rest-timer')!))
  expect.soft(await bar.evaluate(el => getComputedStyle(el).transitionProperty)).toBe('transform')
  await button(page, 'Back').click()
  await button(page, /Progress Stats/).click()
  await page.clock.setFixedTime(new Date(timer.endsAt - 30_000))
  await button(page, 'Back to Home').click()
  await button(page, /Resume workout/).click()
  await expect(page.locator('.ws-dock-time strong')).toHaveText('0:30')
  await expect.poll(() => bar.evaluate(el =>
    el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width,
  )).toBeCloseTo(30 / timer.duration, 2)
  await button(page, '+10s').click()
  await expect(page.locator('.ws-dock-time strong')).toHaveText('0:40')
  await button(page, 'Stop').click()
  await expect(page.locator('.ws-dock-start')).toBeVisible()
})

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

test('ending early after the clock moves backwards keeps the result without inventing a duration', async ({ page }) => {
  await start(page)
  await button(page, 'Failed').click()
  const [session] = (await read(page)).sessions
  await page.clock.setFixedTime(new Date(session.createdAt - 300_000))
  await page.reload()
  await button(page, /Resume workout/).click()
  await button(page, 'End workout early').click()
  await button(page, 'End workout').click()
  await expect(button(page, 'Edit duration')).toHaveText('Set duration')
  await button(page, 'Home').click()
  await page.reload()
  await expect(button(page, /Start workout/)).toBeVisible()
  expect((await read(page)).sessions).toMatchObject([{
    id: session.id, createdAt: session.createdAt, finishedAt: session.createdAt + 1, endedEarly: true,
    groupEntries: session.groupEntries,
  }])
  await page.clock.setFixedTime(new Date(session.createdAt + 300_000))
  await button(page, /Progress Stats/).click()
  await expect(page.locator('.hist-stat strong').last()).toHaveText('—')
})

test('only recorded results count, and an empty workout can be discarded', async ({ page }) => {
  await start(page)
  const active = page.locator('.ws-item.open')
  await expect(active.locator('.ws-guide')).toHaveText('First attempt. Choose your weight.')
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
  await expect(active.locator('.ws-guide')).toHaveText('Last attempt failed. Repeat today.')
  await active.locator('.ws-guide').click()
  await button(page, 'Clear last result').click()
  await expect(button(page, 'Clear result')).toBeVisible()
})

async function checkWorkoutGuide(page: Page, full: string) {
  const guide = page.locator('.ws-item.open .ws-guide')
  await expect(guide).toHaveAccessibleName(full)
  await expect(guide).toHaveCSS('height', '48px')
  // System fonts differ on Linux and Windows. Require the exact full label whenever it fits.
  const fits = await guide.evaluate((el, label) => {
    const probe = document.createElement('span')
    probe.textContent = label
    probe.style.cssText = 'position: absolute; width: max-content; white-space: nowrap; visibility: hidden'
    el.append(probe)
    const enoughRoom = probe.offsetWidth <= el.querySelector('.ws-guide-line')!.clientWidth
    probe.remove()
    return enoughRoom
  }, full)
  await expect(guide).toHaveText(fits ? full : full.replace('Increased by ', '+').replace('Decreased by ', '−'))
  expect(await guide.evaluate(el => [el, ...el.querySelectorAll('span')].every(node =>
    node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight,
  ))).toBe(true)
}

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
  await expect(active.locator('.ws-guide')).toHaveText('Last attempt done. No increase.')
  await read(page)
  await page.reload()
  await button(page, /Resume workout/).click()
  await expect(active.locator('.ws-guide')).toHaveText('Last attempt done. No increase.')
  await page.locator('.ws-item-head').filter({ hasText: 'Incline Dumbbell Press' }).click()
  await checkWorkoutGuide(page, 'Last attempt done. Increased by 1.25 kg.')
  await expect(active.locator('.ws-weight')).toContainText('33.25 kg')
})

test('one-line streaks keep the full result and measure edits from the same weight after a restart', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const active = page.locator('.ws-item.open')
  const check = (text: string) => checkWorkoutGuide(page, text)
  await start(page)
  await check('First attempt. Choose your weight.')
  for (let i = 0; i < 3; i++) {
    if (i > 0) await button(page, 'Keep weight').click()
    await active.getByRole('button', { name: 'Done', exact: true }).click()
    await active.getByRole('button', { name: 'Failed', exact: true }).click()
    await endEarly(page)
    await button(page, /Start workout/).click()
    await button(page, 'Workout A').click()
  }
  await check('Last 3 attempts done. Increase today.')
  await button(page, 'Increase amount').click()
  await button(page, 'Apply').click()
  await check('Last 3 attempts done. Increased by 1.25 kg.')
  await button(page, 'Decrease weight').click()
  await check('Last 3 attempts done. No increase.')
  await button(page, 'Decrease weight').click()
  await check('Last 3 attempts done. Decreased by 1.25 kg.')
  await page.addStyleTag({ content: 'html { font-size: 125% !important }' })
  await check('Last 3 attempts done. Decreased by 1.25 kg.')
  await page.locator('.ws-item-head').filter({ hasText: 'Machine Row' }).click()
  await check('Last 3 attempts failed. Repeat today.')
  await button(page, 'Decrease weight').click()
  await check('Last 3 attempts failed. Decreased by 1.25 kg.')
  if (page.viewportSize()!.width === 360) await expect(active.locator('.ws-guide')).toHaveText('Last 3 attempts failed. −1.25 kg.')
  await read(page)
  await page.reload()
  await button(page, /Resume workout/).click()
  await check('Last 3 attempts failed. Decreased by 1.25 kg.')
  await button(page, 'Increase weight').click()
  await check('Last 3 attempts failed. Repeat today.')
  await active.locator('.ws-weight').click()
  await page.getByRole('spinbutton').fill('47.50')
  await button(page, 'Save').click()
  await check('Last 3 attempts failed. Increased by 1.25 kg.')
  await page.locator('.ws-item-head').filter({ hasText: 'Incline Dumbbell Press' }).click()
  await check('Last 3 attempts done. Decreased by 1.25 kg.')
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
  await expect(active.locator('.ws-guide')).toHaveText('First attempt. Choose your weight.')
  await active.getByRole('button', { name: 'Done', exact: true }).click()
  await endEarly(page)
  await button(page, /Progress Stats/).click()
  await expect(page.locator('.progress-row')).toHaveCount(2)
  await expect(page.locator('.progress-row small')).toHaveCount(0)
  await expect(button(page, /Machine chest press/)).toHaveAccessibleName(/0 kg · Done/)
  await button(page, /Incline Dumbbell Press/).click()
  await expect(page.locator('.progress-latest-attempt')).toHaveCount(0)
  await page.locator('.progress-attempt-list button').click()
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
  const attempt = page.locator('.progress-attempt-list button')
  await expect(attempt).toContainText('32 kg per hand')
  await expect(attempt.locator('.result-failed')).toHaveText('Failed')
})

async function syncedAccount(page: Page) {
  const record = { data: await read(page), updated_at: new Date(Date.now() - 60_000).toISOString() }
  const requests = { reads: 0, writes: 0, offline: false }
  await page.route(api, route => {
    if (requests.offline) return route.abort('internetdisconnected')
    const request = route.request()
    if (!request.url().includes('/app_state')) return route.fulfill({ json: [] })
    if (request.method() === 'GET') {
      requests.reads++
      return route.fulfill({ json: record })
    }
    expect(request.method()).toBe('PATCH')
    const body = request.postDataJSON()
    expect(new URL(request.url()).searchParams.getAll('updated_at')).toContain('eq.' + record.updated_at)
    record.updated_at = body.updated_at.replace('Z', '+00:00')
    record.data = body.data
    requests.writes++
    return route.fulfill({ json: { updated_at: record.updated_at } })
  })
  await connectAccount(page, false)
  await expect(page.locator('.sync-status.synced').first()).toBeVisible()
  return { record, requests }
}

test('checking an uploaded changed weight never asks to choose between identical copies', async ({ page }) => {
  const { record, requests } = await syncedAccount(page)
  await start(page)
  await page.locator('.ws-item.open .ws-stepbtn').last().click()
  const weight = await page.locator('.ws-item.open .ws-weight strong').innerText()
  expect(weight).not.toBe('32 kg')
  const id = 'incline-db-chest-press'
  await expect.poll(() => record.data.sessions[0]?.groupEntries[id].entries[id].weight).toBe(parseFloat(weight))
  const previous = { ...requests }
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => requests.reads).toBeGreaterThan(previous.reads)
  await button(page, 'Back').click({ timeout: 2500 })
  await expect(page.locator('.sync-status.synced').first()).toBeVisible()
  await expect(page.getByText('Choose data')).toHaveCount(0)
  await button(page, /Resume workout/).click()
  await expect(page.locator('.ws-item.open .ws-weight strong')).toHaveText(weight)
  expect(requests.writes).toBe(previous.writes)
  // A real, equal-timestamp difference must still prompt.
  record.data.sessions[0].groupEntries[id].entries[id].weight = 51
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(button(page, /Use account data/)).toBeVisible()
  expect(requests.writes).toBe(previous.writes)
})

test('a confirmed open workout can be edited offline and finished after a restart', async ({ page }) => {
  const { record, requests } = await syncedAccount(page)
  await start(page)
  await expect.poll(() => requests.writes).toBeGreaterThan(0)
  await button(page, 'Back').click()
  await expect(page.locator('.sync-status.synced').first()).toBeVisible()
  await button(page, /Resume workout/).click()
  requests.offline = true
  await button(page, 'Failed').click()
  const saved = await read(page)
  await page.reload()
  await button(page, /Resume workout/).click()
  await expect(page.locator('.ws-item-head').first()).toContainText('Failed')
  await page.locator('.ws-item.open .ws-stepbtn').last().click()
  await read(page)
  requests.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await button(page, 'Back').click()
  await expect(page.locator('.sync-status.synced').first()).toBeVisible()
  await button(page, /Resume workout/).click()
  await expect(page.locator('.ws-item-head').first()).toContainText('Failed')
  await endEarly(page)
  await expect.poll(() => record.data.sessions[0].finishedAt).toBeTruthy()
  expect(record.data.sessions[0].id).toBe(saved.sessions[0].id)
  expect(record.data.currentSessionByWorkout).toEqual({})
  await expect(page.getByText('Choose data')).toHaveCount(0)
})

test('a later start cannot silently overwrite a different open account workout', async ({ page }) => {
  const { record, requests } = await syncedAccount(page)
  const id = record.data.templates[1].groups[0].id
  record.data.currentSessionByWorkout = { 'workout-b': 'other-phone' }
  record.data.sessions = [{
    id: 'other-phone', workoutId: 'workout-b', createdAt: Date.now() - 5000,
    groupEntries: { [id]: { activeVariantId: id, entries: { [id]: { weight: 32, result: 'failure' } } } },
  }]
  record.updated_at = new Date(Date.now() - 2000).toISOString()
  const previous = requests.writes
  await start(page)
  await expect(button(page, /Use this device/)).toBeVisible()
  expect(requests.writes).toBe(previous)
  await button(page, /Use account data/).click()
  await expect(button(page, /Resume workout.*Workout B/)).toBeVisible()
  expect((await read(page)).sessions[0].id).toBe('other-phone')
})

async function seedPresses(page: Page, days: number[], result: 'success' | 'failure' = 'failure') {
  await page.evaluate(({ days, result }) => {
    const id = 'incline-db-chest-press'
    const sessions = days.map((age, n) => {
      const createdAt = Date.now() - age * 86_400_000
      const entry = { weight: age < 0 ? 90 : 32.25 - n, reps: 10, result: age < 0 ? 'success' : result, perHand: true }
      return {
        id: 'press-' + n, createdAt, finishedAt: createdAt + 3_600_000, workoutId: 'workout-a',
        groupEntries: { [id]: { activeVariantId: id, entries: { [id]: entry } } },
      }
    })
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
    localStorage.setItem('fitness-hub-v1-updated-at', String(Date.now()))
  }, { days, result })
  await page.reload()
  await expect(button(page, /History .*workout/)).toBeVisible()
}

test('History flags a future workout on the card and menu and still opens the record', async ({ page }) => {
  await seedPresses(page, [1, -1])
  await button(page, /History 2 workouts/).click()
  const future = page.locator('#hist-press-1')
  await expect(future.locator('.hist-ago')).toHaveText('Future date')
  await expect(page.locator('#hist-press-0 .hist-ago')).not.toHaveText('Future date')
  await future.locator('button').click()
  await expect(page.locator('.dialog-session-meta small')).toHaveText('Future date')
  await button(page, 'View workout').click()
  await expect(page.locator('.ws-item.open')).toContainText('90 kg')
})

test('Progress distinguishes an identically named replacement from its retired lift', async ({ page }) => {
  await seedPresses(page, [1])
  await button(page, /Start workout/).click()
  await button(page, 'Workout A').click()
  await button(page, 'Edit workout').click()
  await button(page, 'Replace exercise').click()
  await button(page, 'Replace').click()
  const active = page.locator('.ws-item.open')
  await active.getByRole('textbox', { name: 'Name' }).fill('Incline Dumbbell Press')
  await button(page, 'Save changes').click()
  await active.getByRole('button', { name: 'Done', exact: true }).click()
  await endEarly(page)
  await button(page, /Progress Stats/).click()
  await expect(page.locator('.progress-row small')).toHaveText(['Workout A', 'Workout A · Retired'])
  await button(page, /Incline Dumbbell Press .*Retired/).click()
  await expect(page.locator('.progress-attempt-list button')).toContainText('32.25 kg')
  await expect(page.locator('.progress-attempt-list .result-failed')).toHaveText('Failed')
})

test('changing the Progress period keeps a visible selection and forgets a filtered one', async ({ page }) => {
  await seedPresses(page, [1, 21, 140], 'success')
  await button(page, /Progress Stats/).click()
  await button(page, /Incline Dumbbell Press/).click()
  await button(page, 'Last 3 months').click()
  const chart = page.locator('.progress-chart')
  const row = page.locator('.progress-latest-main')
  await chart.press('Home')
  await expect(row).toContainText('31.25 kg')
  await page.getByText('View all 2 attempts').click()
  await button(page, 'Last 6 months').click()
  await expect(row).toContainText('31.25 kg')
  await expect(page.locator('.progress-attempts')).not.toHaveAttribute('open', '')
  await chart.press('Home')
  await expect(row).toContainText('30.25 kg')
  await button(page, 'Last 3 months').click()
  await expect(row).toContainText('32.25 kg')
  await button(page, 'Last 6 months').click()
  await expect(row).toContainText('32.25 kg')
})

test('a future record cannot supply the weight for a previous failed attempt', async ({ page }) => {
  await seedPresses(page, [1, -1])
  await button(page, /Start workout/).click()
  await button(page, /Workout A$/).click()
  await expect(page.locator('.ws-item.open')).toContainText('failed. Repeat today.')
  await expect(page.locator('.ws-item.open .ws-weight strong')).toHaveText('32.25 kg')
  await button(page, 'Failed').click()
  const saved = await read(page)
  expect(saved.sessions[0].groupEntries['incline-db-chest-press'].entries['incline-db-chest-press'].weight).toBe(32.25)
  expect(saved.sessions.find((s: { id: string }) => s.id === 'press-1').groupEntries['incline-db-chest-press'].entries['incline-db-chest-press'].weight).toBe(90)
})

test('changing measure keeps the selected eligible attempt', async ({ page }) => {
  await seedPresses(page, [1, 21], 'success')
  await button(page, /Progress Stats/).click()
  await button(page, /Incline Dumbbell Press/).click()
  await page.locator('.progress-chart').press('Home')
  const row = page.locator('.progress-latest-main')
  await expect(row).toContainText('31.25 kg')
  await button(page, 'Estimated 1RM').click()
  await expect(row).toContainText('Selected attempt')
  await button(page, 'Logged weight').click()
  await expect(row).toContainText('31.25 kg')
})

test('a skipped planned weight survives a discard until the lift is logged', async ({ page }) => {
  await seedPresses(page, [1])
  await button(page, /Program Workout plan/).click()
  await button(page, /Current program 2 days Active/).click()
  await button(page, /Workout A .* Edit/).click()
  await page.locator('.ws-edit-open').filter({ hasText: 'Incline Dumbbell Press' }).click()
  const kg = page.getByRole('spinbutton', { name: 'Weight (kg)' })
  await kg.fill('35')
  await kg.blur()
  await button(page, 'Save').click()
  await expect(button(page, /Workout A .* Edit/)).toBeVisible()
  await button(page, 'Back').click()
  await button(page, 'Back').click()
  for (const action of ['discard', 'skip', 'log']) {
    await button(page, /Start workout/).click()
    await button(page, /Workout A$/).click()
    await expect(page.locator('.ws-item.open .ws-weight strong')).toHaveText('35 kg')
    if (action === 'discard') {
      await button(page, 'End workout early').click()
      await button(page, 'Discard empty workout').click()
      await expect(button(page, /Start workout/)).toBeVisible()
    } else {
      if (action === 'skip') await page.locator('.ws-item-head').nth(1).click()
      await page.locator('.ws-item.open .ws-resultbtn.failed').click()
      await endEarly(page)
    }
    await page.reload()
  }
  await expect(button(page, /Start workout/)).toBeVisible()
  expect((await read(page)).templates[0].groups[0].variants[0].plannedWeight).toBeUndefined()
})

test('finishing the last row returns to the first skipped lift in place', async ({ page }) => {
  await start(page)
  await button(page, 'Done').click()
  await page.locator('.ws-item-head').last().click()
  await page.locator('.ws-item.open .ws-resultbtn.failed').click()
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText('Machine Row')
  await expect(page.locator('.ws-item-head').last()).toContainText('Failed')
})

test('two timer warnings cannot obscure the active row or push Stop outside the phone', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { androidBridge: {}, Capacitor: {
      nativeCallback: () => 1,
      PluginHeaders: [
        { name: 'App', methods: [{ name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'promise' }, { name: 'getInfo', rtype: 'promise' }] },
        { name: 'RestAlarm', methods: [{ name: 'schedule', rtype: 'promise' }, { name: 'cancel', rtype: 'promise' }] },
      ],
      nativePromise: async (_: string, method: string) => method === 'schedule'
        ? { scheduled: true, exact: false, notification: false } : {},
    } })
  })
  await page.reload()
  await start(page)
  await page.locator('.ws-item-head').last().click()
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText('Ab Wheel Rollout')
  await expect(page.locator('.ws-item.open .ws-resultbtn.done')).toBeInViewport({ ratio: 1 })
  await button(page, /Rest timer Start/).click()
  await expect(page.locator('.ws-dock-note')).toContainText('Allow notifications')
  await expect.poll(() => page.evaluate(() => {
    const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect()
    return Math.min(window.visualViewport!.width - rect('.ws-dock-cancel:not(.ws-dock-extend)').right,
      rect('.ws-dock').top - rect('.ws-item.open').bottom)
  })).toBeGreaterThanOrEqual(0)
  await button(page, 'Stop').click()
  await expect(page.locator('.ws-dock-note')).toHaveCount(0)
})

test('a long setup is readable without expanding the exercise name', async ({ page }) => {
  const data = await read(page)
  const lift = data.templates[0].groups[0].variants[0]
  lift.setup = 'Incline bench at 30°, top peg, handles level with upper chest'
  lift.name = 'Incline Dumbbell Press on Adjustable Bench with a very long name'
  await page.evaluate(data => localStorage.setItem('fitness-hub-v1', JSON.stringify(data)), data)
  await page.reload()
  await start(page)
  const setup = page.locator('.ws-item.open .ws-fact strong').first()
  await expect(setup).toHaveText(lift.setup)
  expect(await setup.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true)
  expect(await page.locator('.ws-item.open .ws-name').evaluate(el => getComputedStyle(el).textOverflow)).toBe('ellipsis')
})

test('an import oversized after snapshot migration leaves the previous history untouched', async ({ page }) => {
  await seedPresses(page, [1])
  const prior = await read(page)
  const { workoutSnapshot, ...base } = prior.sessions[0]
  const count = Math.ceil(11 * 1024 * 1024 / JSON.stringify(workoutSnapshot).length)
  const sessions = Array.from({ length: count }, (_, n) => ({ ...base, id: 'legacy-' + n }))
  const buffer = Buffer.from(JSON.stringify({ sessions }))
  expect(buffer.length).toBeLessThan(10 * 1024 * 1024)
  await button(page, /Settings Backups/).click()
  const picker = page.waitForEvent('filechooser')
  await button(page, /Restore from file/).click()
  await (await picker).setFiles({ name: 'older.json', mimeType: 'application/json', buffer })
  await expect(page.getByText(/too large.*after/i)).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  await expect(button(page, /History 1 workout/)).toBeVisible()
  expect((await read(page)).sessions).toEqual(prior.sessions)
})

test('a history already over 10 MiB can be saved intact in ordered standalone files', async ({ page }) => {
  test.slow()
  await seedPresses(page, [1])
  const { workoutSnapshot, ...base } = (await read(page)).sessions[0]
  const count = Math.ceil(11 * 1024 * 1024 / JSON.stringify(workoutSnapshot).length)
  await page.evaluate(({ base, count }) => {
    const sessions = Array.from({ length: count }, (_, n) => ({ ...base, id: 'legacy-' + n }))
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
    localStorage.setItem('fitness-hub-v1-updated-at', String(Date.now() + 1000))
  }, { base, count })
  await page.reload()
  await button(page, /Settings Backups/).click()
  await expect(page.getByText(/Over 10 MB/)).toBeVisible()
  const ids = []
  for (const part of [1, 2]) {
    const download = page.waitForEvent('download')
    await button(page, part === 1 ? /Save backup file/ : /Save part 2 of 2/).click()
    const file = await download
    expect(file.suggestedFilename()).toContain(`-part-${part}-of-2.json`)
    const buffer = await readFile(await file.path())
    expect(buffer.length).toBeLessThanOrEqual(10 * 1024 * 1024)
    const data = JSON.parse(buffer.toString())
    ids.push(...data.sessions.map((session: { id: string }) => session.id))
    expect(data.sessions[0].workoutSnapshot).toEqual(workoutSnapshot)
    const picker = page.waitForEvent('filechooser')
    await button(page, /Restore from file/).click()
    await (await picker).setFiles(await file.path())
    await expect(page.getByRole('dialog')).toContainText('Parts do not merge')
    await button(page, 'Cancel').click()
  }
  expect(ids).toEqual(Array.from({ length: count }, (_, n) => 'legacy-' + n))
})
