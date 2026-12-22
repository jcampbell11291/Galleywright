// Using the app without a mouse: going between the parts of the window, opening
// and closing a panel, and moving through the sidebar and reordering it.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let appRef: ElectronApplication
let page: Page
const T = (fn: string, ...args: unknown[]) => page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const focused = (): Promise<string> => page.evaluate(() => document.activeElement?.id || document.activeElement?.className || '')
/** The sidebar as titles: chapters, with their scenes after them. */
const order = async (): Promise<string[]> => {
  const { project, scenes } = (await T('state')).data
  return project.binder.map((c: any) => `${c.title}: ${c.scenes.map((s: any) => scenes[s.id].title).join(' ')}`)
}

test.beforeAll(async () => {
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-keys-')), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  await page.click('#wnew')
  await page.fill('#dlgi', 'Keys')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await page.click('#bbinder')
  await page.fill('#ctitle', 'One')
  await page.fill('#stitle', 'a')
  await T('addScene')
  await page.fill('#stitle', 'b')
  await T('addChapter')
  await page.fill('#ctitle', 'Two')
  await page.fill('#stitle', 'c')
  await page.waitForTimeout(300)
})
test.afterAll(async () => {
  await appRef?.close()
})

test('F6 goes round the parts of the window, and Shift+F6 back', async () => {
  await page.click('#vwrite')
  await page.locator('#ed .ProseMirror').click()
  await page.keyboard.press('F6')
  expect(await focused()).toBe('bbinder')
  await page.keyboard.press('F6')
  expect(await focused()).toContain('row scn')
  await page.keyboard.press('F6')
  expect(await focused()).toContain('ProseMirror')
  await page.keyboard.press('Shift+F6')
  expect(await focused()).toContain('row scn')
})

test('a panel opened with the keyboard takes the focus, and gives it back', async () => {
  await page.locator('#bsetup').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#setup')).toHaveClass(/open/)
  expect(await focused()).toBe('xsetup')
  await page.keyboard.press('Escape')
  await expect(page.locator('#setup')).not.toHaveClass(/open/)
  expect(await focused()).toBe('bsetup')
})

test('arrows move through the sidebar, and Alt+Shift with them moves what is there', async () => {
  expect(await order()).toEqual(['One: a b', 'Two: c'])
  await page.locator('#tree .row.scn', { hasText: 'b' }).focus()
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('#tree .row:focus')).toContainText('a')
  await page.keyboard.press('Alt+Shift+ArrowDown')
  await expect.poll(order).toEqual(['One: b a', 'Two: c'])
  await expect(page.locator('#tree .row:focus')).toContainText('a')
  await page.keyboard.press('Alt+Shift+ArrowDown')
  await expect.poll(order).toEqual(['One: b', 'Two: a c'])
  await page.keyboard.press('Alt+Shift+ArrowUp')
  await expect.poll(order).toEqual(['One: b a', 'Two: c'])
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('#tree .row:focus')).toHaveClass(/\bch\b/)
  await page.keyboard.press('Alt+Shift+ArrowDown')
  await expect.poll(order).toEqual(['Two: c', 'One: b a'])
  await page.keyboard.press('Control+z')
  await expect.poll(order).toEqual(['One: b a', 'Two: c'])
})
