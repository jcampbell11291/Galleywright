// Regression tests for the 2026-12-22 review: edits that undo, splitting,
// switching books or closing the window could lose.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let app: ElectronApplication
let page: Page
let dir: string

const launch = async (): Promise<void> => {
  app = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, ELECTRON_RENDERER_URL: '' }
  })
  page = await app.firstWindow()
}
// Each test starts the app afresh, with one new book open.
test.beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'galley-review-e2e-'))
  await launch()
  await newBook('One', true)
})
test.afterEach(async () => {
  await app?.close()
})

const T = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const J = (...p: string[]) => JSON.parse(readFileSync(path.join(dir, ...p), 'utf8'))
const newBook = async (name: string, first = false): Promise<void> => {
  if (first) await page.click('#wnew')
  else await page.evaluate(() => void (window as any).__galleyTest.newBook())
  await page.fill('#dlgi', name)
  await page.click('#dlgok')
  await expect.poll(async () => (await T('state')).data?.project.title).toBe(name)
}
const type = async (text: string): Promise<void> => {
  await page.click('#ed .ProseMirror')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(text)
}
const binder = async () => (await T('state')).data.project.binder

test('undoing a structure step keeps a chapter title typed after it', async () => {
  await T('addScene')
  await page.fill('#ctitle', 'A title typed later')
  await T('undo')
  const b = await binder()
  expect(b[0].scenes).toHaveLength(1)
  expect(b[0].title).toBe('A title typed later')
})

test('splitting a scene takes its comments along, and undo brings them back', async () => {
  await type('First half here.')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Second')
  await T('addComment', 'On the second half')
  await page.click('#ed .ProseMirror p:nth-child(2)')
  await page.keyboard.press('Home')
  // The editor hears of a cursor move a moment after the browser makes it.
  await page.waitForTimeout(200)
  await T('splitScene')
  const [a, b] = (await binder())[0].scenes
  let sc = (await T('state')).data.scenes
  expect(sc[a.id].comments).toHaveLength(0)
  expect(sc[b.id].comments.map((c: { text: string }) => c.text)).toEqual(['On the second half'])
  // Words added to the old scene since the split are in a snapshot if undoing the split replaces them.
  await T('openScene', a.id)
  await type(' Written after the split.')
  await T('openScene', b.id)
  await T('undo')
  sc = (await T('state')).data.scenes
  expect(sc[a.id].comments).toHaveLength(1)
  expect(JSON.stringify(sc[a.id].doc)).toContain('Second')
  await expect
    .poll(() => {
      try {
        return readdirSync(path.join(dir, 'One.galley', 'snapshots', a.id)).map((n) => JSON.stringify(J('One.galley', 'snapshots', a.id, n))).join()
      } catch {
        return ''
      }
    })
    .toContain('Written after the split.')
})

test('a save on its way when another book opens is not written into that book', async () => {
  await T('saveNow')
  await newBook('Two')
  await type('Two’s own words.')
  await T('saveAll')
  // The page still shows Two while the main process has already opened One.
  await page.evaluate((p) => (window as any).galley.openRecent(p), path.join(dir, 'One.galley'))
  await type(' More.')
  await page.fill('#ctitle', 'Two’s chapter')
  await T('saveNow')
  expect(J('One.galley', 'project.json').title).toBe('One')
  await page.evaluate((p) => (window as any).galley.openRecent(p), path.join(dir, 'Two.galley'))
  expect(await T('saveNow')).toBe(true)
  expect(J('Two.galley', 'project.json').binder[0].title).toBe('Two’s chapter')
})

test('the series plot is saved when the book closes straight after typing', async () => {
  await T('startSeries', 'Saga')
  await page.fill('#sarc', 'Where it all goes.')
  await newBook('Three')
  await expect.poll(() => J('Saga.series', 'series.json').arc).toBe('Where it all goes.')
})

test('a chapter an assistant left with no scenes gets one that stays in the book', async () => {
  await T('saveAll')
  await app.close()
  const p = J('One.galley', 'project.json')
  p.binder.push({ ...p.binder[0], id: '01JZZZZZZZZZZZZZZZZZZZZZZZ', title: 'Empty', scenes: [] })
  writeFileSync(path.join(dir, 'One.galley', 'project.json'), JSON.stringify(p))
  await launch()
  await page.click('#wrecent button')
  await expect.poll(async () => (await T('state')).data?.project.title).toBe('One')
  await expect.poll(() => J('One.galley', 'project.json').binder[1].scenes.length).toBe(1)
})
