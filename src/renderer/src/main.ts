import './fonts'
import './styles/app.css'
import './styles/book.css'
import { Fragment, Slice } from 'prosemirror-model'
import { EditorState } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import {
  APP_NAME,
  FONTS,
  TRIMS,
  mentions,
  newCase,
  newChapter,
  newId,
  newEntry,
  newProject,
  newScene,
  safeName,
  sceneLabel,
  sceneWords,
  bookWords,
  bookWordCount,
  unreadableScene,
  type BookSettings,
  type ChapterEntry,
  type CaseFile,
  type DocJSON,
  type GlossaryEntry,
  type ProjectData,
  type ProjectFile,
  type SceneComment
} from '../../core/model'
import { parseImport } from '../../core/import'
import {
  readDoc,
  blockKind,
  cursorBlock,
  focusBlock,
  insertPageBreak,
  makeState,
  markActive,
  redo,
  schema,
  setAlign,
  setBlock,
  toggle,
  undo,
  type BlockKind
} from '../../editor/editor'
import type { BlockAlign } from '../../editor/schema'
import { issueAt, proofPlugin, Proofer, type Issue } from '../../editor/proof'
import ProofWorker from './proof.worker?worker'
import { glossaryKey, glossaryPlugin, makeMatcher, type GlossaryMatcher } from '../../editor/glossary'
import { bookBlocks, type BlockRef } from '../../layout/blocks'
import { bookVars, paginate, type Page } from '../../layout/paginate'
import { buildDocx, buildText } from '../../export/docx'
import type { MenuAction, OpenedProject } from '../../shared/api'
import { loadFont } from './fonts'
import { initClaude } from './claude'

const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T
const $$ = <T extends HTMLElement = HTMLElement>(s: string): T[] => Array.from(document.querySelectorAll(s)) as T[]
const cssq = (s: string): string => CSS.escape(String(s))
const esc = (s: string): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const api = window.galley

/* ---------- state ---------- */

let data: ProjectData | null = null
let bookPath = ''
let cur = { chapter: '', scene: '' }
let view: EditorView | null = null
const states = new Map<string, EditorState>()
const dirtyScenes = new Set<string>()
const dirtyEntries = new Set<string>()
const dirtyCases = new Set<string>()
let matcher: GlossaryMatcher = makeMatcher([])
const gPlugin = glossaryPlugin(
  () => matcher,
  (id) => openEntry(id)
)
const pPlugin = proofPlugin()
const proofer = new Proofer(new ProofWorker() as never, () => (cur.scene ? view : null))
proofer.onError = (m) => console.warn('Spell check:', m)
proofer.enabled = localStorage.getItem('galley:proof') !== 'off'
let dirtyProject = false
let PAGES: Page[] = []
let REFS: BlockRef[] = []

const app = $('#app')
const stage = $('#stage')
const pagesEl = $('#pages')
const sizer = $('#sizer')
const P = (): ProjectFile => data!.project
const S = (): BookSettings => data!.project.settings

/* ---------- status, toast, dialog ---------- */

function status(t: string, err = false): void {
  const s = $('#status')
  s.textContent = t
  s.classList.toggle('err', err)
}
let undoFn: (() => void) | null = null
function toast(t: string, undo?: () => void): void {
  $('#toastt').textContent = t
  undoFn = undo || null
  $('#toastu').hidden = !undo
  $('#toast').classList.add('show')
  clearTimeout((toast as unknown as { t: number }).t)
  ;(toast as unknown as { t: number }).t = window.setTimeout(() => $('#toast').classList.remove('show'), 7000)
}
$('#toastu').onclick = (): void => {
  undoFn?.()
  undoFn = null
  $('#toast').classList.remove('show')
}
function ask(text: string, ok: string, opts: { input?: string; label?: string } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    $('#dlgt').textContent = text
    $('#dlgok').textContent = ok
    const lab = $('#dlgl')
    lab.hidden = opts.input === undefined
    $('#dlgls').textContent = opts.label || ''
    const inp = $<HTMLInputElement>('#dlgi')
    inp.value = opts.input || ''
    const d = $<HTMLDialogElement>('#dlg')
    d.returnValue = ''
    d.onclose = (): void => resolve(d.returnValue === 'ok' ? inp.value : null)
    d.showModal()
    if (opts.input !== undefined) inp.select()
  })
}
const fail = (what: string) => (e: unknown): void => {
  const msg = String((e as Error)?.message || e)
  status(`${what}: ${msg}`.slice(0, 160), true)
  toast(`${what}: ${msg}`)
  console.error(e)
}

/* ---------- lookup helpers ---------- */

const chapterOf = (id: string): ChapterEntry | undefined => P().binder.find((c) => c.id === id)
const chapterOfScene = (sid: string): ChapterEntry | undefined => P().binder.find((c) => c.scenes.some((s) => s.id === sid))

/* ---------- settings ---------- */

type Field = [key: string, label: string, type: 'text' | 'num' | 'sel' | 'chk', opts?: unknown]
const HS: [string, string][] = [
  ['title', 'Book title'],
  ['author', 'Author'],
  ['chapter', 'Chapter title'],
  ['none', 'Nothing']
]
const SPEC: [string, Field[]][] = [
  ['Book', [['title', 'Book title', 'text'], ['author', 'Author', 'text'], ['target', 'Word goal', 'num', { min: 0, step: 1000 }]]],
  [
    'Page size and margins',
    [
      ['trim', 'Trim size', 'sel', TRIMS.map((t) => [t[0], t[1]])],
      ['w', 'Width, in', 'num', { min: 3, max: 12, step: 0.01 }],
      ['h', 'Height, in', 'num', { min: 4, max: 14, step: 0.01 }],
      ['mt', 'Top margin, in', 'num', { min: 0.25, max: 2, step: 0.0625 }],
      ['mb', 'Bottom margin, in', 'num', { min: 0.25, max: 2, step: 0.0625 }],
      ['mi', 'Inside margin (gutter), in', 'num', { min: 0.25, max: 2, step: 0.0625 }],
      ['mo', 'Outside margin, in', 'num', { min: 0.25, max: 2, step: 0.0625 }]
    ]
  ],
  [
    'Text',
    [
      ['font', 'Typeface', 'sel', FONTS.map((f) => [f, f])],
      ['size', 'Size, pt', 'num', { min: 7, max: 18, step: 0.5 }],
      ['lead', 'Line spacing', 'num', { min: 1, max: 2.5, step: 0.05 }],
      ['align', 'Alignment', 'sel', [['justify', 'Justified'], ['left', 'Ragged right']]],
      ['indent', 'First-line indent, em', 'num', { min: 0, max: 4, step: 0.25 }],
      ['hyph', 'Hyphenate words', 'chk'],
      ['widows', 'Avoid single lines at page top or bottom', 'chk']
    ]
  ],
  [
    'Chapter openings',
    [
      ['opening', 'Style', 'sel', [['modern', 'Modern: large numeral, time and place'], ['classic', 'Classic: centered label, drop cap']]],
      ['sink', 'Drop from top of page, %', 'num', { min: 0, max: 60, step: 5 }],
      ['recto', 'Start chapters on a right-hand page', 'chk'],
      ['leadin', 'First line in small caps', 'chk'],
      ['chLabel', 'Chapter label (classic)', 'sel', [['words', 'Chapter One'], ['num', 'Chapter 1'], ['bare', 'One'], ['digit', '1'], ['none', 'No label']]],
      ['dropcap', 'First letter (classic)', 'sel', [['none', 'Normal'], ['2', 'Drop cap, 2 lines'], ['3', 'Drop cap, 3 lines'], ['4', 'Drop cap, 4 lines'], ['raised', 'Raised cap']]],
      ['orn', 'Scene break mark', 'sel', [['❦', '❦ floral heart'], ['* * *', '* * *'], ['⁂', '⁂ asterism'], ['◆', '◆ diamond'], ['', 'Blank line']]]
    ]
  ],
  [
    'Running heads and page numbers',
    [
      ['headVerso', 'Left page header', 'sel', HS],
      ['headRecto', 'Right page header', 'sel', HS],
      ['headStyle', 'Header style', 'sel', [['sc', 'Small caps'], ['it', 'Italic'], ['plain', 'Plain']]],
      ['folio', 'Page number', 'sel', [['bc', 'Bottom, centered'], ['bo', 'Bottom, outside corner'], ['to', 'Top, outside corner'], ['none', 'None']]],
      ['openerHead', 'Headers on chapter opening pages', 'chk'],
      ['openerFolio', 'Page numbers on chapter opening pages', 'chk']
    ]
  ]
]
const PROJECT_KEYS = new Set(['title', 'author', 'target'])

function buildForm(): void {
  $('#form').innerHTML = SPEC.map(
    ([sec, fs]) =>
      '<h3>' +
      sec +
      '</h3>' +
      fs
        .map(([k, l, t, o]) => {
          if (t === 'chk') return `<label class="f c" id="r-${k}"><input type="checkbox" id="s-${k}"><span>${l}</span></label>`
          if (t === 'sel')
            return `<label class="f" id="r-${k}"><span>${l}</span><select id="s-${k}">${(o as [string, string][]).map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('')}</select></label>`
          if (t === 'num') {
            const n = o as { min: number; max?: number; step: number }
            return `<label class="f" id="r-${k}"><span>${l}</span><input type="number" id="s-${k}" min="${n.min}" max="${n.max ?? ''}" step="${n.step}"></label>`
          }
          return `<label class="f" id="r-${k}"><span>${l}</span><input type="text" id="s-${k}"></label>`
        })
        .join('')
  ).join('')
}
function syncForm(): void {
  const src = { ...S(), title: P().title, author: P().author, target: P().target } as Record<string, unknown>
  for (const [, fs] of SPEC)
    for (const [k, , t] of fs) {
      const el = document.getElementById('s-' + k) as HTMLInputElement | null
      if (!el) continue
      if (t === 'chk') el.checked = !!src[k]
      else el.value = String(src[k] ?? '')
    }
  const classic = S().opening === 'classic'
  $('#r-chLabel').classList.toggle('dim', !classic)
  $('#r-dropcap').classList.toggle('dim', !classic)
}
buildForm()
$('#form').addEventListener('input', (e) => {
  if (!data) return
  const el = e.target as HTMLInputElement
  const k = el.id.slice(2)
  let v: string | number | boolean = el.type === 'checkbox' ? el.checked : el.type === 'number' ? parseFloat(el.value) : el.value
  if (el.type === 'number' && !isFinite(v as number)) return
  if (PROJECT_KEYS.has(k)) {
    ;(P() as unknown as Record<string, unknown>)[k] = v
  } else {
    const s = S() as unknown as Record<string, unknown>
    s[k] = v
    if (k === 'trim' && v !== 'custom') {
      const t = TRIMS.find((t) => t[0] === v)!
      S().w = t[2]
      S().h = t[3]
    }
    if (k === 'w' || k === 'h') {
      const t = TRIMS.find((t) => t[2] === S().w && t[3] === S().h)
      S().trim = t ? t[0] : 'custom'
    }
  }
  syncForm()
  applyVars()
  projectChanged()
  if (k === 'font' || k === 'size') loadFont(S().font, S().size).then(render)
  else schedule(80)
})

function applyVars(): void {
  const { style, classes } = bookVars(S())
  const r = document.documentElement
  for (const [k, v] of Object.entries(style)) r.style.setProperty(k, v)
  for (const [k, v] of Object.entries(classes)) r.classList.toggle(k, v)
}

/* ---------- editor ---------- */

const locked = (): boolean => !!(data && cur.scene && data.scenes[cur.scene]?.unreadable)

function mountEditor(): void {
  view = new EditorView($('#ed'), {
    state: EditorState.create({ schema }),
    editable: () => !locked(),
    attributes: { spellcheck: 'false', lang: 'en', 'aria-label': 'Scene text' },
    dispatchTransaction(tr) {
      if (!view) return
      // A scene whose file couldn't be read is shown locked: nothing may change it.
      if (tr.docChanged && locked()) return
      const next = view.state.apply(tr)
      view.updateState(next)
      if (!cur.scene || !data) return
      states.set(cur.scene, next)
      if (tr.docChanged) {
        const sc = data.scenes[cur.scene]
        sc.doc = next.doc.toJSON() as DocJSON
        sc.updated = new Date().toISOString()
        dirtyScenes.add(cur.scene)
        scheduleSave()
        schedule()
        proofer.schedule()
      }
      syncToolbar()
      followCaret()
      if (tr.docChanged || tr.selectionSet) typewriter()
      if (tr.docChanged) {
        wordsFoot()
        scheduleRail()
      }
      if (tr.selectionSet) activateFromCursor()
    }
  })
}

/* ---------- margin comments ---------- */

let activeComment = ''
const rail = $('#rail')
const sceneNow = () => (data && cur.scene ? data.scenes[cur.scene] : undefined)

/** First document position of each comment's anchor in the open scene. */
function anchors(): Map<string, number> {
  const out = new Map<string, number>()
  if (!view) return out
  view.state.doc.descendants((node, pos) => {
    for (const m of node.marks) if (m.type === schema.marks.comment && !out.has(m.attrs.id)) out.set(m.attrs.id, pos)
    return true
  })
  return out
}

function addComment(text = '', author: SceneComment['author'] = 'me', range?: { from: number; to: number }): SceneComment | undefined {
  const sc = sceneNow()
  if (!view || !sc) return
  if (sc.unreadable) return void toast('This scene’s file couldn’t be read, so it can’t be changed.')
  let { from, to } = range || view.state.selection
  if (from === to) {
    // No selection: comment on the word at the cursor, or the whole paragraph.
    const $p = view.state.doc.resolve(from)
    const text0 = $p.parent.textContent
    if (!text0.trim()) return void toast('Select some text to comment on.')
    const off = $p.parentOffset
    let a = off
    let b = off
    while (a > 0 && /\S/.test(text0[a - 1])) a--
    while (b < text0.length && /\S/.test(text0[b])) b++
    if (a === b) {
      a = 0
      b = text0.length
    }
    from = $p.start() + a
    to = $p.start() + b
  }
  const c: SceneComment = { id: newId(), text, author, created: new Date().toISOString() }
  sc.comments.push(c)
  view.dispatch(view.state.tr.addMark(from, to, schema.marks.comment.create({ id: c.id })))
  activeComment = c.id
  renderRail()
  if (author === 'me') (rail.querySelector(`[data-cid="${cssq(c.id)}"] textarea`) as HTMLTextAreaElement | null)?.focus()
  return c
}
function removeComment(id: string): void {
  const sc = sceneNow()
  if (!view || !sc) return
  sc.comments = sc.comments.filter((c) => c.id !== id)
  const tr = view.state.tr.removeMark(0, view.state.doc.content.size, schema.marks.comment.create({ id }))
  dirtyScenes.add(sc.id)
  view.dispatch(tr)
  scheduleSave()
  renderRail()
}

let railT = 0
const scheduleRail = (): void => {
  clearTimeout(railT)
  railT = window.setTimeout(renderRail, 120)
}
function renderRail(): void {
  const sc = sceneNow()
  rail.classList.toggle('has', !!sc?.comments.length)
  if (!sc || !view || !sc.comments.length) {
    rail.innerHTML = ''
    return
  }
  const at = anchors()
  const focused = (document.activeElement as HTMLElement | null)?.closest?.('.ccard')?.getAttribute('data-cid')
  const cards = sc.comments.map((c) => {
    const when = new Date(c.created).toLocaleDateString([], { month: 'short', day: 'numeric' })
    return `<div class="ccard${c.id === activeComment ? ' active' : ''}${c.author === 'claude' ? ' claude' : ''}${at.has(c.id) ? '' : ' orphan'}" data-cid="${esc(c.id)}"><div class="who"><span>${c.author === 'claude' ? 'Claude' : 'You'}${at.has(c.id) ? '' : ' · text deleted'}</span><span>${when}</span></div><textarea rows="1" aria-label="Comment">${esc(c.text)}</textarea><div class="acts"><button data-done="${esc(c.id)}" title="Resolve and remove this comment">Done</button></div></div>`
  })
  // Keep the card being typed in, so its cursor isn't lost.
  const shown = Array.from(rail.querySelectorAll<HTMLElement>('.ccard')).map((e) => e.dataset.cid).join()
  if (!(focused && shown === sc.comments.map((c) => c.id).join())) rail.innerHTML = cards.join('')
  for (const ta of Array.from(rail.querySelectorAll('textarea'))) {
    ta.style.height = 'auto'
    ta.style.height = ta.scrollHeight + 'px'
  }
  // Line each card up with its passage, pushing cards down so none overlap.
  const top0 = rail.getBoundingClientRect().top
  const placed = sc.comments
    .filter((c) => at.has(c.id))
    .map((c) => {
      let y = 0
      try {
        y = view!.coordsAtPos(at.get(c.id)!).top - top0
      } catch {
        /* not rendered */
      }
      return { c, y }
    })
    .sort((a, b) => a.y - b.y)
  let next = 0
  for (const p of placed) {
    const el = rail.querySelector<HTMLElement>(`[data-cid="${cssq(p.c.id)}"]`)
    if (!el) continue
    const y = Math.max(p.y - 8, next)
    el.style.top = y + 'px'
    next = y + el.offsetHeight + 8
  }
  const orphanTop = next
  let oy = orphanTop
  for (const el of Array.from(rail.querySelectorAll<HTMLElement>('.ccard.orphan'))) {
    el.style.position = 'absolute'
    el.style.top = oy + 'px'
    oy += el.offsetHeight + 8
  }
  rail.style.minHeight = oy + 'px'
}
rail.addEventListener('input', (ev) => {
  const ta = ev.target as HTMLTextAreaElement
  const id = (ta.closest('.ccard') as HTMLElement | null)?.dataset.cid
  const sc = sceneNow()
  const c = sc?.comments.find((x) => x.id === id)
  if (!c || !sc) return
  c.text = ta.value
  ta.style.height = 'auto'
  ta.style.height = ta.scrollHeight + 'px'
  dirtyScenes.add(sc.id)
  scheduleSave()
})
rail.addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement
  const done = t.closest('[data-done]') as HTMLElement | null
  if (done) return removeComment(done.dataset.done!)
  const card = t.closest('.ccard') as HTMLElement | null
  if (card) setActive(card.dataset.cid!)
})
function setActive(id: string): void {
  if (activeComment === id) return
  activeComment = id
  for (const el of Array.from(rail.querySelectorAll<HTMLElement>('.ccard'))) el.classList.toggle('active', el.dataset.cid === id)
}
function activateFromCursor(): void {
  if (!view) return
  const m = view.state.selection.$from.marks().find((x) => x.type === schema.marks.comment)
  if (m) setActive(m.attrs.id)
}
new ResizeObserver(() => scheduleRail()).observe($('.sheet'))
$('#icom').onclick = (): void => void addComment()

/* ---------- quiet writing ---------- */

// The bar and footer fade while you type and come back when the mouse moves.
$('#ed').addEventListener('keydown', (e) => {
  if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace')) document.body.classList.add('quiet')
})
let lastMouse = [0, 0]
document.addEventListener('mousemove', (e) => {
  if (Math.abs(e.clientX - lastMouse[0]) + Math.abs(e.clientY - lastMouse[1]) > 6) document.body.classList.remove('quiet')
  lastMouse = [e.clientX, e.clientY]
})
// With the sidebar unpinned, it slides in when the mouse reaches the left edge.
const binderEl = $('.binder')
$('#edge').addEventListener('mouseenter', () => {
  if (data && !P().view.binder) binderEl.classList.add('peek')
})
binderEl.addEventListener('mouseleave', () => binderEl.classList.remove('peek'))

function typewriter(): void {
  if (!view || !data || !P().view.typewriter) return
  const w = $('.writer')
  try {
    const c = view.coordsAtPos(view.state.selection.head)
    const r = w.getBoundingClientRect()
    w.scrollTop += c.top - (r.top + r.height * 0.45)
  } catch {
    /* position not rendered yet */
  }
}

function applyTheme(t: string | null): void {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t
  else delete document.documentElement.dataset.theme
}
function toggleTheme(): void {
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
  const next = dark ? 'light' : 'dark'
  localStorage.setItem('galley:theme', next)
  applyTheme(next)
}
applyTheme(localStorage.getItem('galley:theme'))
$('#btheme').onclick = toggleTheme

function wordsFoot(): void {
  if (!data) return
  const sw = sceneWords(data.scenes[cur.scene])
  const ch = chapterOf(cur.chapter)
  const cw = ch ? ch.scenes.reduce((a, s) => a + sceneWords(data!.scenes[s.id]), 0) : 0
  const total = bookWordCount(data)
  $('#wscene').textContent = `${sw.toLocaleString()} words in this scene · ${cw.toLocaleString()} in the chapter`
  const target = +P().target || 0
  $('#wbook').textContent = `${total.toLocaleString()} words in the book${target ? ` · ${Math.round((total / target) * 100)}% of goal` : ''}`
}

function openScene(sceneId: string, block?: number): void {
  if (!data || !view) return
  const ch = chapterOfScene(sceneId)
  if (!ch || !data.scenes[sceneId]) return
  if (cur.scene && view) states.set(cur.scene, view.state)
  cur = { chapter: ch.id, scene: sceneId }
  let st = states.get(sceneId)
  if (!st) {
    st = makeState(data.scenes[sceneId].doc, [gPlugin, pPlugin])
    states.set(sceneId, st)
  }
  view.updateState(st)
  if (glossaryKey.getState(view.state)?.matcher !== matcher) view.dispatch(view.state.tr.setMeta(glossaryKey, matcher))
  syncSceneHead()
  proofer.schedule(50)
  activeComment = ''
  renderRail()
  if (block !== undefined) focusBlock(view, block)
  syncToolbar()
  treeCur()
  followCaret(true)
}

function syncSceneHead(): void {
  const ch = chapterOf(cur.chapter)
  const sc = data!.scenes[cur.scene]
  if (!ch || !sc) return
  const ct = $<HTMLInputElement>('#ctitle')
  if (document.activeElement !== ct) ct.value = ch.title
  const cs = $<HTMLInputElement>('#cslug')
  if (document.activeElement !== cs) cs.value = ch.slug
  $<HTMLInputElement>('#cnum').checked = ch.kind === 'chapter'
  const si = ch.scenes.findIndex((s) => s.id === sc.id)
  $('#sname').textContent = `Scene ${si + 1} of ${ch.scenes.length}`
  let n = 0
  for (const c of P().binder) {
    if (c.kind === 'chapter') n++
    if (c.id === ch.id) break
  }
  $('#cno').textContent = ch.kind === 'chapter' ? String(n) : ''
  wordsFoot()
  const st = $<HTMLInputElement>('#stitle')
  if (document.activeElement !== st) st.value = sc.title
}
$('#ctitle').addEventListener('input', (e) => {
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  ch.title = (e.target as HTMLInputElement).value
  projectChanged()
  renderTree()
  schedule()
})
$('#cslug').addEventListener('input', (e) => {
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  ch.slug = (e.target as HTMLInputElement).value
  projectChanged()
  schedule()
})
$('#cnum').addEventListener('change', (e) => {
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  ch.kind = (e.target as HTMLInputElement).checked ? 'chapter' : 'unnumbered'
  projectChanged()
  renderTree()
  syncSceneHead()
  schedule(50)
})
$('#stitle').addEventListener('input', (e) => {
  const sc = data?.scenes[cur.scene]
  if (!sc) return
  sc.title = (e.target as HTMLInputElement).value
  dirtyScenes.add(sc.id)
  scheduleSave()
  renderTree()
})
for (const id of ['#ctitle', '#cslug', '#stitle']) {
  $(id).addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') {
      e.preventDefault()
      view?.focus()
    }
  })
}

/* ---------- toolbar ---------- */

const run = (cmd: (s: EditorState, d?: EditorView['dispatch']) => boolean): void => {
  if (!view) return
  cmd(view.state, view.dispatch)
  view.focus()
}
$('.tools').addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest('button')) e.preventDefault()
})
$('.tools').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null
  if (!b) return
  if (b.dataset.mark) run(toggle(b.dataset.mark as 'strong'))
  else if ('al' in b.dataset) run(setAlign(b.dataset.al as BlockAlign))
})
$<HTMLSelectElement>('#blk').addEventListener('change', (e) => run(setBlock((e.target as HTMLSelectElement).value as BlockKind)))
$('#ipb').onclick = (): void => run(insertPageBreak)
$('#bundo').onclick = (): void => run(undo)
$('#bredo').onclick = (): void => run(redo)
$('#isplit').onclick = (): void => splitScene()

function syncToolbar(): void {
  if (!view) return
  const st = view.state
  $<HTMLSelectElement>('#blk').value = blockKind(st)
  for (const b of $$('.tools [data-mark]')) b.classList.toggle('on', markActive(st, schema.marks[b.dataset.mark!]))
  const node = st.selection.$from.parent
  const al = (node.attrs && (node.attrs.align as string)) || ''
  for (const b of $$('.tools [data-al]')) b.classList.toggle('on', b.dataset.al === al)
  $<HTMLButtonElement>('#bundo').disabled = !undo(st)
  $<HTMLButtonElement>('#bredo').disabled = !redo(st)
}

/* ---------- binder ---------- */

const open: Record<string, boolean> = {}
function renderTree(): void {
  if (!data) return
  const total = bookWordCount(data)
  $('#gwords').textContent = total.toLocaleString()
  const target = +P().target || 0
  $('#gsub').textContent = target ? `words of ${target.toLocaleString()} goal · ${Math.round((total / target) * 100)}%` : 'words'
  $('#gbar').style.width = target ? Math.min(100, (total / target) * 100) + '%' : '0'
  let n = 0
  $('#tree').innerHTML = P()
    .binder.map((c) => {
      const words = c.scenes.reduce((a, s) => a + sceneWords(data!.scenes[s.id]), 0)
      const isOpen = open[c.id] !== false
      const num = c.kind === 'chapter' ? `${++n}. ` : ''
      const name = c.title.trim() || (c.kind === 'chapter' ? 'Untitled chapter' : 'Untitled section')
      return (
        `<li><div class="row ch" draggable="true" data-c="${esc(c.id)}" tabindex="0"><button class="tw" data-tw="${esc(c.id)}" aria-label="${isOpen ? 'Hide' : 'Show'} scenes">${isOpen ? '▾' : '▸'}</button><span class="nm">${esc(num + name)}</span><span class="wc">${words.toLocaleString()}</span><button class="del" data-del-c="${esc(c.id)}" title="Delete chapter" aria-label="Delete chapter">×</button></div>` +
        (isOpen
          ? c.scenes
              .map(
                (s, si) =>
                  `<div class="row scn" draggable="true" data-c="${esc(c.id)}" data-s="${esc(s.id)}" tabindex="0"><span class="nm">${esc(sceneLabel(data!.scenes[s.id], si))}</span><span class="wc">${sceneWords(data!.scenes[s.id]).toLocaleString()}</span><button class="del" data-del-s="${esc(s.id)}" title="Delete scene" aria-label="Delete scene">×</button></div>`
              )
              .join('')
          : '') +
        '</li>'
      )
    })
    .join('')
  treeCur()
}
function treeCur(): void {
  $$('#tree .row.cur').forEach((r) => r.classList.remove('cur'))
  const row = document.querySelector(`#tree .row.scn[data-s="${cssq(cur.scene)}"]`) || document.querySelector(`#tree .row.ch[data-c="${cssq(cur.chapter)}"]`)
  row?.classList.add('cur')
}
$('#tree').addEventListener('click', (e) => {
  const t = e.target as HTMLElement
  const tw = t.closest('[data-tw]') as HTMLElement | null
  if (tw) {
    open[tw.dataset.tw!] = open[tw.dataset.tw!] === false
    renderTree()
    return
  }
  const dc = t.closest('[data-del-c]') as HTMLElement | null
  if (dc) return void deleteChapter(dc.dataset.delC!)
  const ds = t.closest('[data-del-s]') as HTMLElement | null
  if (ds) return void deleteScene(ds.dataset.delS!)
  const r = t.closest('.row') as HTMLElement | null
  if (!r) return
  if (app.classList.contains('pages')) setMode('both')
  const sid = r.dataset.s || chapterOf(r.dataset.c!)?.scenes[0]?.id
  if (sid) openScene(sid, 0)
  if (!r.dataset.s) $<HTMLInputElement>('#ctitle').focus()
})
$('#tree').addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement
  if ((e as KeyboardEvent).key === 'Enter' && t.classList.contains('row')) t.click()
})

// Drag and drop. The binder is replaced wholesale, so one undo restores it.
let drag: { c: string; s: string | null } | null = null
const clearDrop = (): void => $$('#tree .row').forEach((r) => r.classList.remove('drop-before', 'drop-after', 'drop-into'))
function dropKind(r: HTMLElement, e: DragEvent): 'before' | 'after' | 'into' | null {
  if (!drag) return null
  const lower = e.clientY > r.getBoundingClientRect().top + r.offsetHeight / 2
  if (drag.s === null) return r.classList.contains('ch') ? (lower ? 'after' : 'before') : null
  if (r.classList.contains('ch')) return 'into'
  return lower ? 'after' : 'before'
}
$('#tree').addEventListener('dragstart', (e) => {
  const r = (e.target as HTMLElement).closest('.row') as HTMLElement | null
  if (!r) return
  drag = { c: r.dataset.c!, s: r.dataset.s || null }
  r.classList.add('dragging')
  e.dataTransfer!.effectAllowed = 'move'
  e.dataTransfer!.setData('text/plain', 'move')
})
$('#tree').addEventListener('dragend', () => {
  $$('#tree .row').forEach((r) => r.classList.remove('dragging'))
  clearDrop()
  drag = null
})
$('#tree').addEventListener('dragover', (e) => {
  const r = (e.target as HTMLElement).closest('.row') as HTMLElement | null
  if (!r || !drag) return
  const k = dropKind(r, e)
  clearDrop()
  if (!k) return
  e.preventDefault()
  r.classList.add('drop-' + k)
})
$('#tree').addEventListener('drop', (e) => {
  e.preventDefault()
  const r = (e.target as HTMLElement).closest('.row') as HTMLElement | null
  const d = drag
  clearDrop()
  drag = null
  if (!r || !d || !data) return
  const k = dropKind(r, e) || (d.s === null ? null : 'into')
  if (!k) return
  const before = JSON.stringify(P().binder)
  const B = P().binder
  if (d.s === null) {
    const from = B.findIndex((c) => c.id === d.c)
    const [moved] = B.splice(from, 1)
    let to = B.findIndex((c) => c.id === r.dataset.c)
    if (to < 0) to = B.length
    B.splice(k === 'after' ? to + 1 : to, 0, moved)
  } else {
    const src = chapterOf(d.c)!
    if (r.dataset.s === d.s) return
    const si = src.scenes.findIndex((s) => s.id === d.s)
    const [moved] = src.scenes.splice(si, 1)
    const dst = chapterOf(r.dataset.c!)!
    if (k === 'into') dst.scenes.push(moved)
    else {
      const ti = dst.scenes.findIndex((s) => s.id === r.dataset.s)
      dst.scenes.splice(k === 'after' ? ti + 1 : ti, 0, moved)
    }
    if (!src.scenes.length) src.scenes.push(addSceneFile())
  }
  if (JSON.stringify(B) === before) return
  afterBinderChange()
  toast('Moved.', () => {
    P().binder = JSON.parse(before)
    afterBinderChange()
  })
})

function addSceneFile(): { id: string } {
  const s = newScene()
  data!.scenes[s.id] = s
  dirtyScenes.add(s.id)
  return { id: s.id }
}
function afterBinderChange(): void {
  if (!chapterOfScene(cur.scene)) {
    const first = P().binder[0]?.scenes[0]
    if (first) openScene(first.id)
  } else cur.chapter = chapterOfScene(cur.scene)!.id
  syncSceneHead()
  projectChanged()
  renderTree()
  schedule(50)
}

function addChapter(): void {
  if (!data) return
  const idx = P().binder.findIndex((c) => c.id === cur.chapter)
  const ch = newChapter('New chapter', [])
  ch.scenes.push(addSceneFile())
  P().binder.splice(idx + 1, 0, ch)
  afterBinderChange()
  openScene(ch.scenes[0].id, 0)
  const t = $<HTMLInputElement>('#ctitle')
  t.focus()
  t.select()
}
function addScene(): void {
  if (!data) return
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  const idx = ch.scenes.findIndex((s) => s.id === cur.scene)
  const ref = addSceneFile()
  ch.scenes.splice(idx + 1, 0, ref)
  afterBinderChange()
  openScene(ref.id, 0)
}
/** Move everything from the cursor onward into a new scene right after this one. */
function splitScene(): void {
  if (!view || !data) return
  if (locked()) return void toast('This scene’s file couldn’t be read, so it can’t be changed.')
  let st = view.state
  const { $from } = st.selection
  if ($from.depth >= 1 && $from.parentOffset > 0 && $from.parentOffset < $from.parent.content.size) {
    view.dispatch(st.tr.split($from.pos))
    st = view.state
  }
  const $p = st.selection.$from
  const index = $p.depth >= 1 && $p.parentOffset === 0 ? $p.index(0) : $p.index(0) + 1
  let cut = 0
  for (let i = 0; i < index; i++) cut += st.doc.child(i).nodeSize
  if (cut >= st.doc.content.size) return toast('Put the cursor where the new scene should start.')
  const tail = st.doc.slice(cut, st.doc.content.size).content
  const json = schema.node('doc', null, tail.size ? tail : Fragment.from(schema.node('paragraph'))).toJSON() as DocJSON
  const tr = st.tr.replace(cut, st.doc.content.size, cut === 0 ? new Slice(Fragment.from(schema.node('paragraph')), 0, 0) : Slice.empty)
  view.dispatch(tr)
  const ch = chapterOf(cur.chapter)!
  const s = newScene('', json)
  data.scenes[s.id] = s
  dirtyScenes.add(s.id)
  ch.scenes.splice(ch.scenes.findIndex((x) => x.id === cur.scene) + 1, 0, { id: s.id })
  afterBinderChange()
  openScene(s.id, 0)
  toast('Started a new scene at the cursor.')
}
async function deleteScene(sid: string): Promise<void> {
  const ch = chapterOfScene(sid)
  if (!ch || !data) return
  const sc = data.scenes[sid]
  const words = sceneWords(sc)
  if (ch.scenes.length === 1) return deleteChapter(ch.id)
  const ok = await ask(`Delete the scene “${sceneLabel(sc, 0)}”${words ? ` (${words.toLocaleString()} words)` : ''}? Its file moves to the book’s trash folder.`, 'Delete')
  if (ok === null) return
  ch.scenes = ch.scenes.filter((s) => s.id !== sid)
  await api.trashScene(sid).catch(fail('Couldn’t move the scene to trash'))
  dirtyScenes.delete(sid)
  states.delete(sid)
  delete data.scenes[sid]
  afterBinderChange()
}
async function deleteChapter(cid: string): Promise<void> {
  const ch = chapterOf(cid)
  if (!ch || !data) return
  const words = ch.scenes.reduce((a, s) => a + sceneWords(data!.scenes[s.id]), 0)
  const ok = await ask(
    `Delete “${ch.title || 'this chapter'}” and its ${ch.scenes.length === 1 ? 'scene' : ch.scenes.length + ' scenes'}${words ? ` (${words.toLocaleString()} words)` : ''}? The scene files move to the book’s trash folder.`,
    'Delete'
  )
  if (ok === null) return
  P().binder = P().binder.filter((c) => c.id !== cid)
  for (const s of ch.scenes) {
    await api.trashScene(s.id).catch(fail('Couldn’t move a scene to trash'))
    dirtyScenes.delete(s.id)
    states.delete(s.id)
    delete data.scenes[s.id]
  }
  if (!P().binder.length) {
    const c = newChapter('Chapter title', [])
    c.scenes.push(addSceneFile())
    P().binder.push(c)
  }
  afterBinderChange()
}
$('#addch').onclick = addChapter
$('#addsc').onclick = addScene

/* ---------- glossary ---------- */

let curEntry = ''
const entriesIn = (list: string): GlossaryEntry[] =>
  Object.values(data!.entries)
    .filter((e) => e.list === list)
    .sort((a, b) => a.name.localeCompare(b.name))

function refreshMatcher(): void {
  matcher = makeMatcher(data ? Object.values(data.entries) : [])
  if (view && cur.scene) view.dispatch(view.state.tr.setMeta(glossaryKey, matcher))
  if (data) proofer.setWords(bookWords(data))
}
let matcherT = 0
const scheduleMatcher = (): void => {
  clearTimeout(matcherT)
  matcherT = window.setTimeout(refreshMatcher, 300)
}

function renderGlossary(): void {
  if (!data) return
  const q = $<HTMLInputElement>('#gsearch').value.trim().toLowerCase()
  const hit = (e: GlossaryEntry): boolean =>
    !q || [e.name, ...e.aliases, e.summary].some((x) => x.toLowerCase().includes(q))
  // Entries whose list was removed fall back to the first list.
  for (const e of Object.values(data.entries)) {
    if (!P().glossaries.some((g) => g.id === e.list) && P().glossaries[0]) {
      e.list = P().glossaries[0].id
      dirtyEntries.add(e.id)
    }
  }
  $('#gloss').innerHTML = P()
    .glossaries.map((g) => {
      const list = entriesIn(g.id)
      const shown = list.filter(hit)
      const isOpen = open['g' + g.id] !== false || !!q
      return (
        `<li><div class="row gl-list" data-g="${esc(g.id)}" tabindex="0"><button class="tw" data-gtw="${esc(g.id)}" aria-label="${isOpen ? 'Hide' : 'Show'} entries">${isOpen ? '▾' : '▸'}</button><span class="nm">${esc(g.name)}</span><span class="wc">${list.length}</span><button class="add" data-gadd="${esc(g.id)}" title="Add to ${esc(g.name)}" aria-label="Add to ${esc(g.name)}">+</button><button class="ren" data-gren="${esc(g.id)}" title="Rename list" aria-label="Rename list">✎</button><button class="del" data-gdel="${esc(g.id)}" title="Delete list" aria-label="Delete list">×</button></div>` +
        (isOpen
          ? shown
              .map(
                (e) =>
                  `<div class="row gl-entry${e.id === curEntry ? ' cur' : ''}" data-e="${esc(e.id)}" tabindex="0"><span class="nm">${esc(e.name || 'Unnamed')}</span><span class="sum">${esc(e.summary)}</span></div>`
              )
              .join('')
          : '') +
        '</li>'
      )
    })
    .join('')
}
$('#gsearch').addEventListener('input', renderGlossary)
$('#gloss').addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement
  const tw = t.closest('[data-gtw]') as HTMLElement | null
  if (tw) {
    const k = 'g' + tw.dataset.gtw
    open[k] = open[k] === false
    return renderGlossary()
  }
  const add = t.closest('[data-gadd]') as HTMLElement | null
  if (add) return void addEntry(add.dataset.gadd!, '')
  const ren = t.closest('[data-gren]') as HTMLElement | null
  if (ren) return void renameList(ren.dataset.gren!)
  const del = t.closest('[data-gdel]') as HTMLElement | null
  if (del) return void deleteList(del.dataset.gdel!)
  const row = t.closest('[data-e]') as HTMLElement | null
  if (row) openEntry(row.dataset.e!)
})
$('#gloss').addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement
  if ((e as KeyboardEvent).key === 'Enter' && t.classList.contains('row')) t.click()
})

/* ---------- reference panel ---------- */

// The Reference panel lists every glossary entry and case, shows one entry to
// read or edit, and can be pinned so it stays open beside the text.
let refTab = 'all' // 'all' | 'scene' | 'cases' | a glossary list id
const refp = $('#refp')
const refOpen = (): boolean => refp.classList.contains('open')
const refPinned = (): boolean => document.body.classList.contains('refpin')
function setRefPin(on: boolean): void {
  document.body.classList.toggle('refpin', on)
  $('#rpin').setAttribute('aria-pressed', String(on))
  $('#rpin').textContent = on ? 'Unpin' : 'Pin'
  localStorage.setItem('galley:refpin', on ? '1' : '')
  if (on) panel('refp', true)
  schedule(50)
}
function showRef(): void {
  if (!refOpen()) {
    closePanels()
    panel('refp', true)
  }
}
function closeRef(): void {
  panel('refp', false)
  if (refPinned()) setRefPin(false)
}
function toggleRef(): void {
  if (!data) return
  if (refOpen()) return closeRef()
  showRef()
  refHome()
}
/** Back to the list of entries. */
function refHome(): void {
  curEntry = ''
  $('#rhome').hidden = false
  $('#rentry').hidden = true
  renderRef()
  renderGlossary()
}

/** Entries named in the scene being edited, most-mentioned first. */
function entriesInScene(): GlossaryEntry[] {
  if (!view || !matcher.re) return []
  const text = view.state.doc.textBetween(0, view.state.doc.content.size, '\n', ' ')
  const counts = new Map<string, number>()
  for (const m of text.matchAll(matcher.re)) {
    const e = matcher.byName.get(m[0])
    if (e) counts.set(e.id, (counts.get(e.id) || 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => data!.entries[id]).filter(Boolean)
}

function renderRef(): void {
  if (!data || !refOpen() || $('#rhome').hidden) return
  const lists = P().glossaries
  if (refTab !== 'all' && refTab !== 'scene' && refTab !== 'cases' && !lists.some((g) => g.id === refTab)) refTab = 'all'
  const tab = (id: string, label: string): string =>
    `<button data-rtab="${esc(id)}" aria-pressed="${refTab === id}"${refTab === id ? ' class="on"' : ''}>${esc(label)}</button>`
  $('#rtabs').innerHTML = [tab('all', 'All'), tab('scene', 'In this scene'), ...lists.map((g) => tab(g.id, g.name)), tab('cases', 'Cases')].join('')
  $('#rnew').textContent = refTab === 'cases' ? '+ New case' : '+ New entry'

  const q = $<HTMLInputElement>('#rsearch').value.trim().toLowerCase()
  const has = (...xs: string[]): boolean => !q || xs.some((x) => x.toLowerCase().includes(q))
  const listName = new Map(lists.map((g) => [g.id, g.name]))
  let html = ''
  if (refTab === 'cases') {
    const cs = Object.values(data.cases)
      .filter((c) => has(c.title, c.summary, c.victim, c.where))
      .sort((a, b) => a.title.localeCompare(b.title))
    html = cs
      .map(
        (c) =>
          `<li><button class="ritem" data-rcase="${esc(c.id)}"><b>${esc(c.title || 'Untitled case')}</b><small>${esc(c.status)}</small><span>${esc(c.summary)}</span></button></li>`
      )
      .join('')
    if (!html) html = `<li class="note">${q ? 'No case matches.' : 'No cases yet.'}</li>`
  } else {
    const pool =
      refTab === 'scene'
        ? entriesInScene()
        : Object.values(data.entries)
            .filter((e) => refTab === 'all' || e.list === refTab)
            .sort((a, b) => (a.name || '￿').localeCompare(b.name || '￿'))
    const shown = pool.filter((e) => has(e.name, e.summary, e.notes, ...e.aliases))
    html = shown
      .map(
        (e) =>
          `<li><button class="ritem" data-rent="${esc(e.id)}"><b>${esc(e.name || 'Unnamed')}</b><small>${esc(listName.get(e.list) || '')}</small>${
            e.aliases.length ? `<i>${esc(e.aliases.join(', '))}</i>` : ''
          }<span>${esc(e.summary)}</span></button></li>`
      )
      .join('')
    if (!html)
      html = `<li class="note">${
        q ? 'Nothing matches.' : refTab === 'scene' ? 'No glossary names in this scene yet.' : 'No entries yet. Press + New entry to add one.'
      }</li>`
  }
  $('#ritems').innerHTML = html
}
$('#rtabs').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest('[data-rtab]') as HTMLElement | null
  if (!b) return
  refTab = b.dataset.rtab!
  renderRef()
})
$('#rsearch').addEventListener('input', renderRef)
$('#ritems').addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement
  const e = t.closest('[data-rent]') as HTMLElement | null
  if (e) return openEntry(e.dataset.rent!)
  const c = t.closest('[data-rcase]') as HTMLElement | null
  if (c) openCase(c.dataset.rcase!)
})
$('#rnew').onclick = (): void => {
  if (refTab === 'cases') return void addCase()
  addEntry(refTab === 'all' || refTab === 'scene' ? '' : refTab, '')
}
$('#rback').onclick = refHome
$('#eanother').onclick = (): void => void addEntry(data?.entries[curEntry]?.list || '', '')
$('#rpin').onclick = (): void => setRefPin(!refPinned())
$('#xref').onclick = closeRef
$('#bref').onclick = toggleRef
// Enter in the name field moves on to the summary, so a list can be typed in quickly.
$('#ename').addEventListener('keydown', (ev) => {
  if ((ev as KeyboardEvent).key === 'Enter') $<HTMLInputElement>('#esum').focus()
})
$('#esum').addEventListener('keydown', (ev) => {
  if ((ev as KeyboardEvent).key === 'Enter' && (ev as KeyboardEvent).ctrlKey) $<HTMLButtonElement>('#eanother').click()
})
// A pinned panel starts below the toolbar, so the toolbar keeps its full width.
new ResizeObserver(() => document.body.style.setProperty('--barh', $('#bar').offsetHeight + 'px')).observe($('#bar'))
if (localStorage.getItem('galley:refpin')) {
  document.body.classList.add('refpin')
  $('#rpin').setAttribute('aria-pressed', 'true')
  $('#rpin').textContent = 'Unpin'
}

function addEntry(list: string, name: string): GlossaryEntry | undefined {
  if (!data) return
  if (!P().glossaries.length) P().glossaries.push({ id: newId(), name: 'Characters' })
  const e = newEntry(list || P().glossaries[0].id, name)
  data.entries[e.id] = e
  dirtyEntries.add(e.id)
  scheduleSave()
  open['g' + e.list] = true
  refreshMatcher()
  openEntry(e.id)
  $<HTMLInputElement>(name ? '#esum' : '#ename').focus()
  return e
}
async function addFromSelection(): Promise<void> {
  if (!data) return
  // Use the selected text only while the editor has focus. Otherwise an old
  // selection left in the editor would reopen the same entry every time.
  const sel = view && view.hasFocus() ? view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, ' ').trim() : ''
  const name = sel.length <= 80 ? sel : ''
  const existing = name && matcher.byName.get(name)
  if (existing) return openEntry(existing.id)
  addEntry('', name)
}
// Keep the editor's focus (and its selection) when the toolbar button is pressed.
$('#iglo').addEventListener('mousedown', (e) => e.preventDefault())
$('#iglo').onclick = (): void => void addFromSelection()

async function renameList(id: string): Promise<void> {
  const g = P().glossaries.find((x) => x.id === id)
  if (!g) return
  const name = await ask('Rename this list', 'Rename', { input: g.name, label: 'Name' })
  if (!name?.trim()) return
  g.name = name.trim()
  projectChanged()
  renderGlossary()
  syncEntryLists()
  renderRef()
}
$('#addlist').onclick = async (): Promise<void> => {
  if (!data) return
  const name = await ask('Add a list for anything you want to keep track of, such as factions, spells, cases or street names.', 'Add list', {
    input: '',
    label: 'Name'
  })
  if (!name?.trim()) return
  P().glossaries.push({ id: newId(), name: name.trim() })
  projectChanged()
  renderGlossary()
  syncEntryLists()
  renderRef()
}
async function deleteList(id: string): Promise<void> {
  const g = P().glossaries.find((x) => x.id === id)
  if (!g) return
  const list = entriesIn(id)
  if (P().glossaries.length === 1 && list.length) return void toast('Add another list first: entries need a list to belong to.')
  const ok = await ask(
    list.length
      ? `Delete the list “${g.name}” and its ${list.length} ${list.length === 1 ? 'entry' : 'entries'}? Their files move to the book’s trash folder.`
      : `Delete the empty list “${g.name}”?`,
    'Delete'
  )
  if (ok === null) return
  P().glossaries = P().glossaries.filter((x) => x.id !== id)
  for (const e of list) await removeEntry(e.id)
  projectChanged()
  refreshMatcher()
  renderGlossary()
  syncEntryLists()
  renderRef()
}
async function removeEntry(id: string): Promise<void> {
  await api.trashEntry(id).catch(fail('Couldn’t move the entry to trash'))
  dirtyEntries.delete(id)
  delete data!.entries[id]
  if (curEntry === id) refHome()
}

function syncEntryLists(): void {
  if (!data) return
  const sel = $<HTMLSelectElement>('#elist')
  sel.innerHTML = P()
    .glossaries.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`)
    .join('')
  const e = data.entries[curEntry]
  if (e) sel.value = e.list
}
/** Shows an entry in the Reference panel. It doesn't move the keyboard focus, so
 *  Ctrl+clicking a name in the text leaves you writing where you were. */
function openEntry(id: string): void {
  const e = data?.entries[id]
  if (!e) return
  curEntry = id
  showRef()
  $('#rhome').hidden = true
  $('#rentry').hidden = false
  refp.scrollTop = 0
  syncEntryLists()
  $('#ehead').textContent = e.name || 'New entry'
  $('#eanother').textContent = `+ Add another to ${P().glossaries.find((g) => g.id === e.list)?.name || 'this list'}`
  $<HTMLInputElement>('#ename').value = e.name
  $<HTMLInputElement>('#ealias').value = e.aliases.join(', ')
  $<HTMLInputElement>('#esum').value = e.summary
  $<HTMLTextAreaElement>('#enotes').value = e.notes
  renderMentions()
  renderGlossary()
}
function renderMentions(): void {
  const e = data?.entries[curEntry]
  const box = $('#ementions')
  if (!e) return
  const found = mentions(e, data!)
  if (!found.length) {
    box.innerHTML = `<p class="note">${e.name.trim() ? 'Not mentioned in the manuscript yet.' : 'Give the entry a name to find it in the text.'}</p>`
    return
  }
  let n = 0
  const numOf = new Map(P().binder.map((c) => [c.id, c.kind === 'chapter' ? ++n : 0]))
  box.innerHTML = found
    .map((f) => {
      const si = f.chapter.scenes.findIndex((s) => s.id === f.scene)
      const num = numOf.get(f.chapter.id)
      const where = `${num ? num + '. ' : ''}${f.chapter.title || 'Untitled'} · scene ${si + 1}`
      return `<button data-goto="${esc(f.scene)}">${esc(where)}<span>${f.count}×</span></button>`
    })
    .join('')
}
$('#ementions').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest('[data-goto]') as HTMLElement | null
  if (!b) return
  if (app.classList.contains('pages')) setMode('both')
  openScene(b.dataset.goto!, 0)
})
function entryEdited(fn: (e: GlossaryEntry) => void, rematch = false): void {
  const e = data?.entries[curEntry]
  if (!e) return
  fn(e)
  e.updated = new Date().toISOString()
  dirtyEntries.add(e.id)
  scheduleSave()
  renderGlossary()
  if (rematch) {
    scheduleMatcher()
    renderMentions()
  }
}
$('#ename').addEventListener('input', (ev) => {
  const v = (ev.target as HTMLInputElement).value
  $('#ehead').textContent = v || 'New entry'
  entryEdited((e) => (e.name = v), true)
})
$('#ealias').addEventListener('input', (ev) =>
  entryEdited(
    (e) =>
      (e.aliases = (ev.target as HTMLInputElement).value
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean)),
    true
  )
)
$('#esum').addEventListener('input', (ev) => entryEdited((e) => (e.summary = (ev.target as HTMLInputElement).value), true))
$('#enotes').addEventListener('input', (ev) => entryEdited((e) => (e.notes = (ev.target as HTMLTextAreaElement).value)))
$('#elist').addEventListener('change', (ev) => {
  entryEdited((e) => (e.list = (ev.target as HTMLSelectElement).value))
  openEntry(curEntry)
})
$('#edel').onclick = async (): Promise<void> => {
  const e = data?.entries[curEntry]
  if (!e) return
  const ok = await ask(`Delete “${e.name || 'this entry'}” from the glossary? Its file moves to the book’s trash folder.`, 'Delete')
  if (ok === null) return
  await removeEntry(e.id)
  refreshMatcher()
  renderGlossary()
  renderRef()
}

/* ---------- case files ---------- */

let curCase = ''
function sceneOptions(sel: string): string {
  let n = 0
  const opts = ['<option value="">—</option>']
  for (const c of P().binder) {
    const num = c.kind === 'chapter' ? ++n : 0
    c.scenes.forEach((s, si) => {
      const label = `${num ? num + '.' + (si + 1) : '·' + (si + 1)} ${c.title || 'Untitled'} – ${sceneLabel(data!.scenes[s.id], si)}`
      opts.push(`<option value="${esc(s.id)}"${s.id === sel ? ' selected' : ''}>${esc(label.slice(0, 70))}</option>`)
    })
  }
  return opts.join('')
}
/** Position of a scene in reading order, or -1. */
function sceneOrder(id: string): number {
  let i = 0
  for (const c of P().binder) for (const s of c.scenes) {
    if (s.id === id) return i
    i++
  }
  return -1
}
const opt = (v: string, cur: string, label = v): string => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`

function renderCases(): void {
  if (!data) return
  const list = Object.values(data.cases).sort((a, b) => a.title.localeCompare(b.title))
  $('#cases').innerHTML = list.length
    ? list
        .map(
          (c) =>
            `<li><div class="row case${c.id === curCase ? ' cur' : ''}" data-case="${esc(c.id)}" tabindex="0"><span class="nm">${esc(c.title)}</span><span class="st">${c.status}</span><button class="del" data-cdel="${esc(c.id)}" title="Delete case" aria-label="Delete case">×</button></div></li>`
        )
        .join('')
    : '<li class="note">No cases yet.</li>'
}
$('#cases').addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement
  const del = t.closest('[data-cdel]') as HTMLElement | null
  if (del) return void deleteCase(del.dataset.cdel!)
  const r = t.closest('[data-case]') as HTMLElement | null
  if (r) openCase(r.dataset.case!)
})
$('#addcase').onclick = (): void => void addCase()
function addCase(): CaseFile | undefined {
  if (!data) return
  const c = newCase()
  data.cases[c.id] = c
  dirtyCases.add(c.id)
  scheduleSave()
  openCase(c.id)
  $<HTMLInputElement>('#ctitle2').select()
  return c
}
async function deleteCase(id: string): Promise<void> {
  const c = data?.cases[id]
  if (!c) return
  if ((await ask(`Delete the case “${c.title}”? Its file moves to the book’s trash folder.`, 'Delete')) === null) return
  await api.trashCase(id).catch(fail('Couldn’t move the case to trash'))
  dirtyCases.delete(id)
  delete data!.cases[id]
  if (curCase === id) {
    curCase = ''
    panel('casep', false)
  }
  renderCases()
}
function openCase(id: string): void {
  if (!data?.cases[id]) return
  curCase = id
  closePanels()
  panel('casep', true)
  renderCaseForm()
  renderCases()
}
function renderCaseForm(): void {
  const c = data?.cases[curCase]
  if (!c) return
  $<HTMLInputElement>('#ctitle2').value = c.title
  const people = Object.values(data!.entries).sort((a, b) => a.name.localeCompare(b.name))
  const ta = (f: string, v: string, rows = 3): string => `<textarea data-f="${f}" rows="${rows}">${esc(v)}</textarea>`
  const inp = (f: string, v: string, ph = ''): string => `<input type="text" data-f="${f}" value="${esc(v)}" placeholder="${esc(ph)}">`
  const x = (sec: string, i: number): string => `<button class="x" data-rm="${sec}" data-i="${i}" title="Remove" aria-label="Remove">×</button>`
  const sec = (key: string, title: string, add: string, head: string, rows: string): string =>
    `<div class="csec"><div class="sh"><h3>${title}</h3><button data-add="${key}">+ ${add}</button></div>${head}${rows}</div>`
  const sus = c.suspects
    .map(
      (r, i) =>
        `<div class="crow2 r-sus" data-sec="suspects" data-i="${i}"><select data-f="entry" aria-label="Character from the glossary">${opt('', r.entry, 'Not in glossary')}${people.map((p) => opt(p.id, r.entry, p.name)).join('')}</select>${inp('name', r.name, 'Name')}${inp('motive', r.motive, 'Motive')}<select data-f="status">${['suspect', 'cleared', 'culprit'].map((v) => opt(v, r.status)).join('')}</select>${x('suspects', i)}<div class="sub">${inp('alibi', r.alibi, 'Alibi')}</div></div>`
    )
    .join('')
  const ev = c.evidence
    .map(
      (r, i) =>
        `<div class="crow2 r-ev" data-sec="evidence" data-i="${i}">${inp('item', r.item, 'Item')}${inp('found', r.found, 'Where it was found')}<select data-f="scene" aria-label="Scene where it is found">${sceneOptions(r.scene)}</select>${x('evidence', i)}<div class="notes">${inp('notes', r.notes, 'Notes, lab results, chain of custody…')}</div></div>`
    )
    .join('')
  const clues = c.clues
    .map((r, i) => {
      const p = sceneOrder(r.planted)
      const v = sceneOrder(r.revealed)
      const warn = r.planted && r.revealed && v < p ? '<div class="warn">Revealed before it is planted.</div>' : r.revealed && !r.planted ? '<div class="warn">Revealed but never planted: readers can’t play fair.</div>' : ''
      return `<div class="crow2 r-clue" data-sec="clues" data-i="${i}">${inp('text', r.text, 'The clue')}<select data-f="kind">${opt('clue', r.kind, 'Clue')}${opt('red herring', r.kind, 'Red herring')}</select><select data-f="planted" aria-label="Scene where it is planted">${sceneOptions(r.planted)}</select><select data-f="revealed" aria-label="Scene where it pays off">${sceneOptions(r.revealed)}</select>${x('clues', i)}${warn}</div>`
    })
    .join('')
  const qs = c.questions
    .map(
      (r, i) =>
        `<div class="crow2 r-q" data-sec="questions" data-i="${i}"><input type="checkbox" data-f="answered"${r.answered ? ' checked' : ''} aria-label="Answered">${inp('text', r.text, 'What don’t we know yet?')}${x('questions', i)}</div>`
    )
    .join('')
  const tl = c.timeline
    .map(
      (r, i) =>
        `<div class="crow2 r-tl" data-sec="timeline" data-i="${i}">${inp('when', r.when, 'When')}${inp('what', r.what, 'What happened')}<select data-f="scene" aria-label="Scene">${sceneOptions(r.scene)}</select>${x('timeline', i)}</div>`
    )
    .join('')
  $('#caseform').innerHTML =
    `<div class="cgrid" data-sec=""><label>Status<select data-f="status">${['open', 'solved', 'cold'].map((v) => opt(v, c.status)).join('')}</select></label><label>Victim${inp('victim', c.victim)}</label><label>When${inp('when', c.when, 'e.g. Tuesday, 11:42 p.m.')}</label><label>Where${inp('where', c.where, 'e.g. Foggy Bottom station')}</label><label class="full">Summary${ta('summary', c.summary)}</label></div>` +
    sec('suspects', 'Suspects', 'Suspect', '<div class="colh r-sus"><span>Character</span><span>Name</span><span>Motive</span><span>Status</span></div>', sus) +
    sec('evidence', 'Evidence', 'Evidence', '<div class="colh r-ev"><span>Item</span><span>Found</span><span>Scene</span></div>', ev) +
    sec('clues', 'Clues and red herrings', 'Clue', '<div class="colh r-clue"><span>Clue</span><span>Kind</span><span>Planted in</span><span>Pays off in</span></div>', clues) +
    sec('questions', 'Open questions', 'Question', '', qs) +
    sec('timeline', 'Timeline', 'Event', '<div class="colh r-tl"><span>When</span><span>What</span><span>Scene</span></div>', tl) +
    `<div class="csec"><h3>Notes</h3><div class="cgrid" data-sec=""><label class="full">${ta('notes', c.notes, 8)}</label></div></div>`
}
function caseChanged(): void {
  const c = data?.cases[curCase]
  if (!c) return
  c.updated = new Date().toISOString()
  dirtyCases.add(c.id)
  scheduleSave()
}
$('#ctitle2').addEventListener('input', (ev) => {
  const c = data?.cases[curCase]
  if (!c) return
  c.title = (ev.target as HTMLInputElement).value
  caseChanged()
  renderCases()
})
function onCaseField(ev: Event): void {
  const el = ev.target as HTMLInputElement
  const f = el.dataset.f
  const c = data?.cases[curCase]
  if (!f || !c) return
  const holder = el.closest('[data-sec]') as HTMLElement | null
  const secName = holder?.dataset.sec || ''
  const v: string | boolean = el.type === 'checkbox' ? el.checked : el.value
  if (!secName) (c as unknown as Record<string, unknown>)[f] = v
  else {
    const rows = (c as unknown as Record<string, Record<string, unknown>[]>)[secName]
    const row = rows?.[+holder!.dataset.i!]
    if (!row) return
    row[f] = v
    // Picking a glossary character fills in the name.
    if (secName === 'suspects' && f === 'entry' && v) {
      row.name = data!.entries[v as string]?.name || row.name
      ;(holder!.querySelector('[data-f="name"]') as HTMLInputElement).value = row.name as string
    }
  }
  caseChanged()
  if (f === 'status' && !secName) renderCases()
  if (ev.type === 'change' && (f === 'planted' || f === 'revealed')) renderCaseForm()
}
$('#caseform').addEventListener('input', onCaseField)
$('#caseform').addEventListener('change', (ev) => {
  const el = ev.target as HTMLElement
  if (el.tagName === 'SELECT' || (el as HTMLInputElement).type === 'checkbox') onCaseField(ev)
})
$('#caseform').addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement
  const c = data?.cases[curCase]
  if (!c) return
  const add = t.closest('[data-add]') as HTMLElement | null
  const id = newId()
  if (add) {
    const k = add.dataset.add!
    if (k === 'suspects') c.suspects.push({ id, entry: '', name: '', motive: '', alibi: '', status: 'suspect' })
    if (k === 'evidence') c.evidence.push({ id, item: '', found: '', scene: '', notes: '' })
    if (k === 'clues') c.clues.push({ id, text: '', kind: 'clue', planted: '', revealed: '' })
    if (k === 'questions') c.questions.push({ id, text: '', answered: false })
    if (k === 'timeline') c.timeline.push({ id, when: '', what: '', scene: cur.scene })
    caseChanged()
    renderCaseForm()
    const rows = $('#caseform').querySelectorAll(`[data-sec="${k}"]`)
    ;(rows[rows.length - 1]?.querySelector('input[type=text], select') as HTMLElement | null)?.focus()
    return
  }
  const rm = t.closest('[data-rm]') as HTMLElement | null
  if (rm) {
    const rows = (c as unknown as Record<string, unknown[]>)[rm.dataset.rm!]
    rows.splice(+rm.dataset.i!, 1)
    caseChanged()
    renderCaseForm()
  }
})
$('#xcase').onclick = (): void => {
  panel('casep', false)
  curCase = ''
  renderCases()
}

/* ---------- pages ---------- */

let timer = 0
function schedule(ms = 350): void {
  clearTimeout(timer)
  timer = window.setTimeout(render, ms)
}
function render(): void {
  clearTimeout(timer)
  if (!data) return
  const { blocks, refs } = bookBlocks(data)
  REFS = refs
  PAGES = paginate({ blocks, settings: S(), title: P().title, author: P().author, stage })
  layout()
  renderTree()
  if (curEntry) renderMentions()
  renderRef()
  lastCur = null
  followCaret()
}
function layout(): void {
  const spread = P().view.layout === 'spread'
  pagesEl.innerHTML = ''
  const els = PAGES.map((p) => p.el)
  const rows: HTMLElement[][] = []
  if (spread) {
    const g = document.createElement('div')
    g.className = 'page ghost verso'
    rows.push([g, els[0]])
    for (let i = 1; i < els.length; i += 2) rows.push(els.slice(i, i + 2))
  } else els.forEach((e) => rows.push([e]))
  for (const r of rows) {
    const d = document.createElement('div')
    d.className = 'spread'
    d.append(...r.filter(Boolean))
    pagesEl.append(d)
  }
  $('.desk').classList.toggle('single', !spread)
  scale()
  $('#lsingle').classList.toggle('on', !spread)
  $('#lspread').classList.toggle('on', spread)
  const n = PAGES.length
  $('#pcount').textContent = n + (n === 1 ? ' page' : ' pages')
}
let curZ = 1
function scale(): void {
  if (!data) return
  const desk = $('.desk')
  const w = pagesEl.offsetWidth
  const h = pagesEl.offsetHeight
  let z = P().view.zoom
  if (!z) z = Math.max(0.2, Math.min(1.5, (desk.clientWidth - 40) / (w || 1)))
  pagesEl.style.transform = `scale(${z})`
  sizer.style.width = w * z + 'px'
  sizer.style.height = h * z + 'px'
  $('#zl').textContent = Math.round(z * 100) + '%'
  $('#zf').classList.toggle('on', !P().view.zoom)
  curZ = z
}
new ResizeObserver(() => {
  if (data && !P().view.zoom) scale()
}).observe($('.desk'))
$('#lsingle').onclick = (): void => {
  P().view.layout = 'single'
  layout()
  projectChanged()
}
$('#lspread').onclick = (): void => {
  P().view.layout = 'spread'
  layout()
  projectChanged()
}
$('#zi').onclick = (): void => {
  P().view.zoom = Math.min(3, +(curZ * 1.15).toFixed(2))
  scale()
  projectChanged()
}
$('#zo').onclick = (): void => {
  P().view.zoom = Math.max(0.2, +(curZ / 1.15).toFixed(2))
  scale()
  projectChanged()
}
$('#zf').onclick = (): void => {
  P().view.zoom = 0
  scale()
  projectChanged()
}
pagesEl.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null
  const pg = (e.target as HTMLElement).closest('.page')
  let i = t ? +t.dataset.i! : null
  if (i == null && pg) {
    const f = pg.querySelector('[data-i]') as HTMLElement | null
    if (f) i = +f.dataset.i!
  }
  if (i == null) return
  const ref = REFS[i]
  if (!ref?.scene) return
  if (app.classList.contains('pages')) setMode('both')
  openScene(ref.scene, Math.max(0, ref.index))
})
let lastCur: Element | null = null
function followCaret(force = false): void {
  if (!view || !data || !PAGES.length) return
  const bi = cursorBlock(view.state)
  let gi = REFS.findIndex((r) => r.scene === cur.scene && r.index === bi)
  if (gi < 0) gi = REFS.findIndex((r) => r.scene === cur.scene)
  if (gi < 0) return
  const hit = Array.from(pagesEl.querySelectorAll<HTMLElement>('[data-i]'))
    .filter((x) => +x.dataset.i! <= gi)
    .pop()
  const pg = hit?.closest('.page') || null
  if (pg === lastCur && !force) return
  lastCur?.classList.remove('cur')
  lastCur = pg
  pg?.classList.add('cur')
  if (pg) {
    const d = $('.desk')
    const r = pg.getBoundingClientRect()
    const dr = d.getBoundingClientRect()
    if (r.bottom < dr.top + 40 || r.top > dr.bottom - 20) d.scrollTop += r.top - dr.top - 60
  }
}

/* ---------- spelling and grammar ---------- */

const pmenu = $('#proofmenu')
let pIssue: Issue | null = null
function closeProofMenu(): void {
  pmenu.hidden = true
  pIssue = null
}
function openProofMenu(issue: Issue, at: DOMRect): void {
  pIssue = issue
  const sugg = issue.suggestions.map((s, i) => {
    const label = s.kind === 'remove' ? `Remove “${issue.problem}”` : s.kind === 'insert' ? `Add “${s.text}”` : s.text
    return `<button data-sg="${i}" class="pri">${esc(label)}</button>`
  })
  pmenu.innerHTML =
    `<p class="pmsg"><b>${esc(issue.kind === 'Spelling' ? 'Spelling' : issue.kind.replace(/([a-z])([A-Z])/g, '$1 $2'))}</b> ${esc(issue.message.replace(/`/g, '“').replace(/“([^“]*)“/g, '“$1”'))}</p>` +
    `<div class="psug">${sugg.join('')}</div>` +
    `<div class="pact">${issue.kind === 'Spelling' ? '<button data-pa="add">Add to dictionary</button>' : ''}<button data-pa="ignore">Ignore</button></div>`
  pmenu.hidden = false
  const w = pmenu.offsetWidth
  pmenu.style.left = Math.max(8, Math.min(at.left, window.innerWidth - w - 8)) + 'px'
  const below = at.bottom + 6
  pmenu.style.top = (below + pmenu.offsetHeight > window.innerHeight - 8 ? at.top - pmenu.offsetHeight - 6 : below) + 'px'
}
pmenu.addEventListener('mousedown', (e) => e.preventDefault())
pmenu.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button')
  if (!b || !pIssue || !view) return
  const is = pIssue
  closeProofMenu()
  // Act only if the flagged words are still there.
  if (view.state.doc.textBetween(is.from, is.to, ' ', ' ') !== is.problem) return toast('That text has changed.')
  if (b.dataset.sg !== undefined) {
    const s = is.suggestions[+b.dataset.sg]
    const tr = s.kind === 'remove' ? view.state.tr.delete(is.from, is.to) : s.kind === 'insert' ? view.state.tr.insertText(s.text, is.to) : view.state.tr.insertText(s.text, is.from, is.to)
    view.dispatch(tr)
  } else if (b.dataset.pa === 'ignore') proofer.ignore(is)
  else if (b.dataset.pa === 'add' && data) {
    const w = is.problem.trim()
    if (w && !P().dictionary.includes(w)) P().dictionary.push(w)
    projectChanged()
    proofer.setWords(bookWords(data))
    toast(`“${w}” added to this book’s dictionary.`)
  }
  view.focus()
})
$('#ed').addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest('.pf')
  if (!el || !view || e.ctrlKey || e.metaKey || !view.state.selection.empty) return closeProofMenu()
  const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })
  const issue = pos ? issueAt(view.state, pos.pos) : null
  if (issue) openProofMenu(issue, el.getBoundingClientRect())
})
document.addEventListener('mousedown', (e) => {
  if (!pmenu.hidden && !pmenu.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.pf')) closeProofMenu()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !pmenu.hidden) closeProofMenu()
})
function toggleProof(): void {
  proofer.setEnabled(!proofer.enabled)
  localStorage.setItem('galley:proof', proofer.enabled ? 'on' : 'off')
  toast(proofer.enabled ? 'Spelling and grammar check on.' : 'Spelling and grammar check off.')
}

/* ---------- views and panels ---------- */

function setMode(m: 'write' | 'both' | 'pages'): void {
  if (data) P().view.mode = m
  app.classList.remove('write', 'pages')
  if (m !== 'both') app.classList.add(m)
  for (const x of ['write', 'both', 'pages']) $('#v' + x).classList.toggle('on', x === m)
  requestAnimationFrame(scale)
}
function setBinder(on: boolean): void {
  P().view.binder = on
  app.classList.toggle('nobinder', !on)
  $('#bbinder').classList.toggle('on', on)
  requestAnimationFrame(scale)
}
$('#vwrite').onclick = (): void => (setMode('write'), projectChanged())
$('#vboth').onclick = (): void => (setMode('both'), projectChanged())
$('#vpages').onclick = (): void => (setMode('pages'), projectChanged())
$('#bbinder').onclick = (): void => (setBinder(!P().view.binder), projectChanged())
const panel = (id: string, on: boolean): void => {
  $('#' + id).classList.toggle('open', on)
}
const closePanels = (): void => {
  ;['setup', 'filep', 'casep'].forEach((p) => panel(p, false))
  if (!refPinned()) panel('refp', false)
  claude.close()
}
const claude = initClaude({
  data: () => data,
  view: () => view,
  scene: () => cur.scene,
  addComment: (text, author, range) => addComment(text, author, range),
  toast,
  esc
})
const toggleClaude = (): void => {
  const on = !$('#claudep').classList.contains('open')
  closePanels()
  if (on && data) claude.open()
}
$('#bclaude').onclick = toggleClaude
$('#bsetup').onclick = (): void => {
  const on = !$('#setup').classList.contains('open')
  closePanels()
  panel('setup', on)
}
$('#xsetup').onclick = (): void => panel('setup', false)
$('#bfile').onclick = (): void => {
  const on = !$('#filep').classList.contains('open')
  closePanels()
  panel('filep', on)
}
$('#xfile').onclick = (): void => panel('filep', false)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePanels()
})

/* ---------- saving ---------- */

let saveT = 0
let saving: Promise<void> | null = null
/** Why the last save failed, or '' after a save that worked. */
let saveError = ''
/** Copies of repaired scenes being made (see keepOriginals); saves wait for them. */
let backups: Promise<void> = Promise.resolve()
const unsaved = (): boolean => dirtyProject || dirtyScenes.size > 0 || dirtyEntries.size > 0 || dirtyCases.size > 0
function projectChanged(): void {
  dirtyProject = true
  scheduleSave()
}
function scheduleSave(): void {
  clearTimeout(saveT)
  saveT = window.setTimeout(() => void saveNow(), 800)
  status('Editing…')
}
/** Save everything changed. Resolves true when nothing is left unsaved. */
async function saveNow(): Promise<boolean> {
  clearTimeout(saveT)
  if (!data) return true
  if (saving) {
    await saving
    // If that save failed, don't spin: the caller hears about it.
    if (unsaved() && !saveError) return saveNow()
    return !unsaved()
  }
  if (!unsaved()) return true
  saving = (async () => {
    const ids = [...dirtyScenes]
    dirtyScenes.clear()
    const eids = [...dirtyEntries]
    dirtyEntries.clear()
    const cids = [...dirtyCases]
    dirtyCases.clear()
    const proj = dirtyProject
    dirtyProject = false
    status('Saving…')
    try {
      await backups
      for (const id of ids) if (data!.scenes[id] && !data!.scenes[id].unreadable) await api.writeScene(data!.scenes[id])
      for (const id of eids) if (data!.entries[id]) await api.writeEntry(data!.entries[id])
      for (const id of cids) if (data!.cases[id]) await api.writeCase(data!.cases[id])
      if (proj) {
        P().updated = new Date().toISOString()
        await api.writeProject(P())
      }
      saveError = ''
      status('Saved · ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
    } catch (e) {
      saveError = String((e as Error)?.message || e)
      ids.forEach((id) => dirtyScenes.add(id))
      eids.forEach((id) => dirtyEntries.add(id))
      cids.forEach((id) => dirtyCases.add(id))
      if (proj) dirtyProject = true
      fail('Couldn’t save')(e)
      clearTimeout(saveT)
      saveT = window.setTimeout(() => void saveNow(), 5000)
    }
  })()
  try {
    await saving
  } finally {
    saving = null
  }
  return !unsaved()
}
// Before the window closes: null means all saved; otherwise the main process asks before closing.
api.onFlush(async () => ((await saveNow()) ? null : saveError || 'Some changes haven’t been saved yet.'))

/* ---------- opening books ---------- */

function load(o: OpenedProject): void {
  data = { project: o.project, scenes: o.scenes, entries: o.entries || {}, cases: o.cases || {} }
  // Scenes whose files couldn't be read keep their place, as locked stand-ins
  // that are never saved, so the next save can't drop them from the book.
  const unreadable = o.unreadable || {}
  for (const c of o.project.binder) for (const r of c.scenes) if (!data.scenes[r.id]) data.scenes[r.id] = unreadableScene(r.id, unreadable[r.id] || 'missing file')
  bookPath = o.path
  states.clear()
  dirtyScenes.clear()
  dirtyEntries.clear()
  dirtyCases.clear()
  closePanels()
  refreshMatcher()
  dirtyProject = false
  // A chapter with no scenes at all still needs one to type into.
  for (const c of P().binder) if (!c.scenes.length) c.scenes.push(addSceneFile())
  if (!P().binder.length) {
    const c = newChapter('Chapter title', [])
    c.scenes.push(addSceneFile())
    P().binder.push(c)
    dirtyProject = true
  }
  const bad = Object.keys(unreadable).length
  if (bad) toast(`${bad} scene file(s) couldn’t be read. They are shown locked, in their places, and won’t be saved over.`)
  backups = keepOriginals().catch((e) => fail('Couldn’t check the scenes')(e))
  $('#welcome').hidden = true
  $('#fwhere').textContent = `Saved automatically to ${o.path}`
  syncForm()
  applyVars()
  setMode(P().view.mode)
  setBinder(P().view.binder)
  $('.writer').classList.toggle('typewriter', !!P().view.typewriter)
  const first = P().binder[0].scenes[0].id
  cur = { chapter: '', scene: '' }
  openScene(first)
  render()
  renderGlossary()
  renderCases()
  // A new book starts at the Reference list, still open if it was pinned.
  panel('refp', refPinned())
  refHome()
  loadFont(S().font, S().size).then(render)
  status('Opened ' + o.project.title)
  document.title = `${o.project.title} · ${APP_NAME}`
  if (dirtyProject) scheduleSave()
}

/**
 * Scenes saved in a shape this version doesn't fully understand open with every
 * word kept, but a copy of the original file goes to trash/ first, before any save.
 */
async function keepOriginals(): Promise<void> {
  const d = data
  if (!d) return
  const repaired = Object.values(d.scenes).filter((sc) => !sc.unreadable && readDoc(sc.doc).repaired)
  const kept: string[] = []
  for (const sc of repaired) {
    try {
      await api.backupScene(sc.id)
      sc.doc = readDoc(sc.doc).doc.toJSON() as DocJSON
      kept.push(sc.id)
    } catch (e) {
      // Without a copy, lock the scene rather than risk changing the only one.
      d.scenes[sc.id] = unreadableScene(sc.id, `it has content this version can’t read, and a copy couldn’t be made (${(e as Error).message})`)
    }
    states.delete(sc.id)
  }
  if (data !== d || !repaired.length) return
  if (cur.scene && repaired.some((sc) => sc.id === cur.scene)) openScene(cur.scene)
  renderTree()
  toast(`${kept.length} scene(s) had formatting this version doesn’t know. The words are all here; the original files were copied to the book’s trash folder.`)
}

/** Save before leaving this book. False if the person chose to stay because saving failed. */
async function guard(): Promise<boolean> {
  if (!data || (await saveNow())) return true
  const ok = await ask(`Your latest changes couldn’t be saved: ${saveError || 'unknown error'}. Leave this book anyway and lose them?`, 'Leave and lose them')
  return ok !== null
}
async function newBook(): Promise<void> {
  if (!(await guard())) return
  const title = await ask('What is the book called? You’ll choose where to save it next.', 'Next', { input: 'Untitled book', label: 'Title' })
  if (title === null) return
  const d = newProject(title.trim() || 'Untitled book', data ? P().author : '')
  const o = await api.createProject(d).catch(fail('Couldn’t create the book'))
  if (o) load(o)
}
async function openBook(): Promise<void> {
  if (!(await guard())) return
  const o = await api.openProjectDialog().catch(fail('Couldn’t open the book'))
  if (o) load(o)
}
async function importDraft(): Promise<void> {
  const f = await api.importFile().catch(fail('Couldn’t read the file'))
  if (!f) return
  let r: ReturnType<typeof parseImport>
  try {
    r = parseImport(f.name, f.text)
  } catch (e) {
    return fail('Couldn’t import ' + f.name)(e)
  }
  if (r.project) {
    if (!(await guard())) return
    toast(`“${f.name}” is a whole book. Choose where to save it as a ${APP_NAME} book.`)
    const o = await api.createProject(r.project).catch(fail('Couldn’t create the book'))
    if (o) load(o)
    return
  }
  if (!r.chapters?.length) return void toast('Nothing to import in that file.')
  if (!data) {
    const d = newProject(safeName(f.name.replace(/\.[^.]+$/, '')))
    d.project.binder = r.chapters
    d.scenes = Object.fromEntries(r.scenes!.map((s) => [s.id, s]))
    const o = await api.createProject(d).catch(fail('Couldn’t create the book'))
    if (o) load(o)
    return
  }
  const before = JSON.stringify(P().binder)
  for (const s of r.scenes!) {
    data.scenes[s.id] = s
    dirtyScenes.add(s.id)
  }
  P().binder.push(...r.chapters)
  afterBinderChange()
  openScene(r.chapters[0].scenes[0].id, 0)
  toast(`Added ${r.chapters.length} chapter(s) from ${f.name}.`, () => {
    P().binder = JSON.parse(before)
    // The imported scene files go to the book's trash, like a deleted scene.
    for (const sc of r.scenes!) {
      dirtyScenes.delete(sc.id)
      states.delete(sc.id)
      delete data!.scenes[sc.id]
      void api.trashScene(sc.id).catch(() => {})
    }
    afterBinderChange()
  })
}

async function showWelcome(): Promise<void> {
  $('#welcome').hidden = false
  $('#wver').textContent = `${APP_NAME} ${__APP_VERSION__} · free software under the GNU GPL v3`
  const list = await api.listRecent().catch(() => [])
  $('#wrech').hidden = !list.length
  const box = $('#wrecent')
  box.innerHTML = ''
  for (const r of list) {
    const b = document.createElement('button')
    b.innerHTML = `${esc(r.title)}<small>${esc(r.path)}</small>`
    b.onclick = async (): Promise<void> => {
      const o = await api.openRecent(r.path).catch(fail('Couldn’t open the book'))
      if (o) load(o)
    }
    box.append(b)
  }
}
$('#wnew').onclick = (): void => void newBook()
$('#wopen').onclick = (): void => void openBook()
$('#wimp').onclick = (): void => void importDraft()
$('#fnew').onclick = (): void => void newBook()
$('#fopen').onclick = (): void => void openBook()
$('#fimp').onclick = (): void => void importDraft()
$('#fsave').onclick = (): void => void saveNow()
$('#fshow').onclick = (): void => void api.showProjectFolder()

/* ---------- export ---------- */

async function exportPdf(): Promise<void> {
  if (!data) return
  render()
  status('Making PDF…')
  const root = document.documentElement
  const vars = bookVars(S())
  const p = await api
    .exportPdf({
      title: P().title,
      width: S().w,
      height: S().h,
      rootClass: Object.entries(vars.classes)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(' '),
      rootStyle: Object.entries(vars.style)
        .map(([k, v]) => `${k}:${v}`)
        .join(';'),
      pages: PAGES.map((pg) => {
        const c = pg.el.cloneNode(true) as HTMLElement
        c.classList.remove('cur')
        return c.outerHTML
      }).join('')
    })
    .catch(fail('PDF export failed'))
  void root
  if (p) status('Exported ' + p.split(/[\\/]/).pop())
  else status('Export cancelled')
}
async function exportDocx(): Promise<void> {
  if (!data) return
  status('Making Word file…')
  try {
    const { blocks } = bookBlocks(data)
    const bytes = await buildDocx({ blocks, settings: S(), title: P().title, author: P().author })
    const p = await api.saveExport(P().title, 'docx', bytes)
    status(p ? 'Exported ' + p.split(/[\\/]/).pop() : 'Export cancelled')
  } catch (e) {
    fail('Word export failed')(e)
  }
}
async function exportText(): Promise<void> {
  if (!data) return
  try {
    const p = await api.saveExport(P().title, 'txt', buildText(bookBlocks(data).blocks))
    status(p ? 'Exported ' + p.split(/[\\/]/).pop() : 'Export cancelled')
  } catch (e) {
    fail('Text export failed')(e)
  }
}
$('#xpdf').onclick = (): void => void exportPdf()
$('#xdocx').onclick = (): void => void exportDocx()
$('#xtxt').onclick = (): void => void exportText()

/* ---------- menu ---------- */

api.onMenu((a: MenuAction) => {
  const needBook = !['new', 'open', 'import', 'about', 'toggle-theme'].includes(a)
  if (needBook && !data) return
  switch (a) {
    case 'new':
      return void newBook()
    case 'open':
      return void openBook()
    case 'import':
      return void importDraft()
    case 'save':
      return void saveNow()
    case 'show-folder':
      return void api.showProjectFolder()
    case 'export-pdf':
      return void exportPdf()
    case 'export-docx':
      return void exportDocx()
    case 'export-text':
      return void exportText()
    case 'setup':
      return void $('#bsetup').click()
    case 'view-write':
      return (setMode('write'), projectChanged())
    case 'view-both':
      return (setMode('both'), projectChanged())
    case 'view-pages':
      return (setMode('pages'), projectChanged())
    case 'toggle-binder':
      return (setBinder(!P().view.binder), projectChanged())
    case 'add-chapter':
      return addChapter()
    case 'add-scene':
      return addScene()
    case 'add-entry':
      return void addFromSelection()
    case 'reference':
      return toggleRef()
    case 'add-comment':
      return void addComment()
    case 'claude':
      return toggleClaude()
    case 'proof':
      return toggleProof()
    case 'toggle-theme':
      return toggleTheme()
    case 'typewriter':
      P().view.typewriter = !P().view.typewriter
      $('.writer').classList.toggle('typewriter', P().view.typewriter)
      toast(P().view.typewriter ? 'Typewriter scrolling on: the line you type stays in the middle.' : 'Typewriter scrolling off.')
      return projectChanged()
    case 'about':
      return void ask(
        `${APP_NAME} ${__APP_VERSION__}\n\nA free, open-source word processor for writing books. Licensed under the GNU General Public License v3 or later. Typefaces are under the SIL Open Font License.`,
        'Close'
      )
  }
})

/* ---------- start ---------- */

mountEditor()
document.fonts.addEventListener?.('loadingdone', () => data && schedule(50))
void showWelcome()

// Test hook, present only when the automated end-to-end tests start the app.
if (api.testMode) (window as unknown as Record<string, unknown>).__galleyTest = {
  pages: () => PAGES.length,
  state: () => ({ cur, data, bookPath }),
  render,
  saveNow,
  exportPdf,
  exportDocx,
  importDraft,
  newBook,
  splitScene,
  addEntry: (list: string, name: string) => addEntry(list, name),
  addCase: () => addCase(),
  addComment: (text: string) => addComment(text),
  claude: () => claude.test,
  openClaude: () => claude.open(),
  proofRun: () => proofer.run(),
  openEntry: (id: string) => openEntry(id),
  toggleRef,
  addChapter,
  addScene,
  openScene
}
