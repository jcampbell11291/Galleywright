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
      GALLEY_E2E_IMPORT: path.join(root, 'tests/fixtures/sample.book.json'),
      GALLEY_E2E_IMAGE: path.join(root, 'tests/fixtures/map.png'),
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
  // Shown as typed, as in the sidebar.
  await expect(page.locator('#ctitle')).toHaveCSS('text-transform', 'none')
  await expect(page.locator('#cslug')).toHaveCSS('font-variant-caps', 'normal')
  const book = path.join(dir, 'The Ledger of Harrow City.galley')
  const proj = JSON.parse(readFileSync(path.join(book, 'project.json'), 'utf8'))
  expect(proj.binder.map((c: { title: string }) => c.title)).toEqual(['Bad Debts', 'The Bridge Toll'])
  expect(proj.binder[0].scenes.length).toBe(2)
  await T('render')
  expect(await T('pages')).toBeGreaterThanOrEqual(3)
  const printed = page.locator('#pages .opener .ct').first()
  await expect(printed).toHaveCSS('text-transform', 'none')
  const slug = page.locator('#pages .opener .slug').first()
  if (await slug.count()) await expect(slug).toHaveCSS('font-variant-caps', 'normal')
  // Book setup can put the capitals back on the page, not in the title box.
  const caps = (on: boolean) => page.evaluate((v) => {
    const b = document.querySelector<HTMLInputElement>('#s-capsTitle')!
    if (b.checked !== v) b.click()
  }, on)
  await caps(true)
  await expect(printed).toHaveCSS('text-transform', 'uppercase')
  await expect(page.locator('#ctitle')).toHaveCSS('text-transform', 'none')
  await caps(false)
  await expect(printed).toHaveCSS('text-transform', 'none')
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
  // The notice from the import above lies over the foot of the text for 7 s; in
  // a small window its edge can cover this name and take the click.
  await expect(page.locator('#toast')).toBeHidden({ timeout: 10_000 })
  await page.click('#ed .ProseMirror')
  await page.locator('#ed .ProseMirror .gl', { hasText: 'Nell' }).first().click({ modifiers: ['Control'] })
  await expect(page.locator('#ename')).toHaveValue('Nell')
  expect(await page.evaluate(() => !!document.activeElement?.closest('.ProseMirror'))).toBe(true)
  // Other panels and Escape leave a pinned panel open.
  await page.keyboard.press('Escape')
  await expect(page.locator('#refp')).toHaveClass(/open/)
  // The panel's title row, Pin, Close and the entry's name stay at the top
  // while the entry's fields scroll under them.
  const size = await page.evaluate(() => [innerWidth, innerHeight])
  await page.setViewportSize({ width: size[0], height: 420 })
  const top = () => page.evaluate(() => ['#rpin', '#xref', '#ehead'].map((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().top)))
  const before = await top()
  await page.locator('#refp').evaluate((el) => (el.scrollTop = el.scrollHeight))
  expect(await page.locator('#refp').evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  expect(await top()).toEqual(before)
  await expect(page.locator('#ehead')).toHaveText('Nell')
  await expect(page.locator('#rback')).toBeVisible()
  // In the list, the entry's header rows are gone.
  await page.click('#rback')
  await expect(page.locator('#ehead')).toBeHidden()
  await page.click('#rtabs [data-rtab="all"]')
  await page.locator('#ritems .ritem', { hasText: 'Nell' }).first().click()
  await expect(page.locator('#ehead')).toBeVisible()
  await page.setViewportSize({ width: size[0], height: size[1] })
  await page.screenshot({ path: path.join(dir, 'reference.png') })

  await page.click('#xref')
  await expect(page.locator('#refp')).not.toHaveClass(/open/)
  await expect(page.locator('body')).not.toHaveClass(/refpin/)
  await T('saveNow')
  const book = path.join(dir, 'The Ledger of Harrow City.galley')
  expect(readdirSync(path.join(book, 'research')).filter((f) => f.endsWith('.json'))).toHaveLength(4)
})

test('the About box shows no empty text box', async () => {
  await appRef.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu', 'about'))
  await expect(page.locator('#dlg')).toBeVisible()
  await expect(page.locator('#dlgt')).toContainText('GNU General Public License')
  await expect(page.locator('#dlgi')).toBeHidden()
  await page.click('#dlgok')
  await expect(page.locator('#dlg')).toBeHidden()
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

  // Swearing: no flag for the odd swear word, only when the scene goes over the book's limit.
  const setSwear = (v: number) =>
    page.evaluate((v) => {
      const el = document.getElementById('s-swear') as HTMLInputElement
      el.value = String(v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, v)
  // (Rates are covered by the unit tests; this short scene is over 10 per 1,000 with five.)
  await setSwear(0)
  await page.keyboard.press('Enter')
  await page.keyboard.type('“What the hell, you bastard,” Nell said.')
  await expect(page.locator('#ed .ProseMirror .pf.gr', { hasText: 'the the' })).toHaveCount(1)
  await T('proofRun')
  await expect(page.locator('#ed .ProseMirror .pf', { hasText: /hell|bastard/ })).toHaveCount(0)
  await page.keyboard.type(' “Fuck. Shit. Damn it.”')
  await T('proofRun')
  await expect(page.locator('#ed .ProseMirror .pf', { hasText: /Fuck|Shit|Damn/ })).toHaveCount(0)
  await setSwear(1)
  await expect(page.locator('#ed .ProseMirror .pf.sw')).toHaveCount(5)
  await page.locator('#ed .ProseMirror .pf.sw', { hasText: 'Fuck' }).click()
  await expect(page.locator('#proofmenu')).toContainText('more than 1 per 1,000 words')
  await page.keyboard.press('Escape')
  await setSwear(0)
  await expect(page.locator('#ed .ProseMirror .pf.sw')).toHaveCount(0)
  await setSwear(10)
  await T('saveNow')
  expect(JSON.parse(readFileSync(path.join(dir, 'The Ledger of Harrow City.galley', 'project.json'), 'utf8')).settings.swear).toBe(10)
})

const BOOK = (): string => path.join(dir, 'The Ledger of Harrow City.galley')
const state = (): Promise<any> => page.evaluate(() => (window as any).__galleyTest.state())
const sceneCount = async (): Promise<number> => (await state()).data.project.binder.reduce((n: number, c: any) => n + c.scenes.length, 0)
const editor = (p: Page) => p.locator('#ed .ProseMirror')

test('Ctrl+Z undoes adding, moving and deleting scenes and glossary entries, in order with typing', async () => {
  await page.keyboard.press('Escape')
  const first = (await state()).data.project.binder[0].scenes[0].id
  await T('openScene', first, 0)
  const n0 = await sceneCount()
  await T('addScene')
  await expect.poll(sceneCount).toBe(n0 + 1)
  await page.keyboard.press('Control+z')
  await expect.poll(sceneCount).toBe(n0)
  await page.keyboard.press('Control+y')
  await expect.poll(sceneCount).toBe(n0 + 1)
  await page.keyboard.press('Control+z')
  await expect.poll(sceneCount).toBe(n0)

  // Typing, then a structural change: undo takes back the newer one first.
  await T('openScene', first, 0)
  await editor(page).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' ZQXJ')
  await expect(editor(page)).toContainText('ZQXJ')
  const chapters = (await state()).data.project.binder.length
  await T('addChapter')
  await expect.poll(async () => (await state()).data.project.binder.length).toBe(chapters + 1)
  await editor(page).click()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await state()).data.project.binder.length).toBe(chapters)
  expect((await state()).cur.scene).toBe(first)
  await expect(editor(page)).toContainText('ZQXJ')
  await page.keyboard.press('Control+z')
  await expect(editor(page)).not.toContainText('ZQXJ')

  // A deleted scene comes back, file and all.
  const victim = (await state()).data.project.binder[0].scenes[1].id
  await T('deleteSceneNow', victim)
  await T('saveNow')
  expect(existsSync(path.join(BOOK(), 'manuscript', victim + '.json'))).toBe(false)
  await page.click('#bundo')
  await expect.poll(async () => (await state()).data.project.binder[0].scenes.map((s: any) => s.id)).toContain(victim)
  await T('saveNow')
  expect(existsSync(path.join(BOOK(), 'manuscript', victim + '.json'))).toBe(true)

  // Glossary entries too. Inside a text box, Ctrl+Z is that box's own undo.
  const entries = Object.keys((await state()).data.entries).length
  await T('addEntry', '', 'Temporary person')
  await expect.poll(async () => Object.keys((await state()).data.entries).length).toBe(entries + 1)
  await editor(page).click()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => Object.keys((await state()).data.entries).length).toBe(entries)
  await page.keyboard.press('Escape')
})

test('snapshots: take one, compare it with the scene, and restore it', async () => {
  const first = (await state()).data.project.binder[0].scenes[0].id
  await T('openScene', first, 0)
  await T('takeSnapshot', 'Before the new ending')
  await editor(page).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' A brand new closing line.')
  await page.click('#bsnap')
  await expect(page.locator('#snapp')).toHaveClass(/open/)
  await expect(page.locator('#snlist li b').first()).toHaveText('Before the new ending')
  await page.locator('#snlist [data-sncmp]').first().click()
  await expect(page.locator('#sndiff ins')).toContainText('closing line')
  await expect(page.locator('#snsum')).toContainText('5 words added')
  await page.screenshot({ path: path.join(dir, 'snapshots.png') })
  await page.click('#snrestore')
  await expect(editor(page)).not.toContainText('closing line')
  await expect(page.locator('#snlist li b').first()).toContainText('Before restoring')
  await T('saveNow')
  expect(readdirSync(path.join(BOOK(), 'snapshots', first))).toHaveLength(2)
  // Restoring is undoable like any edit. (Click the text's left edge: on a
  // small screen the open panel covers the middle of the page.)
  await editor(page).locator('p').first().click({ position: { x: 4, y: 6 } })
  await page.keyboard.press('Control+z')
  await expect(editor(page)).toContainText('closing line')
  await page.click('#xsnap')
})

test('shows changes Claude makes through the MCP server, and Ctrl+Z undoes them', async () => {
  const B = await import('../../src/mcp/book')
  process.env.GALLEY_BOOK = BOOK()
  process.env.GALLEY_USERDATA = path.join(dir, 'userData')
  await T('saveNow')
  const first = (await state()).data.project.binder[0].scenes[0].id
  await T('openScene', first, 0)
  const para = (await editor(page).locator('p').first().textContent())!.trim()
  const words = para.split(/\s+/).slice(0, 3).join(' ')
  await B.replaceInScene({ scene: '1.1', find: words, replace: 'CLAUDE WAS HERE' })
  await expect(editor(page)).toContainText('CLAUDE WAS HERE', { timeout: 10000 })
  await B.addComment({ scene: '1.1', quote: 'CLAUDE WAS HERE', comment: 'Check this against chapter two.' })
  await expect(page.locator('#rail .ccard.claude')).toHaveCount(1, { timeout: 10000 })
  const ch2 = (await state()).data.project.binder[1].scenes.length
  await B.createScene({ chapter: '2', text: 'A scene Claude drafted.' })
  await expect(page.locator('#tree .row.scn', { hasText: 'A scene Claude drafted' })).toHaveCount(1, { timeout: 10000 })
  await B.updateEntry({ entry: 'Nell', summary: 'Updated by Claude' })
  await expect.poll(async () => Object.values((await state()).data.entries).some((e: any) => e.summary === 'Updated by Claude'), { timeout: 10000 }).toBe(true)
  // The edit is in the scene's undo history; the snapshot Claude took is kept.
  await editor(page).click()
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect(editor(page)).not.toContainText('CLAUDE WAS HERE')
  await expect(editor(page)).toContainText(words)
  await T('saveNow')
  expect(readdirSync(path.join(BOOK(), 'snapshots', first)).length).toBeGreaterThanOrEqual(3)
  const proj = JSON.parse(readFileSync(path.join(BOOK(), 'project.json'), 'utf8'))
  expect(proj.binder[1].scenes.length).toBe(ch2 + 1)
  await page.screenshot({ path: path.join(dir, 'claude-edit.png') })
})

test('story timeline: events in story order, linked to scenes, cases and characters; reading order marks jumps back', async () => {
  const B = await import('../../src/mcp/book')
  process.env.GALLEY_BOOK = BOOK()
  process.env.GALLEY_USERDATA = path.join(dir, 'userData')
  const scenes: string[] = (await state()).data.project.binder.flatMap((c: any) => c.scenes.map((s: any) => s.id))
  await T('openScene', scenes[2], 0)
  await T('addEvent')
  await expect(page.locator('#tlp')).toHaveClass(/open/)
  const open = page.locator('#tllist .tev.open')
  await expect(open.locator('[data-tf="title"]')).toBeFocused()
  await open.locator('[data-tf="title"]').fill('Nell finds the ledger')
  await open.locator('[data-tf="date"]').fill('2026-03-04')
  await open.locator('[data-tf="time"]').fill('23:42')
  await open.locator('[data-tadd="cases"]').selectOption({ label: 'The Ashgrove debt' })
  await open.locator('[data-tadd="entries"]').selectOption({ label: 'Nell' })
  await expect(open.locator('.chip')).toHaveCount(3) // its scene (the open one), the case, Nell
  await page.screenshot({ path: path.join(dir, 'timeline-edit.png') })
  await open.locator('[data-tclose]').click()
  await expect(page.locator('#tllist .tev.open')).toHaveCount(0)
  // A second event, earlier in story time but told in the first scene.
  await T('openScene', scenes[0], 0)
  await page.click('#tladd')
  await page.locator('#tllist .tev.open [data-tf="title"]').fill('Ashgrove signs the debt')
  await page.locator('#tllist .tev.open [data-tf="date"]').fill('2026-03-01')
  await page.locator('#tllist .tev.open [data-tclose]').click()
  await expect(page.locator('#tllist .tday')).toHaveText([/March 1, 2026/, /March 4, 2026/])
  await expect(page.locator('#tllist .tgap')).toHaveText('3 days later')
  await expect(page.locator('#tllist .tevh .tt')).toHaveText(['Ashgrove signs the debt', 'Nell finds the ledger'])
  await expect(page.locator('#tllist .tevh .tm').nth(1)).toHaveText('11:42 p.m.')
  // Reading order: the third scene comes later, so nothing jumps back yet.
  await page.click('#tlview [data-v="reading"]')
  await expect(page.locator('#tllist .tev.flash')).toHaveCount(0)
  await page.click('#tlview [data-v="story"]')
  // Filter by the case: only the linked event.
  await page.selectOption('#tlfilter', { label: 'The Ashgrove debt' })
  await expect(page.locator('#tllist .tev')).toHaveCount(1)
  await page.selectOption('#tlfilter', '')
  await T('saveNow')
  const files = readdirSync(path.join(BOOK(), 'research', 'timeline'))
  expect(files).toHaveLength(2)
  const saved = files.map((f) => JSON.parse(readFileSync(path.join(BOOK(), 'research', 'timeline', f), 'utf8')))
  const nell = saved.find((e) => e.title === 'Nell finds the ledger')
  expect(nell).toMatchObject({ date: '2026-03-04', time: '23:42', scenes: [scenes[2]] })
  expect(nell.cases).toHaveLength(1)
  expect(nell.entries).toHaveLength(1)
  await page.screenshot({ path: path.join(dir, 'timeline.png') })
  // Claude adds one through the MCP server: it shows up.
  await B.createEvent({ title: 'Claude’s event', date: '2026-03-02', scenes: ['1.1'] })
  await expect(page.locator('#tllist .tevh .tt')).toHaveText(['Ashgrove signs the debt', 'Claude’s event', 'Nell finds the ledger'], { timeout: 10000 })
  // It moves things to the trash: they leave the window too, no save brings
  // them back, and Ctrl+Z or restoring does, links and all.
  await B.moveToTrash({ kind: 'event', item: 'Claude’s event' })
  await expect(page.locator('#tllist .tev')).toHaveCount(2, { timeout: 10000 })
  await page.click('#toastu')
  await expect(page.locator('#tllist .tev')).toHaveCount(3)
  await T('saveNow')
  // One being edited at that moment stays, with what was typed.
  await page.locator('#tllist .tevh', { hasText: 'Claude’s event' }).click()
  const evId = (Object.values((await state()).data.events) as any[]).find((e) => e.title === 'Claude’s event').id
  await page.locator('#tllist .tev.open [data-tf="title"]').fill('Claude’s event, retold')
  await B.moveToTrash({ kind: 'event', item: evId })
  await expect.poll(() => existsSync(path.join(BOOK(), 'research', 'timeline', evId + '.json')), { timeout: 10000 }).toBe(true)
  await expect(page.locator('#tllist .tevh', { hasText: 'retold' })).toHaveCount(1)
  await page.locator('#tllist .tev.open [data-tf="title"]').fill('Claude’s event')
  await page.locator('#tllist .tev.open [data-tclose]').click()
  await T('saveNow')
  await B.moveToTrash({ kind: 'case', item: 'The Ashgrove debt' })
  await expect.poll(async () => Object.values((await state()).data.cases).some((c: any) => c.title === 'The Ashgrove debt'), { timeout: 10000 }).toBe(false)
  await B.moveToTrash({ kind: 'entry', item: 'Nell' })
  await expect.poll(async () => Object.values((await state()).data.entries).some((e: any) => e.name === 'Nell'), { timeout: 10000 }).toBe(false)
  await T('saveNow')
  expect(existsSync(path.join(BOOK(), 'research', 'cases', nell.cases[0] + '.json'))).toBe(false)
  await B.restoreFromTrash({ item: 'The Ashgrove debt' })
  await B.restoreFromTrash({ item: 'Nell' })
  await expect.poll(async () => { const d = (await state()).data; return !!d.cases[nell.cases[0]] && !!d.entries[nell.entries[0]] }, { timeout: 10000 }).toBe(true)
  await expect(page.locator('#tllist .tev', { hasText: 'Nell finds the ledger' })).toContainText('The Ashgrove debt')
  // Delete, then Ctrl+Z brings it back.
  await page.locator('#tllist .tevh', { hasText: 'Ashgrove signs the debt' }).click()
  await page.locator('#tllist .tev.open [data-tdel]').click()
  await expect(page.locator('#tllist .tev')).toHaveCount(2)
  await T('undo')
  await expect(page.locator('#tllist .tev')).toHaveCount(3)
  await T('saveNow')
  expect(readdirSync(path.join(BOOK(), 'research', 'timeline'))).toHaveLength(3)
  await page.keyboard.press('Escape')
})

test('running heads show the number of an untitled chapter, and can be changed', async () => {
  const first = (await state()).data.project.binder[0].scenes[0].id
  await T('openScene', first, 0)
  await page.evaluate(() => {
    const S = (window as any).__galleyTest.state().data.project.settings
    S.headVerso = 'chapter'
  })
  await page.fill('#ctitle', '')
  await T('render')
  const heads = () => page.locator('#pages .page .rh').allTextContents()
  expect(await heads()).toContain('Chapter 1')
  const setVerso = (k: string, t: string) =>
    page.evaluate(([k, t]) => Object.assign((window as any).__galleyTest.state().data.project.settings, { headVerso: k, headVersoText: t }), [k, t])
  await setVerso('custom', 'J. Q. WRITER')
  await T('render')
  expect(await heads()).toContain('J. Q. WRITER')
  await setVerso('chapter', '')
  await page.fill('#chead', 'Debts')
  await T('render')
  expect(await heads()).toContain('Debts')
  expect(await heads()).not.toContain('Chapter 1')
  await page.fill('#chead', '')
  await page.fill('#ctitle', 'Bad Debts')
  await T('render')
  expect(await heads()).toContain('Bad Debts')
})

test('exports a standard manuscript and prepares the Claude Desktop extension', async () => {
  await T('exportManuscript')
  const ms = readFileSync(path.join(dir, 'The Ledger of Harrow City - manuscript.docx'))
  expect(ms.subarray(0, 2).toString()).toBe('PK')
  const file = await T('saveClaudeExtension')
  expect(readFileSync(file).subarray(0, 2).toString()).toBe('PK')
})

test('sets up other AI apps, and Galleywright --mcp serves the open book beside the window', async () => {
  await page.locator('#fai').dispatchEvent('click')
  await expect(page.locator('#aip')).toHaveClass(/open/)
  await page.selectOption('#aiapp', 'lmstudio')
  const cfg = JSON.parse(await page.inputValue('#aitext'))
  expect(cfg.mcpServers.galleywright.args).toEqual([root, '--mcp'])
  await page.check('#aibook')
  expect(JSON.parse(await page.inputValue('#aitext')).mcpServers.galleywright.args).toEqual([root, '--mcp', '--book', BOOK()])
  await page.selectOption('#aiapp', 'gemini')
  await page.click('#aiadd')
  await expect(page.locator('#aidone')).toContainText('settings.json')
  const gem = JSON.parse(readFileSync(path.join(dir, '.gemini', 'settings.json'), 'utf8'))
  expect(gem.mcpServers.galleywright.args).toEqual([root, '--mcp', '--book', BOOK()])
  await page.click('#xai')

  // A second copy of the app, started the way an AI app starts it, while this one is open.
  const { spawn } = await import('node:child_process')
  const electronBin = (await import('electron')).default as unknown as string
  const p = spawn(electronBin, [root, '--mcp', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
    env: { ...process.env, GALLEY_E2E_DIR: dir, GALLEY_BOOK: '', ELECTRON_RENDERER_URL: '' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  // Kept to explain a failure: what the server printed, and how it ended.
  let rawOut = ''
  let rawErr = ''
  let ended = ''
  p.stdout.on('data', (d) => (rawOut += d))
  p.stderr.on('data', (d) => (rawErr += d))
  p.on('exit', (code, sig) => (ended = `exited ${code} ${sig ?? ''}`))
  const why = () => `\n--mcp ${ended || 'still running'}\nstdout: ${JSON.stringify(rawOut.slice(0, 2000))}\nstderr: ${JSON.stringify(rawErr.slice(-4000))}`
  let buf = ''
  const replies: any[] = []
  // Read stdout the way MCP clients do (the MCP SDK's ReadBuffer): one message
  // per line, and a line that isn't JSON is reported and skipped, not fatal.
  // On Windows the Electron binary has written a stray non-JSON line here, which
  // used to throw inside this handler and take the rest of the suite down.
  const junk: string[] = []
  p.stdout.on('data', (d) => {
    buf += d
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '')
      buf = buf.slice(i + 1)
      try {
        replies.push(JSON.parse(line))
      } catch {
        junk.push(line)
      }
    }
  })
  const send = (m: object) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  const reply = (id: number) =>
    expect
      .poll(() => replies.find((r) => r.id === id), { timeout: 20000 })
      .toBeTruthy()
      .then(
        () => replies.find((r) => r.id === id),
        (e: Error) => {
          throw new Error(e.message + why())
        }
      )
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gemini-cli-mcp-client', version: '1' } } })
  await reply(1)
  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/call', params: { name: 'get_outline', arguments: {} } })
  expect((await reply(2)).result.content[0].text).toContain('The Ledger of Harrow City')
  await T('saveNow')
  const first = (await state()).data.project.binder[0].scenes[0].id
  await T('openScene', first, 0)
  const quote = (await editor(page).locator('p').first().textContent())!.trim().split(/\s+/).slice(0, 2).join(' ')
  send({ id: 3, method: 'tools/call', params: { name: 'add_comment', arguments: { scene: '1.1', quote, comment: 'A note from Gemini.' } } })
  expect((await reply(3)).result.isError).toBeFalsy()
  await expect(page.locator('#rail .ccard.claude .who', { hasText: 'Gemini' }).first()).toBeVisible({ timeout: 10000 })
  p.stdin.end()
  await expect.poll(() => p.exitCode, { timeout: 10000 }).toBe(0)
  if (junk.length) test.info().annotations.push({ type: 'non-JSON stdout lines', description: JSON.stringify(junk) })
  // Anything that isn't blank would break a stricter client: fail on that.
  expect(junk.filter((l) => l.trim()), why()).toEqual([])
  // The window is still the only app window, and still works.
  await expect(page.locator('#ed .ProseMirror')).toBeVisible()
})

test('Ctrl+F finds across scenes, Ctrl+H replaces, and one Ctrl+Z undoes Replace all', async () => {
  const b = (await state()).data.project.binder
  const [s1, s2] = [b[0].scenes[0].id, b[1].scenes[0].id]
  for (const id of [s1, s2]) {
    await T('openScene', id, 0)
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' Zephyr waited.')
  }
  const sceneText = async (id: string): Promise<string> => JSON.stringify((await state()).data.scenes[id].doc)
  await T('openScene', s1, 0)
  await page.keyboard.press('Control+f')
  await expect(page.locator('#findbar')).toBeVisible()
  await expect(page.locator('#fq')).toBeFocused()
  await page.keyboard.type('zephyr')
  await expect(page.locator('#fcount')).toHaveText('1 of 2')
  await expect(editor(page).locator('.fm.cur')).toHaveText('Zephyr')
  await page.keyboard.press('Enter')
  await expect(page.locator('#fcount')).toHaveText('2 of 2')
  expect((await state()).cur.scene).toBe(s2)
  await page.keyboard.press('Enter')
  await expect(page.locator('#fcount')).toHaveText('1 of 2')
  expect((await state()).cur.scene).toBe(s1)
  await page.keyboard.press('Shift+Enter')
  await expect(page.locator('#fcount')).toHaveText('2 of 2')
  await page.screenshot({ path: path.join(dir, 'find.png') })

  await page.keyboard.press('Control+h')
  await expect(page.locator('#frep')).toBeVisible()
  await page.fill('#fr', 'Boreas')
  await page.click('#fall')
  await expect(page.locator('#fcount')).toHaveText('No results')
  expect(await sceneText(s1)).toContain('Boreas waited.')
  expect(await sceneText(s2)).toContain('Boreas waited.')
  await page.screenshot({ path: path.join(dir, 'replace.png') })
  await page.keyboard.press('Escape')
  await expect(page.locator('#findbar')).toBeHidden()
  await expect(editor(page).locator('.fm')).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect.poll(() => sceneText(s1)).toContain('Zephyr waited.')
  expect(await sceneText(s2)).toContain('Zephyr waited.')

  // Replace: the first press finds a match, each press after replaces it and moves on.
  await T('openScene', s1, 0)
  await page.keyboard.press('Control+h')
  await page.fill('#fq', 'Zephyr')
  await expect(page.locator('#fcount')).toHaveText('1 of 2')
  await page.fill('#fr', 'Notus')
  await page.click('#fone')
  await expect(page.locator('#fcount')).toHaveText('1 of 1')
  expect(await sceneText(s1)).toContain('Notus waited.')
  expect(await sceneText(s2)).toContain('Zephyr waited.')
  await page.click('#fclose')
  await expect(page.locator('#findbar')).toBeHidden()

  // The match is scrolled into view, even though the focus stays in the find bar.
  await T('openScene', s2, 0)
  await page.keyboard.press('Control+End')
  for (let i = 0; i < 40; i++) await page.keyboard.press('Enter')
  await page.keyboard.type('Quillon was last.')
  await page.keyboard.press('Control+Home')
  await page.evaluate(() => (document.querySelector('.writer')!.scrollTop = 0))
  await page.keyboard.press('Control+f')
  await page.keyboard.type('quillon')
  const hit = editor(page).locator('.fm.cur')
  await expect(hit).toHaveText('Quillon')
  await expect(page.locator('#fq')).toBeFocused()
  await expect
    .poll(async () => {
      const [h, w] = await Promise.all([hit.boundingBox(), page.locator('.writer').boundingBox()])
      return !!h && !!w && h.y >= w.y && h.y + h.height <= w.y + w.height
    })
    .toBe(true)
  await page.keyboard.press('Escape')
})

test('exports one chapter or one scene from the File panel', async () => {
  const b = (await state()).data.project.binder
  await T('openScene', b[1].scenes[0].id, 0)
  await page.click('#bfile')
  await page.selectOption('#xscope', 'chapter')
  await expect(page.locator('#xwhat')).toContainText('Chapter 2')
  await page.click('#xtxt')
  const txt = path.join(dir, 'The Ledger of Harrow City - Chapter 2.txt')
  await expect.poll(() => existsSync(txt)).toBe(true)
  const t = readFileSync(txt, 'utf8')
  expect(t.startsWith('# Chapter 2: The Bridge Toll')).toBe(true)
  expect(t).not.toContain('Bad Debts')
  await page.selectOption('#xscope', 'scene')
  await page.click('#xpdf')
  const pdfName = (): string | undefined => readdirSync(dir).find((f) => f.startsWith('The Ledger of Harrow City - Chapter 2 - ') && f.endsWith('.pdf'))
  await expect.poll(pdfName, { timeout: 20000 }).toBeTruthy()
  const pdf = readFileSync(path.join(dir, pdfName()!)).toString('latin1')
  expect((pdf.match(/\/Type\s*\/Page[^s]/g) || []).length).toBeLessThan(await T('pages'))
  await page.selectOption('#xscope', 'range')
  await page.selectOption('#xfrom', b[0].id)
  await page.selectOption('#xto', b[1].id)
  await expect(page.locator('#xwhat')).toContainText('Chapter 1 through Chapter 2')
  await page.screenshot({ path: path.join(dir, 'export-part.png') })
  await page.selectOption('#xscope', 'book')
  await page.click('#xfile')
})

test('exports PDF at the trim size, a Word file and an ebook', async () => {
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
  await T('exportEpub')
  const epub = readFileSync(path.join(dir, 'The Ledger of Harrow City.epub'))
  expect(epub.subarray(30, 58).toString('latin1')).toBe('mimetypeapplication/epub+zip')
  console.log('output folder:', dir)
})

test('clicking a chapter in the sidebar shows the whole chapter read only; double-click edits a scene', async () => {
  const ch = page.locator('#tree .row.ch').first()
  const scenes = await page.locator('#tree li').first().locator('.row.scn').count()
  await ch.click()
  await expect(page.locator('#chv')).toBeVisible()
  await expect(page.locator('#ed')).toBeHidden()
  await expect(ch).toHaveClass(/cur/)
  await expect(page.locator('#chv [contenteditable]')).toHaveCount(0)
  if (scenes > 1) await expect(page.locator('#chv .chv-sc')).toHaveCount(scenes)
  await expect(page.locator('#wscene')).toContainText('in this chapter')
  // Typing goes nowhere: the text can't change here.
  const before = await page.locator('#chv').innerText()
  await page.locator('#chv p[data-s]').first().click()
  await page.keyboard.type('zzz')
  expect(await page.locator('#chv').innerText()).toBe(before)

  const last = page.locator('#chv p[data-s]').last()
  const sid = await last.getAttribute('data-s')
  await last.dblclick()
  await expect(page.locator('#ed')).toBeVisible()
  await expect(page.locator('#chv')).toBeHidden()
  await expect(page.locator(`#tree .row.scn[data-s="${sid}"]`)).toHaveClass(/cur/)
})

test('adds a title page and a contents page with page numbers, and keeps heads off the title page', async () => {
  await page.selectOption('#addmatter', 'toc')
  await page.selectOption('#addmatter', 'title')
  await expect(page.locator('#tree .row.ch').first()).toContainText('Title page')
  await expect(page.locator('#mnote')).toContainText('Title page')
  await T('render')
  const title = page.locator('#pages .page.m-title').first()
  await expect(title.locator('.titlepage .tt')).toHaveText('The Ledger of Harrow City')
  await expect(title.locator('.rh, .fo')).toHaveCount(0)
  expect(await title.getAttribute('data-n')).toBe('1')
  const lines = page.locator('#pages .page.m-toc p.toce')
  expect(await lines.count()).toBeGreaterThan(0)
  const first = Number(await lines.first().locator('.tp').innerText())
  // The first chapter starts on the page its contents line says.
  const opener = page.locator(`#pages .page[data-n="${first}"] .opener`)
  await expect(opener).toHaveCount(1)
  // The contents page takes no typing.
  await page.locator('#tree .row.scn').nth(1).click()
  await expect(page.locator('#mnote')).toContainText('Contents')
  expect(await page.locator('#ed .ProseMirror').getAttribute('contenteditable')).toBe('false')
})

test('inserts a picture, sizes and captions it, shows it on the page and saves it with the book', async () => {
  await page.locator('#tree .row.scn').last().click()
  await page.click('#ed .ProseMirror')
  await page.keyboard.press('Control+End')
  await page.click('#iimg')
  await expect(page.locator('#ed figure.img img')).toHaveCount(1)
  await expect(page.locator('#imgbar')).toBeVisible()
  await page.selectOption('#imsize', '50')
  await page.fill('#imcap', 'Map of the Mall')
  await T('render')
  const fig = page.locator('#pages figure.img')
  await expect(fig).toHaveCount(1)
  await expect(fig.locator('figcaption')).toHaveText('Map of the Mall')
  expect(await fig.getAttribute('style')).toContain('width: 50%')
  const box = await fig.locator('img').boundingBox()
  // 30 × 20 picture: drawn at its own shape.
  expect(Math.abs(box!.height / box!.width - 2 / 3)).toBeLessThan(0.02)
  await T('saveNow')
  const st = await T('state')
  const book = st.bookPath as string
  const imgs = readdirSync(path.join(book, 'images'))
  expect(imgs).toHaveLength(1)
  const sid = st.cur.scene as string
  const scene = JSON.parse(readFileSync(path.join(book, 'manuscript', sid + '.json'), 'utf8'))
  expect(JSON.stringify(scene.doc)).toContain(`"src":"${imgs[0]}"`)
  expect(JSON.stringify(scene.doc)).toContain('"caption":"Map of the Mall"')
})

test('sets text messages and a numbered list from the style list, and lays them out on the page', async () => {
  await page.click('#ed .ProseMirror')
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.selectOption('#blk', 'msgin')
  await page.keyboard.type('Where are you?')
  await page.keyboard.press('Enter')
  await page.selectOption('#blk', 'msgout')
  await page.keyboard.type('On my way')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter') // an empty message ends the run
  await page.selectOption('#blk', 'ol')
  await page.keyboard.type('Secure the scene')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Call it in')
  await expect(page.locator('#ed p.msgin')).toHaveText('Where are you?')
  await expect(page.locator('#ed p.ol')).toHaveCount(2)
  await T('render')
  const sent = page.locator('#pages p.msgout')
  await expect(sent).toHaveText('On my way')
  const inBox = (await page.locator('#pages p.msgin').boundingBox())!
  const outBox = (await sent.boundingBox())!
  // Received on the left, sent on the right.
  expect(outBox.x).toBeGreaterThan(inBox.x + 20)
  expect(await page.locator('#pages p.ol').nth(1).getAttribute('data-n')).toBe('2')
})

test('plans scenes on index cards: synopsis, status, label, filter, outline and drag to reorder', async () => {
  await T('addScene')
  await page.click('#bplan')
  await expect(page.locator('#plan')).toBeVisible()
  await page.click('#plcards')
  const st = await T('state')
  const chId = st.cur.chapter as string
  const cards = page.locator(`.cards[data-c="${chId}"] .card`)
  const n = await cards.count()
  expect(n).toBeGreaterThan(1)
  const first = cards.first()
  const firstId = (await first.getAttribute('data-s'))!
  await first.locator('textarea').fill('Hawk checks the alibi.')
  await first.locator('select[data-f="status"]').selectOption('outline')
  await expect(first).toHaveClass(/todo/)
  const labels = st.data.project.labels as { id: string; name: string }[]
  const caseLabel = labels.find((l) => l.name === 'The case')!.id
  await first.locator('select[data-f="label"]').selectOption(caseLabel)
  await first.locator('input[data-f="pov"]').fill('Hawk')
  // Filtering by label dims the other cards.
  await page.selectOption('#plflabel', caseLabel)
  await expect(page.locator('.card.dim').first()).toBeVisible()
  await expect(page.locator(`.card[data-s="${firstId}"]`)).not.toHaveClass(/dim/)
  await page.selectOption('#plflabel', '')
  // The outline shows the same details.
  await page.click('#ploutline')
  await expect(page.locator(`.otab tr[data-s="${firstId}"] textarea`)).toHaveValue('Hawk checks the alibi.')
  await page.click('#plcards')
  // Drag the last card of the chapter in front of the first.
  const last = cards.last()
  const lastId = (await last.getAttribute('data-s'))!
  await last.dragTo(cards.first(), { targetPosition: { x: 10, y: 10 } })
  await expect(cards.first()).toHaveAttribute('data-s', lastId)
  let s2 = await T('state')
  expect(s2.data.project.binder.find((c: { id: string }) => c.id === chId).scenes[0].id).toBe(lastId)
  // One Ctrl+Z puts the order back.
  await T('undo')
  s2 = await T('state')
  expect(s2.data.project.binder.find((c: { id: string }) => c.id === chId).scenes[0].id).toBe(firstId)
  await page.keyboard.press('Escape')
  await expect(page.locator('#plan')).toBeHidden()
  // The sidebar shows the label, and the scene's own heading its details.
  await expect(page.locator(`#tree .row.scn[data-s="${firstId}"] .lab`)).toHaveCount(1)
  await T('openScene', firstId)
  await expect(page.locator('#sstatus')).toHaveValue('outline')
  await expect(page.locator('#spov')).toHaveValue('Hawk')
  await T('saveNow')
  const scene = JSON.parse(readFileSync(path.join(st.bookPath as string, 'manuscript', firstId + '.json'), 'utf8'))
  expect(scene).toMatchObject({ synopsis: 'Hawk checks the alibi.', status: 'outline', pov: 'Hawk', label: caseLabel })
})

test('adds a footnote from the toolbar, prints it at the foot of the page, and can move notes to the chapter end', async () => {
  await page.click('#ed .ProseMirror')
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('The folio was a fake.')
  await page.click('#inote')
  await expect(page.locator('#notebar')).toBeVisible()
  await expect(page.locator('#ntext')).toBeFocused()
  await page.keyboard.type('Folger Library, MS V.a.89.')
  await page.keyboard.press('Enter')
  await expect(page.locator('#notebar')).toBeHidden()
  await page.keyboard.type(' Hawk knew it.')
  const mark = page.locator('#ed sup.fn')
  await expect(mark).toHaveCount(1)
  expect(await mark.getAttribute('data-t')).toBe('Folger Library, MS V.a.89.')
  await T('render')
  const note = page.locator('#pages .fns p.fn')
  await expect(note).toHaveCount(1)
  await expect(note).toContainText('Folger Library, MS V.a.89.')
  // The note sits below the text, at the bottom of the page body.
  const pageEl = page.locator('#pages .page', { has: page.locator('.fns p.fn') })
  const fnBox = (await note.boundingBox())!
  const bodyBox = (await pageEl.locator('.body').boundingBox())!
  expect(fnBox.y + fnBox.height).toBeGreaterThan(bodyBox.y + bodyBox.height - 40)
  // Clicking the mark opens the note to edit.
  await mark.click()
  await expect(page.locator('#ntext')).toHaveValue('Folger Library, MS V.a.89.')
  await page.keyboard.press('Escape')
  // Book setup: notes at the end of each chapter.
  await page.click('#bsetup')
  await page.selectOption('#s-notes', 'chapter')
  await page.click('#xsetup')
  await T('render')
  await expect(page.locator('#pages .fns p.fn')).toHaveCount(0)
  await expect(page.locator('#pages p.fnote')).toContainText('Folger Library')
  await expect(page.locator('#pages h2.notesh')).toHaveCount(1)
  await page.click('#bsetup')
  await page.selectOption('#s-notes', 'foot')
  await page.click('#xsetup')
  await T('saveNow')
  const st = await T('state')
  const scene = JSON.parse(readFileSync(path.join(st.bookPath as string, 'manuscript', st.cur.scene + '.json'), 'utf8'))
  expect(JSON.stringify(scene.doc)).toContain('"type":"note","attrs":{"text":"Folger Library, MS V.a.89."}')
})

test('backs up the whole book as a zip and restores it as a new copy', async () => {
  const before = await T('state')
  const book = before.bookPath as string
  await T('backupBook')
  const zips = readdirSync(dir).filter((f) => / backup \d{4}-\d\d-\d\d\.zip$/.test(f))
  expect(zips).toHaveLength(1)
  await expect(page.locator('#toast')).toContainText('Backed up')
  await T('restoreBook')
  await expect.poll(async () => (await T('state')).bookPath).not.toBe(book)
  const after = await T('state')
  expect(after.bookPath).toBe(path.join(dir, 'restored', path.basename(book)))
  expect(after.data.project.title).toBe(before.data.project.title)
  expect(after.data.project.binder.map((c: { id: string }) => c.id)).toEqual(before.data.project.binder.map((c: { id: string }) => c.id))
  expect(readdirSync(path.join(after.bookPath as string, 'manuscript')).sort()).toEqual(readdirSync(path.join(book, 'manuscript')).sort())
  await expect(page.locator('#toast')).toContainText('Restored')
})
