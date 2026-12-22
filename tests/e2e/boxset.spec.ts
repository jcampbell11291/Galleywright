// A box set: a series' books and a picked one, in order, as one ebook, PDF and Word file.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'

const root = path.resolve(import.meta.dirname, '../..')
const shots = process.env.GALLEY_SHOTS || ''
let appRef: ElectronApplication
let page: Page
const dir = mkdtempSync(path.join(tmpdir(), 'galley-box-'))

test.beforeAll(async () => {
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, GALLEY_E2E_LIBRARY: path.join(dir, 'Spinoff.galley'), GALLEY_E2E_IMAGE: path.join(root, 'tests/fixtures/map.png'), ELECTRON_RENDERER_URL: '' }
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
const write = async (text: string) => {
  await page.locator('#ed .ProseMirror').click({ position: { x: 60, y: 12 } })
  await page.keyboard.type(text)
  await T('saveNow')
}
const newBook = async (title: string) => {
  await page.evaluate(() => void (window as any).__galleyTest.newBook())
  await page.fill('#dlgi', title)
  await page.click('#dlgok')
  await expect.poll(async () => (await T('state')).data?.project.title).toBe(title)
}
const made = async (name: string): Promise<Buffer> => {
  await expect.poll(() => existsSync(path.join(dir, name)), { timeout: 20000 }).toBe(true)
  await page.waitForTimeout(300)
  return readFileSync(path.join(dir, name))
}
const titles = () => page.locator('.bxt').allTextContents()

test('gathers the books and puts them in order', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Spinoff')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await write('Spinoff words.')
  await page.click('#iimg')
<<<<<<< HEAD
  // The picture arrives a moment after the click; saving before then would leave it out.
  await expect(page.locator('#ed .ProseMirror img')).toHaveCount(1)
=======
  // The picture is copied into the book first, so it comes in a moment later.
  await expect(page.locator('#ed figure img')).toHaveCount(1)
>>>>>>> origin/main
  await T('saveNow')
  await newBook('Custody')
  await write('Custody words.')
  await T('startSeries', 'Hawk')
  await T('nextBook', 'Provenance')
  await expect.poll(async () => (await T('state')).data.project.title).toBe('Provenance')
  await write('Provenance words.')

  await page.click('#bfile')
  await page.click('#fbox')
  await expect(page.locator('#bxtitle')).toHaveValue('Hawk: The Complete Series')
  await page.fill('#bxtitle', 'Hawk Files')
  await page.click('[data-bx="series"]')
  await expect.poll(titles).toEqual(['Provenance', 'Custody'])
  await page.click('[aria-label="Move Custody up"]')
  await page.click('[data-bx="add"]')
  await expect.poll(titles).toEqual(['Custody', 'Provenance', 'Spinoff'])
  if (shots) await page.screenshot({ path: path.join(shots, 'boxset.png') })
})

test('exports them as one book, and leaves the open one alone', async () => {
  const before = JSON.stringify((await T('state')).data.project.binder)
  await page.click('[data-bx="epub"]')
  const z = await JSZip.loadAsync(await made('Hawk Files.epub'))
  const nav = await z.file('OEBPS/nav.xhtml')!.async('string')
  expect([...nav.matchAll(/Book (One|Two|Three): \w+/g)].map((m) => m[0])).toEqual(['Book One: Custody', 'Book Two: Provenance', 'Book Three: Spinoff'])
  // A picture from a book that isn't open comes along.
  expect(Object.keys(z.files).filter((f) => /OEBPS\/images\/.+/.test(f))).toHaveLength(1)
  await page.click('[data-bx="pdf"]')
  const pdf = await PDFDocument.load(await made('Hawk Files.pdf'))
  // Title, contents, then a right-hand page for each book and its one chapter.
  expect(pdf.getPageCount()).toBe(8)
  await page.click('[data-bx="docx"]')
  expect((await made('Hawk Files.docx')).subarray(0, 2).toString()).toBe('PK')
  const st = await T('state')
  expect(JSON.stringify(st.data.project.binder)).toBe(before)
  expect(st.data.project.title).toBe('Provenance')
  await expect(page.locator('#pcount')).toHaveText('1 page')
})

test('says so when a book has moved', async () => {
  renameSync(path.join(dir, 'Spinoff.galley'), path.join(dir, 'Elsewhere.galley'))
  await page.click('[data-bx="epub"]')
  await expect(page.locator('#toastt')).toContainText('there is no book at')
  await page.click('[aria-label="Take Spinoff out"]')
  await expect.poll(titles).toEqual(['Custody', 'Provenance'])
})
