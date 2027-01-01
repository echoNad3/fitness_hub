import { expect } from '@playwright/test'
import { test } from './phone'

test('flat zero stays on the lift chart and never changes the overall strength baseline', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2027, 0, 3, 12))
  await page.addInitScript(() => {
    const press = 'incline-db-chest-press'
    const wheel = 'ab-wheel'
    const sessions = [32, 40, 80].map((weight, i) => {
      const createdAt = new Date(2026, 11, 25 + i * 4, 12).getTime()
      const result = i === 2 ? 'failure' : 'success'
      const group = (id: string, kg: number) => ({
        activeVariantId: id,
        entries: { [id]: { weight: kg, reps: 10, result, perHand: id === press } },
      })
      return {
        id: 'flat-' + i, workoutId: 'workout-a', createdAt, finishedAt: createdAt + 3_600_000,
        groupEntries: { [press]: group(press, weight), [wheel]: group(wheel, i === 2 ? 10 : 0) },
      }
    })
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
  })
  await page.goto('/')
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await expect(page.locator('.progress-list')).toBeVisible()
  const chart = page.locator('.progress-chart')
  await expect(page.locator('.strength-trend .progress-chart')).toBeVisible()
  // Android 12's original WebView has no Array.at.
  await page.evaluate(() => Reflect.deleteProperty(Array.prototype, 'at'))
  await chart.press('Home')
  await expect(chart.locator('.progress-tooltip')).toContainText('100%')
  await chart.press('End')
  await expect(chart.locator('.progress-tooltip')).toContainText('125%')
  await expect(chart).toHaveAccessibleName(/125%/)
  await page.getByRole('button', { name: /Ab Wheel Rollout/ }).click()
  for (const name of ['Logged weight', 'Estimated 1RM']) {
    await page.getByRole('button', { name }).click()
    await expect(page.locator('.progress-context')).toHaveText('2 of 3 attempts done')
    await expect(chart.locator('circle')).toHaveCount(0)
    const line = chart.locator('.progress-series-path')
    await expect(line).toBeAttached()
    await expect(line).not.toHaveCSS('stroke', 'none')
    const box = await line.evaluate(path => {
      const { width, height } = (path as SVGPathElement).getBBox()
      return { width, height }
    })
    expect(box.height).toBe(0)
    expect(box.width).toBeGreaterThan(0)
    await expect(page.locator('.progress-latest-main')).toContainText('0 kg total')
  }
  await page.locator('.progress-attempts summary').click()
  await expect(page.locator('.progress-attempt-list button')).toHaveCount(3)
  await expect(page.locator('.progress-attempt-list button').first()).toContainText('Failed')
})

test('Done outside the 1RM rep range remains in History without mislabeling the latest estimate', async ({ page }) => {
  await page.addInitScript(() => {
    const id = 'incline-db-chest-press'
    const sessions = [8, 8, 31].map((reps, i) => {
      const createdAt = Date.now() - (3 - i) * 86_400_000
      const entry = { weight: 32 + i, reps, perHand: true, result: 'success' }
      return {
        id: 'rep-' + i, workoutId: 'workout-a', createdAt, finishedAt: createdAt + 3_600_000,
        groupEntries: { [id]: { activeVariantId: id, entries: { [id]: entry } } },
      }
    })
    localStorage.setItem('fitness-hub-v1', JSON.stringify({ sessions }))
  })
  await page.goto('/')
  await page.getByRole('button', { name: /Progress Stats/ }).click()
  await page.getByRole('button', { name: /Incline Dumbbell Press/ }).click()
  await expect(page.locator('.progress-context')).toHaveText('3 attempts done')
  await page.getByRole('button', { name: 'Estimated 1RM' }).click()
  await expect(page.locator('.progress-context')).toHaveText('2 estimates from 3 attempts done')
  await expect(page.locator('.progress-latest-main')).toContainText('Last estimate')
  await page.locator('.progress-chart').press('End')
  await expect(page.locator('.progress-tooltip')).toContainText('40.7 kg')
  await expect(page.locator('.progress-chart')).toHaveAccessibleName(/40\.7 kg/)
  await page.getByText('View all 3 attempts').click()
  const rows = page.locator('.progress-attempt-list button')
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('No estimate')
  await rows.first().click()
  await expect(page.locator('.ws-item.open')).toContainText('34 kg')
})
