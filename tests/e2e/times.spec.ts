// Each scene has its own time and place, through typing, moving, undo and saving.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let app: ElectronApplication
let page: Page
let dir: string

test.beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'galley-times-'))
  app = await electron.launch({ args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, GALLEY_E2E_DIR: dir, ELECTRON_RENDERER_URL: '' } })
  page = await app.firstWindow()
})
test.afterAll(async () => {
  await app?.close()
})
const T = (fn: string, ...args: unknown[]) => page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const ids = (): Promise<string[]> => page.evaluate(() => (window as any).__galleyTest.state().data.project.binder.flatMap((c: any) => c.scenes.map((s: any) => s.id)))

test('one scene’s time and place is its own, and follows it when it moves', async () => {
  await expect(page.locator('#welcome')).toBeVisible()
  await page.click('#wnew')
  await page.fill('#dlgi', 'Times')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await page.click('#ed .ProseMirror')
  await page.keyboard.type('Shots rang out over the Mall, and nobody on the steps looked up until the second one.')
  await page.keyboard.press('Enter')
  await page.keyboard.type('The briefing room smelled of burnt coffee, and Nowak had already filled the whiteboard.')
  await page.fill('#cslug', 'The Mall · Monday · 11:42 p.m.')
  await page.click('#ed .ProseMirror p:nth-child(2)')
  await page.keyboard.press('Home')
  await T('splitScene')

  const cslug = page.locator('#cslug')
  await expect(cslug).toHaveValue('')
  await cslug.fill('FBI field office · Tuesday · 7:05 a.m.')
  const [a, b] = await ids()
  await T('openScene', a, 0)
  await expect(cslug).toHaveValue('The Mall · Monday · 11:42 p.m.')
  await T('openScene', b, 0)
  await expect(cslug).toHaveValue('FBI field office · Tuesday · 7:05 a.m.')

  await T('render')
  await expect(page.locator('#pages .opener .slug')).toHaveText(['The Mall · Monday · 11:42 p.m.'])
  await expect(page.locator('#pages .flow p.slug')).toHaveText(['FBI field office · Tuesday · 7:05 a.m.'])
  await page.mouse.move(5, 5)
  await page.screenshot({ path: process.env.GALLEY_SHOT || path.join(dir, 'times.png') })

  // The keyboard move, then undo.
  await page.click('#bbinder')
  const row = page.locator(`#tree .row[data-s="${b}"]`)
  await row.focus()
  await page.keyboard.press('Alt+Shift+ArrowUp')
  await expect.poll(ids).toEqual([b, a])
  await T('render')
  await expect(page.locator('#pages .opener .slug')).toHaveText(['FBI field office · Tuesday · 7:05 a.m.'])
  await expect(page.locator('#pages .flow p.slug')).toHaveText(['The Mall · Monday · 11:42 p.m.'])
  // A line changed since the move is kept when the move is undone.
  await T('openScene', a, 0)
  await cslug.fill('The Mall · Monday · midnight')
  await page.click('#bundo')
  await expect.poll(ids).toEqual([a, b])
  await T('render')
  await expect(page.locator('#pages .opener .slug')).toHaveText(['The Mall · Monday · midnight'])
  await expect(page.locator('#pages .flow p.slug')).toHaveText(['FBI field office · Tuesday · 7:05 a.m.'])

  // Deleting the first scene and undoing it puts both lines back.
  await T('deleteSceneNow', a)
  await T('render')
  await expect(page.locator('#pages .opener .slug')).toHaveText(['FBI field office · Tuesday · 7:05 a.m.'])
  await page.click('#bundo')
  await expect.poll(ids).toEqual([a, b])
  await T('saveNow')
  const book = path.join(dir, 'Times.galley')
  expect(JSON.parse(readFileSync(path.join(book, 'project.json'), 'utf8')).binder[0].slug).toBe('The Mall · Monday · midnight')
  expect(JSON.parse(readFileSync(path.join(book, 'manuscript', b + '.json'), 'utf8')).slug).toBe('FBI field office · Tuesday · 7:05 a.m.')
})
