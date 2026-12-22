// Themes: use one, undo it, save one, share it as a file and add it back.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const shots = process.env.GALLEY_SHOTS || ''
let appRef: ElectronApplication
let page: Page
const dir = mkdtempSync(path.join(tmpdir(), 'galley-themes-'))

test.beforeAll(async () => {
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, GALLEY_E2E_THEME: path.join(dir, 'Night theme.json'), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page]', m.text())
  })
  page.on('pageerror', (e) => console.log('[error]', e.message))
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {})
})
test.afterAll(async () => {
  await appRef?.close()
})

const T = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const settings = async () => (await T('state')).data.project.settings
const saved = () => JSON.parse(readFileSync(path.join(dir, 'userData', 'themes.json'), 'utf8')).themes

test('uses a theme and undoes it', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Theme Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await page.click('#bsetup')
  await expect(page.locator('.tuse[aria-pressed="true"]')).toHaveText('Modern')
  await page.click('.tuse:text-is("Large print")')
  await expect(page.locator('#s-size')).toHaveValue('16')
  await expect(page.locator('#s-font')).toHaveValue('Literata')
  await expect(page.locator('.tuse[aria-pressed="true"]')).toHaveText('Large print')
  await page.waitForTimeout(400)
  if (shots) await page.screenshot({ path: path.join(shots, 'themes.png') })
  await page.click('#toastu')
  await expect(page.locator('#s-size')).toHaveValue('12')
})

test('saves the look, exports it, deletes it and adds it back', async () => {
  await page.selectOption('#s-font', 'Lora')
  await page.check('#themepage')
  await page.click('#themesave')
  await page.fill('#dlgi', 'Night')
  await page.click('#dlgok')
  const mine = page.locator('.theme:has([data-ta="del"]) .tuse')
  await expect(mine).toHaveText('Night')
  expect(saved()[0]).toMatchObject({ name: 'Night', settings: { font: 'Lora', w: 5.5 } })
  await page.click('[data-ta="share"]')
  await expect.poll(() => existsSync(path.join(dir, 'Night theme.json'))).toBe(true)
  await page.click('[data-ta="del"]')
  await expect(mine).toHaveCount(0)
  expect(saved()).toEqual([])
  await page.click('.tuse:text-is("Plain")')
  await page.click('#themeimport')
  await expect(mine).toHaveText('Night')
  await mine.click()
  expect((await settings()).font).toBe('Lora')
  await page.click('#themeimport')
  await expect(page.locator('#toastt')).toContainText('already')
  await expect(mine).toHaveCount(1)
})
