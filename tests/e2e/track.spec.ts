// Track changes with the real keyboard: typing, Backspace and Enter are marked,
// the pages show the text as if accepted, and the bar accepts and rejects.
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
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-track-')), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page]', m.text())
  })
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {})
})
test.afterAll(async () => {
  await appRef?.close()
})

const T = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const ed = () => page.locator('#ed .ProseMirror')
const press = async (key: string, times = 1): Promise<void> => {
  for (let i = 0; i < times; i++) await page.keyboard.press(key)
}
/** Click near the top of the text, clear of a notice at the bottom of a small window. */
const clickText = () => ed().click({ position: { x: 40, y: 12 } })

test('marks what is typed and deleted, and shows the pages as if accepted', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Tracked Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await clickText()
  await page.keyboard.type('Hawk ran home. Nowak waited.')
  await page.click('#btrack')
  await expect(page.locator('#trkbar')).toBeVisible()
  await expect(page.locator('#btrack')).toHaveClass(/on/)

  // Backspace over "waited." and type instead.
  await clickText()
  await press('Control+End')
  await press('Backspace', 7)
  await page.keyboard.type('slept.')
  await expect(ed().locator('del.tc')).toHaveText('waited.')
  await expect(ed().locator('ins.tc')).toHaveText('slept.')
  // A letter just typed is really taken out.
  await press('Backspace')
  await expect(ed().locator('ins.tc')).toHaveText('slept')
  // Select a word and type over it.
  await press('Control+Home')
  await press('ArrowRight', 5)
  await press('Shift+ArrowRight', 3)
  await page.keyboard.type('walked')
  await expect(ed().locator('ins.tc').first()).toHaveText('walked')
  // A new paragraph.
  await press('Control+End')
  await press('Enter')
  await page.keyboard.type('New line.')
  await expect(ed().locator('p[data-brk=ins]')).toHaveCount(1)
  await T('render')
  await expect(page.locator('.page.recto').first()).toContainText('Hawk walked home. Nowak slept')
  await expect(page.locator('.page.recto').first()).not.toContainText('ran')
  await expect(page.locator('#trkwhat')).toContainText('You added “')
  if (shots) await page.screenshot({ path: path.join(shots, 'track.png') })
})

test('undo and redo go through tracked edits', async () => {
  await T('undo')
  await expect(ed()).not.toContainText('New line.')
  await T('redo')
  await expect(ed()).toContainText('New line.')
})

test('accepts and rejects changes one at a time and all together', async () => {
  await clickText()
  await press('Control+Home')
  await page.click('#trknext')
  await expect(page.locator('#trkwhat')).toContainText('You deleted “ran”')
  await page.click('#trkno')
  await expect(ed()).toContainText('Hawk ran ')
  // It moves on to the next change: the word typed in its place.
  await expect(page.locator('#trkwhat')).toContainText('You added “walked”')
  await page.click('#trkno')
  await expect(ed().locator('p').first()).toContainText('Hawk ran home.')
  await expect(ed().locator('ins.tc', { hasText: 'walked' })).toHaveCount(0)

  // Another scene with a change: "all in the book" takes both, and one undo brings both back.
  await T('addScene')
  await page.keyboard.press('Control+End')
  await clickText()
  await page.keyboard.type('Second scene.')
  await expect(page.locator('#trkcount')).toContainText('in the book')
  await page.selectOption('#trkall', 'accept-book')
  await expect(ed().locator('.tc')).toHaveCount(0)
  await expect(page.locator('#toast')).toContainText('2 scenes')
  await T('undo')
  await expect(ed().locator('ins.tc')).toHaveText('Second scene.')
  await page.selectOption('#trkall', 'reject-book')
  const texts = async (): Promise<string> => JSON.stringify(Object.values((await T('state')).data.scenes).map((s: any) => s.doc))
  await expect.poll(texts).not.toMatch(/Second scene|New line|"ins"|"del"/)
  expect(await texts()).toContain('Hawk ran home. Nowak waited.')
})

test('turned off, edits are plain again; the setting is saved with the book', async () => {
  expect((await T('state')).data.project.track).toBe(true)
  await page.click('#btrack')
  await expect(page.locator('#trkbar')).toBeHidden()
  await clickText()
  await page.keyboard.type('Plain.')
  await expect(ed().locator('.tc')).toHaveCount(0)
  expect((await T('state')).data.project.track).toBeUndefined()
})
