// The top bar in a narrow (half-screen) window: it stays one row and the
// formatting tools scroll sideways instead of stacking down over the page.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let appRef: ElectronApplication
let page: Page

test.beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'galley-toolbar-e2e-'))
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
})

test.afterAll(async () => {
  await appRef?.close()
})

const bar = () =>
  page.evaluate(() => {
    const b = document.querySelector('#bar') as HTMLElement
    const t = document.querySelector('.tools') as HTMLElement
    return { h: b.offsetHeight, tw: t.clientWidth, sw: t.scrollWidth, th: t.offsetHeight, bsw: b.scrollWidth, bcw: b.clientWidth }
  })

test('the top bar stays one row in a half-screen window', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Narrow')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()

  await page.setViewportSize({ width: 1400, height: 800 })
  const wide = await bar()
  expect(wide.h).toBeLessThan(60)

  // Half of a 1920 px screen at 100%, and of a 2560 px screen at 150% scaling.
  for (const width of [960, 853]) {
    await page.setViewportSize({ width, height: 800 })
    const b = await bar()
    if (process.env.GALLEY_SHOT) await page.screenshot({ path: `${process.env.GALLEY_SHOT}-${width}.png` })
    expect(b.h).toBeLessThan(60)
    expect(b.th).toBeLessThan(44)
    // The tools that do not fit are reached by scrolling sideways.
    expect(b.sw).toBeGreaterThan(b.tw)
    // A mouse wheel scrolls them too.
    await page.locator('.tools').hover()
    await page.mouse.wheel(0, 200)
    await expect.poll(() => page.locator('.tools').evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    // The page side buttons stay on screen.
    await expect(page.locator('#bsetup')).toBeInViewport()
    await expect(page.locator('#bbinder')).toBeInViewport()
    await page.locator('.tools').evaluate((el) => (el.scrollLeft = 0))
  }
  // Very narrow: the whole bar still is one row.
  await page.setViewportSize({ width: 600, height: 800 })
  expect((await bar()).h).toBeLessThan(60)
  await page.setViewportSize({ width: 1400, height: 800 })
})
