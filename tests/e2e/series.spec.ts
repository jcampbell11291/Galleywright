// Series support in the running app: start a series, share lists and cases,
// series plot, the next book, and copying from another book.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let appRef: ElectronApplication
let page: Page
let dir: string

test.beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'galley-series-e2e-'))
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, GALLEY_E2E_LIBRARY: path.join(dir, 'Spinoff.galley'), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page]', m.text())
  })
})

test.afterAll(async () => {
  await appRef?.close()
})

const T = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const J = (...p: string[]) => JSON.parse(readFileSync(path.join(dir, ...p), 'utf8'))
const files = (...p: string[]): string[] => (existsSync(path.join(dir, ...p)) ? readdirSync(path.join(dir, ...p)).filter((n) => n.endsWith('.json')) : [])

test('a book becomes the first of a series and shares its lists', async () => {
  // A second book first, to copy from later.
  await page.click('#wnew')
  await page.fill('#dlgi', 'Spinoff')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  const st0 = await T('state')
  await T('addEntry', st0.data.project.glossaries[1].id, 'Foggy Bottom')
  await T('addCase')
  await T('saveNow')

  await page.evaluate(() => void (window as any).__galleyTest.newBook())
  await page.fill('#dlgi', 'Chain of Custody')
  await page.click('#dlgok')
  await expect.poll(async () => (await T('state')).data.project.title).toBe('Chain of Custody')
  const st = await T('state')
  const chars = st.data.project.glossaries[0].id
  await T('addEntry', chars, 'Hawk')
  await T('saveNow')
  expect(files('Chain of Custody.galley', 'research')).toHaveLength(1)

  await T('startSeries', 'The Hawk Files')
  const s = J('The Hawk Files.series', 'series.json')
  expect(s.title).toBe('The Hawk Files')
  expect(s.glossaries.map((g: { name: string }) => g.name)).toEqual(['Characters', 'Places', 'Terms'])
  expect(s.books).toEqual([expect.objectContaining({ title: 'Chain of Custody', number: 1, path: '../Chain of Custody.galley' })])
  expect(files('Chain of Custody.galley', 'research')).toHaveLength(0)
  expect(files('The Hawk Files.series', 'research')).toHaveLength(1)
  await expect(page.locator('#serp')).toHaveClass(/open/)
  await expect(page.locator('#gloss .gl-list .stag')).toHaveCount(3)

  // Keep "Terms" in this book only.
  const terms = s.glossaries[2].id
  await page.locator(`[data-slist="${terms}"]`).uncheck()
  await page.click('#dlgok')
  await expect.poll(() => J('The Hawk Files.series', 'series.json').glossaries.length).toBe(2)
  // project.json is saved just after series.json, so wait for it too.
  await expect.poll(() => J('Chain of Custody.galley', 'project.json').glossaries.map((g: { name: string }) => g.name)).toEqual(['Terms'])
})

test('series plot and threads are saved in the series', async () => {
  await page.fill('#sarc', 'Hawk hunts the forger who framed Tanner.')
  await page.click('[data-s="thread"]')
  await page.locator('[data-tf="title"][data-ti="0"]').fill('Who framed Tanner')
  await expect.poll(() => J('The Hawk Files.series', 'series.json').threads.map((t: { title: string }) => t.title)).toEqual(['Who framed Tanner'])
  expect(J('The Hawk Files.series', 'series.json').arc).toBe('Hawk hunts the forger who framed Tanner.')
})

test('a case can be shared with the series', async () => {
  const c = await T('addCase')
  await T('saveNow')
  await T('shareCase', c.id, true)
  expect(files('The Hawk Files.series', 'research', 'cases')).toEqual([c.id + '.json'])
  expect(files('Chain of Custody.galley', 'research', 'cases')).toEqual([])
})

test('the next book carries the series and its shared entries', async () => {
  await T('nextBook', 'Provenance')
  const st = await T('state')
  expect(st.data.project.title).toBe('Provenance')
  expect(st.data.project.series).toEqual({ path: '../The Hawk Files.series', number: 2 })
  expect(Object.values(st.data.entries).map((e: any) => e.name)).toEqual(['Hawk'])
  expect(Object.values(st.data.cases)).toHaveLength(1)
  expect(st.data.project.glossaries.map((g: any) => [g.name, !!g.series])).toEqual([
    ['Characters', true],
    ['Places', true],
    ['Terms', false]
  ])
  expect(J('The Hawk Files.series', 'series.json').books.map((b: { title: string }) => b.title)).toEqual(['Chain of Custody', 'Provenance'])

  // A change here shows in book one.
  const chars = st.data.project.glossaries[0].id
  await T('addEntry', chars, 'Baxter')
  await T('saveNow')
  const one = J('The Hawk Files.series', 'series.json').books[0].id
  await T('openSeriesBook', one)
  const st1 = await T('state')
  expect(st1.data.project.title).toBe('Chain of Custody')
  expect(Object.values(st1.data.entries).map((e: any) => e.name).sort()).toEqual(['Baxter', 'Hawk'])
})

test('a shared entry or case that Claude trashes leaves the open book, and comes back whole', async () => {
  const B = await import('../../src/mcp/book')
  const st = await T('state')
  process.env.GALLEY_BOOK = path.join(dir, st.data.project.title + '.galley')
  process.env.GALLEY_USERDATA = path.join(dir, 'userData')
  await T('saveNow')
  const c = Object.values(st.data.cases as Record<string, any>).find((x) => x.series)
  const e = Object.values(st.data.entries as Record<string, any>).find((x) => x.name === 'Hawk')
  const was = [J('The Hawk Files.series', 'research', 'cases', c.id + '.json'), J('The Hawk Files.series', 'research', e.id + '.json')]
  const here = async (): Promise<boolean[]> => {
    const d = (await T('state')).data
    return [!!d.cases[c.id], !!d.entries[e.id]]
  }
  await B.moveToTrash({ kind: 'case', item: c.id })
  await B.moveToTrash({ kind: 'entry', item: e.id })
  await expect.poll(here, { timeout: 10000 }).toEqual([false, false])
  await T('saveNow')
  await B.restoreFromTrash({ item: c.id })
  await B.restoreFromTrash({ item: e.id })
  await expect.poll(here, { timeout: 10000 }).toEqual([true, true])
  expect((await T('state')).data.cases[c.id].series).toBe(true)
  await T('saveNow')
  expect([J('The Hawk Files.series', 'research', 'cases', c.id + '.json'), J('The Hawk Files.series', 'research', e.id + '.json')]).toEqual(was)
})

test('copies lists, entries and cases from another book once', async () => {
  await T('copyFromBook')
  const st = await T('state')
  const places = st.data.project.glossaries.find((g: any) => g.name === 'Places')
  expect(Object.values(st.data.entries).filter((e: any) => e.list === places.id).map((e: any) => e.name)).toEqual(['Foggy Bottom'])
  await T('saveNow')
  // Places is shared, so the copy is in the series folder.
  expect(files('The Hawk Files.series', 'research')).toHaveLength(3)
  // Both books' cases are called “New case”, so that one is left alone.
  expect(Object.values(st.data.cases)).toHaveLength(1)
  // Copying again adds nothing.
  await T('copyFromBook')
  expect(Object.values((await T('state')).data.entries)).toHaveLength(3)
})

test('a book leaves the series and keeps copies of what it used', async () => {
  await T('saveNow')
  const before = await T('state')
  const sharedEntries = Object.values(before.data.entries).filter((e: any) => before.data.project.glossaries.find((g: any) => g.id === e.list)?.series).length
  await T('openSeries')
  await page.click('[data-s="leave"]')
  await expect(page.locator('#dlg')).toContainText('Take this book out of “The Hawk Files”')
  await page.click('#dlgok')
  await expect.poll(async () => (await T('state')).data.project.series).toBeUndefined()
  const st = await T('state')
  expect(st.data.project.glossaries.some((g: any) => g.series)).toBe(false)
  expect(Object.values(st.data.entries).map((e: any) => e.name).sort()).toEqual(['Baxter', 'Foggy Bottom', 'Hawk'])
  expect(Object.values(st.data.cases).every((c: any) => !c.series)).toBe(true)
  expect(files('Chain of Custody.galley', 'research')).toHaveLength(3)
  expect(sharedEntries).toBeGreaterThan(0)
  // The series keeps its originals for Provenance.
  const s = J('The Hawk Files.series', 'series.json')
  expect(s.books.map((b: { title: string }) => b.title)).toEqual(['Provenance'])
  expect(files('The Hawk Files.series', 'research')).toHaveLength(3)
  // The plot is kept, read only, in the Series panel.
  await expect(page.locator('#serp')).toHaveClass(/open/)
  await expect(page.locator('#sleft')).toContainText('Who framed Tanner')
  await expect(page.locator('#sleft')).toContainText('Hawk hunts the forger who framed Tanner.')
  expect(J('Chain of Custody.galley', 'project.json').leftSeries.title).toBe('The Hawk Files')
})
