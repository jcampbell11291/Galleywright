// Parts of the book: added in the sidebar, folded, dragged with their chapters,
// removed without them, printed on a page of their own, and planned.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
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
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-parts-')), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page]', m.text())
  })
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {})
})
test.afterAll(async () => {
  await appRef?.close()
})

const T = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const order = async (): Promise<string[]> => (await T('state')).data.project.binder.map((c: any) => (c.matter === 'part' ? `[${c.title}]` : c.title))
const row = (name: string) => page.locator('#tree .row.ch', { hasText: name })
/**
 * Drag one row onto another. The sidebar is redrawn a moment after each change, when the
 * pages are laid out; Playwright gives up on a press whose row was replaced just before it,
 * so have that redraw now.
 */
const drag = async (from: Locator, to: Locator, o: { targetPosition: { x: number; y: number } }): Promise<void> => {
  await T('render')
  await from.dragTo(to, o)
}

test('groups chapters into named parts', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Parts Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await page.click('#bbinder')
  await page.fill('#ctitle', 'Raid')
  for (const t of ['Briefing', 'Autopsy', 'Arrest']) {
    await page.click('#addch')
    await page.fill('#ctitle', t)
  }
  await row('Raid').click()
  await page.click('#addpart')
  await expect(page.locator('#ctitle')).toBeFocused()
  await page.keyboard.type('The Body')
  await row('Autopsy').click()
  await page.click('#addpart')
  await expect.poll(order).toEqual(['[The Body]', 'Raid', 'Briefing', '[]', 'Autopsy', 'Arrest'])
  await expect(page.locator('#tree .row.part .nm')).toHaveText(['Part One: The Body', 'Part Two'])
  await expect(page.locator('#tree .row.part .nm').first()).toHaveCSS('font-variant-caps', 'normal')
  await expect(page.locator('#tree .inpart .row.ch .nm')).toHaveText(['1. Raid', '2. Briefing', '3. Autopsy', '4. Arrest'])
  // A part's page takes text, but no more scenes, and has no scene fields.
  await expect(page.locator('#stitle')).toBeHidden()
  await page.click('#addsc')
  await expect(page.locator('#toast')).toContainText('no scenes')
})

test('add buttons fit their labels, however narrow the sidebar', async () => {
  // 260 is the sidebar's own width; the rest allow for scrollbars and larger text.
  for (const width of [260, 240, 220, 180]) {
    const bad = await page.evaluate((w) => {
      const side = document.querySelector<HTMLElement>('.binder')!
      side.style.boxSizing = 'border-box'
      side.style.width = `${w}px`
      const right = side.getBoundingClientRect().right
      const out = [...side.querySelectorAll<HTMLElement>('.badd button')]
        .filter((b) => b.scrollWidth > b.clientWidth || b.getBoundingClientRect().right > right)
        .map((b) => b.textContent)
      side.style.boxSizing = side.style.width = ''
      return out
    }, width)
    expect(bad, `sidebar ${width}px wide`).toEqual([])
  }
})

test('prints each part on a right-hand page of its own', async () => {
  await page.locator('#ed .ProseMirror').click()
  await page.keyboard.type('A line under the name.')
  await T('render')
  await expect(page.locator('.page.m-part')).toHaveCount(2)
  await expect(page.locator('.page.m-part .pn')).toHaveText(['Part One', 'Part Two'])
  await expect(page.locator('.page.m-part .pt')).toHaveText(['The Body'])
  await expect(page.locator('.page.m-part').nth(1)).toContainText('A line under the name.')
  await expect(page.locator('.page.m-part.recto')).toHaveCount(2)
  if (shots) await page.screenshot({ path: path.join(shots, 'parts.png') })
})

test('folds, moves and removes a part', async () => {
  await row('Part One').locator('.tw').click()
  await expect(page.locator('#tree .row.ch')).toHaveCount(4)
  // The folded part goes after the other one, chapters and all.
  await drag(row('Part One'), row('Part Two'), { targetPosition: { x: 60, y: 30 } })
  await expect.poll(order).toEqual(['[]', 'Autopsy', 'Arrest', '[The Body]', 'Raid', 'Briefing'])
  await T('undo')
  await expect.poll(order).toEqual(['[The Body]', 'Raid', 'Briefing', '[]', 'Autopsy', 'Arrest'])
  await row('The Body').locator('.tw').click()
  // A chapter dropped on the top half of a part's row ends the part before it.
  await drag(row('Arrest'), row('Part Two'), { targetPosition: { x: 60, y: 4 } })
  await expect.poll(order).toEqual(['[The Body]', 'Raid', 'Briefing', 'Arrest', '[]', 'Autopsy'])
  await row('The Body').hover()
  await row('The Body').locator('.del').click()
  await expect(page.locator('#dlg')).toContainText('Its chapters stay')
  await page.click('#dlgok')
  await expect.poll(order).toEqual(['Raid', 'Briefing', 'Arrest', '[]', 'Autopsy'])
  await expect(page.locator('#tree .row.part .nm')).toHaveText(['Part One'])
})

test('shows parts in the plan and adds one at the end', async () => {
  await page.click('#bplan')
  await expect(page.locator('.sline.spart')).toHaveCount(1)
  await page.click('#staddpart')
  await page.keyboard.type('The Trial')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Opening statements')
  expect((await order()).slice(-3)).toEqual(['Autopsy', '[The Trial]', ''])
  if (shots) await page.screenshot({ path: path.join(shots, 'parts-plan.png') })
  await page.click('#plcards')
  await expect(page.locator('.ppart')).toHaveText(['Part One', 'Part Two: The Trial'])
  if (shots) await page.screenshot({ path: path.join(shots, 'parts-cards.png') })
  await page.click('#ploutline')
  await expect(page.locator('.opart')).toHaveCount(2)
  await page.click('#plstruct')
  await page.click('#plclose')
})

test('a part can be an intermission instead: its part ends, and a new one starts after it', async () => {
  const names = (): Promise<string[]> => page.locator('#tree .row.ch .nm').allTextContents()
  // A part at the start, to put it inside.
  await page.locator('#tree .row.ch').first().click()
  await expect(page.locator('#cbreakw')).toBeHidden()
  await page.click('#addpart')
  await page.keyboard.type('Start')
  expect(await names()).toEqual(['Part One: Start', '1. Raid', '2. Briefing', '3. Arrest', 'Part Two', '4. Autopsy', 'Part Three: The Trial', 'Chapter 5'])
  await row('Briefing').click()
  await page.click('#addpart')
  await page.keyboard.type('Snow')
  await expect(page.locator('#csamew')).toBeHidden()
  await page.check('#cbreak')
  await expect(page.locator('#toast')).toContainText('in a new part, Part Two')
  await expect.poll(names).toEqual(['Part One: Start', '1. Raid', 'Intermission: Snow', 'Part Two', '2. Briefing', '3. Arrest', 'Part Three', '4. Autopsy', 'Part Four: The Trial', 'Chapter 5'])
  await expect(page.locator('#ctitle')).toHaveValue('Snow')
  await T('render')
  await expect(page.locator('.page.m-part .pn').getByText('Intermission', { exact: true })).toHaveCount(1)
  if (shots) {
    await page.locator('.page.m-part').filter({ hasText: 'Snow' }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: path.join(shots, 'intermission.png') })
  }
  // One step to undo, and to do again.
  await T('undo')
  await expect(page.locator('#cbreak')).not.toBeChecked()
  await expect.poll(names).toEqual(['Part One: Start', '1. Raid', 'Part Two: Snow', '2. Briefing', '3. Arrest', 'Part Three', '4. Autopsy', 'Part Four: The Trial', 'Chapter 5'])
  await page.check('#cbreak')
  // The chapters after it can stay in the part before it.
  await page.check('#csame')
  await expect(page.locator('#mnote')).toContainText('stay in the part before it')
  await expect.poll(names).toEqual(['Part One: Start', '1. Raid', 'Intermission: Snow', '2. Briefing', '3. Arrest', 'Part Two', '4. Autopsy', 'Part Three: The Trial', 'Chapter 5'])
  await expect(page.locator('#tree .inpart .row.brk')).toHaveCount(1)
  if (shots) await page.screenshot({ path: path.join(shots, 'intermission-same.png') })
  await page.uncheck('#csame')
  await expect(page.locator('#tree .row.part .nm').getByText('Part Two', { exact: true })).toHaveCount(1)
  // A part with a name stays when the intermission is made a part again.
  await page.locator('#tree .row.part').getByText('Part Two', { exact: true }).click()
  await page.fill('#ctitle', 'Middle')
  await row('Snow').click()
  await page.uncheck('#cbreak')
  await expect.poll(async () => (await names()).slice(2, 4)).toEqual(['Part Two: Snow', 'Part Three: Middle'])
  await page.check('#cbreak')
  await expect.poll(async () => (await names()).slice(2, 4)).toEqual(['Intermission: Snow', 'Part Two: Middle'])
  await page.click('#bplan')
  await page.click('#plstruct')
  await expect(page.locator('.spart .snum').getByText('Intermission', { exact: true })).toHaveCount(1)
  await page.click('#plclose')
  // It takes scenes, which start under its name and run on like a chapter's.
  await row('Snow').click()
  await page.locator('#tree .row.scn[data-c="' + (await row('Snow').getAttribute('data-c')) + '"]').click()
  await expect(page.locator('#cslug')).toBeVisible()
  await page.fill('#cslug', 'Anacostia · Dawn')
  await page.locator('#ed .ProseMirror').click()
  await page.keyboard.insertText('Snow fell on the river. '.repeat(120))
  await page.click('#addsc')
  await page.fill('#stitle', 'Thaw')
  await page.locator('#ed .ProseMirror').click()
  await page.keyboard.insertText('Then it thawed.')
  await T('render')
  const first = page.locator('.page.m-part').filter({ has: page.locator('.pt', { hasText: 'Snow' }) })
  await expect(first).toHaveCount(1)
  await expect(first).toContainText('Anacostia · Dawn')
  await expect(first).toContainText('Snow fell on the river.')
  await expect(first.locator('.fo')).toHaveCount(0)
  const later = page.locator('.page:not(.m-part)').filter({ hasText: 'Then it thawed.' })
  await expect(later).toHaveCount(1)
  await expect(later.locator('.fo')).toHaveCount(1)
  if (shots) {
    await first.scrollIntoViewIfNeeded()
    await page.screenshot({ path: path.join(shots, 'intermission-scenes.png') })
  }
  // With scenes it can't be a part's page, until they are moved.
  await page.locator('#cbreak').click()
  await expect(page.locator('#toast')).toContainText('can’t hold scenes')
  await expect(page.locator('#cbreak')).toBeChecked()
  // A scene can be dragged in from a chapter.
  await drag(page.locator('#tree .row.scn', { hasText: 'Thaw' }), row('Raid'), { targetPosition: { x: 60, y: 18 } })
  await expect(page.locator('#tree .row.scn[data-c="' + (await row('Raid').getAttribute('data-c')) + '"]')).toHaveCount(2)
  await drag(page.locator('#tree .row.scn', { hasText: 'Thaw' }), row('Snow'), { targetPosition: { x: 60, y: 18 } })
  await expect(page.locator('#tree .row.scn[data-c="' + (await row('Snow').getAttribute('data-c')) + '"]')).toHaveCount(2)
  await page.click('#bplan')
  await page.click('#plcards')
  await expect(page.locator('.pch', { hasText: 'Intermission: Snow' }).locator('.card')).toHaveCount(2)
  await page.click('#plstruct')
  await page.click('#plclose')
  // It is dragged on its own.
  await drag(page.locator('#tree .row.brk'), row('Raid'), { targetPosition: { x: 60, y: 4 } })
  await expect.poll(async () => (await names()).slice(0, 3)).toEqual(['Part One: Start', 'Intermission: Snow', '1. Raid'])
  // Take the three away again for the tests that follow.
  for (const name of ['Snow', 'Middle', 'Start']) {
    await row(name).hover()
    await row(name).locator('.del').click()
    await page.click('#dlgok')
    await expect(row(name)).toHaveCount(0)
  }
  await expect.poll(names).toEqual(['1. Raid', '2. Briefing', '3. Arrest', 'Part One', '4. Autopsy', 'Part Two: The Trial', 'Chapter 5'])
})

test('drags a scene to a place among a chapter’s scenes', async () => {
  await T('openScene', (await T('state')).data.project.binder[0].scenes[0].id)
  await page.fill('#stitle', 'One')
  await page.click('#addsc')
  await page.fill('#stitle', 'Two')
  await page.click('#addsc')
  await page.fill('#stitle', 'Three')
  const titles = async (): Promise<string[]> => {
    const d = (await T('state')).data
    return d.project.binder[0].scenes.map((s: any) => d.scenes[s.id].title)
  }
  expect(await titles()).toEqual(['One', 'Two', 'Three'])
  const scene = (name: string) => page.locator('#tree .row.scn', { hasText: name })
  await drag(scene('Three'), scene('Two'), { targetPosition: { x: 60, y: 4 } })
  await expect.poll(titles).toEqual(['One', 'Three', 'Two'])
})

test('a sidebar redraw between pressing and dropping loses neither the drag nor a click', async () => {
  const names = (): Promise<string[]> => page.locator('#tree .row.scn .nm').allTextContents()
  const at = async (name: string): Promise<{ x: number; y: number }> => {
    // In one evaluate, not a locator's: that finds the rows and then measures them in a second step, and
    // a row redrawn in between measures 0,0, so the press would land on the toolbar.
    const b = await page.evaluate((n) => [...document.querySelectorAll('#tree .row.scn')].find((r) => r.textContent!.includes(n))!.getBoundingClientRect().toJSON(), name)
    return { x: b.x + 60, y: b.y + 4 }
  }
  expect((await names()).slice(0, 3)).toEqual(['One', 'Three', 'Two'])
  const from = await at('Two')
  const to = await at('Three')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  // The pages were laid out again just then, as they are a moment after typing.
  await T('render')
  await page.mouse.move(from.x + 8, from.y - 8)
  await page.mouse.move(to.x, to.y)
  await T('render')
  await page.mouse.move(to.x, to.y + 1)
  await page.mouse.up()
  await expect.poll(async () => (await names()).slice(0, 3)).toEqual(['One', 'Two', 'Three'])
  const one = await at('One')
  await page.mouse.move(one.x, one.y)
  await page.mouse.down()
  await T('render')
  await page.mouse.up()
  await expect(page.locator('#stitle')).toHaveValue('One')
  // And the sidebar is up to date again afterwards.
  await page.fill('#stitle', 'First')
  await expect.poll(async () => (await names())[0]).toBe('First')
})

test('numbering a chapter titled “Chapter 5” takes the typed number out of its title, and Ctrl+Z brings it back', async () => {
  await row('Arrest').click()
  const was = (await T('state')).data.project.binder.map((c: any) => c.id)
  await page.click('#addch')
  const ch = async (): Promise<{ kind: string; title: string }> => {
    const c = (await T('state')).data.project.binder.find((x: any) => !was.includes(x.id))
    return { kind: c.kind, title: c.title }
  }
  await page.uncheck('#cnum')
  await page.fill('#ctitle', 'Chapter 5')
  await expect.poll(ch).toEqual({ kind: 'unnumbered', title: 'Chapter 5' })
  await page.check('#cnum')
  await expect.poll(ch).toEqual({ kind: 'chapter', title: '' })
  await expect(page.locator('#ctitle')).toHaveValue('')
  await expect(page.locator('#toast')).toContainText('“Chapter 5” now follows its place in the book')
  await page.click('#toast button')
  await expect.poll(ch).toEqual({ kind: 'unnumbered', title: 'Chapter 5' })
  await expect(page.locator('#cnum')).not.toBeChecked()
  // A title without a number stays.
  await page.fill('#ctitle', 'The raid')
  await page.check('#cnum')
  await expect.poll(ch).toEqual({ kind: 'chapter', title: 'The raid' })
})

test('a numbered chapter with no title is called Chapter N, once, and the number follows its place', async () => {
  await row('Arrest').click()
  await page.click('#addch')
  await expect(page.locator('#ctitle')).toHaveValue('')
  const n = await page.locator('#cno').textContent()
  await expect(page.locator('#ctitle')).toHaveAttribute('placeholder', `Chapter ${n}`)
  await expect(page.locator('#tree .row.ch .nm').getByText(`Chapter ${n}`, { exact: true })).toHaveCount(1)
  await page.keyboard.type('Interval')
  await expect(row(`${n}. Interval`)).toHaveCount(1)
  await page.fill('#ctitle', '')
  await T('render')
  const opener = page.locator('#pages .opener').filter({ has: page.locator('.num', { hasText: new RegExp(`^${n}$`) }) })
  await expect(opener.locator('.ct')).toHaveCount(0)
  // A chapter put before it moves its number on.
  await row('Arrest').click()
  await page.click('#addch')
  await expect(page.locator('#tree .row.ch .nm').getByText(`Chapter ${Number(n) + 1}`, { exact: true })).toHaveCount(1)
  // One titled with another chapter's number goes by its own, and says so.
  await page.fill('#ctitle', 'Chapter 99')
  await expect(page.locator('#mnote')).toContainText('the title “Chapter 99” isn’t shown')
  await expect(page.locator('#tree').getByText(/Chapter 99/)).toHaveCount(0)
  await page.fill('#ctitle', '')
  await expect(page.locator('#mnote')).toBeHidden()
})
