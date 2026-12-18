// Structure planning: chapters and scenes typed as an outline before they are
// written, the grey plan in an empty scene, and the chapter plan beside the text.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let appRef: ElectronApplication
let page: Page
let dir: string
const shots = process.env.GALLEY_SHOTS || ''

test.beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'galley-struct-'))
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, ELECTRON_RENDERER_URL: '' }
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
type Ch = { id: string; title: string; scenes: { id: string }[] }
const binder = async (): Promise<Ch[]> => (await T('state')).data.project.binder
const scenes = async (): Promise<Record<string, { synopsis?: string; status: string }>> => (await T('state')).data.scenes
const chLine = (id: string) => page.locator(`.sline.sch[data-c="${id}"] textarea`)
const scLine = (id: string) => page.locator(`.sline.ssc[data-s="${id}"] textarea`)

test('plans chapters and scenes as an outline before writing them', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Structure Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await page.click('#bplan')
  await expect(page.locator('#plan')).toBeVisible()
  await expect(page.locator('#plstruct')).toHaveClass(/on/)

  let b = await binder()
  // Chapter 1's line: what happens. Enter makes chapter 2.
  await chLine(b[0].id).click()
  await page.keyboard.type('Shots fired near the Library of Congress')
  await page.keyboard.press('Enter')
  b = await binder()
  expect(b).toHaveLength(2)
  await expect(chLine(b[1].id)).toBeFocused()
  await page.keyboard.type('The briefing: Nowak hands Hawk the case')
  // Enter, then Tab: the new line becomes a scene of chapter 2, in its empty first scene.
  await page.keyboard.press('Enter')
  await page.keyboard.type('Nowak slides the file across')
  await page.keyboard.press('Tab')
  b = await binder()
  expect(b).toHaveLength(2)
  expect(b[1].scenes).toHaveLength(1)
  const s21 = b[1].scenes[0].id
  expect((await scenes())[s21].synopsis).toBe('Nowak slides the file across')
  await expect(scLine(s21)).toBeFocused()
  // Enter on a scene line plans the next scene; Shift+Tab makes it start chapter 3.
  await page.keyboard.press('Enter')
  b = await binder()
  expect(b[1].scenes).toHaveLength(2)
  const s22 = b[1].scenes[1].id
  expect((await scenes())[s22].status).toBe('outline')
  await page.keyboard.type('Hawk visits the ME')
  await page.keyboard.press('Shift+Tab')
  b = await binder()
  expect(b).toHaveLength(3)
  expect(b[2].scenes[0].id).toBe(s22)
  await expect(chLine(b[2].id)).toHaveValue('Hawk visits the ME')
  expect((await scenes())[s22].synopsis || '').toBe('')
  // Ctrl+Z on a line not typed in yet undoes the structure step: it's a scene again, with its words.
  await page.keyboard.press('Control+z')
  b = await binder()
  expect(b).toHaveLength(2)
  expect((await scenes())[s22].synopsis).toBe('Hawk visits the ME')
  await page.keyboard.press('Control+y')
  b = await binder()
  expect(b).toHaveLength(3)
  await page.locator('.struct .sline').first().waitFor()

  // Paste a list on chapter 3's line: the rest become chapters and scenes
  // (the chapter's empty first scene takes the first scene pasted).
  const c3 = chLine(b[2].id)
  await c3.click()
  await c3.press('End')
  await page.evaluate(() => {
    const el = document.activeElement as HTMLTextAreaElement
    const dt = new DataTransfer()
    dt.setData('text/plain', ' and the body\n  The autopsy\n  A detail nobody noticed\nChapter 4: The shadow at the Navy Yard\n  Hawk follows the ghost')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  b = await binder()
  expect(b).toHaveLength(4)
  const sc = await scenes()
  expect(b[2].scenes.map((r) => sc[r.id].synopsis)).toEqual(['The autopsy', 'A detail nobody noticed'])
  await expect(chLine(b[2].id)).toHaveValue('Hawk visits the ME and the body')
  await expect(chLine(b[3].id)).toHaveValue('The shadow at the Navy Yard')
  expect(b[3].scenes.map((r) => sc[r.id].synopsis)).toEqual(['Hawk follows the ghost'])

  // Backspace on an empty planned scene takes it out.
  await scLine(b[3].scenes[0].id).click()
  await page.keyboard.press('Enter')
  b = await binder()
  expect(b[3].scenes).toHaveLength(2)
  await page.keyboard.press('Backspace')
  b = await binder()
  expect(b[3].scenes).toHaveLength(1)
  await expect(scLine(b[3].scenes[0].id)).toBeFocused()

  // The sidebar has the planned chapters and scenes too.
  await expect(page.locator('#tree .row.scn')).toHaveCount(b.reduce((a, c) => a + c.scenes.length, 0))
  if (shots) await page.screenshot({ path: path.join(shots, 'structure.png') })
})

test('a planned scene shows its plan greyed until written, and the first words make it a draft', async () => {
  const b = await binder()
  const sid = b[1].scenes[0].id
  await page.locator(`.sline.ssc[data-s="${sid}"] [data-open]`).click()
  await expect(page.locator('#plan')).toBeHidden()
  const ghost = page.locator('#ed .ProseMirror p.ghost')
  await expect(ghost).toHaveAttribute('data-ghost', 'Nowak slides the file across')
  // A chapter's first scene with no plan of its own shows the chapter's.
  await T('openScene', b[0].scenes[0].id)
  await expect(ghost).toHaveAttribute('data-ghost', 'Shots fired near the Library of Congress')
  await T('openScene', b[2].scenes[0].id)
  await expect(ghost).toHaveAttribute('data-ghost', 'The autopsy')
  await T('openScene', sid)
  await expect(page.locator('#sstatus')).toHaveValue('outline')
  await page.click('#ed .ProseMirror')
  await page.keyboard.type('Nowak slid the file across the desk.')
  await expect(ghost).toHaveCount(0)
  await expect(page.locator('#sstatus')).toHaveValue('draft')
  await T('saveNow')
  const st = await T('state')
  const json = JSON.parse(readFileSync(path.join(st.bookPath, 'manuscript', sid + '.json'), 'utf8'))
  expect(json.status).toBe('draft')
  // The plan is not part of the text.
  expect(JSON.stringify(json.doc)).not.toContain('slides the file')
})

test('keeps a planning document for each chapter beside the text, saved apart from the manuscript', async () => {
  const b = await binder()
  await T('openScene', b[1].scenes[0].id)
  await page.click('#chplanb')
  await expect(page.locator('#cplp')).toHaveClass(/open/)
  await expect(page.locator('#cplwhich')).toContainText('Chapter 2')
  await expect(page.locator('#cplsum')).toHaveValue('The briefing: Nowak hands Hawk the case')
  await page.click('#cpled .ProseMirror')
  await page.keyboard.type('Beats')
  await page.selectOption('#cplblk', 'h2')
  await page.click('#cpled .ProseMirror')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('- Nowak is hiding something')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Hawk notices the file is thin')
  await expect(page.locator('#cpled .ProseMirror h2')).toHaveText('Beats')
  await expect(page.locator('#cpled .ProseMirror p.ul')).toHaveCount(2)
  // Ctrl+Z in the plan undoes plan typing, not the book's structure.
  await page.keyboard.press('Control+z')
  await expect(page.locator('#cpled .ProseMirror')).not.toContainText('thin')
  await page.keyboard.press('Control+y')
  await expect(page.locator('#cpled .ProseMirror')).toContainText('thin')
  expect(await binder()).toHaveLength(4)
  // Moving to another chapter shows its plan; the whole book has one too.
  await T('openScene', b[2].scenes[0].id)
  await expect(page.locator('#cplsum')).toHaveValue('Hawk visits the ME and the body')
  await expect(page.locator('#cpled .ProseMirror')).not.toContainText('Nowak is hiding')
  await page.selectOption('#cplpick', '_book')
  await page.fill('#cplsum', 'A detective who sees the dead works a murder at the Library of Congress.')
  const st = await T('state')
  const planFile = path.join(st.bookPath, 'planning', b[1].id + '.json')
  await expect.poll(() => existsSync(planFile) && readFileSync(planFile, 'utf8')).toContain('Nowak is hiding something')
  await expect.poll(() => existsSync(path.join(st.bookPath, 'planning', '_book.json'))).toBe(true)
  await page.selectOption('#cplpick', '')
  await T('openScene', b[1].scenes[0].id)
  // The pages and the word count leave the plan out.
  await T('render')
  await expect(page.locator('#pages')).not.toContainText('Nowak is hiding')
  await expect(page.locator('#wbook')).toContainText('7 words in the book')
  if (shots) await page.screenshot({ path: path.join(shots, 'chapter-plan.png') })
  // It also opens from the Structure view's Plan doc button.
  await page.click('#xcpl')
  await expect(page.locator('#cplp')).not.toHaveClass(/open/)
  await page.click('#bplan')
  await page.locator(`.sline.sch[data-c="${b[1].id}"] [data-cplan]`).click()
  await expect(page.locator('#cplp')).toHaveClass(/open/)
  await expect(page.locator(`.sline.sch[data-c="${b[1].id}"] .sdoc`)).toHaveClass(/has/)
  await expect(page.locator('#cpled .ProseMirror')).toContainText('Nowak is hiding')
  if (shots) await page.screenshot({ path: path.join(shots, 'structure-with-plan.png') })
})
