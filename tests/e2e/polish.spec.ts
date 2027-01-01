import { expect } from '@playwright/test'
import sharp from 'sharp'
import { test } from './phone'

test('scrolling does not invalidate fixed background images on the page or sticky controls', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await expect(page.locator('.progress-filters')).toBeVisible()
  // Fixed attachment on a scroller forces a repaint on each frame in Chromium.
  // Check the cause directly instead of timing frames on a shared CI machine.
  const attachments = await page.evaluate(() => [
    getComputedStyle(document.body),
    getComputedStyle(document.querySelector('#root')!, '::before'),
    getComputedStyle(document.querySelector('.progress-filters')!),
    getComputedStyle(document.querySelector('.progress-filters')!, '::before'),
  ].map(style => style.backgroundAttachment))
  expect.soft(attachments.join(',')).not.toContain('fixed')
  await page.getByRole('button', { name: 'Back to Home' }).click()
  await page.getByRole('button', { name: /Start workout/ }).click()
  await page.getByRole('button', { name: /Up next Workout A/ }).click()
  expect(await page.locator('.ws-header').evaluate(el => getComputedStyle(el).backgroundAttachment))
    .not.toContain('fixed')
})

test('the time filter keeps the page glow before and during scroll', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  const filters = page.locator('.progress-filters')
  await expect(filters).toBeVisible()
  // Force a long page even on a fresh install. Average a narrow strip to ignore dithering.
  await page.addStyleTag({ content: '.page { min-height: 200vh }' })
  for (const scroll of [0, 40]) {
    await page.evaluate(y => window.scrollTo(0, y), scroll)
    const top = await filters.evaluate(el => Math.round(el.getBoundingClientRect().top))
    const width = page.viewportSize()!.width
    const screenshot = await page.screenshot({ scale: 'css' })
    const sample = async (offset: number) => {
      const pixels = await sharp(screenshot)
        .extract({ left: Math.floor(width * 0.52), width: Math.floor(width * 0.2), top: top + offset, height: 3 })
        .removeAlpha().raw().toBuffer()
      return pixels.reduce((sum, channel) => sum + channel, 0) / pixels.length
    }
    expect(Math.abs(await sample(-4) - await sample(1))).toBeLessThan(1)
  }
  await page.evaluate(() => window.scrollTo(0, 300))
  const inset = await page.locator('#root').evaluate(el => parseFloat(getComputedStyle(el, '::before').height))
  expect(await filters.evaluate(el => el.getBoundingClientRect().top)).toBeCloseTo(inset)
  await filters.getByRole('button').first().click()
  await expect(filters.getByRole('button').first()).toHaveAttribute('aria-pressed', 'true')
})

test('Progress rows use the same press feedback as Home and respect reduced motion', async ({ page }) => {
  await page.goto('/')
  const home = page.getByRole('button', { name: /Progress Stats/ })
  const press = async (button: typeof home) => {
    await button.hover()
    await page.mouse.down()
    const transform = await button.evaluate(async el => {
      await Promise.all(el.getAnimations().map(animation => animation.finished))
      return getComputedStyle(el).transform
    })
    await page.mouse.up()
    return transform
  }
  await page.getByRole('button', { name: /Start workout/ }).click()
  await page.getByRole('button', { name: /Up next Workout A/ }).click()
  await page.locator('.ws-item.open').getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  const feedback = await press(home)
  expect(feedback).not.toBe('none')
  expect(await press(page.locator('.progress-row'))).toBe(feedback)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const attempt = page.locator('.progress-latest-attempt')
  expect(await attempt.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThan(0.001)
})

test('two consecutive training days have two distinct chart dates', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 9, 15, 12))
  await page.addInitScript(() => {
    const id = 'incline-db-chest-press'
    const sessions = [2, 1].map(day => {
      const createdAt = new Date(2026, 9, 15 - day, 12).getTime()
      const entry = { weight: 32, reps: 8, perHand: true, result: 'success' }
      return {
        id: 'day-' + day, workoutId: 'workout-a', createdAt, finishedAt: createdAt + 3_600_000,
        groupEntries: { [id]: { activeVariantId: id, entries: { [id]: entry } } },
      }
    })
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
  })
  await page.goto('/')
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  const periods = page.locator('.progress-period button')
  await expect(periods).toHaveCount(4)
  expect(await periods.evaluateAll(buttons => buttons.every(b => b.scrollWidth <= b.clientWidth && b.clientHeight <= 48))).toBe(true)
  await page.getByRole('button', { name: /Incline Dumbbell Press/ }).click()
  await expect(page.locator('.progress-chart circle')).toHaveCount(0)
  await expect(page.locator('.progress-chart .progress-series-path')).toHaveAttribute('d', /^M[^ML]+L[^ML]+$/)
  expect(await page.locator('.progress-measure button').evaluateAll(buttons =>
    buttons.every(b => b.scrollWidth <= b.clientWidth))).toBe(true)
  const dates = await page.locator('.progress-x-label').allTextContents()
  expect(dates).toHaveLength(2)
  expect(new Set(dates).size).toBe(2)
})

test('only unweighted lifts leave overall strength empty while their timeline shows full years', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2027, 0, 3, 12))
  await page.addInitScript(() => {
    const id = 'ab-wheel'
    const sessions = [new Date(2026, 9, 3, 12), new Date(2026, 11, 27, 12), new Date(2027, 0, 1, 12)]
      .map((date, index) => {
        const createdAt = date.getTime()
        const entry = { weight: 0, reps: 10, result: 'success', perHand: false }
        return {
          id: 'zero-' + index, workoutId: 'workout-a', createdAt, finishedAt: createdAt + 3_600_000,
          groupEntries: { [id]: { activeVariantId: id, entries: { [id]: entry } } },
        }
      })
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
  })
  await page.goto('/')
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await expect(page.locator('.strength-trend .progress-chart')).toHaveCount(0)
  const wheel = page.getByRole('button', { name: /Ab Wheel Rollout/ })
  await expect(wheel.locator('.progress-preview')).toBeVisible()
  await wheel.click()
  const dates = page.locator('.progress-chart .progress-x-label')
  await expect(dates.first()).toHaveText('Oct 2026')
  await expect(dates.last()).toHaveText('Jan 2027')
  await expect(page.locator('.progress-latest-attempt')).toContainText('0 kg total · Done')
})

test('switching recovery views keeps focus inside and Escape returns to Settings', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Settings Backups/ }).click()
  const trigger = page.getByRole('button', { name: /Recovery copies/ })
  await trigger.click()
  await page.getByRole('button', { name: 'Create copy now' }).click()
  await page.getByRole('button', { name: /Manual copy/ }).click()
  const details = page.getByRole('dialog', { name: 'Recovery copy', exact: true })
  await expect(details).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(details.getByRole('button', { name: 'Delete copy' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(details.getByRole('button', { name: 'Export this copy' })).toBeFocused()
  await details.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('dialog', { name: 'Recovery copies' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})
