import { expect, type Page } from '@playwright/test'
import { createRecoverySnapshot } from '../../src/recovery'
import { test } from './phone'

test.use({ locale: 'en-GB', timezoneId: 'Europe/Riga', reducedMotion: 'reduce' })

async function openDeviceArchive(page: Page, missing = false) {
  await page.clock.setFixedTime(new Date('2026-12-25T10:00:00Z'))
  await page.route('**/android-release.json*', route => route.fulfill({ json: { build: 82, publishedAt: 1_700_000_000_000 } }))
  await page.route('https://jrsowjbxenkrmzzknnab.supabase.co/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/app_state')) {
      return route.fulfill({ json: { data: { sessions: [] }, updated_at: '2026-12-24T10:00:00Z' } })
    }
    if (missing && url.pathname.endsWith('/app_recovery_snapshots') && !url.searchParams.has('id')) {
      return route.fulfill({ json: [
        { id: 'missing', reason: 'manual', created_at: '2026-10-12T16:32:18Z', data_hash: 'unknown' },
      ] })
    }
    return route.fulfill({ json: [] })
  })
  const copies = ['18T17:08', '16T15:05', '12T16:32', '09T15:54', '08T15:01'].map((date, i) =>
    createRecoverySnapshot({ sessions: [], restSeconds: 100 + i }, 'before-cloud-replace', {
      id: 'legacy-' + i, now: Date.parse('2026-10-' + date + 'Z'), retention: i === 4 ? 'rolling' : 'protected',
    }))
  await page.addInitScript(copies => {
    localStorage.setItem('fitness-hub-recovery-v1', JSON.stringify({ copies, deletedIds: [] }))
    localStorage.setItem('sb-jrsowjbxenkrmzzknnab-auth-token', JSON.stringify({
      access_token: 'test-token', refresh_token: 'test-refresh', token_type: 'bearer',
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '11111111-1111-4111-8111-111111111111', email: 'test@example.com' },
    }))
  }, copies)
  await page.goto('/')
  await page.getByRole('button', { name: /Settings Backups/ }).click()
  await page.getByRole('button', { name: /Recovery copies/ }).click()
  return page.getByRole('dialog', { name: 'Recovery copies' })
}

test('long dates keep recovery badges in the same position as short dates', async ({ page }, testInfo) => {
  const dialog = await openDeviceArchive(page)
  await expect(dialog.getByText('Cloud synced', { exact: true })).toBeVisible()
  const rows = dialog.getByRole('button', { name: /Before cloud replacement/ })
  await expect(rows).toHaveCount(5)
  await expect(rows.nth(2)).toContainText('Mon 12 Oct, 19:32')
  await expect(rows.nth(2)).toContainText('Device only')
  await expect(rows.last()).toContainText('Replaced automatically')

  // At 18.5px on a 412px screen the 12 Oct label used to push only that badge onto a new line.
  for (const size of [18.5, 16, 23]) {
    await page.evaluate(size => { document.documentElement.style.fontSize = size + 'px' }, size)
    const positions = await rows.evaluateAll(items => items.map(row => {
      const bounds = row.getBoundingClientRect()
      const date = row.querySelector('small')!.getBoundingClientRect()
      const badge = row.querySelector('em')?.getBoundingClientRect()
      return {
        height: row.clientHeight,
        overflow: row.scrollWidth - row.clientWidth,
        badge: badge && { top: Math.round(badge.top - bounds.top), right: Math.round(bounds.right - badge.right) },
        belowDate: !badge || badge.top >= date.bottom,
      }
    }))
    for (const position of positions.slice(0, 4)) {
      expect(position.badge).toBeDefined()
      expect(position.badge).toEqual(positions[0].badge)
      expect(position.height).toBe(positions[0].height)
    }
    expect(positions.every(p => p.belowDate && p.overflow <= 1 && p.height >= 48)).toBe(true)
    if (size === 16) expect(positions[4].height).toBe(positions[0].height)
    if (size === 18.5) {
      await rows.first().evaluate(row => row.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: testInfo.outputPath('recovery-rows.png'), animations: 'disabled' })
    }
  }
  await rows.nth(2).click()
  await expect(page.getByText('Protected until deleted', { exact: true })).toBeVisible()
})

test('only the newest 20 copies show until older copies are expanded', async ({ page }) => {
  const now = Date.parse('2026-12-25T10:00:00Z')
  await page.clock.setFixedTime(new Date(now))
  const copies = Array.from({ length: 20 }, (_, i) =>
    createRecoverySnapshot({ sessions: [], restSeconds: 100 + i }, i % 2 ? 'before-workout-edit' : 'manual', {
      id: 'copy-' + i, now: now - (i + 1) * 86_400_000,
    }))
  await page.addInitScript(copies => {
    localStorage.setItem('fitness-hub-recovery-v1', JSON.stringify({ copies, deletedIds: [] }))
  }, copies.reverse())
  await page.route('**/android-release.json*', route => route.fulfill({ json: { build: 82, publishedAt: now } }))
  await page.goto('/')
  await page.getByRole('button', { name: /Settings Backups/ }).click()
  const open = page.getByRole('button', { name: /Recovery copies/ })
  await open.click()
  const list = page.getByRole('dialog', { name: 'Recovery copies' })
  const rows = list.locator('.recovery-choice')
  const toggle = list.getByRole('button', { name: /older copies/i })
  await expect(rows).toHaveCount(20)
  await expect(toggle).toHaveCount(0)
  const original = await rows.allTextContents()
  await expect(rows.first()).toContainText('24 Dec')
  await expect(rows.last()).toContainText('5 Dec')

  await list.getByRole('button', { name: 'Create copy now' }).click()
  await expect(toggle).toHaveText('Older copies (1)')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(rows).toHaveCount(20)
  await expect(rows.first()).toContainText('25 Dec')
  expect((await rows.allTextContents()).slice(1)).toEqual(original.slice(0, 19))
  await toggle.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(rows).toHaveCount(21)
  expect((await rows.allTextContents()).slice(1)).toEqual(original)
  await page.keyboard.press('Tab')
  await expect(rows.last()).toBeFocused()
  await expect(rows.last()).toContainText('Replaced automatically')
  await toggle.click()
  await expect(rows).toHaveCount(20)
  await toggle.click()
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  await open.click()
  await expect(rows).toHaveCount(20)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
})

test('account verification details are readable and reachable by keyboard', async ({ page }, testInfo) => {
  const dialog = await openDeviceArchive(page, true)
  const summary = dialog.locator('summary')
  await expect(summary).toContainText('1 account copy needs verification')
  expect(await summary.evaluate(el => el.offsetHeight)).toBeGreaterThanOrEqual(48)
  await dialog.getByRole('button', { name: 'Retry sync' }).focus()
  await page.keyboard.press('Shift+Tab')
  await expect(summary).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByText(/19:32:18.*Copy unavailable/)).toBeVisible()
  await page.evaluate(() => { document.documentElement.style.fontSize = '23px' })
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: testInfo.outputPath('verification.png'), animations: 'disabled' })
})
