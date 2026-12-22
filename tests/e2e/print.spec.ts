// For printers: bleed, PDF/X-1a and large print, from the real PDF maker.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import { PDFDocument, type PDFRawStream } from 'pdf-lib'
import { checkPdfX } from '../../src/export/pdfx'

const root = path.resolve(import.meta.dirname, '../..')
const shots = process.env.GALLEY_SHOTS || ''
let appRef: ElectronApplication
let page: Page
const dir = mkdtempSync(path.join(tmpdir(), 'galley-print-'))

test.beforeAll(async () => {
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, GALLEY_E2E_IMAGE: path.join(root, 'tests/fixtures/map.png'), ELECTRON_RENDERER_URL: '' }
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
const load = async (name: string) => {
  const f = path.join(dir, name)
  await expect.poll(() => existsSync(f), { timeout: 20000 }).toBe(true)
  await page.waitForTimeout(300)
  const bytes = readFileSync(f)
  return { bytes, doc: await PDFDocument.load(bytes, { updateMetadata: false }) }
}

test('a picture fills its page, and the PDF has room to cut it', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Print Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await page.locator('#ed .ProseMirror').click({ position: { x: 60, y: 12 } })
  await page.keyboard.type('It was a dark and stormy night, and the contents of the ledger were extraordinarily incriminating. '.repeat(30))
  await page.click('#iimg')
  await page.check('#impage')
  await page.check('#imfill')
  await expect(page.locator('#toastt')).toContainText('bleed')
  await page.click('#bsetup')
  await page.check('#s-bleed')
  await expect(page.locator('.page.fillpage')).toHaveCount(1)
  await page.fill('#s-mo', '0.3')
  await expect(page.locator('#prnote')).toContainText('0.375 in with bleed')
  await page.fill('#s-mo', '0.625')
  await expect(page.locator('#prnote')).toBeHidden()
  await page.waitForTimeout(300)
  if (shots) await page.screenshot({ path: path.join(shots, 'bleed.png') })
  await page.click('#xsetup')
  await page.click('#bfile')
  await page.click('#xpdf')
  const { doc } = await load('Print Book.pdf')
  expect(doc.getPageCount()).toBe(await T('pages'))
  expect(doc.getPage(0).getMediaBox()).toMatchObject({ width: 5.625 * 72, height: 8.75 * 72 })
  expect(doc.getPage(1).getTrimBox()).toEqual({ x: 9, y: 9, width: 396, height: 612 })
})

test('makes PDF/X-1a in black and white', async () => {
  await page.selectOption('#xpdfk', 'x')
  await page.locator('#xpdfn').scrollIntoViewIfNeeded()
  if (shots) await page.screenshot({ path: path.join(shots, 'pdfx.png') })
  await page.click('#xpdf')
  const { bytes, doc } = await load('Print Book - PDFX.pdf')
  expect(await checkPdfX(bytes)).toEqual([])
  expect(doc.getPageCount()).toBe(await T('pages'))
  // The picture covers the whole sheet, bleed and all: 405 x 630 pt, drawn at 300 to the inch.
  const last = doc.getPage(2).node.Contents() as PDFRawStream
  const drawn = inflateSync(last.contents).toString('latin1')
  const clip = [...drawn.slice(0, drawn.indexOf(' Do')).matchAll(/([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re/g)].at(-1)!.slice(1).map(Number)
  expect(clip[0]).toBeLessThanOrEqual(0)
  expect(clip[1]).toBeLessThanOrEqual(0)
  expect(clip[0] + clip[2]).toBeGreaterThan(1686)
  expect(clip[1] + clip[3]).toBeGreaterThan(2623)
})

test('makes a large print edition and leaves the book alone', async () => {
  const before = (await T('state')).data.project.settings
  const pages = await T('pages')
  await page.selectOption('#xpdfe', '18')
  await page.selectOption('#xpdft', '7x10')
  await page.selectOption('#xpdfk', '')
  await page.click('#xpdf')
  const { doc } = await load('Print Book - large print.pdf')
  expect(doc.getPage(0).getTrimBox()).toMatchObject({ width: 504, height: 720 })
  expect((await T('state')).data.project.settings).toEqual(before)
  expect(await T('pages')).toBe(pages)
  expect(await page.evaluate(() => [document.documentElement.classList.contains('large'), document.documentElement.style.getPropertyValue('--fs')])).toEqual([false, '12pt'])
  console.log('output folder:', dir)
})
