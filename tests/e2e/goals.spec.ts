// Writing goals in the running app: daily, sitting and manuscript goals, the
// deadline's pace, the daily log in project.json, and words an assistant adds.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let appRef: ElectronApplication
let page: Page
let dir: string

test.beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'galley-goals-e2e-'))
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, ELECTRON_RENDERER_URL: '' }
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
const book = (): string => path.join(dir, 'Goals.galley')
const project = () => JSON.parse(readFileSync(path.join(book(), 'project.json'), 'utf8'))
const today = (): Promise<string> => page.evaluate(() => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
})
const inDays = (n: number): Promise<string> => page.evaluate((n) => {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}, n)

test('sets goals and counts the words written', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Goals')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  // No goals for the day or sitting yet: just a quiet word in the footer.
  await expect(page.locator('#wgoal')).toHaveText('Goals')

  await page.click('#wgoal')
  await expect(page.locator('#goalp')).toHaveClass(/open/)
  await expect(page.locator('#g-target')).toHaveValue('90000')
  await page.fill('#g-daily', '10')
  await page.fill('#g-session', '4')
  await page.click('#xgoal')
  await expect(page.locator('#wgoal')).toHaveText('Today 0 of 10 · Sitting 0 of 4')

  await page.click('#ed .ProseMirror')
  await page.keyboard.type('One two three four five ')
  await expect(page.locator('#wgoal')).toHaveText('Today 5 of 10 · Sitting 5 of 4 ✓')
  await expect(page.locator('#toastt')).toHaveText('Sitting goal reached: 4 words.')
  await page.keyboard.type('six seven eight nine ten eleven')
  await expect(page.locator('#wgoal')).toHaveText('Today 11 of 10 ✓ · Sitting 11 of 4 ✓')
  await expect(page.locator('#wgoal')).toHaveClass(/met/)
  await expect(page.locator('#toastt')).toHaveText('Today’s goal reached: 10 words.')

  // Autosave writes the day's count at most once a minute; saving by hand writes it now.
  expect(await T('saveAll')).toBe(true)
  const p = project()
  expect(p.goals.daily).toBe(10)
  expect(p.goals.session).toBe(4)
  // Today's log: started at 0 words, now 11, none from others.
  expect(p.goals.log[await today()]).toEqual([0, 11, 0])
})

test('a deadline gives the pace, and the sidebar shows it', async () => {
  await page.click('#wgoal')
  await page.fill('#g-target', '1011')
  await page.fill('#g-deadline', await inDays(9))
  // 1,011 words to go from this morning's 0, over 10 days counting today.
  await expect(page.locator('#gp-pace')).toContainText('11 of 1,011 words (1%). 102 a day to finish by')
  await expect(page.locator('#gp-pace')).toContainText('10 days left')
  await expect(page.locator('#gpace')).toContainText('102 a day to finish by')
  await expect(page.locator('#gsub')).toHaveText('words of 1,011 goal · 1%')
  // The sidebar's goal box opens the same panel.
  await page.click('#xgoal')
  await page.click('#bbinder')
  await page.click('#bgoal')
  await expect(page.locator('#goalp')).toHaveClass(/open/)
  // With no daily goal, today's goal is the pace.
  await page.fill('#g-daily', '0')
  await expect(page.locator('#gp-todaysub')).toHaveText('of 102 today (the deadline’s pace)')
  await expect(page.locator('#wgoal')).toHaveText('Today 11 of 102 · Sitting 11 of 4 ✓')
  await expect(page.locator('#gp-hist .gday')).toHaveCount(14)
  await page.click('#g-reset')
  await expect(page.locator('#gp-sess')).toHaveText('0')
  await expect(page.locator('#wgoal')).toHaveText('Today 11 of 102 · Sitting 0 of 4')
  await page.click('#xgoal')
  expect(await T('saveNow')).toBe(true)
  expect(project().target).toBe(1011)
  expect(project().goals.deadline).toBe(await inDays(9))
})

test("words an assistant adds don't count toward today", async () => {
  const st = await T('state')
  const id = st.data.project.binder[0].scenes[0].id
  const file = path.join(book(), 'manuscript', id + '.json')
  const s = JSON.parse(readFileSync(file, 'utf8'))
  s.doc.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'Added by the assistant in seven words.' }] })
  s.updated = new Date().toISOString()
  writeFileSync(file, JSON.stringify(s))
  await expect(page.locator('#wbook')).toContainText('18 words in the book', { timeout: 15_000 })
  // Still 11 of the writer's own; the pace drops a little, since the assistant's words count toward the book.
  await expect(page.locator('#wgoal')).toHaveText('Today 11 of 101 · Sitting 0 of 4')
  expect(await T('saveAll')).toBe(true)
  const day = await today()
  await expect.poll(() => project().goals.log[day]).toEqual([0, 18, 7])
})

test('goals survive closing and reopening the book', async () => {
  const p = project()
  expect(p.goals).toEqual(expect.objectContaining({ daily: 0, session: 4 }))
  await appRef.close()
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: dir, ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  await page.click('#wrecent button')
  await expect(page.locator('#welcome')).toBeHidden()
  // A new sitting; today still has the 11 words written before.
  await expect(page.locator('#wgoal')).toHaveText('Today 11 of 101 · Sitting 0 of 4')
  // Already met today before it opened: no announcement.
  await page.waitForTimeout(500)
  await expect(page.locator('#toast')).not.toHaveClass(/show/)
})
