// A book kept in a synced (OneDrive / Google Drive) folder: the app names the
// folder's sync service, takes in another computer's changes, turns a sync
// app's conflict copy into a snapshot, warns when the book is open on another
// computer, and never saves over a version it hasn't seen without keeping it.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { noteAssistantWrite } from '../../src/main/sync'

const root = path.resolve(import.meta.dirname, '../..')
// The book lives under a folder named like OneDrive's, so the app recognises it.
const dir = path.join(mkdtempSync(path.join(tmpdir(), 'galley-sync-')), 'OneDrive')
mkdirSync(dir)
const book = path.join(dir, 'Synced.galley')
let app: ElectronApplication | null = null

async function launch(): Promise<Page> {
  app = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, ELECTRON_RENDERER_URL: '' }
  })
  return app.firstWindow()
}
const T = (page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const sceneFile = (id: string): string => path.join(book, 'manuscript', id + '.json')
const project = () => JSON.parse(readFileSync(path.join(book, 'project.json'), 'utf8'))
const withText = (s: any, t: string) => ({ ...s, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] } })

test.afterAll(async () => {
  await app?.close().catch(() => {})
})

let page: Page
let ids: string[] = []

test('a book in a OneDrive folder says so, and leaves a note that it is open here', async () => {
  page = await launch()
  await page.click('#wnew')
  await page.fill('#dlgi', 'Synced')
  await page.click('#dlgok')
  await page.click('#ed .ProseMirror')
  await page.keyboard.type('First scene, written here.')
  await T(page, 'addScene')
  await page.click('#ed .ProseMirror')
  await page.keyboard.type('Second scene.')
  expect(await T(page, 'saveNow')).toBe(true)
  ids = project().binder[0].scenes.map((s: { id: string }) => s.id)
  await expect(page.locator('#fcloud')).toContainText('This folder is in OneDrive')
  expect(readdirSync(path.join(book, 'open-on'))).toHaveLength(1)
})

test('another computer’s change to a scene comes in, and is named as such', async () => {
  const s1 = JSON.parse(readFileSync(sceneFile(ids[0]), 'utf8'))
  writeFileSync(sceneFile(ids[0]), JSON.stringify(withText(s1, 'First scene, rewritten on the laptop.')))
  await expect(page.locator('#toastt')).toContainText('changed on another computer or in another program')
  await expect.poll(async () => JSON.stringify((await T(page, 'state')).data.scenes[ids[0]].doc)).toContain('rewritten on the laptop')
})

test('a change the MCP server made is still put down to the AI assistant', async () => {
  const s1 = JSON.parse(readFileSync(sceneFile(ids[0]), 'utf8'))
  const text = JSON.stringify(withText(s1, 'First scene, edited by the assistant.'))
  await noteAssistantWrite(path.join(dir, 'userData'), sceneFile(ids[0]), text)
  writeFileSync(sceneFile(ids[0]), text)
  await expect(page.locator('#toastt')).toContainText('AI assistant changed')
})

test('a sync app’s conflict copy becomes a snapshot of the scene', async () => {
  const s2 = JSON.parse(readFileSync(sceneFile(ids[1]), 'utf8'))
  const copy = path.join(book, 'manuscript', `${ids[1]}-LAPTOP.json`)
  writeFileSync(copy, JSON.stringify(withText(s2, 'Second scene, the laptop’s version.')))
  await expect(page.locator('#toastt')).toContainText('changed on two computers before they synced', { timeout: 15000 })
  expect(existsSync(copy)).toBe(false)
  expect(readdirSync(path.join(book, 'trash'))).toContain(`conflict-${ids[1]}-LAPTOP.json`)
  const snaps = readdirSync(path.join(book, 'snapshots', ids[1]))
  expect(snaps).toHaveLength(1)
  expect(readFileSync(path.join(book, 'snapshots', ids[1], snaps[0]), 'utf8')).toContain('the laptop’s version')
})

test('the book being opened on another computer is pointed out', async () => {
  writeFileSync(path.join(book, 'open-on', 'LAPTOP.json'), JSON.stringify({ computer: 'LAPTOP', seen: new Date().toISOString() }))
  await expect(page.locator('#toastt')).toContainText('also open on LAPTOP', { timeout: 20000 })
})

test('closing removes this computer’s note; opening again warns about the other one', async () => {
  await app!.close()
  app = null
  expect(readdirSync(path.join(book, 'open-on'))).toEqual(['LAPTOP.json'])
  writeFileSync(path.join(book, 'open-on', 'LAPTOP.json'), JSON.stringify({ computer: 'LAPTOP', seen: new Date().toISOString() }))
  page = await launch()
  await page.click('#wrecent button')
  await expect(page.locator('#toastt')).toContainText('also open on LAPTOP')
})
