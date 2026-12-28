// The page preview's own bar (layout, zoom, page count) has to stay readable
// while white pages scroll behind it.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const shots = process.env.GALLEY_SHOTS || ''
let appRef: ElectronApplication
let page: Page

test.beforeAll(async () => {
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-preview-')), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  page.on('pageerror', (e) => console.log('[error]', e.message))
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {})
})
test.afterAll(async () => {
  await appRef?.close()
})

for (const theme of ['light', 'dark'])
  test(`the preview's bar covers the pages behind it, ${theme}`, async () => {
    if (await page.locator('#welcome').isVisible()) {
      await page.click('#wnew')
      await page.fill('#dlgi', 'Preview Book')
      await page.click('#dlgok')
      await expect(page.locator('#welcome')).toBeHidden()
      await page.click('#vpages')
      await expect(page.locator('#pages .page:not(.ghost)').first()).toBeVisible()
      // Wider and taller than the window, so it scrolls both ways.
      for (let i = 0; i < 6; i++) await page.click('#zi')
    }
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
    const bar = page.locator('.dbar')
    const desk = page.locator('.desk')
    await desk.evaluate((d) => d.scrollTo(0, 0))
    const before = await bar.boundingBox()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(300)
    const clear = await bar.screenshot()
    const moved = await desk.evaluate((d) => {
      d.scrollTo(200, 120)
      return [d.scrollLeft, d.scrollTop]
    })
    expect(moved).toEqual([200, 120])
    await page.waitForTimeout(300)
    if (shots) await page.screenshot({ path: path.join(shots, `preview-bar-${theme}.png`) })
    // Still in place, and it looks the same with a page behind it as without.
    expect(await bar.boundingBox()).toEqual(before)
    expect((await bar.screenshot()).equals(clear)).toBe(true)
  })
