// Parts of the book: added in the sidebar, folded, dragged with their chapters,
// removed without them, printed on a page of their own, and planned.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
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
  await row('Part One').dragTo(row('Part Two'), { targetPosition: { x: 60, y: 30 } })
  await expect.poll(order).toEqual(['[]', 'Autopsy', 'Arrest', '[The Body]', 'Raid', 'Briefing'])
  await T('undo')
  await expect.poll(order).toEqual(['[The Body]', 'Raid', 'Briefing', '[]', 'Autopsy', 'Arrest'])
  await row('The Body').locator('.tw').click()
  // A chapter dropped on the top half of a part's row ends the part before it.
  await row('Arrest').dragTo(row('Part Two'), { targetPosition: { x: 60, y: 4 } })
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
  await page.click('#ploutline')
  await expect(page.locator('.opart')).toHaveCount(2)
  await page.click('#plstruct')
  await page.click('#plclose')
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
  await page.evaluate(() => {
    const t0 = performance.now()
    const log = (m: string) => console.error('PROBE ' + Math.round(performance.now() - t0) + ' ' + m)
    const nm = (e: any) => (e?.closest?.('.row')?.textContent || e?.tagName || '') + '#' + (e?.id || '')
    for (const k of ['mousedown', 'mouseup', 'dragstart', 'dragend', 'drop', 'dragover'])
      document.addEventListener(k, (e: any) => log(`${k} ${e.clientX},${e.clientY} ${nm(e.target)}`), true)
    new MutationObserver((ms) => log('tree redrawn ' + ms.length)).observe(document.querySelector('#tree')!, { childList: true })
    document.querySelector('.binder')!.addEventListener('scroll', () => log('scroll ' + document.querySelector('.binder')!.scrollTop))
    log(`window ${innerWidth}x${innerHeight} ` + [...document.querySelectorAll('#tree .row')].map((r) => r.textContent + '@' + Math.round(r.getBoundingClientRect().top)).join(' | '))
  })
  await scene('Three').dragTo(scene('Two'), { targetPosition: { x: 60, y: 4 } })
  await expect.poll(titles).toEqual(['One', 'Three', 'Two'])
})
