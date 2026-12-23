import { expect, type Page } from '@playwright/test'
import { test } from './phone'

test.beforeEach(async ({ context, page }) => {
  await context.route('**/android-release.json*', route => route.fulfill({ json: { build: 79, publishedAt: 1_700_000_000_000 } }))
  await context.route('https://*.supabase.co/**', route => route.fulfill({ json: [] }))
  await page.goto('/')
  await page.getByRole('button', { name: /Start workout/ }).click()
  await page.getByRole('button', { name: /Up next Workout A/ }).click()
  await page.getByRole('button', { name: 'Edit workout' }).click()
})

test('a diagonal drag keeps the exercise aligned and changes order only on drop', async ({ context, page }, info) => {
  const rows = page.locator('.ws-item.editing')
  const names = rows.locator('.ws-edit-open-main strong')
  await rows.first().locator('.ws-edit-open').click()
  await expect(rows.first().locator('.ws-item-body')).toHaveCSS('height', '0px')
  const original = await names.allTextContents()
  const handle = rows.first().locator('.ws-edit-handle')
  const { x, y } = (await handle.boundingBox())!
  const left = (await rows.first().boundingBox())!.x
  const touch = info.project.use.hasTouch ? await context.newCDPSession(page) : null
  if (touch) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + 24, y: y + 32 }] })
  } else {
    await page.mouse.move(x + 24, y + 32)
    await page.mouse.down()
  }
  const dragged = rows.filter({ has: page.locator('.ws-edit-handle[aria-pressed=true]') })
  await expect(dragged).toHaveCount(1)
  if (touch) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 92, y: y + 122 }] })
  } else {
    await page.mouse.move(x + 92, y + 122)
  }
  await expect.poll(async () => (await dragged.boundingBox())!.y).toBeGreaterThan(y + 75)
  expect((await dragged.boundingBox())!.x).toBeCloseTo(left, 0)
  expect(await names.allTextContents()).toEqual(original)
  if (touch) await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  else await page.mouse.up()
  await expect(names).toHaveText([original[1], original[0], ...original.slice(2)])
})

async function expectActiveRowClear(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const bounds = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
    const row = bounds('.ws-item.open')
    return Math.min(row.top - bounds('.ws-header').bottom, bounds('.ws-dock').top - row.bottom)
  })).toBeGreaterThanOrEqual(0)
}

test('saving a hidden exercise reveals the fallback row below the header', async ({ page }) => {
  const rows = page.locator('.ws-item.editing')
  await rows.last().locator('.ws-edit-open').click()
  await page.getByRole('button', { name: 'Hide from workout' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText('Incline Dumbbell Press')
  await expect(page.locator('.ws-name')).toHaveCount(5)
  await expectActiveRowClear(page)
})

test('a long alternative name stays inside Swap with reduced motion and large text', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const longName = 'Wide'.repeat(20)
  const rows = page.locator('.ws-item.editing')
  await rows.nth(1).locator('.ws-edit-open').click()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(longName)
  await page.getByRole('button', { name: 'Set alternative' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Incline Dumbbell Press' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  const swap = page.getByRole('button', { name: 'Swap with ' + longName })
  await expect(swap).toBeVisible()
  await expectActiveRowClear(page)
  await page.addStyleTag({ content: 'html { font-size: 125% }' })
  expect(await swap.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true)
  await swap.click()
  await expect(page.locator('.ws-item.open .ws-name')).toHaveText(longName)
})

test('enlarged decimal loads and the per-hand label fit the whole stepper', async ({ page }) => {
  const field = page.getByRole('spinbutton', { name: 'Weight (kg)' })
  await field.fill('999.75')
  await field.blur()
  await page.getByRole('button', { name: 'Save changes' }).click()
  const weight = page.locator('.ws-item.open .ws-weight')
  await expect(weight).toContainText('999.75 kg')
  await expect(weight).toContainText('per hand')
  await page.addStyleTag({ content: 'html { font-size: 150% }' })
  expect(await weight.evaluate(el => {
    const box = el.getBoundingClientRect()
    return [...el.children].every(child => {
      const bounds = child.getBoundingClientRect()
      return bounds.top >= box.top && bounds.bottom <= box.bottom
    })
  })).toBe(true)
})
