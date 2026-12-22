// Two scenes side by side: both can be written in, undo goes to the right one,
// and the same scene in both stays the same.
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
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-split-')), ELECTRON_RENDERER_URL: '' }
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
const one = () => page.locator('#ed .ProseMirror')
const two = () => page.locator('#ed2 .ProseMirror')
const at = { position: { x: 60, y: 12 } }

test('edits two scenes, with undo in the one written in', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Split Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await one().click(at)
  await page.keyboard.type('First scene.')
  await T('addScene')
  await page.keyboard.type('Second scene.')
  const scenes = (await T('state')).data.project.binder[0].scenes.map((s: any) => s.id)
  await T('openScene', scenes[0])

  await page.click('#bsplit')
  await expect(two()).toHaveText('Second scene.')
  await expect(page.locator('.desk')).toBeHidden()
  await two().click(at)
  await page.keyboard.press('Control+End')
  await page.waitForTimeout(700) // so undo counts this as a new step
  await page.keyboard.type(' More.')
  await expect(two()).toHaveText('Second scene. More.')
  await expect(one()).toHaveText('First scene.')
  // Formatting goes to the pane with the cursor.
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft')
  await page.click('.tools [data-mark="em"]')
  await expect(two().locator('i')).toHaveText('More.')
  if (shots) await page.screenshot({ path: path.join(shots, 'split.png') })
  await page.click('#bundo')
  await page.click('#bundo')
  await expect(two()).toHaveText('Second scene.')
  await expect(one()).toHaveText('First scene.')
  await T('saveNow')
  const doc = (await T('state')).data.scenes[scenes[1]].doc
  expect(JSON.stringify(doc)).toContain('Second scene.')
})

test('shows the same scene twice, in step', async () => {
  const id = (await T('state')).cur.scene
  await page.selectOption('#sec2', id)
  await expect(two()).toHaveText('First scene.')
  await two().click(at)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Both.')
  await expect(one()).toHaveText('First scene. Both.')
  await one().click(at)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Yes.')
  await expect(two()).toHaveText('First scene. Both. Yes.')
})

test('swaps, and tools that need the first pane bring the scene over', async () => {
  const ids = (await T('state')).data.project.binder[0].scenes.map((s: any) => s.id)
  await T('openSecond', ids[1])
  await page.click('#swap2')
  await expect(one()).toHaveText('Second scene.')
  await expect(two()).toHaveText('First scene. Both. Yes.')
  await two().click(at)
  await page.click('#icom')
  await expect(one()).toHaveText('First scene. Both. Yes.')
  await expect(one().locator('.cm')).toHaveCount(1)
})

test('closes when its scene is deleted, or a page view is asked for', async () => {
  const st = await T('state')
  const other = st.data.project.binder[0].scenes.map((s: any) => s.id).find((x: string) => x !== st.cur.scene)
  await T('deleteSceneNow', other)
  await expect(page.locator('.writer2')).toBeHidden()
  await page.keyboard.press('Escape')
  await page.click('#bsplit')
  await expect(page.locator('.writer2')).toBeVisible()
  await page.click('#vboth')
  await expect(page.locator('.writer2')).toBeHidden()
  await expect(page.locator('.desk')).toBeVisible()
})
