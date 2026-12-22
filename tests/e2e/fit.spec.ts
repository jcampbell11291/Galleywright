// Goes through every panel at several window sizes, with a book full of long
// names, and looks for what a person would see as broken: labels spilling out of
// their buttons, text cut off with no "…", controls on top of each other or past
// the edge of the window.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const shots = process.env.GALLEY_SHOTS || ''
const SIZES = [
  [1400, 900],
  [1000, 650],
  [760, 520]
] as const
let appRef: ElectronApplication
let page: Page

test.beforeAll(async () => {
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-fit-')), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  page.on('pageerror', (e) => console.log('[error]', e.message))
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {})
})
test.afterAll(async () => {
  await appRef?.close()
})

// Dozens of screens at three sizes: slow on a small machine.
test.beforeEach(() => test.setTimeout(180_000))

const T = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)

/** What looks wrong inside `scope` right now, in words. */
const faults = (scope: string): Promise<string[]> =>
  page.evaluate((sel) => {
    const out = new Set<string>()
    const roots = [...document.querySelectorAll<HTMLElement>(sel)].filter((r) => r.checkVisibility())
    if (!roots.length) return [`nothing to look at in ${sel}`]
    const name = (e: Element): string => {
      const words = (e.getAttribute('aria-label') || e.textContent || (e as HTMLInputElement).placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 40)
      return `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : ''} "${words}"`
    }
    const scrolls = (e: Element): boolean => /auto|scroll/.test(getComputedStyle(e).overflowX)
    const cx = document.createElement('canvas').getContext('2d')!
    /** The part of it that isn't scrolled or clipped away. */
    const seen = (e: Element): DOMRect => {
      const b = e.getBoundingClientRect()
      let [l, t, r, m] = [b.left, b.top, b.right, b.bottom]
      for (let p = e.parentElement; p; p = p.parentElement) {
        if (getComputedStyle(p).overflowX === 'visible') continue
        const c = p.getBoundingClientRect()
        ;[l, t, r, m] = [Math.max(l, c.left), Math.max(t, c.top), Math.min(r, c.right), Math.min(m, c.bottom)]
      }
      return new DOMRect(l, t, Math.max(0, r - l), Math.max(0, m - t))
    }
    for (const root of roots) {
      const all = [root, ...root.querySelectorAll<HTMLElement>('*')].filter((e) => !e.closest('svg,.ProseMirror,.page') && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      for (const e of all) {
        const cs = getComputedStyle(e)
        const box = e.getBoundingClientRect()
        // Text past the edge of the nearest box a reader can see, or the window's.
        for (const n of e.childNodes) {
          if (n.nodeType !== 3 || !n.nodeValue!.trim() || e.matches('option,textarea')) continue
          const r = document.createRange()
          r.selectNodeContents(n)
          const t = r.getBoundingClientRect()
          if (!t.width) continue
          for (let p: HTMLElement | null = e; p; p = p.parentElement) {
            const ps = getComputedStyle(p)
            const b = p.getBoundingClientRect()
            if (ps.textOverflow === 'ellipsis' && ps.overflowX === 'hidden') break
            if (scrolls(p) || ps.position === 'fixed') break
            const edged = parseFloat(ps.borderLeftWidth) > 0 || ps.backgroundColor !== 'rgba(0, 0, 0, 0)' || ps.overflowX !== 'visible' || p.tagName === 'BUTTON'
            if (edged && (t.right > b.right + 1 || t.left < b.left - 1)) {
              out.add(`text spills out of ${name(p)} by ${Math.round(Math.max(t.right - b.right, b.left - t.left))}px`)
              break
            }
            if (edged && p.tagName === 'BUTTON' && (t.bottom > b.bottom + 1 || t.top < b.top - 1)) {
              out.add(`text is taller than ${name(p)}`)
              break
            }
          }
        }
        // A closed menu whose choice is cut short, and hints cut short in a box.
        if (e instanceof HTMLSelectElement && e.selectedOptions[0]) {
          cx.font = cs.font
          const need = cx.measureText(e.selectedOptions[0].label).width + 24
          if (need > box.width + 2 && (box.width < 120 || e.closest('#setup'))) out.add(`${name(e).split(' "')[0]} cuts off "${e.selectedOptions[0].label.slice(0, 40)}" by ${Math.round(need - box.width)}px`)
        }
        if (e instanceof HTMLInputElement && e.placeholder && !e.value) {
          cx.font = cs.font
          const need = cx.measureText(e.placeholder).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
          if (need > box.width && cs.textOverflow !== 'ellipsis') out.add(`hint cut off in input#${e.id} "${e.placeholder.slice(0, 40)}" by ${Math.round(need - box.width)}px`)
        }
        if (scrolls(e) && e.scrollWidth > e.clientWidth + 1 && !e.matches('.tools,.topbar,.plbody,.desk,.aitext,textarea')) out.add(`${name(e).split(' "')[0]} scrolls sideways by ${e.scrollWidth - e.clientWidth}px`)
      }
      // Controls on top of each other, or out past the window.
      const ctl = all.filter((e) => e.matches('button,select,input,textarea,.nm,.wc') && !e.closest('.sr'))
      const at = ctl.map(seen)
      for (let i = 0; i < ctl.length; i++) {
        const a = at[i]
        if (!a.width) continue
        const inScroller = ((): boolean => {
          for (let p = ctl[i].parentElement; p; p = p.parentElement) if (scrolls(p)) return true
          return false
        })()
        if (!inScroller && (a.right > innerWidth + 1 || a.left < -1)) out.add(`${name(ctl[i])} is past the edge of the window`)
        for (let j = i + 1; j < ctl.length; j++) {
          const b = at[j]
          if (ctl[i].contains(ctl[j]) || ctl[j].contains(ctl[i])) continue
          const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
          const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
          if (w <= 1.5 || h <= 1.5) continue
          // Something pinned over a scrolling list is meant to cover it.
          const pin = (e: Element): Element | null => {
            for (let p: Element | null = e; p; p = p.parentElement) if (/sticky|fixed|absolute/.test(getComputedStyle(p).position)) return p
            return null
          }
          if (pin(ctl[i]) !== pin(ctl[j])) continue
          out.add(`${name(ctl[i])} overlaps ${name(ctl[j])}`)
        }
      }
    }
    return [...out]
  }, scope)

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
/**
 * What someone using the keyboard or a screen reader would trip over: axe's
 * WCAG 2.1 AA rules (names, roles, contrast), and things that can be clicked
 * but not reached with the keyboard.
 */
async function barriers(scope: string): Promise<string[]> {
  if (!(await page.evaluate(() => 'axe' in window))) await page.evaluate(axe)
  return page.evaluate(async (sel) => {
    const r = await (window as any).axe.run(
      { include: [sel], exclude: ['.page', '#stage'] },
      { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'], resultTypes: ['violations'] }
    )
    const out: string[] = r.violations.flatMap((v: any) => v.nodes.map((n: any) => `${v.id} ${n.target.join(' ')}${v.id === 'color-contrast' ? ` (${n.any[0]?.data?.contrastRatio}:1, ${n.any[0]?.data?.fgColor} on ${n.any[0]?.data?.bgColor})` : ''}`))
    const reach = 'button,a[href],input,select,textarea,summary,label,option,[tabindex],[contenteditable=true]'
    for (const root of document.querySelectorAll(sel))
      for (const e of root.querySelectorAll<HTMLElement>('*'))
        if (e.checkVisibility() && getComputedStyle(e).cursor === 'pointer' && !e.closest(reach) && getComputedStyle(e.parentElement!).cursor !== 'pointer') out.push(`mouse only: ${e.tagName.toLowerCase()}${e.id ? '#' + e.id : '.' + e.className} "${(e.textContent || '').trim().slice(0, 30)}"`)
    return out
  }, scope)
}

const found: string[] = []
/** Look at one thing at every window size. */
async function look(what: string, scope: string, sizes: readonly (readonly [number, number])[] = SIZES): Promise<void> {
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(120)
    for (const f of await faults(scope)) found.push(`${what}, ${width}x${height}: ${f}`)
    if (shots && process.env.GALLEY_FIT_DARK) {
      await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
      await page.screenshot({ path: path.join(shots, `dark-${what.replace(/\W+/g, '-')}-${width}.png`) })
      await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    }
    if (shots) await page.screenshot({ path: path.join(shots, `fit-${what.replace(/\W+/g, '-')}-${width}.png`) })
  }
  await page.setViewportSize({ width: 1400, height: 900 })
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
    await page.waitForTimeout(250)
    for (const b of await barriers(scope)) found.push(`${what}, ${theme}: ${b}`)
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
}
const check = (): void => {
  const f = found.splice(0)
  if (process.env.GALLEY_FIT_LIST) console.log([...new Set(f)].join('\n'))
  else expect(f).toEqual([])
}
const closeAll = async (): Promise<void> => {
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('.setup.open .hd2 button[id^=x]').forEach((b) => b.click()))
  await page.waitForTimeout(260)
}

test('welcome screen and questions', async () => {
  await expect(page.locator('#welcome')).toBeVisible({ timeout: 30_000 })
  await look('welcome', '#welcome')
  await page.click('#wnew')
  await look('question', '#dlg')
  await page.fill('#dlgi', 'The Long Night of the Potomac Cartographers')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
})

test('the main window, with long names in it', async () => {
  await page.click('#bbinder')
  await look('new book', 'body')
  await page.fill('#ctitle', 'An Unidentified Body Beneath the Memorial Bridge')
  await page.fill('#stitle', 'Detective Hawk arrives before the medical examiner')
  await page.locator('#ed .ProseMirror').click({ position: { x: 60, y: 12 } })
  await page.keyboard.type('Hawk ran home. Constantine Papadimitriou-Worthington waited by the river, and teh lamps went out one by one.')
  await T('addScene')
  await page.fill('#stitle', 'Second scene')
  await page.keyboard.type('She called.')
  for (const t of ['Autopsy', 'Interdepartmental Correspondence']) {
    await T('addChapter')
    await page.fill('#ctitle', t)
  }
  await page.click('#addpart')
  await page.keyboard.type('The Cartographers of the Drowned City')
  for (const n of ['Constantine Papadimitriou-Worthington', 'Hawk', 'Foggy Bottom'])
    await T('addEntry', (await T('state')).data.project.glossaries[0].id, n)
  await closeAll()
  await T('addCase')
  await page.fill('#ctitle2', 'The Disappearance of the Night Cartographer')
  await closeAll()
  const d = (await T('state')).data
  await T('addEvent', { title: 'The bridge lamps go out one by one along the river', date: '1987-11-24', time: '23:42', track: 'Investigation', cases: Object.keys(d.cases), scenes: Object.keys(d.scenes).slice(0, 2), entries: Object.keys(d.entries) })
  await T('addEvent', { title: 'Before', when: 'Three nights earlier, before the war', track: 'Backstory' })
  await closeAll()
  await T('openScene', d.project.binder[0].scenes[0].id)
  for (const v of ['#vwrite', '#vboth', '#vpages']) {
    await page.click(v)
    await look(`main ${v.slice(2)}`, 'body')
  }
  await page.click('#vwrite')
  await page.locator('#tree .row.ch').first().click()
  await look('whole chapter', 'body')
  await page.locator('#tree .row.part').first().click()
  await look('a part', 'body')
  await T('openScene', d.project.binder[0].scenes[0].id)
  await page.click('#bsplit')
  await look('side by side', 'body')
  await page.click('#close2')
  check()
})

test('while writing: changes, comments, notes, words, find', async () => {
  const ed = page.locator('#ed .ProseMirror')
  await page.click('#btrack')
  await ed.locator('p').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' A longer sentence that somebody added while changes were being tracked.')
  await page.waitForTimeout(500)
  await look('tracked change', '.writer')
  await page.keyboard.press('Control+Home')
  await page.waitForTimeout(100)
  await page.keyboard.press('Control+Shift+ArrowRight')
  await T('addComment', 'Is this the same river as in chapter four? Check with Constantine Papadimitriou-Worthington.')
  await look('comment', '.writer')
  await ed.locator('p').first().click({ position: { x: 20, y: 8 } })
  await page.waitForTimeout(400)
  await page.click('#inote')
  await expect(page.locator('#notebar')).toBeVisible()
  await page.keyboard.type('A note.')
  await expect(page.locator('#ntext')).toHaveValue('A note.')
  // The bar is at the bottom of the window, below the note's mark.
  const [bar, mark, foot] = await page.evaluate(() => ['#notebar', '#ed sup.fn', '#foot'].map((s) => document.querySelector(s)!.getBoundingClientRect().toJSON()))
  expect(mark.bottom).toBeLessThan(bar.top)
  expect(foot.top - bar.bottom).toBeLessThan(40)
  await look('note', '.writer')
  await page.keyboard.press('Escape')
  await page.click('#btrack')
  await page.keyboard.press('Control+Home')
  await page.waitForTimeout(100)
  await page.click('#bthes')
  await look('thesaurus', '#thmenu', [SIZES[0]])
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('#spkbar')!.hidden = false
    document.querySelector('#spkvoice')!.innerHTML = '<option>Microsoft Zira Desktop - English (United States)</option>'
    document.querySelector('#spkrate')!.innerHTML ||= '<option>1.25×</option>'
  })
  await look('read aloud', '.writer')
  await page.evaluate(() => (document.querySelector<HTMLElement>('#spkbar')!.hidden = true))
  await ed.click()
  await page.keyboard.press('Control+h')
  await page.fill('#fq', 'the')
  await look('find', '#findbar')
  await page.keyboard.press('Escape')
  await T('takeSnapshot', 'Before cutting the raid on the cartographers’ warehouse')
  check()
})

test('every side panel', async () => {
  await page.click('#bfile')
  await look('file', '#filep')
  await page.selectOption('#xscope', 'range')
  await page.selectOption('#xpdfk', 'x')
  await page.selectOption('#xpdfe', '18')
  await look('file, more options', '#filep')
  for (const [name, button, panel] of [
    ['manuscript', '#xms', '#msp'],
    ['other AI apps', '#fai', '#aip'],
    ['series', '#fseries', '#serp'],
    ['box set', '#fbox', '#boxp']
  ] as const) {
    await closeAll()
    await page.click('#bfile')
    await page.click(button)
    await look(name, panel)
  }
  await closeAll()
  await page.click('#bsetup')
  await look('book setup', '#setup')
  await closeAll()
  await page.click('#bgoal')
  await look('goals', '#goalp')
  await closeAll()
  await page.click('#bsnap')
  await look('snapshots', '#snapp')
  await page.locator('#snlist button').first().click()
  await look('snapshot compared', '#snapp')
  await closeAll()
  await page.click('#bref')
  await look('reference', '#refp')
  await T('openEntry', Object.keys((await T('state')).data.entries)[0])
  await look('reference entry', '#refp')
  await page.click('#rpin')
  await look('reference pinned', 'body')
  await page.click('#rpin')
  await closeAll()
  await page.click('#chplanb')
  await look('chapter plan', 'body')
  await closeAll()
  await T('openTimeline')
  await look('timeline', '#tlp')
  // A part has no number: it goes by its name, once.
  await expect(page.locator('#tlp .tev.open')).toContainText('The Cartographers of the Drowned City – ')
  await expect(page.locator('#tlp')).not.toContainText('Drowned City The')
  await page.locator('#tllist .tevh').first().click()
  await look('timeline event', '#tlp')
  await page.click('#tlview [data-v=reading]')
  await look('timeline, reading order', '#tlp')
  await closeAll()
  await page.locator('#cases .row').first().click()
  for (const k of ['suspects', 'evidence', 'clues', 'questions', 'timeline']) await page.click(`#caseform [data-add=${k}]`)
  await look('case', '#casep')
  await closeAll()
  await T('startSeries', 'The Drowned City Quartet').catch((e) => console.log(e.message))
  await T('openSeries')
  await look('series, started', '#serp')
  await closeAll()
  check()
})

test('every plan view', async () => {
  await page.click('#bplan')
  for (const v of ['plstruct', 'plcards', 'ploutline', 'plgrid']) {
    await page.click(`#${v}`)
    if (v === 'plgrid') {
      await look('plan, empty grid', '#plan')
      await page.click('#grlabels')
    }
    await look(`plan ${v.slice(2)}`, '#plan')
  }
  await page.click('#pllabelsb')
  await look('plan labels', '#plan')
  await page.click('#plclose')
  check()
})
