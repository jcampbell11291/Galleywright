// Drives the built app (run `npm run build` first). Uses GALLEY_E2E_DIR so no
// native dialogs open: new books and exports go to a temporary folder.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let appRef: ElectronApplication
let page: Page
let dir: string

test.beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'galley-e2e-'))
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      GALLEY_E2E_DIR: dir,
      GALLEY_E2E_CLAUDE: 'fake',
      GALLEY_E2E_IMPORT: path.join(root, 'tests/fixtures/sample.book.json'),
      ELECTRON_RENDERER_URL: ''
    }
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

test('creates a book, writes, paginates and saves scene files', async () => {
  await expect(page.locator('#welcome')).toBeVisible()
  await page.click('#wnew')
  await page.fill('#dlgi', 'Test Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  const book = path.join(dir, 'Test Book.galley')
  expect(existsSync(path.join(book, 'project.json'))).toBe(true)

  await page.click('#ed .ProseMirror')
  await page.keyboard.type('The call came in at 11:42, a body on the platform. ')
  await page.keyboard.press('Enter')
  await page.keyboard.type('She did not like that the board said 1952.')
  await T('render')
  expect(await T('pages')).toBeGreaterThanOrEqual(1)
  await expect(page.locator('#pages .page .opener.modern .num')).toHaveText('1')

  await T('saveNow')
  const scenes = readdirSync(path.join(book, 'manuscript'))
  expect(scenes.length).toBe(1)
  const scene = JSON.parse(readFileSync(path.join(book, 'manuscript', scenes[0]), 'utf8'))
  expect(JSON.stringify(scene.doc)).toContain('1952')
})

test('splits a scene at the cursor into a second file', async () => {
  await page.click('#ed .ProseMirror p:nth-child(2)')
  await page.keyboard.press('Home')
  await T('splitScene')
  await T('saveNow')
  const book = path.join(dir, 'Test Book.galley')
  expect(readdirSync(path.join(book, 'manuscript')).length).toBe(2)
  const proj = JSON.parse(readFileSync(path.join(book, 'project.json'), 'utf8'))
  expect(proj.binder[0].scenes.length).toBe(2)
  await T('render')
  await expect(page.locator('#pages .orn')).toHaveCount(1)
})

test('imports a v1 book as a new .galley book', async () => {
  await T('importDraft')
  await expect(page.locator('#ctitle')).toHaveValue('Bad Debts')
  const book = path.join(dir, 'The Ledger of Harrow City.galley')
  const proj = JSON.parse(readFileSync(path.join(book, 'project.json'), 'utf8'))
  expect(proj.binder.map((c: { title: string }) => c.title)).toEqual(['Bad Debts', 'The Bridge Toll'])
  expect(proj.binder[0].scenes.length).toBe(2)
  await T('render')
  expect(await T('pages')).toBeGreaterThanOrEqual(3)
  await page.mouse.move(500, 300)
  await page.mouse.move(520, 330)
  await page.screenshot({ path: path.join(dir, 'app.png') })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await page.screenshot({ path: path.join(dir, 'app-dark.png') })
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
})

test('adds a glossary entry, underlines the name and finds its mentions', async () => {
  const lists = await page.evaluate(() => (window as any).__galleyTest.state().data.project.glossaries.map((g: any) => g.name))
  expect(lists).toEqual(['Characters', 'Places', 'Terms'])
  const listId = await page.evaluate(() => (window as any).__galleyTest.state().data.project.glossaries[0].id)
  await T('openScene', await page.evaluate(() => (window as any).__galleyTest.state().data.project.binder[0].scenes[0].id), 0)
  await T('addEntry', listId, 'Nell')
  await page.fill('#ealias', 'Nell Okafor')
  await page.fill('#esum', 'Debt collector; keeps her mother’s ledger')
  await expect(page.locator('#ed .ProseMirror .gl').first()).toBeVisible()
  await expect(page.locator('#ed .ProseMirror .gl').first()).toHaveAttribute('title', /Debt collector/)
  await T('render')
  await expect(page.locator('#ementions button')).toHaveCount(3)
  await T('saveNow')
  const book = path.join(dir, 'The Ledger of Harrow City.galley')
  const files = readdirSync(path.join(book, 'research'))
  expect(files).toHaveLength(1)
  const entry = JSON.parse(readFileSync(path.join(book, 'research', files[0]), 'utf8'))
  expect(entry.aliases).toEqual(['Nell Okafor'])
  await page.screenshot({ path: path.join(dir, 'glossary.png') })
})

test('keeps a case file with suspects, clues and a timeline', async () => {
  await T('addCase')
  await page.fill('#ctitle2', 'The Ashgrove debt')
  await page.fill('#caseform [data-f="victim"]', 'Mr. Ashgrove')
  await page.click('#caseform [data-add="suspects"]')
  await page.selectOption('#caseform [data-sec="suspects"] [data-f="entry"]', { label: 'Nell' })
  await expect(page.locator('#caseform [data-sec="suspects"] [data-f="name"]')).toHaveValue('Nell')
  await page.click('#caseform [data-add="clues"]')
  await page.fill('#caseform [data-sec="clues"] [data-f="text"]', 'The ledger entry')
  const scenes = await page.evaluate(() => (window as any).__galleyTest.state().data.project.binder.flatMap((c: any) => c.scenes.map((s: any) => s.id)))
  await page.selectOption('#caseform [data-sec="clues"] [data-f="planted"]', scenes[2])
  await page.selectOption('#caseform [data-sec="clues"] [data-f="revealed"]', scenes[0])
  await expect(page.locator('#caseform .warn')).toHaveText(/before it is planted/)
  await page.click('#caseform [data-add="timeline"]')
  await page.fill('#caseform [data-sec="timeline"] [data-f="what"]', 'Nell collects the name')
  await T('saveNow')
  const book = path.join(dir, 'The Ledger of Harrow City.galley')
  const files = readdirSync(path.join(book, 'research', 'cases'))
  expect(files).toHaveLength(1)
  const c = JSON.parse(readFileSync(path.join(book, 'research', 'cases', files[0]), 'utf8'))
  expect(c.title).toBe('The Ashgrove debt')
  expect(c.suspects[0].name).toBe('Nell')
  expect(c.clues[0].planted).toBe(scenes[2])
  expect(c.timeline[0].what).toBe('Nell collects the name')
  await page.screenshot({ path: path.join(dir, 'case.png') })
  await page.keyboard.press('Escape')
})

test('the Reference panel adds entries one after another and stays pinned beside the text', async () => {
  await page.keyboard.press('Escape')
  const names = () => page.evaluate(() => Object.values((window as any).__galleyTest.state().data.entries).map((e: any) => e.name).sort())
  // Regression: + Glossary used to reuse the editor's old selection, so a
  // second press reopened the same entry instead of adding a new one.
  await page.locator('#ed .ProseMirror p').first().dblclick({ position: { x: 4, y: 8 } })
  const word = await page.evaluate(() => getSelection()!.toString().trim())
  expect(word.length).toBeGreaterThan(1)
  await page.click('#iglo')
  await expect(page.locator('#ename')).toHaveValue(word)
  await page.click('#iglo')
  await expect(page.locator('#ename')).toHaveValue('')
  await expect(page.locator('#ename')).toBeFocused()
  await page.keyboard.type('Detective Ruiz')
  await page.keyboard.press('Enter')
  await expect(page.locator('#esum')).toBeFocused()
  await page.keyboard.type('Homicide, Second District')
  await page.click('#eanother')
  await page.keyboard.type('Marrow Street')
  expect(await names()).toEqual(['Detective Ruiz', 'Marrow Street', 'Nell', word].sort())

  // Pinned, the panel narrows the window's content instead of covering it.
  await page.click('#rpin')
  await expect(page.locator('body')).toHaveClass(/refpin/)
  expect(await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.app')!).marginRight))).toBeGreaterThan(300)
  await page.click('#rback')
  await expect(page.locator('#ritems .ritem')).toHaveCount(4)
  await page.fill('#rsearch', 'homicide')
  await expect(page.locator('#ritems .ritem')).toHaveCount(1)
  await expect(page.locator('#ritems .ritem b')).toHaveText('Detective Ruiz')
  await page.fill('#rsearch', '')
  await page.click('#rtabs [data-rtab="scene"]')
  await expect(page.locator('#ritems .ritem b', { hasText: 'Nell' })).toHaveCount(1)
  await page.click('#rtabs [data-rtab="cases"]')
  await expect(page.locator('#ritems .ritem b')).toHaveText('The Ashgrove debt')

  // Ctrl+click on a name shows it in the panel and leaves the cursor in the text.
  await page.click('#ed .ProseMirror')
  await page.locator('#ed .ProseMirror .gl', { hasText: 'Nell' }).first().click({ modifiers: ['Control'] })
  await expect(page.locator('#ename')).toHaveValue('Nell')
  expect(await page.evaluate(() => !!document.activeElement?.closest('.ProseMirror'))).toBe(true)
  // Other panels and Escape leave a pinned panel open.
  await page.keyboard.press('Escape')
  await expect(page.locator('#refp')).toHaveClass(/open/)
  await page.screenshot({ path: path.join(dir, 'reference.png') })

  await page.click('#xref')
  await expect(page.locator('#refp')).not.toHaveClass(/open/)
  await expect(page.locator('body')).not.toHaveClass(/refpin/)
  await T('saveNow')
  const book = path.join(dir, 'The Ledger of Harrow City.galley')
  expect(readdirSync(path.join(book, 'research')).filter((f) => f.endsWith('.json'))).toHaveLength(4)
})

test('adds a margin comment beside the passage and saves it with the scene', async () => {
  await page.keyboard.press('Escape')
  await page.click('#ed .ProseMirror p:nth-of-type(3)')
  await page.keyboard.press('Home')
  await page.keyboard.down('Shift')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+ArrowRight')
  await page.keyboard.up('Shift')
  await page.click('#icom')
  await page.keyboard.type('Is the rain warm everywhere in Harrow City?')
  await expect(page.locator('#ed .ProseMirror .cm')).toHaveCount(1)
  await expect(page.locator('#rail .ccard')).toHaveCount(1)
  await T('saveNow')
  const book = path.join(dir, 'The Ledger of Harrow City.galley')
  const sid = await page.evaluate(() => (window as any).__galleyTest.state().cur.scene)
  const scene = JSON.parse(readFileSync(path.join(book, 'manuscript', sid + '.json'), 'utf8'))
  expect(scene.comments[0].text).toBe('Is the rain warm everywhere in Harrow City?')
  expect(JSON.stringify(scene.doc)).toContain('"comment"')
  // Comments never reach the printed page.
  await T('render')
  await expect(page.locator('#pages .cm')).toHaveCount(0)
  await page.screenshot({ path: path.join(dir, 'comment.png') })
  await page.click('#rail [data-done]')
  await expect(page.locator('#ed .ProseMirror .cm')).toHaveCount(0)
})

test('underlines spelling and grammar, fixes on click, and accepts glossary names', async () => {
  await page.keyboard.press('Escape')
  await page.click('#ed .ProseMirror p:nth-of-type(3)')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Nell didnt want to go in to the the room.')
  const typo = page.locator('#ed .ProseMirror .pf.sp', { hasText: 'didnt' })
  await expect(typo).toHaveCount(1, { timeout: 20000 })
  await expect(page.locator('#ed .ProseMirror .pf.gr', { hasText: 'the the' })).toHaveCount(1)
  // A glossary name is not a misspelling.
  await expect(page.locator('#ed .ProseMirror .pf', { hasText: 'Nell' })).toHaveCount(0)
  await typo.click()
  await expect(page.locator('#proofmenu')).toBeVisible()
  await page.locator('#proofmenu [data-sg="0"]').click()
  await expect(page.locator('#ed .ProseMirror')).toContainText("Nell didn't want")
  await expect(page.locator('#ed .ProseMirror .pf.sp', { hasText: 'didnt' })).toHaveCount(0)
  // Add a made-up word to the book's dictionary.
  await page.keyboard.type(' Vorthane')
  const made = page.locator('#ed .ProseMirror .pf.sp', { hasText: 'Vorthane' })
  await expect(made).toHaveCount(1, { timeout: 20000 })
  await made.click()
  await page.locator('#proofmenu [data-pa="add"]').click()
  await expect(made).toHaveCount(0, { timeout: 20000 })
  await page.screenshot({ path: path.join(dir, 'proof.png') })
  await T('saveNow')
  const proj = JSON.parse(readFileSync(path.join(dir, 'The Ledger of Harrow City.galley', 'project.json'), 'utf8'))
  expect(proj.dictionary).toContain('Vorthane')
})

test('Claude panel: stores a key, checks continuity into margin comments, and chats', async () => {
  await page.click('#bclaude')
  await expect(page.locator('#claudep')).toHaveClass(/open/)
  await expect(page.locator('#ckey')).toBeVisible()
  await page.fill('#ckeyin', 'not a key')
  await page.click('#ckeysave')
  await expect(page.locator('#cstatus')).toContainText('sk-ant-')
  await page.fill('#ckeyin', 'sk-ant-api03-TESTKEY0123456789abcdefWXYZ')
  await page.click('#ckeysave')
  await expect(page.locator('#cmain')).toBeVisible()
  await expect(page.locator('#cwho')).toContainText('WXYZ')
  // The key is stored encrypted, never in the book.
  const keyFile = path.join(dir, 'userData', 'claude-key.bin')
  expect(existsSync(keyFile)).toBe(true)
  expect(readFileSync(keyFile).toString('latin1')).not.toContain('TESTKEY')
  const book = path.join(dir, 'The Ledger of Harrow City.galley')
  const all = readdirSync(book, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(path.join(f.parentPath, f.name), 'latin1'))
  expect(all.join('')).not.toContain('TESTKEY')

  const before = await page.locator('#rail .ccard').count()
  await page.click('#ccheck')
  await expect(page.locator('#rail .ccard.claude')).toHaveCount(1)
  await expect(page.locator('#rail .ccard')).toHaveCount(before + 1)
  await expect(page.locator('#ccheckout')).toContainText("couldn't be matched")

  await page.fill('#cin', 'Who could have taken the ledger?')
  await page.click('#csend')
  await expect(page.locator('#cchat .cmsg.assistant')).toContainText('Test reply to: Who could have taken the ledger?')
  await expect(page.locator('#cstatus')).toContainText('about $')
  await page.screenshot({ path: path.join(dir, 'claude.png') })

  await page.click('#cforget')
  await expect(page.locator('#ckey')).toBeVisible()
  expect(existsSync(keyFile)).toBe(false)
  await page.click('#xclaude')
})

test('exports PDF at the trim size and a Word file', async () => {
  await T('exportPdf')
  await T('exportDocx')
  const pdf = readFileSync(path.join(dir, 'The Ledger of Harrow City.pdf'))
  const text = pdf.toString('latin1')
  expect(text.startsWith('%PDF')).toBe(true)
  const pages = (text.match(/\/Type\s*\/Page[^s]/g) || []).length
  expect(pages).toBe(await T('pages'))
  // 5.5 x 8.5 in = 396 x 612 pt
  expect(text).toMatch(/\/MediaBox\s*\[\s*0 0 396 612\s*\]/)
  const docx = readFileSync(path.join(dir, 'The Ledger of Harrow City.docx'))
  expect(docx.subarray(0, 2).toString()).toBe('PK')
  console.log('output folder:', dir)
})
