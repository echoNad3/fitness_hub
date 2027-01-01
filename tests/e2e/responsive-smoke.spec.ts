import { expect, type Page } from '@playwright/test'
import { test } from './phone'

const browserErrors = new WeakMap<Page, string[]>()

type HapticPattern = number | number[]

async function installHapticProbe(page: Page) {
  await page.addInitScript(() => {
    const target = window as typeof window & { __fitnessHubHaptics: HapticPattern[] }
    target.__fitnessHubHaptics = []
    Object.defineProperty(window.navigator, 'vibrate', {
      configurable: true,
      value: (pattern: HapticPattern) => {
        target.__fitnessHubHaptics.push(pattern)
        return true
      },
    })
  })
  await page.reload()
}

async function hapticCalls(page: Page) {
  return page.evaluate(async () =>
    (window as typeof window & { __fitnessHubHaptics: HapticPattern[] }).__fitnessHubHaptics,
  )
}

async function clearHapticCalls(page: Page) {
  await page.evaluate(async () => {
    (window as typeof window & { __fitnessHubHaptics: HapticPattern[] }).__fitnessHubHaptics = []
  })
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(async () => ({
    body: document.body.scrollWidth - document.body.clientWidth,
    document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }))
  expect(overflow.body).toBeLessThanOrEqual(1)
  expect(overflow.document).toBeLessThanOrEqual(1)
}

async function expectAlignedWeekdayLabels(page: Page) {
  const labels = page.locator('.hist-tracker-weekdays span')
  await expect(labels).toHaveCount(7)

  const todayIndex = await page.evaluate(async () => new Date().getDay())
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const expectedLabels = Array.from(
    { length: 7 },
    (_, offset) => dayNames[(todayIndex - offset + 7) % 7],
  )
  await expect(labels).toHaveText(expectedLabels)

  const centerOffsets = await page.evaluate(async () => {
    const headings = Array.from(document.querySelectorAll('.hist-tracker-weekdays span'))
    const firstWeek = Array.from(document.querySelectorAll('.hist-day')).slice(0, 7)
    return headings.map((heading, index) => {
      const headingBox = heading.getBoundingClientRect()
      const dayBox = firstWeek[index].getBoundingClientRect()
      return Math.abs(
        headingBox.left + headingBox.width / 2 - (dayBox.left + dayBox.width / 2),
      )
    })
  })
  expect(Math.max(...centerOffsets)).toBeLessThanOrEqual(0.5)
}

test.beforeEach(async ({ page }) => {
  // UI flows must not depend on GitHub's anonymous API rate limit.
  await page.route('**/android-release.json*', route => route.fulfill({
    json: { build: 77, publishedAt: 1_700_000_000_000 },
  }))
  const errors: string[] = []
  browserErrors.set(page, errors)
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('ERR_NETWORK_ACCESS_DENIED')) {
      errors.push(message.text())
    }
  })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await page.evaluate(async () => localStorage.clear())
  await page.reload()
})

test.afterEach(async ({ page }) => {
  expect(browserErrors.get(page) ?? []).toEqual([])
})

test('fresh installs use the exported starter program', async ({ page }) => {
  await expect.poll(() => page.evaluate(async () => (await import('/src/workoutStorage.ts')).getWorkoutDataRaw())).not.toBeNull()
  const starter = await page.evaluate(async () => {
    const stored = JSON.parse((await import('/src/workoutStorage.ts')).getWorkoutDataRaw() ?? '{}')
    return {
      sessions: stored.sessions,
      programs: stored.programs.map((program: { name: string; workoutIds: string[] }) => ({
        name: program.name,
        workoutIds: program.workoutIds,
      })),
      workouts: stored.templates.map((workout: {
        name: string
        groups: Array<{
          activeVariantId: string
          hidden?: boolean
          linkId?: string
          restSeconds: number
          variants: Array<{
            id: string
            name: string
            setup: string
            sets: number
            reps: number
            weight: number
            perHand: boolean
          }>
        }>
      }) => ({
        name: workout.name,
        exercises: workout.groups.map((group) => {
          const variant = group.variants.find((item) => item.id === group.activeVariantId)
          return [
            variant?.name,
            variant?.setup,
            variant?.sets,
            variant?.reps,
            variant?.weight,
            variant?.perHand,
            group.restSeconds,
            group.hidden ?? false,
            group.linkId ?? null,
          ]
        }),
      })),
    }
  })

  expect(starter).toEqual({
    sessions: [],
    programs: [{
      name: 'Current program',
      workoutIds: ['workout-a', 'workout-b'],
    }],
    workouts: [
      {
        name: 'Workout A',
        exercises: [
          ['Incline Dumbbell Press', '20°', 4, 8, 32, true, 110, false, null],
          ['Machine Row', '5-top', 4, 10, 46.25, false, 110, false, null],
          ['Cable Lateral Raise', 'bottom', 3, 15, 2.5, false, 80, false, null],
          ['Machine Preacher Curl', '6-top', 3, 12, 15, false, 80, false, null],
          ['Overhead Cable Extension', '18', 3, 12, 12.5, false, 80, false, null],
          ['Ab Wheel Rollout', '', 3, 10, 0, false, 80, false, null],
        ],
      },
      {
        name: 'Workout B',
        exercises: [
          ['Weighted Dip', '', 4, 8, 16.25, false, 110, false, null],
          ['Machine Lat Pulldown', '7-top', 4, 10, 46.25, false, 110, false, null],
          ['Dumbbell Overhead Press', '', 3, 8, 20, true, 80, false, null],
          ['Cable Fly', '16', 3, 12, 7.5, false, 80, false, 'link-chest-fly'],
          ['Machine Fly', '9', 3, 11, 10, false, 80, true, 'link-chest-fly'],
          ['Reverse Cable Fly', '22', 3, 12, 2.5, false, 80, false, 'link-reverse-fly'],
          ['Reverse Machine Fly', '3', 3, 11, 10, false, 80, true, 'link-reverse-fly'],
          ['Bulgarian Split Squat', '', 3, 10, 0, false, 80, false, null],
        ],
      },
    ],
  })
})

test('haptics follow the app interaction policy', async ({ page }) => {
  await installHapticProbe(page)
  await expect.poll(() => hapticCalls(page)).toEqual([])

  await page.getByRole('button', { name: /Settings Backups and other/ }).click()
  const tapTargets = await page.locator('.page-head .ws-back, .set-stepper button').evaluateAll((buttons) =>
    buttons.map((button) => {
      const rect = button.getBoundingClientRect()
      return { width: rect.width, height: rect.height }
    }),
  )
  expect(tapTargets.length).toBeGreaterThan(0)
  expect(tapTargets.every(({ width, height }) => width >= 48 && height >= 48)).toBe(true)
  await page.getByRole('button', { name: /Recovery copies/ }).click()
  await page.getByRole('button', { name: 'Create copy now' }).click()
  await expect(page.getByRole('dialog', { name: 'Recovery copies' }).getByText('Recovery copy created.', { exact: true })).toBeVisible()
  await expect.poll(() => hapticCalls(page)).toEqual([28])
  await clearHapticCalls(page)
  await page.getByRole('button', { name: 'Create copy now' }).click()
  await expect(page.getByRole('dialog', { name: 'Recovery copies' }).getByText('A saved copy already matches.', { exact: true })).toBeVisible()
  expect(await hapticCalls(page)).toEqual([])
  await page.getByRole('dialog', { name: 'Recovery copies' }).getByRole('button', { name: 'Close' }).click()
  await page.locator('.page-head').getByRole('button', { name: 'Back' }).click()

  await page.getByRole('button', { name: /Progress Stats and exercises/ }).click()
  await page.getByRole('button', { name: 'All history' }).click()
  expect(await hapticCalls(page)).toEqual([])
  await page.getByRole('button', { name: 'Last 3 months' }).click()
  expect(await hapticCalls(page)).toEqual([10])

  await clearHapticCalls(page)
  await page.locator('.page-head').getByRole('button', { name: 'Back' }).click()
  await page.locator('.home-bottom-tiles .home-tile').filter({ hasText: 'Program' }).click()
  await page.getByRole('button', { name: /Current program 2 days Active/ }).click()
  await page.getByRole('button', { name: /Workout B .* Edit/ }).click()
  await page.getByRole('button', { name: 'Remove workout' }).click()
  expect(await hapticCalls(page)).toEqual([])
  await page.getByRole('dialog', { name: 'Remove Workout B?' }).getByRole('button', { name: 'Remove' }).click()
  await expect.poll(() => hapticCalls(page)).toEqual([28])

  await page.locator('.page-head').getByRole('button', { name: 'Back' }).click()
  await page.locator('.page-head').getByRole('button', { name: 'Back' }).click()
  await page.getByRole('button', { name: /Start workout/ }).click()
  await page.getByRole('button', { name: /Up next Workout A/ }).click()
  await clearHapticCalls(page)
  await page.getByRole('button', { name: /Rest timer Start/ }).click()
  expect(await hapticCalls(page)).toEqual([28])

  await page.evaluate(async () => {
    localStorage.setItem('fitness-hub-rest-timer', JSON.stringify({
      endsAt: Date.now() + 2_000,
      duration: 2,
    }))
  })
  await page.reload()
  await page.waitForTimeout(500)
  expect(await hapticCalls(page)).toEqual([])
  await expect.poll(() => hapticCalls(page), { timeout: 4_000 }).toEqual([[5000]])
})

test('touching a Home tile only enters pull-to-refresh after downward movement', async ({ page }) => {
  const tile = page.getByRole('button', { name: /Progress Stats/ })
  const pulling = await tile.evaluate(async el => {
    const touch = (type: string, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: [{ clientY }] })
      el.dispatchEvent(event)
    }
    touch('touchstart', 100)
    await new Promise(requestAnimationFrame)
    const onTap = el.closest('.home')!.classList.contains('pulling')
    touch('touchmove', 140)
    await new Promise(requestAnimationFrame)
    const onPull = el.closest('.home')!.classList.contains('pulling')
    touch('touchcancel', 140)
    return [onTap, onPull]
  })
  expect(pulling).toEqual([false, true])
  await tile.click()
  await expect(page.locator('.progress-filters')).toBeVisible()
})

test('main menu refreshes Android update info when returning or pulling down', async ({ page }) => {
  let latestBuild = 80
  await page.route('**/android-release.json*', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ build: latestBuild, publishedAt: Date.now() }),
    })
  })
  await page.reload()

  const androidTile = page.getByRole('button', { name: /Android Build/ })
  await expect(androidTile).toContainText('Build 80 available')

  latestBuild = 81
  await page.getByRole('button', { name: /Settings Backups and other/ }).click()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(androidTile).toContainText('Build 81 available')

  latestBuild = 82
  const restingContentTop = await page.locator('.home-pull-content').evaluate((content) => content.getBoundingClientRect().top)
  await page.evaluate(async () => {
    window.scrollTo({ top: 0 })
    const home = document.querySelector('.home')
    if (!home) throw new Error('Home screen is missing')
    const dispatchTouch = (type: string, clientY: number, active: boolean) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: active ? [{ clientY }] : [] })
      home.dispatchEvent(event)
    }
    dispatchTouch('touchstart', 20, true)
    dispatchTouch('touchmove', 280, true)
  })
  await expect(page.getByRole('status', { name: 'Release to refresh' })).toBeVisible()
  await expect(page.locator('.home')).toHaveClass(/pulling/)
  await expect(page.locator('.home-refresh-glyph')).toBeVisible()
  await expect(page.locator('.home-refresh-glyph')).toHaveAttribute('style', 'transform: rotate(360deg);')
  await expect(page.locator('.home-refresh')).toHaveCSS('border-radius', '10px')
  await expect(page.locator('.home-refresh')).toHaveCSS('box-shadow', 'none')
  const pulledContentTop = await page.locator('.home-pull-content').evaluate((content) => content.getBoundingClientRect().top)
  const pulledContentOffset = await page.locator('.home-pull-content').evaluate((content) =>
    new DOMMatrix(getComputedStyle(content).transform).m42,
  )
  const pulledIndicatorOffset = await page.locator('.home-refresh').evaluate((indicator) =>
    new DOMMatrix(getComputedStyle(indicator).transform).m42,
  )
  expect(pulledContentTop - restingContentTop).toBeGreaterThan(60)

  await page.evaluate(async () => {
    const home = document.querySelector('.home')
    if (!home) throw new Error('Home screen is missing')
    const event = new Event('touchend', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', { value: [] })
    home.dispatchEvent(event)
  })
  await expect(page.getByRole('status', { name: 'Refreshing' })).toBeVisible()
  await expect(page.locator('.home-refresh-glyph')).toBeVisible()
  await expect(page.locator('.home-refresh-glyph')).toHaveAttribute('style', 'transform: rotate(360deg);')
  await expect(page.locator('.home-refresh-glyph > svg')).toHaveCSS('animation-name', 'home-refresh-spin')
  const refreshingContentOffset = await page.locator('.home-pull-content').evaluate((content) =>
    new DOMMatrix(getComputedStyle(content).transform).m42,
  )
  const refreshingIndicatorOffset = await page.locator('.home-refresh').evaluate((indicator) =>
    new DOMMatrix(getComputedStyle(indicator).transform).m42,
  )
  expect(refreshingContentOffset).toBeCloseTo(pulledContentOffset, 1)
  expect(refreshingIndicatorOffset).toBeCloseTo(pulledIndicatorOffset, 1)
  await expect(androidTile).toContainText('Build 82 available')
  await expect(page.getByRole('status', { name: 'Refreshing' })).toHaveCount(0)
  await expect.poll(async () => {
    const settledContentOffset = await page.locator('.home-pull-content').evaluate((content) =>
      new DOMMatrix(getComputedStyle(content).transform).m42,
    )
    return Math.abs(settledContentOffset)
  }).toBeLessThanOrEqual(0.5)
})

test('home, dialogs, settings, and workout stay usable on phone layouts', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Fitness Hub' })).toBeVisible()
  await expect(page.locator('.home-logo img')).toHaveAttribute('src', /logo-mark\.svg$/)
  const homeBrandMetrics = await page.locator('.home-top').evaluate((header) => {
    const heading = header.querySelector<HTMLElement>('.home-heading')?.getBoundingClientRect()
    const logo = header.querySelector<HTMLElement>('.home-logo')?.getBoundingClientRect()
    if (!heading || !logo) throw new Error('Home branding is missing')
    return {
      logoAfterHeading: logo.left > heading.left,
      logoHeight: Math.round(logo.height),
      headingHeight: Math.round(heading.height),
      rightGap: Math.round(header.getBoundingClientRect().right - logo.right),
    }
  })
  expect(homeBrandMetrics.logoAfterHeading).toBe(true)
  expect(homeBrandMetrics.logoHeight).toBe(35)
  expect(homeBrandMetrics.logoHeight).toBeLessThan(homeBrandMetrics.headingHeight)
  expect(homeBrandMetrics.rightGap).toBe(0)
  const androidTile = page.getByRole('button', { name: /Android (?:Build|Download)/ })
  await expect(androidTile).toBeVisible()
  await expect(page.locator('.home-tile-text > span')).toHaveText([
    'History',
    'Progress',
    'Program',
    'Settings',
    'Account',
    'Android',
  ])
  await expect(page.getByRole('button', { name: /Program Workout plan/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Settings Backups and other/ })).toBeVisible()
  await expectNoHorizontalOverflow(page)

  const tileHeights = await page.locator('.home-tile').evaluateAll((tiles) =>
    tiles.map((tile) => Math.round(tile.getBoundingClientRect().height * 10) / 10),
  )
  expect(new Set(tileHeights).size).toBe(1)
  const clippedTitles = await page.locator('.home-tile-text > span').evaluateAll((titles) =>
    titles.filter((title) => title.scrollWidth > title.clientWidth + 1).map((title) => title.textContent),
  )
  expect(clippedTitles).toEqual([])

  await androidTile.click()
  await expect(page.getByRole('dialog', { name: 'Android app' })).toContainText('Download Android app')
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: 'Close', exact: true }).click()

  await page.getByRole('button', { name: /Account Sign in/ }).click()
  const signIn = page.getByRole('dialog', { name: 'Sign in' })
  const accountTargets = signIn.locator('.pw-toggle, .auth-switch')
  await expect(accountTargets).toHaveCount(3)
  expect(await accountTargets.evaluateAll(buttons =>
    buttons.every(button => button.clientWidth >= 48 && button.clientHeight >= 48),
  )).toBe(true)
  await signIn.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: /Settings Backups and other/ }).click()
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await expect(page.getByRole('button', { name: 'Save backup file', exact: true })).toContainText('Programs and workout history')
  await expect(page.getByRole('button', { name: 'Restore from file', exact: true })).toContainText('Replace app data')

  await page.getByRole('button', { name: /Recovery copies/ }).click()
  await expect(page.getByRole('dialog', { name: 'Recovery copies' })).toBeVisible()
  await expect(page.getByText('Sign in to sync across devices.')).toBeVisible()
  await page.getByRole('button', { name: 'Create copy now' }).click()
  const manualCopy = page.getByRole('button', { name: /Manual copy/ })
  await expect(manualCopy).toBeVisible()
  await expect(manualCopy).toContainText('Protected')
  await manualCopy.click()
  await expect(page.getByRole('dialog', { name: 'Recovery copy' })).toBeVisible()
  await expect(page.getByText('Protected until deleted')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Already current' })).toBeDisabled()
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: 'Delete copy' }).click()
  await expect(page.getByRole('dialog', { name: 'Delete recovery copy?' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  const recoveryDetail = page.getByRole('dialog', { name: 'Recovery copy' })
  await expect(recoveryDetail).toBeVisible()
  await recoveryDetail.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('dialog', { name: 'Recovery copies' }).getByRole('button', { name: 'Close', exact: true }).click()
  await page.locator('.page-head').getByRole('button', { name: 'Back', exact: true }).click()

  await page.getByRole('button', { name: /Start workout/ }).click()
  await page.getByRole('button', { name: /Up next Workout A/ }).click()
  await expect(page.getByRole('region', { name: 'Workout A exercises' })).toBeVisible()
  await expectNoHorizontalOverflow(page)

  const attemptGuidance = page.locator('.ws-guide').first()
  await expect(attemptGuidance).toHaveText('First attempt. Choose your weight.')
  await expect(attemptGuidance).toHaveCSS('min-height', '48px')
  await attemptGuidance.click()
  const attemptDialog = page.getByRole('dialog', { name: 'Last attempt' })
  await expect(attemptDialog.getByRole('button', { name: 'No attempt' })).toBeVisible()
  await attemptDialog.getByRole('button', { name: 'Cancel', exact: true }).click()

  await page.locator('.ws-item-head').nth(3).click()
  await page.locator('.ws-item.open .ws-guide').click()
  await attemptDialog.getByRole('button', { name: 'Done' }).click()
  const apply = page.getByRole('button', { name: 'Apply', exact: true })
  await expect(apply).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Keep weight', exact: true })).not.toHaveClass(/\bfailed\b/)
  await page.getByRole('button', { name: 'Increase amount' }).click()
  await expect(apply).toBeEnabled()
  await page.getByRole('button', { name: 'Decrease amount' }).click()
  await expect(apply).toBeDisabled()
  await page.locator('.ws-item-head').first().click()

  await page.getByRole('button', { name: 'Edit workout' }).click()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add exercise' })).toBeVisible()
  const openEditor = page.locator('.ws-item.editing.open')
  await expect(openEditor.locator('.ex-muscles').getByRole('button')).toHaveText([
    'Chest',
    'Back',
    'Shoulders',
    'Triceps',
    'Biceps',
    'Core',
    'Legs',
  ])
  const selectedMuscle = openEditor.locator('.ex-muscle.sel')
  await expect(selectedMuscle).toHaveCSS('color', 'rgb(244, 245, 248)')
  const selectedMuscleColors = await selectedMuscle.evaluate((element) => {
    const styles = getComputedStyle(element)
    return {
      background: styles.backgroundColor,
      border: styles.borderColor,
      muscle: styles.getPropertyValue('--muscle-color').trim(),
    }
  })
  expect(selectedMuscleColors.muscle).toBe('#955a6d')
  expect(selectedMuscleColors.background).toMatch(/(?:0\.22\)|, 0\.22\))/)
  expect(selectedMuscleColors.border).toMatch(/(?:0\.47\)|, 0\.47\))/)
  await expectNoHorizontalOverflow(page)
})

test('JSON backups download and can be selected repeatedly before a confirmed import', async ({ page }) => {
  await page.getByRole('button', { name: /Settings Backups and other/ }).click()

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: /Save backup file/ }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^fitness-hub-backup-\d{4}-\d{2}-\d{2}\.json$/)
  const downloadPath = await download.path()
  expect(downloadPath).not.toBeNull()
  const downloaded = JSON.parse(await (await import('node:fs/promises')).readFile(downloadPath!, 'utf8'))
  expect(Array.isArray(downloaded.sessions)).toBe(true)
  await expect(page.getByText('Backup download started.')).toBeVisible()

  const backup = {
    name: 'fitness-hub-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ sessions: [], restSeconds: 123 })),
  }

  const chooseFirst = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /Restore from file/ }).click()
  await (await chooseFirst).setFiles(backup)
  const firstPrompt = page.getByRole('dialog', { name: 'Import this backup?' })
  await expect(firstPrompt).toContainText('A protected copy is saved first.')
  await firstPrompt.getByRole('button', { name: 'Cancel' }).click()

  // Selecting the same file again must still fire after a cancelled import.
  const chooseAgain = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /Restore from file/ }).click()
  await (await chooseAgain).setFiles(backup)
  await page.getByRole('dialog', { name: 'Import this backup?' }).getByRole('button', { name: 'Import' }).click()
  await expect(page.getByRole('dialog', { name: 'Import this backup?' })).toHaveCount(0)
  await expect(page.getByText('Backup imported.')).toBeVisible()
  await expect.poll(() => page.evaluate(async () => JSON.parse((await import('/src/workoutStorage.ts')).getWorkoutDataRaw() ?? '{}').restSeconds)).toBe(123)
  await expectNoHorizontalOverflow(page)
})

test('numeric workout controls do not overlap and blank weight cannot erase a saved weight', async ({ page }, testInfo) => {
  await page.getByRole('button', { name: /Start workout/ }).click()
  await page.getByRole('button', { name: /Up next Workout A/ }).click()
  await expect(page.locator('.ws-name').first()).toHaveCSS('text-overflow', 'ellipsis')
  const weight = page.locator('.ws-item.open .ws-weight')
  await expect(weight).toContainText('32')
  await weight.click()
  const dialog = page.getByRole('dialog', { name: 'Edit weight' })
  const input = dialog.getByRole('spinbutton', { name: 'Weight (kg) per hand' })
  await input.fill('')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await expect(dialog.getByRole('alert')).toContainText('Enter a weight')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(weight).toContainText('32')
  await weight.click()
  await input.fill('-1')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await input.fill('0')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(weight.locator('strong')).toHaveText('0 kg')
  await page.getByRole('button', { name: 'Edit workout' }).click()
  const editor = page.locator('.ws-item.editing.open')
  await expect(editor.getByRole('spinbutton', { name: 'Sets', exact: true })).toBeVisible()
  // The editor rises into place. Measuring during its fractional translation can make
  // Chromium report a 48 px control as 47.99997 px, even though its layout never shrank.
  await editor.evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished))
  })
  const boxes = await editor.locator('.set-stepper button, .set-stepper input, .ex-segment button').evaluateAll((controls) =>
    controls.map((control) => { const r = control.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }),
  )
  // Two sets/reps steppers, the rest time stepper and the weight type buttons.
  expect(boxes).toHaveLength(6 + 4 + 2)
  for (let i = 0; i < boxes.length; i++) {
    expect(boxes[i].width).toBeGreaterThanOrEqual(48)
    expect(boxes[i].height).toBeGreaterThanOrEqual(48)
    for (const other of boxes.slice(i + 1)) {
      expect(boxes[i].right <= other.x || other.right <= boxes[i].x || boxes[i].bottom <= other.y || other.bottom <= boxes[i].y).toBe(true)
    }
  }
  const sets = editor.getByRole('spinbutton', { name: 'Sets', exact: true })
  await sets.fill('7')
  await sets.press('Enter')
  await expect(sets).toHaveValue('7')
  await sets.fill('')
  await sets.press('Enter')
  await expect(editor.getByRole('alert')).toBeVisible()
  await expect(sets).toHaveValue('7')
  await editor.getByRole('button', { name: 'Increase sets' }).click()
  await expect(sets).toHaveValue('8')
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('editor.png'), fullPage: true })
})

test('workouts can end early or complete with clear return-home feedback', async ({ page }) => {
  await page.getByRole('button', { name: /Start workout/ }).click()
  await page.getByRole('button', { name: /Up next Workout A/ }).click()

  await expect(page.getByRole('button', { name: 'End workout early' })).toBeVisible()
  await expect(page.locator('.ws-list + .ws-end-workout')).toBeVisible()
  await expect(page.locator('.ws-head-actions').getByRole('button')).toHaveCount(1)
  const endingActionSizes = await page.evaluate(async () => {
    const early = document.querySelector('.ws-end-workout')?.getBoundingClientRect()
    const timer = document.querySelector('.ws-dock-start')?.getBoundingClientRect()
    return early && timer
      ? { widthDifference: Math.abs(early.width - timer.width), heightDifference: Math.abs(early.height - timer.height) }
      : null
  })
  expect(endingActionSizes).not.toBeNull()
  expect(endingActionSizes?.widthDifference).toBeLessThanOrEqual(0.5)
  expect(endingActionSizes?.heightDifference).toBeLessThanOrEqual(0.5)
  await page.getByRole('button', { name: 'End workout early' }).click()
  const earlyConfirm = page.getByRole('dialog', { name: 'End workout early?' })
  await expect(earlyConfirm).toBeVisible()
  await expect(earlyConfirm).toContainText('Your workout and elapsed time will be saved.')
  await expectNoHorizontalOverflow(page)
  await earlyConfirm.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: 'End workout early' }).click()
  await page.getByRole('dialog', { name: 'End workout early?' }).getByRole('button', { name: 'End workout' }).click()
  let earlySummary = page.getByRole('dialog', { name: 'Ended early' })
  await expect(earlySummary).toBeVisible()
  await expect(earlySummary.locator('.workout-summary-copy > span').first()).toHaveText(/0\/\d+ logged/)
  const flagCenters = await earlySummary.locator('.workout-summary-icon svg').evaluate((icon) => {
    const iconBox = icon.getBoundingClientRect()
    const circleBox = icon.parentElement?.getBoundingClientRect()
    const drawing = (icon as SVGGraphicsElement).getBBox()
    return {
      drawingCenter: drawing.x + drawing.width / 2,
      viewBoxCenter: icon.viewBox.baseVal.width / 2,
      renderedCenter: iconBox.left + iconBox.width / 2,
      circleCenter: circleBox ? circleBox.left + circleBox.width / 2 : Number.NaN,
    }
  })
  expect(Math.abs(flagCenters.drawingCenter - flagCenters.viewBoxCenter)).toBeLessThanOrEqual(0.01)
  expect(Math.abs(flagCenters.renderedCenter - flagCenters.circleCenter)).toBeLessThanOrEqual(0.5)
  await expectNoHorizontalOverflow(page)
  const earlyDurationAction = earlySummary.getByRole('button', { name: 'Edit duration' })
  await expect(earlyDurationAction).toContainText('1 min')
  const earlyDurationStyle = await earlyDurationAction.evaluate((button) => {
    const style = getComputedStyle(button)
    return {
      borderBottomStyle: style.borderBottomStyle,
      textDecorationLine: style.textDecorationLine,
      minHeight: style.minHeight,
    }
  })
  expect(earlyDurationStyle.borderBottomStyle).toBe('none')
  expect(earlyDurationStyle.textDecorationLine).toBe('none')
  expect(earlyDurationStyle.minHeight).toBe('48px')
  await earlyDurationAction.click()
  const durationEditor = page.getByRole('dialog', { name: 'Edit duration' })
  for (const label of ['Decrease duration', 'Increase duration']) {
    const button = durationEditor.getByRole('button', { name: label })
    await expect(button).toHaveCSS('width', '48px')
    await expect(button).toHaveCSS('height', '48px')
  }
  await expect(durationEditor.getByRole('spinbutton', { name: 'Duration hours' })).toHaveValue('0')
  await expect(durationEditor.getByRole('spinbutton', { name: 'Duration minutes' })).toHaveValue('10')
  await durationEditor.getByRole('spinbutton', { name: 'Duration minutes' }).fill('45')
  await durationEditor.getByRole('button', { name: 'Save' }).click()
  earlySummary = page.getByRole('dialog', { name: 'Ended early' })
  await expect(earlySummary.getByRole('button', { name: 'Edit duration' })).toContainText('45 min')
  await earlySummary.getByRole('button', { name: 'Home' }).click()

  await expect(page.getByRole('heading', { name: 'Fitness Hub' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Resume workout/ })).toHaveCount(0)
  await page.getByRole('button', { name: /History 1 workout/ }).click()
  await expect(page.locator('.hist-chip.ended-early')).toContainText('Ended early')
  await expect(page.locator('.hist-card').first().locator('.hist-main small').first()).toContainText('45 min')
  await expectAlignedWeekdayLabels(page)
  await expectNoHorizontalOverflow(page)

  await page.locator('.hist-card').first().getByRole('button').click()
  const endedEarlyOptions = page.getByRole('dialog', { name: 'Workout A' })
  await expect(endedEarlyOptions.getByRole('button', { name: 'View workout' })).toBeVisible()
  await expect(endedEarlyOptions.getByRole('button', { name: 'Resume workout' })).toHaveCount(0)
  await expect(endedEarlyOptions.getByRole('button', { name: 'Edit duration' })).toBeVisible()
  await page.getByRole('dialog', { name: 'Workout A' }).getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Back', exact: true }).click()

  await page.getByRole('button', { name: /Start workout/ }).click()
  await page.getByRole('button', { name: /Up next Workout B/ }).click()
  const exerciseCount = await page.locator('.ws-list > .ws-item').count()
  expect(exerciseCount).toBeGreaterThan(0)
  for (let index = 0; index < exerciseCount; index += 1) {
    await page.locator('.ws-item.open').getByRole('button', { name: 'Done', exact: true }).click()
  }

  const completeSummary = page.getByRole('dialog', { name: 'Workout complete' })
  await expect(completeSummary).toBeVisible()
  await expect(completeSummary.locator('.workout-summary-copy > span').first()).toHaveText(`${exerciseCount}/${exerciseCount} logged`)
  await expect(completeSummary.getByRole('button', { name: 'Edit duration' })).toContainText('1 min')
  await expect(completeSummary.locator('.workout-summary-burst')).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
  await completeSummary.getByRole('button', { name: 'Edit duration' }).click()
  await expect(page.getByRole('dialog', { name: 'Edit duration' })).toBeVisible()
  await page.getByRole('dialog', { name: 'Edit duration' }).getByRole('button', { name: 'Cancel' }).click()
  await expect(completeSummary).toBeVisible()
  await completeSummary.getByRole('button', { name: 'Home' }).click()

  await page.getByRole('button', { name: /History 2 workouts/ }).click()
  await expect(page.locator('.hist-chip.done')).toHaveText('Completed')
  await expect(page.locator('.hist-chip.ended-early')).toContainText('Ended early')
  const completedCard = page.locator('.hist-card').filter({ has: page.locator('.hist-chip.done') })
  await completedCard.getByRole('button').click()
  const completedOptions = page.getByRole('dialog', { name: 'Workout B' })
  await expect(completedOptions.getByRole('button', { name: 'View workout' })).toBeVisible()
  await expect(completedOptions.getByRole('button', { name: 'Resume workout' })).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('programs can be built, edited, activated, and deleted safely', async ({ page }) => {
  await page.getByRole('button', { name: /Program Workout plan/ }).click()
  await expect(page.getByRole('heading', { name: 'Programs' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Current program 2 days Active/ })).toBeVisible()

  await page.getByRole('button', { name: 'New program' }).click()
  const newProgram = page.getByRole('dialog', { name: 'New program' })
  const fieldStyles = await newProgram.locator('.ex-field > span').evaluateAll(labels =>
    labels.map(label => {
      const { fontSize, fontWeight, color, textTransform } = getComputedStyle(label)
      return { fontSize, fontWeight, color, textTransform }
    }),
  )
  expect(fieldStyles).toHaveLength(2)
  expect(fieldStyles[1]).toEqual(fieldStyles[0])
  await newProgram.getByRole('textbox', { name: 'Name' }).fill('Three day')
  await newProgram.getByRole('button', { name: '3', exact: true }).click()
  await newProgram.getByRole('button', { name: 'Create' }).click()

  await expect(page.getByRole('heading', { name: 'Three day' })).toBeVisible()
  await expect(page.locator('.program-workout-row')).toHaveText(['Workout ASet up', 'Workout BSet up', 'Workout CSet up'])
  await page.getByRole('button', { name: /Workout A Set up/ }).click()
  await page.getByRole('textbox', { name: 'Workout name' }).fill('Workout Push')
  const exerciseName = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(exerciseName).toHaveValue('')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Enter an exercise name.')).toBeVisible()
  await exerciseName.fill('Bench press')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: /Workout Push 1 exercise Edit/ })).toBeVisible()
  await page.getByRole('button', { name: 'Use program' }).click()

  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('button', { name: /Three day 3 days Active/ })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('button', { name: /Program Three day/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Start workout Up next · Workout Push/ })).toBeVisible()
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await page.getByRole('button', { name: 'Program: Three day' }).click()
  const picker = page.getByRole('dialog', { name: 'Program' })
  await expect(picker.locator('.progress-picker-option.selected')).toHaveText('Three day')
  await expect(picker.getByRole('button', { name: 'Three day' })).toHaveAttribute('aria-pressed', 'true')
  await picker.getByRole('button', { name: 'All programs' }).click()
  await expect(page.getByRole('button', { name: 'Program: All programs' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to Home' }).click()
  await page.getByRole('button', { name: /Program Three day/ }).click()
  await page.getByRole('button', { name: /Three day 3 days Active/ }).click()
  await page.getByRole('button', { name: 'Delete program' }).click()
  const deleteProgram = page.getByRole('dialog', { name: 'Delete program?' })
  await expect(deleteProgram).toContainText('Its workout setup will be removed.')
  await deleteProgram.getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByRole('button', { name: /Current program 2 days Active/ })).toBeVisible()

  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('button', { name: /Settings Backups and other/ }).click()
  await page.getByRole('button', { name: /Recovery copies/ }).click()
  const programRecovery = page.getByRole('button', { name: /Before program change/ }).first()
  await expect(programRecovery).toBeVisible()
  await expect(programRecovery).toContainText('Replaced automatically')
  await expectNoHorizontalOverflow(page)
})

test('renaming current templates leaves historic workout names unchanged', async ({ page }) => {
  await page.evaluate(async () => {
    const createdAt = Date.now() - 24 * 60 * 60 * 1000
    localStorage.setItem('fitness-hub-v1', JSON.stringify({
      sessions: [{
        id: 'historic-name',
        workoutId: 'workout-a',
        createdAt,
        finishedAt: createdAt + 60 * 60 * 1000,
        groupEntries: {},
      }],
    }))
  })
  await page.reload()

  await page.getByRole('button', { name: /Program Workout plan/ }).click()
  await page.getByRole('button', { name: /Current program 2 days Active/ }).click()

  await page.getByRole('button', { name: 'Rename program', exact: true }).click()
  const renameProgram = page.getByRole('dialog', { name: 'Rename program' })
  await renameProgram.getByRole('textbox', { name: 'Name' }).fill('Renamed program')
  await renameProgram.getByRole('button', { name: 'Save' }).click()

  await page.getByRole('button', { name: /Workout A .* Edit/ }).click()
  await expect(page.locator('.ws-item.editing.open')).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Workout name' }).fill('Workout Push')
  await page.getByRole('button', { name: 'Save', exact: true }).click()

  await expect.poll(() => page.evaluate(async () => {
    const saved = JSON.parse((await import('/src/workoutStorage.ts')).getWorkoutDataRaw() || '{}')
    const session = saved.sessions?.find((candidate: { id?: string }) => candidate.id === 'historic-name')
    return {
      program: saved.programs?.[0]?.name,
      workout: saved.templates?.find((candidate: { id?: string }) => candidate.id === 'workout-a')?.name,
      historicProgram: session?.programName,
      historicWorkout: session?.workoutName,
      snapshotWorkout: session?.workoutSnapshot?.name,
    }
  })).toEqual({
    program: 'Renamed program',
    workout: 'Workout Push',
    historicProgram: 'Current program',
    historicWorkout: 'Workout A',
    snapshotWorkout: 'Workout A',
  })
})

test('large histories render in fast pages without changing totals', async ({ page }) => {
  await page.evaluate(async () => {
    const now = Date.now()
    const sessions = Array.from({ length: 120 }, (_, index) => ({
      id: `history-${index}`,
      workoutId: 'workout-a',
      createdAt: index < 5 ? now - index * 60_000 : now - (index + 30) * 86_400_000,
      groupEntries: {},
    }))
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
  })
  await page.reload()
  await page.getByRole('button', { name: /History 120 workouts/ }).click()

  const cards = page.locator('.hist-card')
  const older = page.getByRole('button', { name: 'Show older workouts' })
  await expect(cards).toHaveCount(5)
  await expectNoHorizontalOverflow(page)
  await older.click()
  await expect(cards).toHaveCount(55)
  await older.click()
  await expect(cards).toHaveCount(105)
  await cards.last().getByRole('button').click()
  const before = await page.evaluate(() => window.scrollY)
  await page.getByRole('button', { name: 'View workout' }).click()
  await page.locator('.ws-screen.readonly .ws-back').click()
  await expect(cards).toHaveCount(105)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(before, 0)
  await older.click()
  await expect(cards).toHaveCount(120)
  await expect(older).toHaveCount(0)
  await page.locator('.page-head .ws-back').click()
  await page.getByRole('button', { name: /History 120 workouts/ }).click()
  await expect(cards).toHaveCount(5)
})

test('a saved result hidden by an old swap opens in the right History row', async ({ page }) => {
  await expect.poll(() => page.evaluate(async () => (await import('/src/workoutStorage.ts')).getWorkoutDataRaw())).not.toBeNull()
  await page.evaluate(async () => {
    const stored = JSON.parse((await import('/src/workoutStorage.ts')).getWorkoutDataRaw()!)
    const snapshot = stored.templates[1]
    const fly = snapshot.groups[3]
    fly.hidden = true
    snapshot.groups[4].hidden = false
    const createdAt = Date.now() - 86400000
    localStorage.setItem('fitness-hub-v1', JSON.stringify({
      sessions: [{
        id: 'legacy-swap', workoutId: snapshot.id, createdAt, finishedAt: createdAt + 600000,
        endedEarly: true, workoutSnapshot: snapshot,
        groupEntries: {
          [fly.id]: {
            activeVariantId: fly.activeVariantId,
            entries: { [fly.activeVariantId]: { weight: 8.75, result: 'failure' } },
          },
        },
      }],
    }))
  })
  await page.reload()
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await page.getByRole('button', { name: /Cable Fly/ }).click()
  await expect(page.locator('.progress-chart, .progress-latest-attempt')).toHaveCount(0)
  await expect(page.locator('.progress-empty-chart')).toBeVisible()
  await page.locator('.progress-attempt-list button').click()
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText('Cable Fly')
  await expect(page.locator('.ws-item.open .ws-item-head')).toContainText('Failed')
  await expect(page.locator('.ws-item.open')).toContainText('8.75 kg')
  await expect(page.locator('.ws-item.open')).toBeInViewport({ ratio: 1 })
})

// Inspect the rendered stroke itself. Its vertices correspond to the Done sessions, in order.
async function chartVertices(page: Page) {
  const chart = page.locator('.progress-chart')
  await chart.scrollIntoViewIfNeeded()
  return chart.locator('.progress-series-path').evaluate(path => {
    const matrix = (path as SVGPathElement).getScreenCTM()!
    return path.getAttribute('d')!.trim().split(/[ML]/).slice(1).map(pair => {
      const [x, y] = pair.trim().split(/[\s,]+/).map(Number)
      const screen = new DOMPoint(x, y).matrixTransform(matrix)
      return { x: screen.x, y: screen.y, svgX: x }
    })
  })
}

test('progress keeps load and estimated 1RM attempts aligned on phone layouts', async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const now = Date.now()
    const makeSession = (
      id: string,
      ageDays: number,
      weight: number,
      reps: number,
      result: 'success' | 'failure',
    ) => {
      const createdAt = now - ageDays * 24 * 60 * 60 * 1000
      return {
        id,
        workoutId: 'workout-a',
        createdAt,
        finishedAt: createdAt + 60 * 60 * 1000,
        groupEntries: {
          'incline-db-chest-press': {
            activeVariantId: 'incline-db-chest-press',
            entries: {
              'incline-db-chest-press': { weight, reps, perHand: true, result },
            },
          },
        },
      }
    }
    const makeFlySession = (id: string, ageDays: number, weight: number, reps: number) => {
      const createdAt = now - ageDays * 24 * 60 * 60 * 1000
      return {
        id,
        workoutId: 'workout-b',
        createdAt,
        finishedAt: createdAt + 60 * 60 * 1000,
        groupEntries: {
          'seated-cable-chest-fly': {
            activeVariantId: 'seated-cable-chest-fly',
            entries: {
              'seated-cable-chest-fly': { weight, reps, perHand: false, result: 'success' },
            },
          },
        },
      }
    }
    const makeRowSession = (id: string, ageDays: number, weight: number, reps: number) => {
      const createdAt = now - ageDays * 24 * 60 * 60 * 1000
      return {
        id,
        workoutId: 'workout-a',
        createdAt,
        finishedAt: createdAt + 60 * 60 * 1000,
        groupEntries: {
          'chest-supported-row-machine': {
            activeVariantId: 'chest-supported-row-machine',
            entries: {
              'chest-supported-row-machine': { weight, reps, perHand: false, result: 'success' },
            },
          },
        },
      }
    }
    localStorage.setItem(
      'fitness-hub-v1',
      JSON.stringify({
        sessions: [
          makeSession('progress-old', 150, 32, 7, 'success'),
          makeFlySession('progress-fly', 120, 9, 11),
          makeRowSession('progress-row', 60, 45, 10),
          makeSession('progress-recent', 20, 34, 8, 'success'),
          makeSession('progress-failed', 10, 36, 8, 'failure'),
        ],
      }),
    )
  })
  await page.reload()
  await page.getByRole('button', { name: /Progress Stats and exercises/ }).click()

  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible()
  const strength = page.locator('.strength-trend')
  await expect(strength.getByRole('heading', { name: 'Strength trend' })).toBeVisible()
  const [summaryBox, strengthBox, listBox] = await Promise.all([
    page.locator('.progress-summary').boundingBox(),
    strength.boundingBox(),
    page.locator('.progress-list').boundingBox(),
  ])
  expect(summaryBox!.y + summaryBox!.height).toBeLessThan(strengthBox!.y)
  expect(strengthBox!.y + strengthBox!.height).toBeLessThan(listBox!.y)
  expect((await page.locator('.progress-period').boundingBox())!.y).toBeLessThan(summaryBox!.y)
  const heading = await page.locator('.page-head').boundingBox()
  const period = await page.locator('.progress-period').boundingBox()
  expect(period!.y - heading!.y - heading!.height).toBeCloseTo(12, 0)
  await expect(page.getByText('Workout summary', { exact: true })).toHaveCount(0)
  await expect(page.locator('.progress-program, .progress-summary select, .progress-card select')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'All history' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.hist-stat strong').first()).toHaveText('5')
  await expect(page.locator('.progress-group h2')).toHaveText(['Chest', 'Back'])
  const list = page.locator('.progress-list')
  const press = list.getByRole('button', { name: /Incline Dumbbell Press/ })
  const fly = list.getByRole('button', { name: /Cable Fly/ })
  const back = page.getByRole('button', { name: 'Back to Progress' })
  await expect(page.locator('.progress-exercise-trigger, .progress-chart circle, .progress-preview circle')).toHaveCount(0)
  await expect(strength.locator('.progress-chart')).toHaveCount(1)
  await expect(strength.locator('.progress-y-label').filter({ hasText: /^100%$/ })).toBeVisible()
  await expect(strength.locator('.progress-area')).toHaveCount(1)
  await strength.getByRole('button', { name: 'How strength trend works' }).click()
  const info = page.getByRole('dialog')
  await expect(info).toContainText('100%')
  await expect(info).toContainText('Done')
  await page.keyboard.press('Escape')
  await expect(info).toHaveCount(0)
  await expect(list.locator('.progress-row > span:first-child')).toHaveText(['Incline Dumbbell Press', 'Cable Fly', 'Machine Row'])
  await expect(list.locator('.progress-preview')).toHaveCount(1)
  await expect(press.locator('.progress-preview .progress-area')).toHaveCount(1)
  await expect(press.getByRole('img')).toHaveAccessibleName('34 kg per hand · Done')
  await expect(fly.getByRole('img')).toHaveAccessibleName('9 kg · Done')
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('progress-list.png'), fullPage: true })
  await press.click()
  await expect(page.getByRole('heading', { name: 'Incline Dumbbell Press' })).toBeVisible()
  const count = page.locator('.progress-context')
  await expect(count).toHaveText('2 of 3 attempts done')
  await expect(page.getByRole('button', { name: 'All history' })).toHaveAttribute('aria-pressed', 'true')
  const [range, measure, label, plot] = await Promise.all([
    page.locator('.progress-period').boundingBox(), page.locator('.progress-measure').boundingBox(),
    count.boundingBox(), page.locator('.progress-chart').boundingBox(),
  ])
  expect(range!.y + range!.height).toBeLessThan(measure!.y)
  expect(measure!.y + measure!.height).toBeLessThan(label!.y)
  expect(label!.y + label!.height).toBeLessThan(plot!.y)
  await expect(count).toHaveCSS('text-align', 'center')
  await expect(count).toHaveCSS('color', await page.locator('h1').evaluate(el => getComputedStyle(el).color))
  await expect(count).toHaveCSS('font-size', await page.locator('.progress-measure button').first().evaluate(el => getComputedStyle(el).fontSize))
  await page.getByRole('button', { name: 'Last 3 months' }).click()
  await expect(count).toHaveText('1 of 2 attempts done')
  await expect(page.locator('.progress-empty-chart')).toBeVisible()
  await expect(page.locator('.progress-chart')).toHaveCount(0)
  await page.getByRole('button', { name: 'All history' }).click()
  await expect(count).toHaveText('2 of 3 attempts done')
  await expect(page.locator('.progress-series-path')).toHaveCount(1)
  await expect(page.locator('.progress-chart circle')).toHaveCount(0)
  await expect(page.locator('.progress-area')).toHaveAttribute('fill', /^url\(#/)
  await expect(page.getByText('+4 kg', { exact: true })).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
  await expect(page.locator('.progress-point-control, .progress-nav-button')).toHaveCount(0)
  const latest = page.locator('.progress-latest-attempt')
  await expect(latest).toContainText('34 kg per hand · Done')
  await expect(latest).not.toContainText('8 reps')
  const vertices = await chartVertices(page)
  expect(vertices).toHaveLength(2)
  const [first, last] = vertices
  await page.mouse.click(first.x, first.y)
  await expect(latest).toContainText('32 kg per hand · Done')
  const date = await page.locator('.progress-latest-main time').textContent()
  await expect(page.locator('.progress-latest-main > small')).toHaveText(`Selected attempt · ${date}`)
  await expect(page.locator('.progress-tooltip')).toContainText(`${date} · 32 kg`)
  await expect(page.locator('.progress-period-change')).toHaveCount(0)
  await page.mouse.move(first.x, first.y)
  await page.mouse.down()
  await page.mouse.move(last.x, first.y, { steps: 6 })
  await expect(latest).toContainText('34 kg per hand · Done')
  await page.mouse.up()
  await expect(latest).toContainText('34 kg per hand · Done')
  await page.getByText('View all 3 attempts').click()
  const attempts = page.locator('.progress-attempt-list button')
  await expect(attempts).toHaveCount(3)
  await expect(attempts.locator('em')).toHaveText(['Failed', 'Done', 'Done'])
  await expect(attempts.locator('small')).toHaveText(['36 kg per hand', '34 kg per hand', '32 kg per hand'])
  await page.evaluate(async () => window.scrollTo(0, 0))
  await page.screenshot({ path: testInfo.outputPath('progress.png'), fullPage: true })

  await page.getByRole('button', { name: 'Estimated 1RM' }).click()
  expect(await chartVertices(page)).toHaveLength(2)
  await expect(page.locator('.progress-chart circle')).toHaveCount(0)
  await expect(latest).toContainText('42 kg per hand · Done')
  await expect(latest).not.toContainText('36 kg per hand')
  await page.getByText('View all 3 attempts').click()
  await expect(attempts.locator('small')).toHaveText(['44.4 kg per hand', '42 kg per hand', '38.6 kg per hand'])
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('progress-estimated-1rm.png'), fullPage: true })

  await back.click()
  await fly.click()
  await expect(page.locator('.progress-empty-chart')).toBeVisible()
  await expect(page.locator('.progress-chart')).toHaveCount(0)
  const latestDate = await page.locator('.progress-latest-main time').textContent()
  await expect(page.locator('.progress-latest-main > small')).toHaveText(`Last completed · ${latestDate}`)
  await expect(count).toHaveText('1 attempt done')
  await expect(page.locator('.progress-latest-attempt')).toContainText('12.3 kg total')
  await expect(page.locator('.progress-attempts')).toHaveCount(0)

  await back.click()

  await page.getByRole('button', { name: 'Last 3 months' }).click()
  await expect(page.locator('.hist-stat strong').first()).toHaveText('3')
  await expect(strength.locator('.progress-chart')).toHaveCount(0)
  await expect(press.locator('.progress-preview')).toHaveCount(0)
  await expect(fly.locator('.progress-preview')).toHaveCount(0)
  await press.click()
  await expect(count).toHaveText('1 of 2 attempts done')
  await expect(page.locator('.progress-empty-chart')).toBeVisible()

  await back.click()
  await fly.click()
  await expect(page.locator('.progress-context')).toContainText('0 attempts')
  await expect(page.getByRole('img', { name: /No attempts in this range/ })).toBeVisible()
  await expect(page.locator('.progress-empty-chart')).toContainText('No attempts in this range.')
  await page.getByRole('button', { name: 'Show all history' }).click()
  await expect(count).toHaveText('1 attempt done')
  await expect(latest).toContainText('12.3 kg total')
  await back.click()
  await page.getByRole('button', { name: 'Last 3 months' }).click()
  await expect(page.locator('.hist-stat strong').first()).toHaveText('3')

  await page.getByRole('button', { name: 'Back to Home' }).click()
  await expect(page.getByRole('heading', { name: 'Fitness Hub' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: /Progress Stats and exercises/ }).click()
  await expect(list).toBeVisible()
  await press.click()
  await expect(page.getByRole('button', { name: 'Estimated 1RM' })).toHaveAttribute('aria-pressed', 'true')
  await expect(count).toHaveText('1 of 2 attempts done')
  await page.getByText('View all 2 attempts').click()
  await attempts.first().click()
  await expect(page.locator('.ws-screen')).toBeVisible()
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText('Incline Dumbbell Press')
  await expect(page.locator('.ws-item.open .ws-item-head')).toContainText('Failed')
  await expect(page.getByRole('button', { name: 'End workout early' })).toHaveCount(0)
})

test('short screens keep dialogs and the sticky period clear of system bars', async ({ page }, info) => {
  const pixel = info.project.name === 'pixel-9-pro-xl'
  const top = pixel ? 67 : 0
  const bottom = pixel ? 24 : 0
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 400 })
  await page.getByRole('button', { name: /Settings Backups/ }).click()
  await page.getByRole('button', { name: /Recovery copies/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Create copy now' }).click()
  await expect(dialog.getByText('Manual copy')).toBeVisible()
  await expect(dialog).toHaveCSS('overflow-y', 'auto')
  const bounds = await dialog.boundingBox()
  expect(bounds!.y).toBeGreaterThanOrEqual(Math.max(16, top))
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(400 - Math.max(16, bottom))
  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 300 })
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect.poll(async () => (await page.locator('.progress-period').boundingBox())!.y).toBeCloseTo(top + 8, 0)
})

test('dragging a crowded chart skips failed attempts in both measures', async ({ page }) => {
  const expectedDate = await page.evaluate(() => {
    const now = Date.now()
    const id = 'incline-db-chest-press'
    const sessions = [110, 82, 61, 35, 34, 20, 1].map((days, index) => {
      const createdAt = now - days * 86_400_000
      const entry = { weight: index < 3 ? 32 : 38, reps: 8, perHand: true, result: index === 3 ? 'failure' : 'success' }
      return {
        id: 'dense-' + index, workoutId: 'workout-a', createdAt, finishedAt: createdAt + 3_600_000,
        groupEntries: { [id]: { activeVariantId: id, entries: { [id]: entry } } },
      }
    })
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
    return new Date(sessions[4].createdAt).toISOString()
  })
  await page.reload()
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await page.getByRole('button', { name: /Incline Dumbbell Press/ }).click()
  const session = await page.context().newCDPSession(page)
  for (const name of ['Logged weight', 'Estimated 1RM']) {
    await page.getByRole('button', { name }).click()
    const chart = page.locator('.progress-chart')
    await expect(page.locator('.progress-context')).toHaveText('6 of 7 attempts done')
    await expect(chart.locator('circle')).toHaveCount(0)
    const points = await chartVertices(page)
    expect(points).toHaveLength(6)
    // End the drag on the date of the failure, one day before the fourth Done.
    const target = points[3]
    const dayWidth = (points[5].x - points[0].x) / 109
    for (const dx of [-50, -20, 0]) {
      await session.send('Input.dispatchTouchEvent', {
        type: dx === -50 ? 'touchStart' : 'touchMove', touchPoints: [{ x: target.x + dx - dayWidth, y: target.y }],
      })
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const cursor = chart.locator('.progress-selection')
    await expect(cursor).toHaveCount(1)
    await expect(cursor).toHaveAttribute('x1', String(target.svgX))
    await expect(page.locator('.progress-latest-main time')).toHaveAttribute('datetime', expectedDate)
    await expect(page.locator('.progress-latest-main > small')).toContainText('Selected attempt')
    await page.locator('.progress-attempts summary').click()
    await expect(page.locator('.progress-attempt-list button')).toHaveCount(7)
    await expect(page.locator('.progress-attempt-list .result-failed')).toHaveCount(1)
  }
})

test('empty clicks and selections preserve the Done-only stroke for 28 alternating results', async ({ page }) => {
  await page.setViewportSize({ width: 1250, height: 890 })
  await page.evaluate(() => {
    const now = Date.now()
    const id = 'incline-db-chest-press'
    const sessions = Array.from({ length: 28 }, (_, index) => {
      const createdAt = now - (28 - index) * 86_400_000
      const result = index % 2 ? 'failure' : 'success'
      const entry = { weight: 28 + Math.floor(index / 4), reps: 8, perHand: true, result }
      return {
        id: 'dot-' + index, workoutId: 'workout-a', createdAt, finishedAt: createdAt + 3_600_000,
        groupEntries: { [id]: { activeVariantId: id, entries: { [id]: entry } } },
      }
    })
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
  })
  await page.reload()
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await page.getByRole('button', { name: /Incline Dumbbell Press/ }).click()
  await expect(page.locator('.progress-context')).toHaveText('14 of 28 attempts done')
  const chart = page.locator('.progress-chart')
  await expect(chart.locator('circle')).toHaveCount(0)
  const before = await chartVertices(page)
  expect(before).toHaveLength(14)
  const point = before[6]
  const latest = page.locator('.progress-latest-attempt')
  await page.mouse.click(point.x, point.y + 48)
  await expect(latest).toContainText('Last completed')
  await expect(chart.locator('.progress-tooltip')).toHaveCount(0)
  await page.mouse.click(point.x, point.y)
  await expect(latest).toContainText('31 kg per hand · Done')
  await page.mouse.click(point.x + 80, point.y + 60)
  await expect(latest).toContainText('31 kg per hand · Done')
  expect(await chartVertices(page)).toEqual(before)
  await chart.press('ArrowRight')
  await expect(chart.locator('.progress-selection')).toHaveAttribute('x1', String(before[7].svgX))
  await chart.press('ArrowLeft')
  await expect(chart.locator('.progress-selection')).toHaveAttribute('x1', String(point.svgX))
  await page.getByRole('button', { name: 'Estimated 1RM' }).click()
  expect(await chartVertices(page)).toHaveLength(14)
  await expect(latest).toContainText('38.3 kg per hand · Done')
  await expect(latest).not.toContainText(/[+−]|No change/)
})
