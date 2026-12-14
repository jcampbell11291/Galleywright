// Regression tests for the December 2026 review: nothing typed may be lost to a
// damaged or newer scene file, a moved book folder or a failed save, and book
// files can't inject markup into the page. Each test starts the app afresh.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const dir = mkdtempSync(path.join(tmpdir(), 'galley-safety-'))
const book = path.join(dir, 'Safe.galley')
let app: ElectronApplication | null = null

async function launch(): Promise<Page> {
  app = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, GALLEY_E2E_CLAUDE: 'fake', ELECTRON_RENDERER_URL: '' }
  })
  return app.firstWindow()
}
const T = (page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const sceneFile = (id: string): string => path.join(book, 'manuscript', id + '.json')
const project = () => JSON.parse(readFileSync(path.join(book, 'project.json'), 'utf8'))

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = null
})

let ids: string[] = []

test('setup: a book with two scenes', async () => {
  const page = await launch()
  await page.click('#wnew')
  await page.fill('#dlgi', 'Safe')
  await page.click('#dlgok')
  await page.click('#ed .ProseMirror')
  await page.keyboard.type('Original words of scene one.')
  await T(page, 'addScene')
  await page.click('#ed .ProseMirror')
  await page.keyboard.type('Second scene text.')
  await T(page, 'saveNow')
  ids = project().binder[0].scenes.map((s: { id: string }) => s.id)
  expect(ids).toHaveLength(2)
})

test('a scene with unknown formatting keeps its words, and the original is copied first', async () => {
  const s1 = JSON.parse(readFileSync(sceneFile(ids[0]), 'utf8'))
  s1.doc.content[0].content[0].marks = [{ type: 'highlight' }]
  writeFileSync(sceneFile(ids[0]), JSON.stringify(s1))
  const page = await launch()
  await page.click('#wrecent button')
  await expect(page.locator('#ed .ProseMirror')).toContainText('Original words of scene one.')
  await expect(page.locator('#toastt')).toContainText('original files were copied')
  await page.click('#ed .ProseMirror')
  await page.keyboard.press('End')
  await page.keyboard.type(' More.')
  expect(await T(page, 'saveNow')).toBe(true)
  expect(JSON.stringify(JSON.parse(readFileSync(sceneFile(ids[0]), 'utf8')).doc)).toContain('Original words of scene one. More.')
  const copies = readdirSync(path.join(book, 'trash')).filter((n) => n.startsWith(ids[0] + '.original-'))
  expect(copies).toHaveLength(1)
  expect(readFileSync(path.join(book, 'trash', copies[0]), 'utf8')).toContain('highlight')
})

test('an unreadable scene stays in the book, locked and untouched', async () => {
  const broken = '{"schema":1,"id"'
  writeFileSync(sceneFile(ids[1]), broken)
  const page = await launch()
  await page.click('#wrecent button')
  await expect(page.locator('#toastt')).toContainText('couldn’t be read')
  await T(page, 'openScene', ids[1])
  await expect(page.locator('#ed .ProseMirror')).toContainText('couldn’t be read')
  await expect(page.locator('#ed .ProseMirror')).toHaveAttribute('contenteditable', 'false')
  // A change elsewhere saves project.json; the scene must stay listed and its file unchanged.
  await page.fill('#ctitle', 'Renamed chapter')
  expect(await T(page, 'saveNow')).toBe(true)
  expect(project().binder[0].title).toBe('Renamed chapter')
  expect(project().binder[0].scenes.map((s: { id: string }) => s.id)).toEqual(ids)
  expect(readFileSync(sceneFile(ids[1]), 'utf8')).toBe(broken)
  writeFileSync(sceneFile(ids[1]), JSON.stringify({ schema: 1, id: ids[1], doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second scene text.' }] }] } }))
})

test('ids in book files cannot inject markup', async () => {
  const p = project()
  p.binder[0].id = 'c"><img id="pwn" src="x.png">'
  p.glossaries[0].id = 'g"><img id="pwn2" src="x.png">'
  writeFileSync(path.join(book, 'project.json'), JSON.stringify(p))
  const s = JSON.parse(readFileSync(sceneFile(ids[0]), 'utf8'))
  s.comments = [{ id: 'z"><img id="pwn3" src="x.png">', text: 'hi', author: 'me', created: '2026-01-01' }]
  writeFileSync(sceneFile(ids[0]), JSON.stringify(s))
  const page = await launch()
  await page.click('#wrecent button')
  await expect(page.locator('#ed .ProseMirror')).toContainText('Original words')
  expect(await page.locator('#pwn, #pwn2, #pwn3').count()).toBe(0)
})

test('a book folder moved while open is not re-created; saving fails loudly', async () => {
  const page = await launch()
  await page.click('#wrecent button')
  await expect(page.locator('#ed .ProseMirror')).toContainText('Original words')
  renameSync(book, book + '-moved')
  try {
    await page.click('#ed .ProseMirror')
    await page.keyboard.type(' after-move')
    expect(await T(page, 'saveNow')).toBe(false)
    await expect(page.locator('#status')).toContainText('isn’t at')
    expect(existsSync(book)).toBe(false)
  } finally {
    renameSync(book + '-moved', book)
  }
})

test('closing after a failed save keeps the window open', async () => {
  const page = await launch()
  await page.click('#wrecent button')
  await expect(page.locator('#ed .ProseMirror')).toContainText('Original words')
  renameSync(book, book + '-away')
  try {
    await page.click('#ed .ProseMirror')
    await page.keyboard.type(' UNSAVED')
    const closed = await app!.evaluate(
      ({ BrowserWindow }) =>
        new Promise<boolean>((resolve) => {
          const w = BrowserWindow.getAllWindows()[0]
          w.once('closed', () => resolve(true))
          w.close()
          setTimeout(() => resolve(false), 3000)
        })
    )
    expect(closed).toBe(false)
    expect(await app!.evaluate(() => (globalThis as Record<string, unknown>).__galleyCloseBlocked)).toMatch(/isn’t at/)
  } finally {
    renameSync(book + '-away', book)
  }
  // With the folder back, the same close saves and goes through.
  const closed = await app!.evaluate(
    ({ BrowserWindow }) =>
      new Promise<boolean>((resolve) => {
        const w = BrowserWindow.getAllWindows()[0]
        w.once('closed', () => resolve(true))
        w.close()
        setTimeout(() => resolve(false), 5000)
      })
  )
  expect(closed).toBe(true)
  expect(JSON.stringify(JSON.parse(readFileSync(sceneFile(ids[0]), 'utf8')).doc)).toContain('UNSAVED')
})
