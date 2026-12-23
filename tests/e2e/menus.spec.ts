import { expect } from '@playwright/test'
import { test } from './phone'

const longName = 'UpperBodyPushWorkout'.repeat(4)

test.beforeEach(async ({ page }) => {
  await page.route('**/android-release.json*', route => route.fulfill({
    json: { build: 81, publishedAt: 1_700_000_000_000 },
  }))
  await page.emulateMedia({ reducedMotion: 'reduce' })
})

test('long names keep Home usable before and during a workout', async ({ page }) => {
  await page.goto('/')
  const back = page.getByRole('button', { name: 'Back', exact: true })
  await page.getByRole('button', { name: /Program Workout plan/ }).click()
  await page.getByRole('button', { name: 'New program' }).click()
  const dialog = page.getByRole('dialog', { name: 'New program' })
  await dialog.getByRole('textbox').fill(longName)
  await dialog.getByRole('button', { name: '1', exact: true }).click()
  await dialog.getByRole('button', { name: 'Create' }).click()
  await page.getByRole('button', { name: /Workout A Set up/ }).click()
  await page.getByRole('textbox', { name: 'Workout name' }).fill(longName)
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Press')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Use program' }).click()
  await back.click()
  await expect(page.locator('.program-card.active')).toContainText(longName)
  const arrows = await page.locator('.program-card > svg').evaluateAll(icons =>
    icons.map(icon => icon.getBoundingClientRect().right),
  )
  expect.soft(arrows).toEqual([arrows[0], arrows[0]])
  await back.click()

  const checkHome = async () => {
    // The launcher clips its own contents, so checking only the document width misses hidden tiles.
    await expect(page.locator('.home')).toBeVisible()
    expect(await page.locator('.home').evaluate(home => home.scrollWidth - home.clientWidth)).toBe(0)
    await page.getByRole('button', { name: /Settings Backups/ }).click()
    await back.click()
  }
  await checkHome()
  await page.locator('.home-start-primary').click()
  await expect(page.locator('.start-next > svg')).toHaveCSS('width', '22px')
  await page.locator('.start-next').click()
  await back.click()
  await expect(page.locator('.home-resume')).toContainText(longName)
  await checkHome()
})

test('History calendar numbers the last 28 local days and jumps to the latest workout on a date', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2027, 0, 2, 12))
  await page.addInitScript(() => {
    const sessions = [9, 18].map(hour => ({
      id: 'dec-' + hour, workoutId: 'workout-a', createdAt: new Date(2026, 11, 31, hour).getTime(),
      groupEntries: {},
      ...(hour === 18 ? { endedEarly: true, finishedAt: new Date(2026, 11, 31, 19).getTime() } : {}),
    }))
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
  })
  await page.goto('/')
  await page.getByRole('button', { name: /History 2 workouts/ }).click()
  const days = page.locator('.hist-day')
  await expect(days).toHaveCount(28)
  await expect(days).toHaveText(['2', '1', ...Array.from({ length: 26 }, (_, i) => String(31 - i))])
  await expect(page.locator('.hist-range')).toHaveText('6 Dec – 2 Jan')
  await expect(days.first()).toHaveAttribute('aria-current', 'date')
  await expect(days.first()).toBeDisabled()
  await expect(days.nth(2).locator('.hist-seg')).toHaveCount(2)
  await days.nth(2).click()
  await expect(page.locator('.hist-card.highlight')).toHaveId('hist-dec-18')
  await page.locator('#hist-dec-18 .hist-open').click()
  await expect(page.getByRole('button', { name: 'View workout' })).toBeVisible()
})

test('History status badges stay aligned beside long workout names', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.home')).toBeVisible()
  await page.evaluate(async name => {
    const storage = await import('/src/workoutStorage.ts')
    await storage.waitForWorkoutWrites()
    const template = JSON.parse(storage.getWorkoutDataRaw()!).templates[0]
    const sessions = ['Push', name].map((workoutName, index) => {
      const createdAt = Date.now() - (index + 1) * 86_400_000
      return {
        id: 'history-' + index, workoutId: template.id, workoutName, createdAt,
        workoutSnapshot: { ...template, name: workoutName },
        finishedAt: createdAt + 3_600_000, groupEntries: {},
      }
    })
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
  }, longName)
  await page.reload()
  await page.getByRole('button', { name: /History 2 workouts/ }).click()
  await expect(page.locator('.hist-main strong')).toHaveText(['Push', longName])
  // Simulate Android 12 WebView's default button alignment. A single status must fill the date.
  await page.addStyleTag({ content: 'button:where(.hist-day) { align-items: flex-start }' })
  await expect(page.locator('.hist-day .hist-seg:only-of-type').first()).toHaveCSS('height', '42px')
  const badges = await page.locator('.hist-chip').evaluateAll(chips =>
    chips.map(chip => chip.getBoundingClientRect().left),
  )
  expect(badges[0]).toBe(badges[1])

  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  const clipped = await page.locator('.hist-tracker-weekdays span, .hist-day-number, .hist-range, .hist-chip').evaluateAll(items =>
    items.filter(item => item.scrollWidth > item.clientWidth + 1).map(item => item.textContent),
  )
  expect(clipped).toEqual([])
})
