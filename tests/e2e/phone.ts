import { test as base } from '@playwright/test'

// 1344 × 2992 at 480 dpi. A mobile viewport alone still reports zero for both system bars.
export const test = base.extend({
  page: async ({ page }, run, info) => {
    if (info.project.name === 'pixel-9-pro-xl') {
      const session = await page.context().newCDPSession(page)
      await session.send('Emulation.setSafeAreaInsetsOverride', {
        insets: { top: 67, topMax: 67, bottom: 24, bottomMax: 24 },
      })
    }
    await run(page)
  },
})
