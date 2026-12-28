import './fonts'
import './styles/app.css'
import './styles/book.css'
import { Fragment, Slice, type Node as PMNode } from 'prosemirror-model'
import { EditorState, NodeSelection, TextSelection, type Transaction } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import {
  APP_NAME,
  FONTS,
  BLEED,
  largePrint,
  printerNotes,
  TRIMS,
  mentions,
  keepLater,
  carryTimes,
  mergeProject,
  setTime,
  timeOf,
  newSnapshot,
  agentLabel,
  docText,
  newCase,
  newChapter,
  newEvent,
  cleanDate,
  cleanTime,
  readingOrder,
  storyOrder,
  TRACKS,
  newId,
  newEntry,
  newProject,
  newScene,
  newThread,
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
  type SceneComment,
  type SceneFile,
  type SeriesView,
  type SnapshotInfo,
  type TimelineEvent
} from '../../core/model'
import { parseImport } from '../../core/import'
import { addOthers, cleanDay, dailyTarget, dayKey, dayWords, history, pace, streak, tick } from '../../core/goals'
import {
  readDoc,
  blockKind,
  cursorBlock,
  focusBlock,
  insertPageBreak,
  makeState,
  markActive,
  redo,
  redoDepth,
  closeHistory,
  schema,
  setAlign,
  setBlock,
  toggle,
  undo,
  undoDepth,
  type BlockKind
} from '../../editor/editor'
import type { BlockAlign } from '../../editor/schema'
import { issueAt, proofPlugin, Proofer, type Issue } from '../../editor/proof'
import ProofWorker from './proof.worker?worker'
import { findKey, findPlugin, replaceAllIn, searchDoc, type FindQuery } from '../../editor/find'
import { glossaryKey, glossaryPlugin, makeMatcher, type GlossaryMatcher } from '../../editor/glossary'
import { bookBlocks, type BlockRef } from '../../layout/blocks'
import { bookVars, paginate, type Page } from '../../layout/paginate'
import { buildDocx, buildText } from '../../export/docx'
import { buildEpub } from '../../export/epub'
import { buildManuscript, DEFAULT_MS, type ManuscriptInfo } from '../../export/manuscript'
import { compareParas, diffStats } from '../../core/diff'
import type { ExternalChange, MenuAction, OpenedProject } from '../../shared/api'
import { AI_APPS, configFor, type AiApp, type AiConnection, type AiOptions } from '../../shared/aiapps'
import { loadFont } from './fonts'
import { clearImages, getImage, setImage } from '../../layout/images'
import { parseImportFile } from '../../core/import'
import { MATTER, defaultTitle, dropRepeats, ownTitle, staleTitle, startsPart, storyEnd, isBreak, isPart, setBreak, matterIndex, matterInfo, numbering, partEnd, partName, partsOf, setNumbered, typedNumber, type MatterKind } from '../../core/model'
import { markupToDoc } from '../../editor/textops'
import { isHistoryTransaction } from 'prosemirror-history'
import { ME, readBrk } from '../../core/track'
import { ownMark, plainSlice, trackTransaction } from '../../editor/track'
import { initReview } from './review'
import { initThesaurus } from './thesaurus'
import { initThemes } from './themes'
import { initBoxSet } from './boxset'
import { initSpeak, speakPlugin } from './speak'
import { initPlan } from './plan'
import { initChapterPlan } from './chplan'
import { loadPlans, onPlans, planFromOutside, plansDirty, savePlans, summaryOf } from './plans'
import { blankDoc, ghostKey, ghostPlugin, scenePlugin } from '../../editor/ghost'
import type { NotePlace } from '../../layout/blocks'
import { STATUSES, type SceneStatus } from '../../core/model'

const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T
const $$ = <T extends HTMLElement = HTMLElement>(s: string): T[] => Array.from(document.querySelectorAll(s)) as T[]
const cssq = (s: string): string => CSS.escape(String(s))
const esc = (s: string): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const api = window.galley

/* ---------- state ---------- */

let data: ProjectData | null = null
/** The open book's series, if it is in one. */
let series: SeriesView | null = null
let bookPath = ''
let cur = { chapter: '', scene: '' }
/** Id of the chapter shown whole and read only (a chapter clicked in the sidebar), or ''. */
let chapterView = ''
let view: EditorView | null = null
const states = new Map<string, EditorState>()
const dirtyScenes = new Set<string>()
const dirtyEntries = new Set<string>()
const dirtyCases = new Set<string>()
const dirtyEvents = new Set<string>()
let matcher: GlossaryMatcher = makeMatcher([])
const gPlugin = glossaryPlugin(
  () => matcher,
  (id) => openEntry(id)
)
const pPlugin = proofPlugin()
const fPlugin = findPlugin()
/** What an empty scene shows, greyed, until it is written: its plan, or for a chapter's first scene the chapter's. */
const spPlugin = speakPlugin()
const ghPlugin = ghostPlugin((id) => {
  const sc = data?.scenes[id]
  if (!sc || sc.unreadable) return ''
  if (sc.synopsis?.trim()) return sc.synopsis.trim()
  const ch = chapterOfScene(id)
  return ch && ch.scenes[0]?.id === sc.id ? summaryOf(ch.id) : ''
})
const refreshGhost = (): void => {
  if (view && cur.scene) view.dispatch(view.state.tr.setMeta(ghostKey, 1).setMeta('addToHistory', false))
  if (view2 && second && second !== cur.scene) view2.dispatch(view2.state.tr.setMeta(ghostKey, 1).setMeta('addToHistory', false))
}
const proofer = new Proofer(new ProofWorker() as never, () => pane()?.v ?? null)
proofer.onError = (m) => console.warn('Spell check:', m)
proofer.enabled = localStorage.getItem('galley:proof') !== 'off'
proofer.swearLimit = () => (data ? S().swear : 0)
let dirtyProject = false
/** The day's word count changed since project.json was last written. */
let logPending = false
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

/* ---------- undo ---------- */

// Ctrl+Z undoes whichever came last: typing in the open scene (ProseMirror's
// own history), or a change to the book's structure: adding, moving or deleting
// chapters and scenes, glossary entries and lists, and cases. Structural steps
// keep the book's shape before and after; undo puts the earlier shape back.

interface Shape {
  binder: string
  glossaries: string
  /** The scene labels of the Plan view. */
  labels: string
  /** The columns of its plot grid. */
  plotlines: string
  scenes: Map<string, SceneFile>
  /** The time and place each scene opens with, whichever file it is in. */
  times: Map<string, string>
  entries: Map<string, GlossaryEntry>
  cases: Map<string, CaseFile>
  events: Map<string, TimelineEvent>
  /** Scene texts the step changed (splitting a scene, replacing everywhere) and their comments, by scene id. */
  docs: Map<string, { doc: DocJSON; comments: SceneComment[] }>
}
interface Step {
  label: string
  at: number
  before: Shape
  after: Shape
}
const structUndo: Step[] = []
const structRedo: Step[] = []
/** When each undoable (and redoable) group of typing happened, per scene, oldest first. */
const textUndoAt = new Map<string, number[]>()
const textRedoAt = new Map<string, number[]>()
let historyOp: '' | 'undo' | 'redo' = ''
const listOf = <K, V>(m: Map<K, V[]>, k: K): V[] => {
  let v = m.get(k)
  if (!v) m.set(k, (v = []))
  return v
}

/** Keep the timestamps in step with ProseMirror's history after a transaction in scene `id`. */
function noteHistory(id: string, prev: EditorState, next: EditorState, tr: Transaction): void {
  if (!tr.docChanged || tr.getMeta('addToHistory') === false) return
  const u = listOf(textUndoAt, id)
  const r = listOf(textRedoAt, id)
  const t = Date.now()
  if (historyOp === 'undo') r.push(u.pop() ?? t)
  else if (historyOp === 'redo') u.push(r.pop() ?? t)
  else {
    if (undoDepth(next) > undoDepth(prev) || !u.length) u.push(t)
    else u[u.length - 1] = t
    r.length = 0
  }
  while (u.length > undoDepth(next)) u.shift()
}

function shape(docsFor: string[] = []): Shape {
  const d = data!
  const scenes = new Map<string, SceneFile>()
  for (const c of P().binder) for (const r of c.scenes) if (d.scenes[r.id]) scenes.set(r.id, d.scenes[r.id])
  return {
    binder: JSON.stringify(P().binder),
    glossaries: JSON.stringify(P().glossaries),
    labels: JSON.stringify(P().labels ?? []),
    plotlines: JSON.stringify(P().plotlines ?? []),
    scenes,
    times: new Map(P().binder.flatMap((c) => c.scenes.map((r) => [r.id, timeOf(c, d.scenes[r.id])] as const))),
    entries: new Map(Object.entries(d.entries)),
    cases: new Map(Object.entries(d.cases)),
    events: new Map(Object.entries(d.events)),
    docs: new Map(docsFor.filter((id) => d.scenes[id]).map((id) => [id, { doc: d.scenes[id].doc, comments: [...d.scenes[id].comments] }]))
  }
}
const sameShape = (a: Shape, b: Shape): boolean =>
  a.binder === b.binder &&
  a.glossaries === b.glossaries &&
  a.labels === b.labels &&
  a.plotlines === b.plotlines &&
  [...a.entries.keys()].join() === [...b.entries.keys()].join() &&
  [...a.cases.keys()].join() === [...b.cases.keys()].join() &&
  [...a.events.keys()].join() === [...b.events.keys()].join() &&
  [...a.docs].every(([id, x]) => b.docs.get(id)?.doc === x.doc)

/** Run a change to the book's structure as one undoable step. `fn` returns false if it was cancelled. */
async function structural(label: string, fn: () => void | boolean | Promise<void | boolean>, docsFor: string[] = []): Promise<void> {
  if (!data) return
  const d = data
  const before = shape(docsFor)
  if ((await fn()) === false || data !== d) return
  // Each scene keeps its own time and place, wherever the step put it.
  const moved = carryTimes(JSON.parse(before.binder) as ChapterEntry[], d)
  if (moved.length) {
    for (const id of moved) dirtyScenes.add(id)
    projectChanged()
    syncSceneHead()
    schedule(50)
  }
  const after = shape(docsFor)
  if (sameShape(before, after)) return
  structUndo.push({ label, at: Date.now(), before, after })
  if (structUndo.length > 200) structUndo.shift()
  structRedo.length = 0
  syncToolbar()
}

/**
 * Change a scene's text to `json` with the smallest edit that gets there, so
 * the scene's own undo history stays usable. `history: false` keeps the change
 * out of Ctrl+Z (used when a structural step is undone); `external` marks text
 * that's already saved on disk (a change Claude made).
 */
function setSceneDoc(id: string, json: DocJSON, opts: { history: boolean; external?: boolean }): void {
  const sc = data?.scenes[id]
  if (!sc || sc.unreadable) return
  const live = paneOf(id)
  const st = live ? live.state : states.get(id)
  if (!st) {
    sc.doc = json
    if (!opts.external) dirtyScenes.add(id)
    return
  }
  const target = readDoc(json).doc
  const start = st.doc.content.findDiffStart(target.content)
  if (start == null) return
  let { a: endA, b: endB } = st.doc.content.findDiffEnd(target.content)!
  const overlap = start - Math.min(endA, endB)
  if (overlap > 0) {
    endA += overlap
    endB += overlap
  }
  const tr = st.tr.replace(start, endA, target.slice(start, endB)).setMeta('notrack', true)
  // Its own undo step, never merged into typing just before it.
  if (opts.history) closeHistory(tr)
  else tr.setMeta('addToHistory', false)
  if (opts.external) tr.setMeta('external', true)
  if (live) return void live.dispatch(tr)
  const next = st.apply(tr)
  noteHistory(id, st, next, tr)
  states.set(id, next)
  sc.doc = next.doc.toJSON() as DocJSON
  if (!opts.external) dirtyScenes.add(id)
}

/**
 * Put the book back into a saved shape: binder, lists, and which scenes,
 * entries and cases exist. `from` is the shape on the other side of the step:
 * what is the same in both wasn't part of it, so a chapter retitled or a label
 * recoloured since then keeps its new name or colour.
 */
function applyShape(sh: Shape, from: Shape, label: string): void {
  const d = data!
  // A scene written in since the step has words neither side of it holds: keep them in a snapshot.
  for (const [id, was] of from.docs) {
    const sc = d.scenes[id]
    if (!sc || sc.unreadable || !sh.docs.has(id) || sc.doc === was.doc || JSON.stringify(sc.doc) === JSON.stringify(was.doc)) continue
    void api
      .writeSnapshot(newSnapshot(sc, `Before undoing or redoing “${label}”`))
      .then(() => toast(`“${sceneLabel(sc, 0)}” had changed since, so its text from just now is in that scene’s Snapshots.`))
      .catch(fail('Couldn’t keep a snapshot'))
  }
  const had = new Set(P().binder.flatMap((c) => c.scenes.map((r) => r.id)))
  const times = shape().times
  P().binder = keepLater(JSON.parse(sh.binder) as ChapterEntry[], JSON.parse(from.binder), P().binder, ['scenes'])
  P().glossaries = keepLater(JSON.parse(sh.glossaries) as ProjectFile['glossaries'], JSON.parse(from.glossaries), P().glossaries)
  P().plotlines = keepLater(JSON.parse(sh.plotlines) as NonNullable<ProjectFile['plotlines']>, JSON.parse(from.plotlines), P().plotlines ?? [])
  P().labels = keepLater(JSON.parse(sh.labels) as NonNullable<ProjectFile['labels']>, JSON.parse(from.labels), P().labels ?? [])
  for (const [id, sc] of sh.scenes)
    if (d.scenes[id] !== sc) {
      d.scenes[id] = sc
      states.delete(id)
      if (!sc.unreadable) dirtyScenes.add(id)
    }
  for (const id of had)
    if (!sh.scenes.has(id)) {
      // Save its last words first, so the copy in the trash has them.
      const last = dirtyScenes.has(id) && d.scenes[id] && !d.scenes[id].unreadable ? api.writeScene(d.scenes[id]) : Promise.resolve()
      dirtyScenes.delete(id)
      states.delete(id)
      delete d.scenes[id]
      void last.then(() => api.trashScene(id)).catch(fail('Couldn’t move a scene to trash'))
    }
  // Each scene keeps the time and place it has now, unless the step itself changed it.
  for (const c of P().binder)
    for (const { id } of c.scenes) {
      const sc = d.scenes[id]
      const now = times.get(id)
      const line = now === undefined || now === from.times.get(id) ? sh.times.get(id) : now
      if (sc && line !== undefined && timeOf(c, sc) !== line && setTime(c, sc, line).scene) dirtyScenes.add(id)
    }
  for (const [id, x] of sh.docs) {
    const sc = d.scenes[id]
    if (sc) {
      // Comments go with the text; one added or resolved since the step stays so.
      const was = new Set(from.docs.get(id)?.comments.map((c) => c.id))
      const now = new Set(sc.comments.map((c) => c.id))
      const back = x.comments.filter((c) => now.has(c.id) || !was.has(c.id))
      const ids = new Set(back.map((c) => c.id))
      sc.comments = [...back, ...sc.comments.filter((c) => !was.has(c.id) && !ids.has(c.id))]
    }
    setSceneDoc(id, x.doc, { history: false })
  }
  for (const [id, e] of sh.entries)
    if (d.entries[id] !== e) {
      d.entries[id] = e
      dirtyEntries.add(id)
    }
  for (const id of Object.keys(d.entries))
    if (!sh.entries.has(id)) {
      dirtyEntries.delete(id)
      delete d.entries[id]
      void api.trashEntry(id).catch(fail('Couldn’t move an entry to trash'))
    }
  for (const [id, c] of sh.cases)
    if (d.cases[id] !== c) {
      d.cases[id] = c
      dirtyCases.add(id)
    }
  for (const id of Object.keys(d.cases))
    if (!sh.cases.has(id)) {
      dirtyCases.delete(id)
      delete d.cases[id]
      void api.trashCase(id).catch(fail('Couldn’t move a case to trash'))
    }
  for (const [id, e] of sh.events)
    if (d.events[id] !== e) {
      d.events[id] = e
      dirtyEvents.add(id)
    }
  for (const id of Object.keys(d.events))
    if (!sh.events.has(id)) {
      dirtyEvents.delete(id)
      delete d.events[id]
      void api.trashEvent(id).catch(fail('Couldn’t move a timeline event to trash'))
    }
  afterBinderChange()
  refreshMatcher()
  plan.render()
  renderGlossary()
  renderCases()
  syncEntryLists()
  if (curEntry && !d.entries[curEntry]) refHome()
  else if (curEntry) openEntry(curEntry)
  else renderRef()
  if (curCase && !d.cases[curCase]) {
    curCase = ''
    panel('casep', false)
  }
  if (serOpen()) renderSeries()
  if (curEv && !d.events[curEv]) curEv = ''
  renderTimelineAll()
  scheduleSave()
}

function undoStruct(): void {
  const st = structUndo.pop()
  if (!st || !data) return
  applyShape(st.before, st.after, st.label)
  structRedo.push(st)
  toast('Undone: ' + st.label)
  syncToolbar()
}
function redoStruct(): void {
  const st = structRedo.pop()
  if (!st || !data) return
  applyShape(st.after, st.before, st.label)
  structUndo.push(st)
  toast('Redone: ' + st.label)
  syncToolbar()
}
const top = (a: number[] | undefined): number => (a && a.length ? a[a.length - 1] : 0)
const canUndoText = (): boolean => undoDepth(pane()?.v.state ?? EditorState.create({ schema })) > 0
const canRedoText = (): boolean => redoDepth(pane()?.v.state ?? EditorState.create({ schema })) > 0
const canUndo = (): boolean => canUndoText() || structUndo.length > 0
const canRedo = (): boolean => canRedoText() || structRedo.length > 0

function undoAny(): void {
  if (!data) return
  const s = structUndo[structUndo.length - 1]
  if (s && (!canUndoText() || s.at >= top(textUndoAt.get(pane()!.id)))) return undoStruct()
  if (!canUndoText()) return
  const { v } = pane()!
  historyOp = 'undo'
  try {
    undo(v.state, v.dispatch)
  } finally {
    historyOp = ''
  }
  v.focus()
}
function redoAny(): void {
  if (!data) return
  const s = structRedo[structRedo.length - 1]
  // The most recently undone thing is the oldest at the top of the redo stacks.
  if (s && (!canRedoText() || s.at <= top(textRedoAt.get(pane()!.id)))) return redoStruct()
  if (!canRedoText()) return
  const { v } = pane()!
  historyOp = 'redo'
  try {
    redo(v.state, v.dispatch)
  } finally {
    historyOp = ''
  }
  v.focus()
}
const inField = (el: EventTarget | null): boolean => {
  const e = el as HTMLElement | null
  return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || !!e.closest?.('dialog,[data-ownundo]'))
}
// Undo keys: text fields keep their own undo; everywhere else (the scene text,
// the sidebar, the pages) gets the combined undo.
window.addEventListener(
  'keydown',
  (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    const k = e.key.toLowerCase()
    const isUndo = k === 'z' && !e.shiftKey
    const isRedo = k === 'y' || (k === 'z' && e.shiftKey)
    if ((!isUndo && !isRedo) || inField(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    if (isUndo) undoAny()
    else redoAny()
  },
  true
)
function menuUndo(redoIt: boolean): void {
  if (inField(document.activeElement)) return void document.execCommand(redoIt ? 'redo' : 'undo')
  if (redoIt) redoAny()
  else undoAny()
}

/* ---------- settings ---------- */

type Field = [key: string, label: string, type: 'text' | 'num' | 'sel' | 'chk', opts?: unknown]
const HS: [string, string][] = [
  ['title', 'Book title'],
  ['author', 'Author'],
  ['chapter', 'Chapter (its title, or the book title if it has none)'],
  ['custom', 'Custom text'],
  ['none', 'Nothing']
]
const SPEC: [string, Field[]][] = [
  ['Book', [['title', 'Book title', 'text'], ['author', 'Author', 'text']]],
  [
    'Page size and margins',
    [
      ['trim', 'Trim size', 'sel', TRIMS.map((t) => [t[0], t[1]])],
      ['w', 'Width, in', 'num', { min: 3, max: 12, step: 0.01 }],
      ['h', 'Height, in', 'num', { min: 4, max: 14, step: 0.01 }],
      ['mt', 'Top margin, in', 'num', { min: 0.25, max: 2, step: 0.0625 }],
      ['mb', 'Bottom margin, in', 'num', { min: 0.25, max: 2, step: 0.0625 }],
      ['mi', 'Inside margin (gutter), in', 'num', { min: 0.25, max: 2, step: 0.0625 }],
      ['mo', 'Outside margin, in', 'num', { min: 0.25, max: 2, step: 0.0625 }],
      ['bleed', 'Bleed: room for pictures to run off the page', 'chk']
    ]
  ],
  [
    'Text',
    [
      ['font', 'Typeface', 'sel', FONTS.map((f) => [f, f])],
      ['size', 'Size, pt', 'num', { min: 7, max: 30, step: 0.5 }],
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
      ['capsTitle', 'Titles, time and place, author and sources in capitals', 'chk'],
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
      ['headVersoText', 'Left page custom text', 'text'],
      ['headRecto', 'Right page header', 'sel', HS],
      ['headRectoText', 'Right page custom text', 'text'],
      ['headStyle', 'Header style', 'sel', [['sc', 'Small caps'], ['it', 'Italic'], ['plain', 'Plain']]],
      ['folio', 'Page number', 'sel', [['bc', 'Bottom, centered'], ['bo', 'Bottom, outside corner'], ['to', 'Top, outside corner'], ['none', 'None']]],
      ['openerHead', 'Headers on chapter opening pages', 'chk'],
      ['openerFolio', 'Page numbers on chapter opening pages', 'chk']
    ]
  ],
  [
    'Parts of the book',
    [
      ['partPage', 'Print a page for each part', 'chk'],
      ['partLabel', 'Above the part’s name', 'sel', [['words', 'Part One'], ['roman', 'Part I'], ['num', 'Part 1'], ['none', 'Nothing']]],
      ['partRestart', 'Start chapter numbers again in each part', 'chk']
    ]
  ],
  ['Notes', [['notes', 'Notes print', 'sel', [['foot', 'At the foot of the page'], ['chapter', 'At the end of each chapter'], ['book', 'At the end of the book']]]]],
  ['Spelling and grammar check', [['swear', 'Flag swearing above, per 1,000 words (0: never)', 'num', { min: 0, max: 100, step: 1 }]]]
]
const PROJECT_KEYS = new Set(['title', 'author'])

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
            // Long choices get the panel's whole width, under their label.
            return `<label class="f${(o as [string, string][]).some(([, n]) => n.length > 20) ? ' v' : ''}" id="r-${k}"><span>${l}</span><select id="s-${k}">${(o as [string, string][]).map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('')}</select></label>`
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
  const src = { ...S(), title: P().title, author: P().author } as Record<string, unknown>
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
  $('#r-headVersoText').hidden = S().headVerso !== 'custom'
  $('#r-headRectoText').hidden = S().headRecto !== 'custom'
  themes.render()
  syncPrinterNotes()
}
/** What a printer would object to in the page setup, under the margins. */
function syncPrinterNotes(): void {
  let el = document.getElementById('prnote')
  if (!el) {
    el = document.createElement('p')
    el.id = 'prnote'
    el.className = 'note'
    $('#r-bleed').after(el)
  }
  const notes = printerNotes(S(), PAGES.length)
  el.textContent = notes.join(' ')
  el.hidden = !notes.length
}
/** Lay the book out again with other settings: a theme, or what was there before one. */
function setSettings(s: BookSettings): void {
  if (!data) return
  P().settings = s
  syncForm()
  applyVars()
  projectChanged()
  renderTree()
  syncSceneHead()
  void loadFont(s.font, s.size).then(render)
}
const themes = initThemes({ api, settings: () => (data ? S() : null), setSettings, book: () => (data ? P().id : ''), ask, toast, esc })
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
  else if (k === 'swear') proofer.redraw()
  else if (k === 'notes') (syncNoteBar(), schedule(80))
  else if (k.startsWith('part')) (renderTree(), syncSceneHead(), schedule(80))
  else schedule(80)
})

function applyVars(): void {
  const { style, classes } = bookVars(S())
  const r = document.documentElement
  for (const [k, v] of Object.entries(style)) r.style.setProperty(k, v)
  for (const [k, v] of Object.entries(classes)) r.classList.toggle(k, v)
}

/* ---------- editor ---------- */

// A contents page is made from the chapter list, so its scene takes no text.
const locked = (id = cur.scene): boolean => !!(data && id && (data.scenes[id]?.unreadable || chapterOfScene(id)?.matter === 'toc'))

/** Who new changes are tracked as, or null when they aren't tracked. */
const tracker = (): string | null => (P().track ? ME : null)
/** Undo, a step the app itself takes, and changes made elsewhere go in as they are. */
const untracked = (tr: Transaction): boolean => isHistoryTransaction(tr) || !!tr.getMeta('notrack') || !!tr.getMeta('external') || tr.getMeta('addToHistory') === false
/** A transaction in one of the two panes. The other one follows if it shows the same scene. */
function dispatchIn(v: EditorView, tr: Transaction): void {
  const main = v === view
  const id = main ? cur.scene : second
  // A scene whose file couldn't be read is shown locked: nothing may change it.
  if (tr.docChanged && locked(id)) return
  const prev = v.state
  if (tr.docChanged && !untracked(tr)) tr = trackTransaction(prev, tr, data ? tracker() : null)
  const next = prev.apply(tr)
  v.updateState(next)
  if (!id || !data) return
  states.set(id, next)
  if (view2 && second === cur.scene) (main ? view2 : view)?.updateState(next)
  noteHistory(id, prev, next, tr)
  if (tr.docChanged) {
    const sc = data.scenes[id]
    sc.doc = next.doc.toJSON() as DocJSON
    // A planned scene's first words make it a first draft.
    if (sc.status === 'outline' && blankDoc(prev) && !blankDoc(next) && !tr.getMeta('external') && !historyOp) {
      sc.status = 'draft'
      if (id === cur.scene) syncSceneInfo(sc)
      renderTree()
      if (plan.isOpen()) plan.render()
    }
    // A change Claude made is already on disk; anything else needs saving.
    if (!tr.getMeta('external')) {
      sc.updated = new Date().toISOString()
      dirtyScenes.add(id)
      scheduleSave()
    }
    schedule()
    proofer.schedule()
  }
  syncToolbar()
  if (tr.docChanged) wordsFoot()
  if (id !== cur.scene) return
  followCaret()
  if (main && (tr.docChanged || tr.selectionSet)) typewriter()
  if (tr.docChanged) {
    scheduleRail()
    if (findOpen()) findLater()
  }
  if (tr.selectionSet) activateFromCursor()
}
function makePane(at: HTMLElement, label: string, scene: () => string): EditorView {
  const v: EditorView = new EditorView(at, {
    state: EditorState.create({ schema }),
    editable: () => !locked(scene()),
    attributes: { spellcheck: 'false', lang: 'en', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label },
    // The text goes out, and comes in, as it reads now: without tracked changes in it.
    transformCopied: plainSlice,
    transformPasted: plainSlice,
    dispatchTransaction: (tr) => dispatchIn(v, tr)
  })
  return v
}
function mountEditor(): void {
  view = makePane($('#ed'), 'Scene text', () => cur.scene)
}

/* ---------- split view: another scene beside this one ---------- */

// The second pane holds only a scene's text. The scene's details, comments and
// everything else in the app belong to the first; Swap brings a scene over.
let view2: EditorView | null = null
/** The scene in the second pane, or ''. */
let second = ''
let inSecond = false
/** The pane the cursor was in last: undo and the formatting buttons work there. */
const pane = (): { v: EditorView; id: string } | null => (inSecond && view2 && second ? { v: view2, id: second } : view && cur.scene ? { v: view, id: cur.scene } : null)
/** The pane showing a scene, if one is. */
const paneOf = (id: string): EditorView | null => (id && id === cur.scene ? view : id && id === second ? view2 : null)
function setPane(second: boolean): void {
  if (inSecond === second) return
  inSecond = second
  syncToolbar()
  proofer.schedule(50)
}
$('#ed').addEventListener('focusin', () => setPane(false))
$('#ed2').addEventListener('focusin', () => setPane(true))

function stateFor(id: string): EditorState {
  let st = states.get(id)
  if (!st) states.set(id, (st = makeState(data!.scenes[id].doc, [scenePlugin(id), gPlugin, pPlugin, fPlugin, ghPlugin, spPlugin])))
  return st
}
function openSecond(id: string): void {
  if (!data?.scenes[id]) return
  view2 ??= makePane($('#ed2'), 'Scene text, second pane', () => second)
  if (second !== id) $('.writer2').scrollTop = 0
  second = id
  app.classList.add('split')
  syncSecond()
  if (glossaryKey.getState(view2.state)?.matcher !== matcher) view2.dispatch(view2.state.tr.setMeta(glossaryKey, matcher))
  requestAnimationFrame(scale)
}
function closeSecond(): void {
  if (!second) return
  second = ''
  inSecond = false
  app.classList.remove('split')
  view2?.updateState(EditorState.create({ schema }))
  syncToolbar()
  requestAnimationFrame(scale)
}
function toggleSecond(): void {
  if (second) return closeSecond()
  if (!data) return
  // The page view gives way: the panes take its room.
  if (app.classList.contains('pages')) setMode('both')
  const order = bookSceneOrder()
  const at = order.indexOf(cur.scene)
  openSecond(order[at + 1] ?? order[at - 1] ?? cur.scene)
}
function swapPanes(): void {
  if (!second || !view2) return
  const there = second
  const here = cur.scene
  const was = inSecond
  second = ''
  openScene(there)
  openSecond(here)
  if (was) view?.focus()
}
/** Bring the second pane back in step after scenes were added, renamed, moved, deleted or changed elsewhere. */
function syncSecond(): void {
  if (!second || !view2) return
  if (!data?.scenes[second] || !chapterOfScene(second)) return closeSecond()
  const st = stateFor(second)
  if (view2.state !== st) view2.updateState(st)
  const sel = $<HTMLSelectElement>('#sec2')
  if (document.activeElement !== sel) sel.innerHTML = sceneOptions(second).replace(/^<option value="">—<\/option>/, '')
}
$('#sec2').addEventListener('change', (e) => openSecond((e.target as HTMLSelectElement).value))
$('#swap2').onclick = swapPanes
$('#close2').onclick = closeSecond
$('#bsplit').onclick = toggleSecond
/** Tools that need the scene's details or comments: bring the scene over to the first pane, cursor and all. */
const FIRST_PANE = new Set(['isplit', 'icom', 'iimg', 'inote', 'bread', 'bsnap'])
function toFirst(): void {
  if (!inSecond || !second) return
  swapPanes()
  toast('This scene moved to the first pane, where that works.')
}
$('#bar').addEventListener('click', (e) => FIRST_PANE.has((e.target as HTMLElement).closest('button')?.id || '') && toFirst(), true)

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
    return `<div class="ccard${c.id === activeComment ? ' active' : ''}${c.author === 'claude' ? ' claude' : ''}${at.has(c.id) ? '' : ' orphan'}" data-cid="${esc(c.id)}"><div class="who"><span>${c.author === 'claude' ? esc(agentLabel(c)) : 'You'}${at.has(c.id) ? '' : ' · text deleted'}</span><span>${when}</span></div><textarea rows="1" aria-label="Comment">${esc(c.text)}</textarea><div class="acts"><button data-done="${esc(c.id)}" title="Resolve and remove this comment">Done</button></div></div>`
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
function userComment(): void {
  if (chapterView) return void toast('Open a scene to comment on it: double-click the text.')
  void addComment()
}
$('#icom').onclick = userComment

/* ---------- quiet writing ---------- */

// The bar and footer fade while you type and come back when the mouse moves.
const goQuiet = (e: KeyboardEvent): void => {
  if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace')) document.body.classList.add('quiet')
}
$('#ed').addEventListener('keydown', goQuiet)
$('#ed2').addEventListener('keydown', goQuiet)
let lastMouse = [0, 0]
document.addEventListener('mousemove', (e) => {
  if (Math.abs(e.clientX - lastMouse[0]) + Math.abs(e.clientY - lastMouse[1]) > 6) document.body.classList.remove('quiet')
  lastMouse = [e.clientX, e.clientY]
})
// With the sidebar unpinned, or no room to pin it, it slides in when the mouse reaches the left edge.
const binderEl = $('.binder')
$('#edge').addEventListener('mouseenter', () => {
  if (data && (!P().view.binder || narrow.matches)) binderEl.classList.add('peek')
})
binderEl.addEventListener('mouseleave', () => drawer || binderEl.classList.remove('peek'))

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
  $('#wscene').textContent = chapterView
    ? `${cw.toLocaleString()} words in this chapter · ${ch!.scenes.length} ${ch!.scenes.length === 1 ? 'scene' : 'scenes'}`
    : `${sw.toLocaleString()} words in this scene · ${cw.toLocaleString()} in the chapter`
  const target = +P().target || 0
  $('#wbook').textContent = `${total.toLocaleString()} words in the book${target ? ` · ${Math.round((total / target) * 100)}% of goal` : ''}`
  goalsCount(total)
}

function openScene(sceneId: string, block?: number): void {
  if (!data || !view) return
  const ch = chapterOfScene(sceneId)
  if (!ch || !data.scenes[sceneId]) return
  if (cur.scene && view) states.set(cur.scene, view.state)
  cur = { chapter: ch.id, scene: sceneId }
  if (chapterView) setChapterView('')
  view.updateState(stateFor(sceneId))
  inSecond = false
  if (glossaryKey.getState(view.state)?.matcher !== matcher) view.dispatch(view.state.tr.setMeta(glossaryKey, matcher))
  syncSceneHead()
  if (chapterPlan.isOpen()) chapterPlan.render()
  proofer.schedule(50)
  activeComment = ''
  renderRail()
  if (block !== undefined) focusBlock(view, block)
  syncToolbar()
  treeCur()
  followCaret(true)
  if (snapOpen() && snapScene !== sceneId) void renderSnaps()
  if (findOpen()) fShow()
}

function syncSceneHead(): void {
  const ch = chapterOf(cur.chapter)
  const sc = data!.scenes[cur.scene]
  if (!ch || !sc) return
  const ct = $<HTMLInputElement>('#ctitle')
  if (document.activeElement !== ct) ct.value = ch.title
  const cs = $<HTMLInputElement>('#cslug')
  if (document.activeElement !== cs || cs.dataset.s !== sc.id) cs.value = timeOf(ch, sc)
  cs.dataset.s = sc.id
  const chh = $<HTMLInputElement>('#chead')
  if (document.activeElement !== chh) chh.value = ch.head
  chh.placeholder = `Running head: ${own(ch) ? 'the chapter title' : ch.kind === 'chapter' ? `“${defaultTitle(numbers().get(ch.id)!, S())}”` : `“${P().title}” (the book title)`}. Type to change it for this chapter.`
  $<HTMLInputElement>('#cnum').checked = ch.kind === 'chapter'
  const mi = matterInfo(ch.matter)
  syncChapterImage()
  $('#cnumw').hidden = !!mi
  // Front and back matter has none, but one that came with a scene moved here can be changed.
  cs.hidden = !!mi && !timeOf(ch, sc)
  cs.disabled = !!sc.unreadable
  const part = isPart(ch)
  chh.hidden = part
  const brk = isBreak(ch)
  $('#cbreakw').hidden = !part
  $<HTMLInputElement>('#cbreak').checked = brk
  $('#csamew').hidden = !brk
  $<HTMLInputElement>('#csame').checked = !!ch.samePart
  $('.chead').classList.toggle('partp', part)
  ct.placeholder = brk ? 'Intermission name (optional)' : part ? 'Part name (optional)' : mi ? (mi.plain ? `${mi.label} (no title is printed)` : mi.label) : ch.kind === 'chapter' ? titleShown(ch) : 'Chapter title'
  ct.hidden = mi?.kind === 'title'
  const num = numbers().get(ch.id)
  const stale = staleTitle(ch, num)
  const note = mi ? (brk ? BREAK_NOTE + (ch.samePart ? BREAK_SAME : BREAK_ENDS) : part && !S().partPage ? PART_QUIET : MATTER_NOTE[mi.kind]) : stale ? `This is Chapter ${num} now, so the title “${stale}” isn’t shown or printed. Clear it, or untick Numbered to use it.` : ''
  $('#mnote').hidden = !note
  $('#mnote').textContent = note
  const si = ch.scenes.findIndex((s) => s.id === sc.id)
  $('#sname').textContent = `Scene ${si + 1} of ${ch.scenes.length}`
  $('#cno').textContent = ch.kind === 'chapter' ? String(numbers().get(ch.id)) : ''
  wordsFoot()
  const st = $<HTMLInputElement>('#stitle')
  if (document.activeElement !== st) st.value = sc.title
  syncSceneInfo(sc)
}
/** Every chapter's and part's number, by id. */
const numbers = (): Map<string, number> => numbering(P().binder, S().partRestart)
/** A chapter's title, unless it only repeats its number. */
const own = ownTitle
/** A chapter's title, or "Chapter 8" for a numbered one without. Never saved, so it follows the chapter's place. */
const titleShown = (ch: ChapterEntry): string =>
  own(ch) || (ch.kind === 'chapter' ? `Chapter ${numbers().get(ch.id)}` : matterInfo(ch.matter)?.label || 'Untitled section')
const PART_QUIET = 'Part: the chapters after it, up to the next part, belong to it. Part pages are turned off in Book setup, so nothing here is printed.'
const BREAK_NOTE = 'Intermission: a right-hand page that says “Intermission”, with the name above and anything you type below under it. It has no part number.'
const BREAK_ENDS = ' It ends the part before it. The chapters after it go in the next part; + Part starts one.'
const BREAK_SAME = ' The chapters after it stay in the part before it.'
const MATTER_NOTE: Record<MatterKind, string> = {
  part: 'Part page: a right-hand page with the part’s number and name. Anything you type below appears under them, such as a quotation. The chapters after it, up to the next part, belong to it.',
  title: 'Title page: shows the book’s title and author from Book setup. Anything you type below appears under them, such as a subtitle or the publisher.',
  copyright: 'Copyright page: set in smaller type, with no running head or page number. Check the wording suits your book; this is a common starting point, not legal advice.',
  dedication: 'Dedication: centered on a page of its own, with no running head or page number.',
  epigraph: 'Epigraph: on a page of its own. Use the Epigraph and Epigraph source styles.',
  toc: 'Contents: made for you from the chapter list, with page numbers in the PDF and preview. Word fills in page numbers when it updates the table; ebooks use their own contents page. Nothing to type here.',
  foreword: 'Foreword: an unnumbered section, listed in the contents.',
  prologue: 'Prologue: an unnumbered section, listed in the contents.',
  epilogue: 'Epilogue: an unnumbered section, listed in the contents.',
  afterword: 'Afterword: an unnumbered section, listed in the contents.',
  acknowledgments: 'Acknowledgments: an unnumbered section, listed in the contents.',
  about: 'About the author: an unnumbered section, listed in the contents.',
  alsoby: 'Also by: list your other books, one per paragraph.'
}
$('#ctitle').addEventListener('input', (e) => {
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  ch.title = (e.target as HTMLInputElement).value
  projectChanged()
  renderTree()
  syncSceneHead()
  schedule()
})
$('#cslug').addEventListener('input', (e) => {
  const ch = chapterOf(cur.chapter)
  const sc = data?.scenes[cur.scene]
  if (!ch || !sc) return
  const did = setTime(ch, sc, (e.target as HTMLInputElement).value)
  if (did.scene) {
    dirtyScenes.add(sc.id)
    scheduleSave()
  }
  if (did.project) projectChanged()
  schedule()
})
$('#chead').addEventListener('input', (e) => {
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  ch.head = (e.target as HTMLInputElement).value
  projectChanged()
  schedule()
})
$('#cnum').addEventListener('change', (e) => {
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  const on = (e.target as HTMLInputElement).checked
  const apply = (): void => {
    setNumbered(ch, on)
    projectChanged()
    renderTree()
    syncSceneHead()
    schedule(50)
  }
  // A number typed in the title would print twice, so it goes; Ctrl+Z brings it back.
  if (!on || !typedNumber(ch.title)) return apply()
  const was = ch.title.trim()
  void structural('number chapter', apply)
  toast(`The chapter is numbered now, so “${was}” ${ch.title.trim() ? `became “${ch.title.trim()}”` : 'now follows its place in the book'}. Ctrl+Z undoes it.`, undoStruct)
})
/** A part's page with no name, and nothing on it but empty paragraphs. */
const blankPart = (p: ChapterEntry): boolean =>
  !p.title.trim() &&
  p.scenes.every(({ id }) => {
    const s = data!.scenes[id]
    return !!s && !s.unreadable && !s.comments.length && (s.doc.content || []).every((n) => n.type === 'paragraph' && !n.content?.length)
  })
const breakChanged = (): void => {
  const ch = chapterOf(cur.chapter)
  if (!ch || !isPart(ch)) return
  const on = $<HTMLInputElement>('#cbreak').checked
  const same = on && isBreak(ch) && $<HTMLInputElement>('#csame').checked
  void structural(on ? 'change the intermission' : 'make it a part', async () => {
    const did = setBreak(
      P().binder,
      ch,
      !on ? 'part' : same ? 'samePart' : 'break',
      () => {
        const part = newChapter('', [])
        part.scenes.push(addSceneFile())
        part.kind = 'unnumbered'
        part.matter = 'part'
        return part
      },
      blankPart
    )
    if (did.removed) await dropScenes(did.removed)
    afterBinderChange()
    if (did.added) toast(`The chapters after the intermission are in a new part, ${chapterName(did.added)}.`, undoStruct)
    else if (did.before) toast(`The intermission is now just before ${chapterName(did.before)}.`, undoStruct)
    else if (did.removed) toast('The part after it had no name or text, so it was removed. Its chapters stay in the book.', undoStruct)
  })
}
$('#cbreak').addEventListener('change', breakChanged)
$('#csame').addEventListener('change', breakChanged)
$('#stitle').addEventListener('input', (e) => {
  const sc = data?.scenes[cur.scene]
  if (!sc) return
  sc.title = (e.target as HTMLInputElement).value
  dirtyScenes.add(sc.id)
  scheduleSave()
  renderTree()
})
/* ---------- planning details and the Plan view ---------- */

const characterNames = (): string[] => {
  if (!data) return []
  const lists = P().glossaries.filter((g) => /^characters?$/i.test(g.name.trim()))
  const ids = new Set((lists.length ? lists : P().glossaries.slice(0, 1)).map((g) => g.id))
  return Object.values(data.entries)
    .filter((e) => ids.has(e.list) && e.name.trim())
    .map((e) => e.name.trim())
}
const plan = initPlan({
  data: () => data,
  structural: (label, fn) => structural(label, fn),
  sceneChanged: (id) => {
    dirtyScenes.add(id)
    scheduleSave()
    renderTree()
    if (id === cur.scene && data?.scenes[id]) (syncSceneInfo(data.scenes[id]), refreshGhost())
  },
  projectChanged: () => {
    projectChanged()
    renderTree()
  },
  binderChanged: () => afterBinderChange(),
  openScene: (id) => {
    if (app.classList.contains('pages')) setMode('both')
    openScene(id, 0)
    view?.focus()
  },
  chapterName: (ch) => chapterName(ch),
  ownTitle: own,
  povNames: characterNames,
  esc,
  toast: (t) => toast(t),
  newScene: (status) => {
    const ref = addSceneFile()
    data!.scenes[ref.id].status = status
    return ref
  },
  dropScene: (id) => {
    dirtyScenes.delete(id)
    states.delete(id)
    delete data!.scenes[id]
    void api.trashScene(id).catch(fail('Couldn’t move a scene to trash'))
  },
  chapterChanged: () => {
    projectChanged()
    renderTree()
    syncSceneHead()
    schedule()
  },
  openChapterPlan: (id) => chapterPlan.open(id),
  undoStructure: (redoIt) => (redoIt ? redoStruct() : undoStruct())
})
/** Chapters that get a plan: the story's, with prologue and epilogue, not the title page and the like. */
const planChapters = (): ChapterEntry[] => (data ? P().binder.filter((ch) => !ch.matter || ch.matter === 'prologue' || ch.matter === 'epilogue') : [])
const chapterPlan = initChapterPlan({
  data: () => data,
  currentChapter: () => cur.chapter,
  chapterName: (ch) => chapterName(ch),
  ownTitle: own,
  planChapters,
  layout: () => schedule(50),
  // A pinned Reference panel steps aside (and stays pinned for next time).
  closeOthers: () => panel('refp', false),
  esc,
  toast: (t) => toast(t)
})
onPlans((id, outside) => {
  refreshGhost()
  if (outside && plan.isOpen()) plan.render()
})
$('#chplanb').onclick = (): void => {
  if (chapterPlan.isOpen() && !chapterView) return chapterPlan.close()
  chapterPlan.open(chapterView || cur.chapter)
  chapterPlan.focusText()
}
function syncSceneInfo(sc: SceneFile): void {
  const opt = (v: string, t: string, cur: string): string => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`
  $('#sstatus').innerHTML = STATUSES.map((s) => opt(s.id, s.label, sc.status)).join('')
  $('#slabel').innerHTML = opt('', 'No label', sc.label || '') + (P().labels ?? []).map((l) => opt(l.id, l.name || 'Untitled label', sc.label || '')).join('')
  const pov = $<HTMLInputElement>('#spov')
  if (document.activeElement !== pov) pov.value = sc.pov || ''
  if (document.activeElement !== pov) {
    const names = [...new Set([...characterNames(), ...Object.values(data!.scenes).map((s) => s.pov || '').filter(Boolean)])].sort((a, b) => a.localeCompare(b))
    $('#planpov').innerHTML = names.map((n) => `<option value="${esc(n)}">`).join('')
  }
}
function sceneInfoInput(f: 'status' | 'pov' | 'label', v: string): void {
  const sc = data?.scenes[cur.scene]
  if (!sc || sc.unreadable) return
  if (f === 'status') sc.status = v as SceneStatus
  else if (f === 'pov') sc.pov = v.trim()
  else if (v) sc.label = v
  else delete sc.label
  dirtyScenes.add(sc.id)
  scheduleSave()
  renderTree()
  plan.render()
}
$('#sstatus').addEventListener('change', (e) => sceneInfoInput('status', (e.target as HTMLSelectElement).value))
$('#slabel').addEventListener('change', (e) => sceneInfoInput('label', (e.target as HTMLSelectElement).value))
$('#spov').addEventListener('input', (e) => sceneInfoInput('pov', (e.target as HTMLInputElement).value))
function togglePlan(): void {
  if (!data) return
  if (plan.isOpen()) plan.close()
  else {
    closePanels()
    plan.open()
  }
}
$('#bplan').onclick = (): void => togglePlan()
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && plan.isOpen() && !document.querySelector('dialog[open]') && !$('.setup.open:not(#cplp)')) plan.close()
})

for (const id of ['#ctitle', '#cslug', '#chead', '#stitle', '#spov']) {
  $(id).addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') {
      e.preventDefault()
      view?.focus()
    }
  })
}

/* ---------- toolbar ---------- */

const run = (cmd: (s: EditorState, d?: EditorView['dispatch']) => boolean): void => {
  const v = pane()?.v
  if (!v) return
  cmd(v.state, v.dispatch)
  v.focus()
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
// In a narrow window the tools scroll sideways. A plain mouse wheel scrolls
// them too, and the faded edge shows which side has more.
const tools = $('.tools')
const toolEdges = (): void => {
  const max = tools.scrollWidth - tools.clientWidth
  tools.classList.toggle('more-l', tools.scrollLeft > 1)
  tools.classList.toggle('more-r', tools.scrollLeft < max - 1)
}
for (const el of [tools, $('#bar')]) {
  el.addEventListener('wheel', (e) => {
    if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || el.scrollWidth <= el.clientWidth) return
    // The tools take the wheel first; the bar only when they can't move.
    if (el !== tools && tools.contains(e.target as Node) && tools.scrollWidth > tools.clientWidth) return
    el.scrollLeft += e.deltaY
    e.preventDefault()
  }, { passive: false })
}
tools.addEventListener('scroll', toolEdges, { passive: true })
new ResizeObserver(toolEdges).observe(tools)
// Keyboard focus on a hidden tool brings it into view.
tools.addEventListener('focusin', (e) => (e.target as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' }))
$<HTMLSelectElement>('#blk').addEventListener('change', (e) => run(setBlock((e.target as HTMLSelectElement).value as BlockKind)))
$('#ipb').onclick = (): void => run(insertPageBreak)

/* ---------- pictures ---------- */

/** Ask for a picture file; it is copied into the book's images folder. */
async function pickImage(): Promise<string | null> {
  const r = await api.addImage().catch(fail('Couldn’t add the picture'))
  if (!r) return null
  setImage(r.name, r.data)
  return r.name
}
async function insertPicture(): Promise<void> {
  if (!view || !data || locked() || chapterView) return
  const name = await pickImage()
  if (!name || !view) return
  const st = view.state
  const node = schema.nodes.image.create({ src: name, size: 100 })
  const sel = st.selection
  const $from = sel.$from
  const tr = st.tr
  let pos: number
  // In an empty paragraph the picture takes its place; otherwise it goes after the paragraph (or the selected block).
  if (!(sel instanceof NodeSelection) && $from.depth === 1 && !$from.parent.content.size) {
    pos = $from.before(1)
    tr.replaceWith(pos, $from.after(1), node)
  } else {
    pos = sel instanceof NodeSelection ? sel.to : $from.depth ? $from.after(1) : $from.pos
    tr.insert(pos, node)
  }
  tr.setSelection(NodeSelection.create(tr.doc, pos))
  view.dispatch(tr.scrollIntoView())
  view.focus()
}
$('#iimg').onclick = (): void => void insertPicture()

/* ---------- notes ---------- */

const NOTE_WHERE: Record<string, string> = { foot: 'at the foot of the page', chapter: 'at the end of the chapter', book: 'at the end of the book' }
const selNote = (): { pos: number; node: PMNode } | null => {
  const sel = view?.state.selection
  return sel instanceof NodeSelection && sel.node.type === schema.nodes.note ? { pos: sel.from, node: sel.node } : null
}
/** Add a note at the cursor and put the cursor in the note bar to type its words. */
function insertNote(): void {
  if (!view || !data || locked() || chapterView) return
  const st = view.state
  if (!st.selection.$from.parent.inlineContent) return void toast('Put the cursor in the text where the note mark goes.')
  const pos = st.selection.to
  const tr = st.tr.insert(pos, schema.nodes.note.create({ text: '' }))
  tr.setSelection(NodeSelection.create(tr.doc, pos))
  view.dispatch(tr.scrollIntoView())
  syncNoteBar()
  $<HTMLTextAreaElement>('#ntext').focus()
}
function syncNoteBar(): void {
  const nt = selNote()
  const opening = !!nt && $('#notebar').hidden
  $('#notebar').hidden = !nt
  if (!nt || !view) return
  let n = 0
  view.state.doc.nodesBetween(0, nt.pos + 1, (node) => {
    if (node.type === schema.nodes.note) n++
  })
  $('#nlab').textContent = `Note ${n} · prints ${NOTE_WHERE[S().notes] || NOTE_WHERE.foot}`
  const ta = $<HTMLTextAreaElement>('#ntext')
  if (document.activeElement !== ta) ta.value = nt.node.attrs.text
  // The bar sits at the bottom of the window: keep the note's mark in sight above it.
  const mark = opening && view.nodeDOM(nt.pos)
  if (mark instanceof HTMLElement) {
    const under = mark.getBoundingClientRect().bottom + 12 - $('#notebar').getBoundingClientRect().top
    if (under > 0) $('.writer').scrollTop += under
  }
}
function setNoteText(text: string): void {
  const nt = selNote()
  if (!nt || !view) return
  const tr = view.state.tr.setNodeMarkup(nt.pos, null, { text })
  tr.setSelection(NodeSelection.create(tr.doc, nt.pos))
  view.dispatch(tr)
}
function leaveNote(): void {
  const nt = selNote()
  if (!nt || !view) return
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, nt.pos + 1)))
  view.focus()
}
$('#inote').onclick = (): void => insertNote()
$('#ntext').addEventListener('input', (e) => setNoteText((e.target as HTMLTextAreaElement).value.replace(/\s*\n\s*/g, ' ')))
$('#ntext').addEventListener('keydown', (e) => {
  const k = e as KeyboardEvent
  if (k.key === 'Escape' || (k.key === 'Enter' && !k.shiftKey)) {
    e.preventDefault()
    e.stopPropagation()
    leaveNote()
  }
})
$('#ndone').onclick = (): void => leaveNote()
$('#ndel').onclick = (): void => {
  const nt = selNote()
  if (!nt || !view) return
  view.dispatch(view.state.tr.delete(nt.pos, nt.pos + 1))
  view.focus()
}
$('#notebar').addEventListener('mousedown', (e) => {
  // Keep the note selected while using the bar's buttons.
  if ((e.target as HTMLElement).closest('button')) e.preventDefault()
})
const selImage = (): { pos: number; node: PMNode } | null => {
  const sel = view?.state.selection
  return sel instanceof NodeSelection && sel.node.type === schema.nodes.image ? { pos: sel.from, node: sel.node } : null
}
function syncImageBar(): void {
  const im = selImage()
  $('#imgbar').hidden = !im
  if (!im) return
  const sizeSel = $<HTMLSelectElement>('#imsize')
  sizeSel.value = String(im.node.attrs.size)
  if (sizeSel.value !== String(im.node.attrs.size)) sizeSel.value = '100'
  sizeSel.disabled = im.node.attrs.page
  $<HTMLInputElement>('#impage').checked = im.node.attrs.page
  $('#imfillw').hidden = !im.node.attrs.page
  $<HTMLInputElement>('#imfill').checked = im.node.attrs.fill
  const cap = $<HTMLInputElement>('#imcap')
  if (document.activeElement !== cap) cap.value = im.node.attrs.caption
}
function setImageAttrs(a: Record<string, unknown>, refocus = true): void {
  const im = selImage()
  if (!im || !view) return
  const tr = view.state.tr.setNodeMarkup(im.pos, null, { ...im.node.attrs, ...a })
  tr.setSelection(NodeSelection.create(tr.doc, im.pos))
  view.dispatch(tr)
  if (refocus) view.focus()
}
$('#imsize').addEventListener('change', (e) => setImageAttrs({ size: +(e.target as HTMLSelectElement).value }))
$('#impage').addEventListener('change', (e) => setImageAttrs({ page: (e.target as HTMLInputElement).checked }))
$('#imfill').addEventListener('change', (e) => {
  const fill = (e.target as HTMLInputElement).checked
  setImageAttrs({ fill })
  if (fill && data && !S().bleed) toast('To print to the very edge, a printer needs bleed. Turn it on in Book setup, under the margins.')
})
$('#imcap').addEventListener('input', (e) => setImageAttrs({ caption: (e.target as HTMLInputElement).value.replace(/\s*\n\s*/g, ' ') }, false))
$('#imcap').addEventListener('keydown', (e) => {
  if ((e as KeyboardEvent).key === 'Enter') {
    e.preventDefault()
    view?.focus()
  }
})
$('#imgbar').addEventListener('mousedown', (e) => {
  // Keep the picture selected while using the bar's buttons and lists.
  if ((e.target as HTMLElement).closest('button')) e.preventDefault()
})
$('#imdel').onclick = (): void => {
  const im = selImage()
  if (!im || !view) return
  view.dispatch(view.state.tr.delete(im.pos, im.pos + im.node.nodeSize))
  view.focus()
}
function syncChapterImage(): void {
  const ch = chapterOf(cur.chapter)
  $('#chimgrow').hidden = !ch || !!matterInfo(ch.matter)?.plain
  $('#chimgx').hidden = !ch?.image
  $('#chimg').textContent = ch?.image ? (getImage(ch.image) ? 'Change chapter picture…' : 'Chapter picture missing: choose again…') : 'Chapter picture…'
}
$('#chimg').onclick = async (): Promise<void> => {
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  const name = await pickImage()
  if (!name) return
  await structural('chapter picture', () => {
    ch.image = name
    projectChanged()
    syncChapterImage()
    schedule(50)
  })
}
$('#chimgx').onclick = (): void => {
  const ch = chapterOf(cur.chapter)
  if (!ch?.image) return
  void structural('remove chapter picture', () => {
    delete ch.image
    projectChanged()
    syncChapterImage()
    schedule(50)
  })
}
function syncCover(): void {
  if (!data) return
  const c = P().cover
  $('#xcoverx').hidden = !c
  $('#xcover').textContent = c ? 'Change ebook cover…' : 'Ebook cover…'
  const info = c ? getImage(c) : undefined
  $('#xcovern').textContent = !c
    ? 'The ebook has no cover picture yet. Stores usually want at least 1600 × 2560 pixels.'
    : info
      ? `Cover: ${info.w} × ${info.h} pixels.${info.w && info.h && (info.w < 1600 || info.h < 2560) ? ' Stores usually want at least 1600 × 2560.' : ''}`
      : 'The cover picture’s file is missing from the book’s images folder.'
}
$('#xcover').onclick = async (): Promise<void> => {
  const name = await pickImage()
  if (!name || !data) return
  await structural('cover', () => {
    P().cover = name
    projectChanged()
    syncCover()
  })
}
$('#xcoverx').onclick = (): void => {
  if (!data?.project.cover) return
  void structural('remove cover', () => {
    delete P().cover
    projectChanged()
    syncCover()
  })
}
$('#bundo').onclick = (): void => undoAny()
$('#bredo').onclick = (): void => redoAny()
$('#isplit').onclick = (): void => splitScene()

const speak = initSpeak({
  view: () => view,
  scene: () => cur.scene,
  nextScene: () => {
    const list = P().binder.filter((c) => !matterInfo(c.matter)?.plain || isPart(c)).flatMap((c) => c.scenes.map((s) => s.id))
    const order = bookSceneOrder()
    const at = order.indexOf(cur.scene)
    const next = order.slice(at + 1).find((id) => list.includes(id) && data!.scenes[id] && !data!.scenes[id].unreadable && sceneWords(data!.scenes[id]))
    if (!next) return false
    openScene(next, 0)
    return true
  },
  toast: (m) => toast(m),
  esc
})
const thesaurus = initThesaurus({ view: () => pane()?.v ?? null, locked: () => locked(pane()?.id), toast: (m) => toast(m), esc })
$('#bthes').onclick = (): void => thesaurus.open()
// A right click puts the cursor where it lands, so the menu's Thesaurus is for that word.
const cursorHere = (which: () => EditorView | null) => (e: MouseEvent): void => {
  const v = which()
  const at = v?.posAtCoords({ left: e.clientX, top: e.clientY })
  if (!v || !at || (at.pos >= v.state.selection.from && at.pos <= v.state.selection.to)) return
  v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.doc.resolve(at.pos))))
}
$('#ed').addEventListener('contextmenu', cursorHere(() => view))
$('#ed2').addEventListener('contextmenu', cursorHere(() => view2))
const review = initReview({
  data: () => data,
  open: () => {
    const scene = sceneNow()
    return view && scene && !chapterView && !locked() ? { scene, state: view.state } : null
  },
  sceneOrder: () => bookSceneOrder(),
  go: (id, from, to) => {
    if (id !== cur.scene || chapterView) openScene(id)
    if (!view) return
    const size = view.state.doc.content.size
    const at = (p: number) => view!.state.doc.resolve(Math.min(size, p))
    view.dispatch(view.state.tr.setSelection(TextSelection.between(at(from), at(to))).scrollIntoView())
    view.focus()
  },
  setDoc: (id, doc, history) => setSceneDoc(id, doc, { history }),
  structural: (label, fn, docsFor) => structural(label, fn, docsFor),
  projectChanged: () => projectChanged(),
  toast: (m, u) => toast(m, u),
  undoStructure: undoStruct
})
function syncToolbar(): void {
  if (!view) return
  const st = (pane()?.v ?? view).state
  $<HTMLSelectElement>('#blk').value = blockKind(st)
  for (const b of $$('.tools [data-mark]')) b.classList.toggle('on', markActive(st, schema.marks[b.dataset.mark!]))
  const node = st.selection.$from.parent
  const al = (node.attrs && (node.attrs.align as string)) || ''
  for (const b of $$('.tools [data-al]')) b.classList.toggle('on', b.dataset.al === al)
  syncImageBar()
  syncNoteBar()
  review.sync()
  $<HTMLButtonElement>('#bundo').disabled = !canUndo()
  $<HTMLButtonElement>('#bredo').disabled = !canRedo()
}

/* ---------- binder ---------- */

const open: Record<string, boolean> = {}
/** The scene's colour label from the Plan view, as a dot in the sidebar. */
function labelDot(id: string): string {
  const l = data?.scenes[id]?.label ? P().labels?.find((x) => x.id === data!.scenes[id].label) : undefined
  return l ? `<i class="lab" style="background:${esc(l.color)}" title="${esc(l.name)}"></i>` : ''
}
/** The mouse button is down on a sidebar row. Replacing the rows then would lose the click or the drag, so a redraw waits. */
let treeHeld = false
let treeStale = false
function releaseTree(): void {
  treeHeld = false
  if (treeStale) renderTree()
}
function renderTree(): void {
  if (!data) return
  treeStale = treeHeld
  if (treeHeld) return
  const total = bookWordCount(data)
  $('#gwords').textContent = total.toLocaleString()
  const target = +P().target || 0
  $('#gsub').textContent = target ? `words of ${target.toLocaleString()} goal · ${Math.round((total / target) * 100)}%` : 'words'
  $('#gbar').style.width = target ? Math.min(100, (total / target) * 100) + '%' : '0'
  goalsCount(total)
  const nums = numbers()
  const parts = partsOf(P().binder)
  const wordsIn = (c: ChapterEntry): number => c.scenes.reduce((a, s) => a + sceneWords(data!.scenes[s.id]), 0)
  // The rows are made anew: keep the keyboard on the one it was on.
  const at = document.activeElement?.closest<HTMLElement>('#tree .row')
  $('#tree').innerHTML = P()
    .binder.map((c, ci) => {
      if (isBreak(c)) {
        const part = parts.get(c.id)
        if (part && open[part.id] === false) return ''
        const name = partName(undefined, c.title, S().partLabel)
        return `<li role="none"${part ? ' class="inpart"' : ''}><div class="row ch part brk" role="treeitem" aria-level="${part ? 2 : 1}" draggable="true" data-c="${esc(c.id)}" tabindex="0"><span class="tw"></span><span class="nm">${esc(name)}</span><span class="wc">${wordsIn(c).toLocaleString()}</span><button class="del" data-del-c="${esc(c.id)}" title="Remove intermission" aria-label="Remove intermission">×</button></div></li>`
      }
      if (isPart(c)) {
        const isOpen = open[c.id] !== false
        const words = P().binder.slice(ci, partEnd(P().binder, ci)).reduce((a, x) => a + wordsIn(x), 0)
        const name = partName(nums.get(c.id), c.title, S().partLabel)
        return `<li role="none"><div class="row ch part" role="treeitem" aria-level="1" aria-expanded="${isOpen}" draggable="true" data-c="${esc(c.id)}" tabindex="0"><button class="tw" data-tw="${esc(c.id)}" aria-label="${isOpen ? 'Hide' : 'Show'} chapters">${isOpen ? '▾' : '▸'}</button><span class="nm">${esc(name)}</span><span class="wc">${words.toLocaleString()}</span><button class="del" data-del-c="${esc(c.id)}" title="Remove part (its chapters stay)" aria-label="Remove part">×</button></div></li>`
      }
      const part = parts.get(c.id)
      if (part && open[part.id] === false) return ''
      const words = wordsIn(c)
      const isOpen = open[c.id] !== false
      const num = c.kind === 'chapter' && own(c) ? `${nums.get(c.id)}. ` : ''
      const mi = matterInfo(c.matter)
      const name = mi?.plain ? mi.label : titleShown(c)
      return (
        `<li role="none"${part ? ' class="inpart"' : ''}><div class="row ch" role="treeitem" aria-level="${part ? 2 : 1}" aria-expanded="${isOpen}" draggable="true" data-c="${esc(c.id)}" tabindex="0"><button class="tw" data-tw="${esc(c.id)}" aria-label="${isOpen ? 'Hide' : 'Show'} scenes">${isOpen ? '▾' : '▸'}</button><span class="nm">${esc(num + name)}</span><span class="wc">${words.toLocaleString()}</span><button class="del" data-del-c="${esc(c.id)}" title="Delete chapter" aria-label="Delete chapter">×</button></div>` +
        (isOpen
          ? c.scenes
              .map(
                (s, si) =>
                  `<div class="row scn${data!.scenes[s.id]?.status === 'outline' ? ' todo' : ''}" role="treeitem" aria-level="${part ? 3 : 2}" draggable="true" data-c="${esc(c.id)}" data-s="${esc(s.id)}" tabindex="0">${labelDot(s.id)}<span class="nm">${esc(sceneLabel(data!.scenes[s.id], si))}</span><span class="wc">${sceneWords(data!.scenes[s.id]).toLocaleString()}</span><button class="del" data-del-s="${esc(s.id)}" title="Delete scene" aria-label="Delete scene">×</button></div>`
              )
              .join('')
          : '') +
        '</li>'
      )
    })
    .join('')
  treeCur()
  syncSecond()
  if (at) focusRow(at.dataset.c!, at.dataset.s || null)
}
function treeCur(): void {
  $$('#tree .row').forEach((r) => (r.classList.remove('cur'), r.setAttribute('aria-selected', 'false')))
  const row =
    (!chapterView && document.querySelector(`#tree .row.scn[data-s="${cssq(cur.scene)}"]`)) || document.querySelector(`#tree .row.ch[data-c="${cssq(cur.chapter)}"]`) || document.querySelector(`#tree .row.part[data-c="${cssq(partsOf(P().binder).get(cur.chapter)?.id || '')}"]`)
  row?.classList.add('cur')
  row?.setAttribute('aria-selected', 'true')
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
  if (drawer) setDrawer(false)
  if (app.classList.contains('pages')) setMode('both')
  if (r.dataset.s && e.shiftKey) return openSecond(r.dataset.s)
  if (r.dataset.s) openScene(r.dataset.s, 0)
  // A part has only its page's text, so it opens to write in, not to read.
  else if (r.classList.contains('part')) openScene(chapterOf(r.dataset.c!)!.scenes[0].id, 0)
  else openChapter(r.dataset.c!)
})

/* ---------- whole chapter, read only ---------- */

/** Show a whole chapter, every scene in order, read only. The editor keeps its first scene underneath. */
function openChapter(chId: string): void {
  const ch = chapterOf(chId)
  if (!data || !view || !ch) return
  const first = ch.scenes.find((s) => data!.scenes[s.id])?.id
  // The editor underneath holds the chapter's first scene, so the heading fields and
  // anything that reads the open scene stay consistent. An empty chapter keeps the old scene.
  if (first && first !== cur.scene) openScene(first, 0)
  cur.chapter = ch.id
  setChapterView(ch.id)
  syncSceneHead()
  treeCur()
  $('.writer').scrollTop = 0
}
function setChapterView(chId: string): void {
  chapterView = chId
  app.classList.toggle('chview', !!chId)
  $('#chv').hidden = !chId
  $('#chnote').hidden = !chId
  if (chId) renderChapterView()
  else $('#chv').innerHTML = ''
  wordsFoot()
}
function renderChapterView(): void {
  if (!data || !chapterView) return
  const ch = chapterOf(chapterView)
  if (!ch) return void setChapterView('')
  const host = $('#chv')
  const { blocks, refs } = bookBlocks(data, document, { chapters: [ch.id] })
  const pm = document.createElement('div')
  pm.className = 'ProseMirror'
  const many = ch.scenes.length > 1
  const label = (sid: string): HTMLButtonElement => {
    const si = ch.scenes.findIndex((s) => s.id === sid)
    const b = document.createElement('button')
    b.className = 'chv-sc'
    b.dataset.s = sid
    b.title = 'Edit this scene'
    b.textContent = sceneLabel(data!.scenes[sid], si)
    return b
  }
  if (many && ch.scenes[0]) pm.append(label(ch.scenes[0].id))
  const opens = timeOf(ch, data.scenes[ch.scenes[0]?.id]).trim()
  if (opens) {
    const p = document.createElement('p')
    p.className = 'slug'
    p.textContent = opens
    pm.append(p)
  }
  blocks.forEach((el, i) => {
    const ref = refs[i]
    if (el.tagName === 'H1') return
    if (el.tagName === 'HR' && el.classList.contains('sb')) {
      const o = document.createElement('p')
      o.className = 'chv-orn'
      o.textContent = S().orn || '*'
      pm.append(o)
      if (ref.scene) pm.append(label(ref.scene))
      return
    }
    if (ref.scene) {
      el.dataset.s = ref.scene
      el.dataset.i = String(ref.index)
    }
    pm.append(el)
  })
  for (const s of ch.scenes) {
    const sc = data.scenes[s.id]
    if (sc?.unreadable) {
      const p = document.createElement('p')
      p.className = 'al-c'
      p.textContent = `(The file for “${sceneLabel(sc, 0)}” couldn’t be read.)`
      pm.querySelector(`.chv-sc[data-s="${cssq(s.id)}"]`)?.after(p)
    }
  }
  if (!ch.scenes.length) {
    const p = document.createElement('p')
    p.textContent = 'This chapter has no scenes yet.'
    pm.append(p)
  }
  host.replaceChildren(pm)
}
$('#chv').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('.chv-sc') as HTMLElement | null
  if (b) openScene(b.dataset.s!, 0)
})
$('#chv').addEventListener('dblclick', (e) => {
  const el = (e.target as HTMLElement).closest('[data-s][data-i]') as HTMLElement | null
  if (!el || !view) return
  window.getSelection()?.removeAllRanges()
  openScene(el.dataset.s!, +el.dataset.i!)
  view.focus()
})
$('#tree').addEventListener('keydown', (ev) => {
  const e = ev as KeyboardEvent
  const t = e.target as HTMLElement
  if (!t.classList.contains('row')) return
  const rows = $$('#tree .row')
  const at = rows.indexOf(t)
  const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
  if (e.key === 'Enter') t.click()
  else if (step && e.altKey && e.shiftKey) moveByKey(t, step)
  else if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  else if (step) rows[at + step]?.focus()
  else if (e.key === 'Home') rows[0].focus()
  else if (e.key === 'End') rows.at(-1)!.focus()
  else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !t.dataset.s) {
    open[t.dataset.c!] = e.key === 'ArrowRight'
    renderTree()
    focusRow(t.dataset.c!, null)
  } else if (e.key === 'ArrowLeft') focusRow(t.dataset.c!, null)
  else return
  e.preventDefault()
})
const treeRow = (c: string, s: string | null): HTMLElement | null => document.querySelector(s ? `#tree .row.scn[data-s="${cssq(s)}"]` : `#tree .row.ch[data-c="${cssq(c)}"]`)
const focusRow = (c: string, s: string | null): void => treeRow(c, s)?.focus()

/** Alt+Shift+Up or Down on a row: the same moves as dragging it, one place at a time. */
function moveByKey(row: HTMLElement, step: number): void {
  const c = row.dataset.c!
  const s = row.dataset.s || null
  const B = P().binder
  let to: HTMLElement | null = null
  let k: 'before' | 'after' | 'into' = step < 0 ? 'before' : 'after'
  if (s) {
    const own = chapterOf(c)!.scenes
    const beside = own[own.findIndex((x) => x.id === s) + step]
    if (beside) to = treeRow(c, beside.id)
    else {
      // Past the first or last scene: on into the chapter before or after.
      const chapters = B.filter((x) => !isPart(x))
      const next = chapters[chapters.findIndex((x) => x.id === c) + step]
      const first = step > 0 ? next?.scenes[0] : undefined
      to = next ? ((first && treeRow(next.id, first.id)) ?? treeRow(next.id, null)) : null
      k = first && to?.dataset.s ? 'before' : 'into'
    }
  } else {
    const i = B.findIndex((x) => x.id === c)
    const inPart = partsOf(B)
    // A part moves with its chapters, past another part or a chapter that is in none.
    const next = startsPart(B[i])
      ? step > 0
        ? B[partEnd(B, i)]
        : B[i - 1] && (inPart.get(B[i - 1].id) ?? B[i - 1])
      : B[i + step]
    to = next ? treeRow(next.id, null) : null
  }
  if (to) void structural(s ? 'move scene' : 'move chapter', () => moveInBinder({ c, s }, to, k)).then(() => focusRow(c, s))
}

// Drag and drop. The binder is replaced wholesale, so one undo restores it.
let drag: { c: string; s: string | null } | null = null
const clearDrop = (): void => $$('#tree .row').forEach((r) => r.classList.remove('drop-before', 'drop-after', 'drop-into'))
function dropKind(r: HTMLElement, e: DragEvent): 'before' | 'after' | 'into' | null {
  if (!drag) return null
  const lower = e.clientY > r.getBoundingClientRect().top + r.offsetHeight / 2
  const part = r.classList.contains('part')
  // A part moves with its chapters, so it can only go between parts, or among chapters that are in none.
  if (drag.s === null && startsPart(chapterOf(drag.c)) && partsOf(P().binder).has(r.dataset.c!)) return null
  // A part's page is not a chapter: it takes no scenes.
  if (drag.s !== null && part) return null
  if (drag.s === null) return r.classList.contains('ch') ? (lower ? 'after' : 'before') : null
  if (r.classList.contains('ch')) return 'into'
  return lower ? 'after' : 'before'
}
$('#tree').addEventListener('mousedown', (e) => (treeHeld = e.button === 0))
// After the click that follows it. A drag ends with dragend instead.
document.addEventListener('mouseup', () => treeHeld && setTimeout(releaseTree), true)
// In case the button came up where the page couldn't hear it.
document.addEventListener('mousemove', (e) => treeHeld && !e.buttons && releaseTree())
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
  releaseTree()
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
  treeHeld = false
  // Worked out while `drag` still says what is being dropped.
  const k = r && dropKind(r, e)
  clearDrop()
  drag = null
  if (!r || !d || !data || !k) return
  void structural(d.s === null ? 'move chapter' : 'move scene', () => moveInBinder(d, r, k))
})
function moveInBinder(d: { c: string; s: string | null }, r: HTMLElement, k: 'before' | 'after' | 'into'): boolean {
  const before = JSON.stringify(P().binder)
  const B = P().binder
  if (d.s === null) {
    if (r.dataset.c === d.c) return false
    const from = B.findIndex((c) => c.id === d.c)
    const whole = startsPart(B[from])
    const moved = B.splice(from, whole ? partEnd(B, from) - from : 1)
    let to = B.findIndex((c) => c.id === r.dataset.c)
    if (to < 0) to = B.length
    // After a part: another part goes after its last chapter, and so does a chapter when the part is folded; otherwise the chapter goes first in it.
    else if (k === 'after') to = isPart(B[to]) && (whole || open[B[to].id] === false) ? partEnd(B, to) : to + 1
    B.splice(to, 0, ...moved)
  } else {
    const src = chapterOf(d.c)!
    if (r.dataset.s === d.s) return false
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
  if (JSON.stringify(B) === before) return false
  afterBinderChange()
  toast('Moved. Ctrl+Z undoes it.', undoStruct)
  return true
}

function addSceneFile(): { id: string } {
  const s = newScene()
  data!.scenes[s.id] = s
  dirtyScenes.add(s.id)
  return { id: s.id }
}
function afterBinderChange(): void {
  if (chapterView) {
    if (!chapterOf(chapterView)) setChapterView('')
    else {
      openChapter(chapterView)
      projectChanged()
      renderTree()
      return void schedule(50)
    }
  }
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
  void structural('add chapter', addChapterNow)
}
function addChapterNow(): void {
  if (!data) return
  const idx = P().binder.findIndex((c) => c.id === cur.chapter)
  const ch = newChapter('', [])
  ch.scenes.push(addSceneFile())
  P().binder.splice(idx + 1, 0, ch)
  afterBinderChange()
  openScene(ch.scenes[0].id, 0)
  const t = $<HTMLInputElement>('#ctitle')
  t.focus()
  t.select()
}
/** Start a part of the book at the open chapter: it and the chapters after it, up to the next part, belong to the new part. */
function addPart(): void {
  if (!data) return
  void structural('add part', () => {
    const B = P().binder
    let at = B.findIndex((c) => c.id === cur.chapter)
    if (isPart(B[at])) at = partEnd(B, at)
    // Not inside the front or back matter.
    while (at < B.length && matterInfo(B[at].matter)?.side === 'front' && B[at].matter !== 'prologue') at++
    while (at > 0 && matterInfo(B[at - 1].matter)?.side === 'back') at--
    const ch = newChapter('', [])
    ch.kind = 'unnumbered'
    ch.matter = 'part'
    ch.scenes.push(addSceneFile())
    B.splice(at, 0, ch)
    afterBinderChange()
    openScene(ch.scenes[0].id, 0)
    $('#ctitle').focus()
  })
}
function addScene(): void {
  void structural('add scene', addSceneNow)
}
function addSceneNow(): void {
  if (!data) return
  const ch = chapterOf(cur.chapter)
  if (!ch) return
  if (isPart(ch)) return void toast(`${isBreak(ch) ? 'An intermission' : 'A part’s page'} has no scenes. Open a chapter, or add one with + Chapter.`)
  const idx = chapterView ? ch.scenes.length - 1 : ch.scenes.findIndex((s) => s.id === cur.scene)
  const ref = addSceneFile()
  ch.scenes.splice(idx + 1, 0, ref)
  afterBinderChange()
  openScene(ref.id, 0)
}
/** Move everything from the cursor onward into a new scene right after this one. */
function splitScene(): void {
  if (!view || !data) return
  if (locked()) return void toast('This scene’s file couldn’t be read, so it can’t be changed.')
  if (isPart(chapterOf(cur.chapter))) return void toast(`${isBreak(chapterOf(cur.chapter)) ? 'An intermission' : 'A part’s page'} can’t be split into scenes.`)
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
  const from = cur.scene
  void structural(
    'split scene',
    () => {
      const st = view!.state
      const tail = st.doc.slice(cut, st.doc.content.size).content
      const json = schema.node('doc', null, tail.size ? tail : Fragment.from(schema.node('paragraph'))).toJSON() as DocJSON
      // The scene starts at this paragraph now, so a tracked break before it is settled.
      if (json.content?.[0]?.attrs && readBrk(json.content[0].attrs.brk)) json.content[0].attrs.brk = ''
      // The cut is part of the structural step, not the scene's own typing history.
      const tr = st.tr.replace(cut, st.doc.content.size, cut === 0 ? new Slice(Fragment.from(schema.node('paragraph')), 0, 0) : Slice.empty)
      view!.dispatch(tr.setMeta('addToHistory', false))
      const ch = chapterOf(cur.chapter)!
      const s = newScene('', json)
      // The comments on the words that moved go with them.
      const moved = new Set<string>()
      tail.descendants((n) => n.marks.forEach((m) => void (m.type === schema.marks.comment && moved.add(m.attrs.id))))
      const old = data!.scenes[from]
      const stays = new Set<string>()
      view!.state.doc.descendants((n) => n.marks.forEach((m) => void (m.type === schema.marks.comment && stays.add(m.attrs.id))))
      // One whose words the cut goes through is on both sides, so both scenes show it.
      s.comments = old.comments.filter((c) => moved.has(c.id)).map((c) => (stays.has(c.id) ? { ...c } : c))
      old.comments = old.comments.filter((c) => stays.has(c.id) || !moved.has(c.id))
      data!.scenes[s.id] = s
      dirtyScenes.add(s.id)
      ch.scenes.splice(ch.scenes.findIndex((x) => x.id === from) + 1, 0, { id: s.id })
      afterBinderChange()
      openScene(s.id, 0)
      toast('Started a new scene at the cursor. Ctrl+Z puts it back.')
    },
    [from]
  )
}
function deleteScene(sid: string): Promise<void> {
  if (data && chapterOfScene(sid)?.scenes.length === 1) return deleteChapter(chapterOfScene(sid)!.id)
  return structural('delete scene', () => deleteSceneNow(sid))
}
async function deleteSceneNow(sid: string): Promise<boolean> {
  const ch = chapterOfScene(sid)
  if (!ch || !data) return false
  const sc = data.scenes[sid]
  const words = sceneWords(sc)
  const ok = await ask(`Delete the scene “${sceneLabel(sc, 0)}”${words ? ` (${words.toLocaleString()} words)` : ''}? Its file moves to the book’s trash folder, and Ctrl+Z brings it back.`, 'Delete')
  if (ok === null) return false
  ch.scenes = ch.scenes.filter((s) => s.id !== sid)
  await api.trashScene(sid).catch(fail('Couldn’t move the scene to trash'))
  dirtyScenes.delete(sid)
  states.delete(sid)
  delete data.scenes[sid]
  afterBinderChange()
  return true
}
function deleteChapter(cid: string): Promise<void> {
  return structural('delete chapter', () => deleteChapterNow(cid))
}
/** Move a chapter's scene files to the trash, once it is out of the binder. */
async function dropScenes(ch: ChapterEntry): Promise<void> {
  for (const s of ch.scenes) {
    await api.trashScene(s.id).catch(fail('Couldn’t move a scene to trash'))
    dirtyScenes.delete(s.id)
    states.delete(s.id)
    delete data!.scenes[s.id]
  }
}
async function deleteChapterNow(cid: string): Promise<boolean> {
  const ch = chapterOf(cid)
  if (!ch || !data) return false
  const words = ch.scenes.reduce((a, s) => a + sceneWords(data!.scenes[s.id]), 0)
  const ok = await ask(
    isPart(ch)
      ? `Remove ${chapterName(ch)}?${isBreak(ch) ? '' : ' Its chapters stay in the book.'}${words ? ` The text on its page (${words.toLocaleString()} words) moves to the book’s trash folder.` : ''}`
      : `Delete “${titleShown(ch)}” and its ${ch.scenes.length === 1 ? 'scene' : ch.scenes.length + ' scenes'}${words ? ` (${words.toLocaleString()} words)` : ''}? The scene files move to the book’s trash folder.`,
    isPart(ch) ? 'Remove' : 'Delete'
  )
  if (ok === null) return false
  P().binder = P().binder.filter((c) => c.id !== cid)
  await dropScenes(ch)
  if (!P().binder.length) {
    const c = newChapter('', [])
    c.scenes.push(addSceneFile())
    P().binder.push(c)
  }
  afterBinderChange()
  return true
}
/** Add a title page, dedication, contents page and so on, where books usually have it. */
function addMatter(kind: MatterKind): void {
  if (!data) return
  const existing = P().binder.find((c) => c.matter === kind)
  if (existing && (kind === 'title' || kind === 'toc' || kind === 'copyright')) {
    openScene(existing.scenes[0].id, 0)
    return void toast(`This book already has a ${matterInfo(kind)!.label.toLowerCase()}.`)
  }
  void structural('add ' + kind, () => {
    const mi = matterInfo(kind)!
    const book = { title: P().title, author: P().author }
    const ch = newChapter(mi.title(book), [])
    ch.kind = 'unnumbered'
    ch.matter = kind
    const text = mi.text(book, new Date().getFullYear())
    const sc = newScene('', text ? markupToDoc(text) : undefined)
    data!.scenes[sc.id] = sc
    dirtyScenes.add(sc.id)
    ch.scenes.push({ id: sc.id })
    P().binder.splice(matterIndex(P().binder, kind), 0, ch)
    afterBinderChange()
    openScene(sc.id, 0)
  })
}
$('#addmatter').innerHTML =
  '<option value="">+ Front or back matter…</option>' +
  (['front', 'back'] as const)
    .map((side) => `<optgroup label="${side === 'front' ? 'Front matter' : 'Back matter'}">${MATTER.filter((m) => m.side === side).map((m) => `<option value="${m.kind}">${esc(m.label)}</option>`).join('')}</optgroup>`)
    .join('')
$<HTMLSelectElement>('#addmatter').addEventListener('change', (e) => {
  const sel = e.target as HTMLSelectElement
  const k = sel.value as MatterKind
  sel.value = ''
  if (k) addMatter(k)
})
$('#addpart').onclick = addPart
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
  if (view2 && second && second !== cur.scene) view2.dispatch(view2.state.tr.setMeta(glossaryKey, matcher))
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
        `<li><div class="row gl-list" data-g="${esc(g.id)}" tabindex="0"><button class="tw" data-gtw="${esc(g.id)}" aria-label="${isOpen ? 'Hide' : 'Show'} entries">${isOpen ? '▾' : '▸'}</button><span class="nm">${esc(g.name)}</span>${g.series ? '<span class="stag" title="Shared with every book in the series">series</span>' : ''}<span class="wc">${list.length}</span><button class="add" data-gadd="${esc(g.id)}" title="Add to ${esc(g.name)}" aria-label="Add to ${esc(g.name)}">+</button><button class="ren" data-gren="${esc(g.id)}" title="Rename list" aria-label="Rename list">✎</button><button class="del" data-gdel="${esc(g.id)}" title="Delete list" aria-label="Delete list">×</button></div>` +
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
  if (on && chapterPlan.isOpen()) chapterPlan.close()
  if (on) panel('refp', true)
  schedule(50)
}
function showRef(): void {
  if (chapterPlan.isOpen()) chapterPlan.close()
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
  $('#rentryhd').hidden = true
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
  let e: GlossaryEntry | undefined
  void structural('add glossary entry', () => void (e = addEntryNow(list, name)))
  return e
}
function addEntryNow(list: string, name: string): GlossaryEntry | undefined {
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
  const ws = window.getSelection()
  const v = pane()?.v
  const inChv = !!chapterView && !!ws && ws.rangeCount > 0 && $('#chv').contains(ws.anchorNode)
  const sel = inChv
    ? ws!.toString().trim()
    : v?.hasFocus()
      ? v.state.doc.textBetween(v.state.selection.from, v.state.selection.to, ' ').trim()
      : ''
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
  void structural('rename list', () => void (g.name = name.trim()))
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
  void structural('add list', () => void P().glossaries.push({ id: newId(), name: name.trim() }))
  projectChanged()
  renderGlossary()
  syncEntryLists()
  renderRef()
}
function deleteList(id: string): Promise<void> {
  return structural('delete list', () => deleteListNow(id))
}
async function deleteListNow(id: string): Promise<boolean | void> {
  const g = P().glossaries.find((x) => x.id === id)
  if (!g) return
  const list = entriesIn(id)
  if (P().glossaries.length === 1 && list.length) return void toast('Add another list first: entries need a list to belong to.')
  const ok = await ask(
    (list.length
      ? `Delete the list “${g.name}” and its ${list.length} ${list.length === 1 ? 'entry' : 'entries'}? Their files move to the ${g.series ? 'series' : 'book’s'} trash folder.`
      : `Delete the empty list “${g.name}”?`) + (g.series ? ' It is shared with the series, so it goes from every book in the series.' : ''),
    'Delete'
  )
  if (ok === null) return false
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
  dropEntry(id)
}
/** Take an entry out of the window; its file is in the trash already. */
function dropEntry(id: string): void {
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
  $('#rentryhd').hidden = false
  refp.scrollTop = 0
  syncEntryLists()
  $('#ehead').textContent = e.name || 'New entry'
  $('#eanother').textContent = `+ Add another to ${P().glossaries.find((g) => g.id === e.list)?.name || 'this list'}`
  $<HTMLInputElement>('#ename').value = e.name
  $<HTMLInputElement>('#ealias').value = e.aliases.join(', ')
  $<HTMLInputElement>('#esum').value = e.summary
  $<HTMLTextAreaElement>('#enotes').value = e.notes
  renderMentions()
  renderEntryEvents()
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
  const nums = numbers()
  box.innerHTML = found
    .map((f) => {
      const si = f.chapter.scenes.findIndex((s) => s.id === f.scene)
      const num = f.chapter.kind === 'chapter' ? nums.get(f.chapter.id) : 0
      const where = isPart(f.chapter) ? chapterName(f.chapter) : `${num && own(f.chapter) ? num + '. ' : ''}${titleShown(f.chapter)} · scene ${si + 1}`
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
$('#edel').onclick = (): Promise<void> =>
  structural('delete glossary entry', async () => {
    const e = data?.entries[curEntry]
    if (!e) return false
    const ok = await ask(`Delete “${e.name || 'this entry'}” from the glossary? Its file moves to the book’s trash folder, and Ctrl+Z brings it back.`, 'Delete')
    if (ok === null) return false
    await removeEntry(e.id)
    refreshMatcher()
    renderGlossary()
    renderRef()
  })

/* ---------- case files ---------- */

let curCase = ''
function sceneOptions(sel: string): string {
  const nums = numbers()
  const opts = ['<option value="">—</option>']
  for (const c of P().binder) {
    if (isPart(c)) continue
    const num = c.kind === 'chapter' ? nums.get(c.id) : 0
    c.scenes.forEach((s, si) => {
      const label = `${num ? num + '.' + (si + 1) : '·' + (si + 1)} ${titleShown(c)} – ${sceneLabel(data!.scenes[s.id], si)}`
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
            `<li><div class="row case${c.id === curCase ? ' cur' : ''}" data-case="${esc(c.id)}" tabindex="0"><span class="nm">${esc(c.title)}</span>${c.series ? '<span class="stag" title="Shared with every book in the series">series</span>' : ''}<span class="st">${c.status}</span><button class="del" data-cdel="${esc(c.id)}" title="Delete case" aria-label="Delete case">×</button></div></li>`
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
  let c: CaseFile | undefined
  void structural('add case', () => void (c = addCaseNow()))
  return c
}
function addCaseNow(): CaseFile | undefined {
  if (!data) return
  const c = newCase()
  data.cases[c.id] = c
  dirtyCases.add(c.id)
  scheduleSave()
  openCase(c.id)
  $<HTMLInputElement>('#ctitle2').select()
  return c
}
function deleteCase(id: string): Promise<void> {
  return structural('delete case', () => deleteCaseNow(id))
}
async function deleteCaseNow(id: string): Promise<boolean | void> {
  const c = data?.cases[id]
  if (!c) return false
  const where = c.series ? 'It is shared with the series, so it goes from every book in the series. Its file moves to the series’ trash folder' : 'Its file moves to the book’s trash folder'
  if ((await ask(`Delete the case “${c.title}”? ${where}, and Ctrl+Z brings it back.`, 'Delete')) === null) return false
  await api.trashCase(id).catch(fail('Couldn’t move the case to trash'))
  dropCase(id)
}
function dropCase(id: string): void {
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
  const ta = (f: string, v: string, rows = 3, label = ''): string => `<textarea data-f="${f}"${label && ` aria-label="${label}"`} rows="${rows}">${esc(v)}</textarea>`
  const inp = (f: string, v: string, ph = ''): string => `<input type="text" data-f="${f}" value="${esc(v)}" placeholder="${esc(ph)}">`
  const x = (sec: string, i: number): string => `<button class="x" data-rm="${sec}" data-i="${i}" title="Remove" aria-label="Remove">×</button>`
  const sec = (key: string, title: string, add: string, head: string, rows: string): string =>
    `<div class="csec"><div class="sh"><h3>${title}</h3><button data-add="${key}">+ ${add}</button></div>${head}${rows}</div>`
  const sus = c.suspects
    .map(
      (r, i) =>
        `<div class="crow2 r-sus" data-sec="suspects" data-i="${i}"><select data-f="entry" aria-label="Character from the glossary">${opt('', r.entry, 'Not in glossary')}${people.map((p) => opt(p.id, r.entry, p.name)).join('')}</select>${inp('name', r.name, 'Name')}${inp('motive', r.motive, 'Motive')}<select data-f="status" aria-label="Status">${['suspect', 'cleared', 'culprit'].map((v) => opt(v, r.status)).join('')}</select>${x('suspects', i)}<div class="sub">${inp('alibi', r.alibi, 'Alibi')}</div></div>`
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
      return `<div class="crow2 r-clue" data-sec="clues" data-i="${i}">${inp('text', r.text, 'The clue')}<select data-f="kind" aria-label="Kind of clue">${opt('clue', r.kind, 'Clue')}${opt('red herring', r.kind, 'Red herring')}</select><select data-f="planted" aria-label="Scene where it is planted">${sceneOptions(r.planted)}</select><select data-f="revealed" aria-label="Scene where it pays off">${sceneOptions(r.revealed)}</select>${x('clues', i)}${warn}</div>`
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
    `<div class="csec"><div class="sh"><h3>On the story timeline</h3><button data-tlcase>+ Timeline event</button></div><div id="casetl" class="mentions"></div></div>` +
    `<div class="csec"><h3>Notes</h3><div class="cgrid" data-sec=""><label class="full">${ta('notes', c.notes, 8, 'Notes')}</label></div></div>`
  renderCaseEvents()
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
  const tev = t.closest('[data-tlev]') as HTMLElement | null
  if (tev) return openTimeline('case:' + c.id, tev.dataset.tlev)
  if (t.closest('[data-tlcase]')) {
    tlFilter = 'case:' + c.id
    return void addEvent({ cases: [c.id] })
  }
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

/* ---------- story timeline ---------- */

// Events in story time (when they happen), linked to the scenes that show
// them, the cases they belong to and the glossary entries involved. Reading
// order shows the same events as the reader meets them, and marks the ones
// that jump back a day or more.
let curEv = ''
let tlView: 'story' | 'reading' = 'story'
/** '' (everything), 'scene' (the open scene), 'case:<id>', 'entry:<id>' or 'track:<name>'. */
let tlFilter = ''
const tlOpen = (): boolean => $('#tlp').classList.contains('open')

/** A scene's place, like "3.2" (chapter 3, scene 2), or the name of the unnumbered section or part it is in. */
function sceneRef(id: string): string {
  const nums = numbers()
  for (const c of P().binder) {
    const num = c.kind === 'chapter' ? nums.get(c.id) : 0
    const i = c.scenes.findIndex((s) => s.id === id)
    if (i >= 0) return num ? `${num}.${i + 1}` : `${c.title || 'Untitled'}${c.scenes.length > 1 ? ` ${i + 1}` : ''}`
  }
  return ''
}
function sceneLong(id: string): string {
  const ch = chapterOfScene(id)
  if (!ch) return 'Deleted scene'
  const i = ch.scenes.findIndex((s) => s.id === id)
  const num = ch.kind === 'chapter' && numbers().get(ch.id)
  return `${num ? `${sceneRef(id)} ` : ''}${titleShown(ch)} – ${sceneLabel(data!.scenes[id], i)}`
}
const fmtDay = (d: string): string => {
  const [y, m, dd] = d.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
const fmtShortDay = (d: string): string => {
  const [y, m, dd] = d.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
}
/** "11:42 p.m." */
const fmtTime = (t: string): string => {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`
}
const dayNum = (d: string): number => {
  const [y, m, dd] = d.split('-').map(Number)
  return Date.UTC(y, m - 1, dd) / 86400000
}
const gapWords = (days: number): string => (days === 1 ? 'Next day' : days < 14 ? `${days} days later` : days < 60 ? `${Math.round(days / 7)} weeks later` : days < 730 ? `${Math.round(days / 30.44)} months later` : `${Math.round(days / 365.25)} years later`)

function eventsShown(): TimelineEvent[] {
  const all = Object.values(data!.events)
  const [k, v] = tlFilter.split(/:(.*)/s)
  if (k === 'scene') return all.filter((e) => e.scenes.includes(cur.scene))
  if (k === 'case') return all.filter((e) => e.cases.includes(v))
  if (k === 'entry') return all.filter((e) => e.entries.includes(v))
  if (k === 'track') return all.filter((e) => e.track === v)
  return all
}

function toggleTimeline(): void {
  if (!data) return
  if (tlOpen()) return panel('tlp', false)
  openTimeline()
}
function openTimeline(filter?: string, ev?: string): void {
  if (!data) return
  if (filter !== undefined) tlFilter = filter
  if (ev !== undefined) curEv = ev
  closePanels()
  panel('tlp', true)
  renderTimeline()
  if (ev) $(`#tllist [data-ev="${cssq(ev)}"]`)?.scrollIntoView({ block: 'center' })
}
function setTlView(v: 'story' | 'reading'): void {
  tlView = v
  renderTimeline()
}

/** Re-draw everything that shows timeline events. */
function renderTimelineAll(): void {
  if (!data) return
  renderTlSide()
  if (tlOpen()) renderTimeline()
  if (curCase && $('#casep').classList.contains('open')) renderCaseEvents()
  if (curEntry) renderEntryEvents()
}
function renderTlSide(): void {
  const n = Object.keys(data!.events).length
  $('#tlside').innerHTML = `<li><div class="row tlrow" data-tlopen tabindex="0"><span class="nm">Story timeline</span><span class="wc">${n ? `${n} event${n === 1 ? '' : 's'}` : 'empty'}</span></div></li>`
}

function renderTlFilter(): void {
  const all = Object.values(data!.events)
  const tracks = [...new Set([...TRACKS, ...all.map((e) => e.track)].filter(Boolean))].filter((t) => all.some((e) => e.track === t))
  const cases = Object.values(data!.cases).sort((a, b) => a.title.localeCompare(b.title))
  const used = new Set(all.flatMap((e) => e.entries))
  const people = Object.values(data!.entries)
    .filter((e) => used.has(e.id) || tlFilter === 'entry:' + e.id)
    .sort((a, b) => a.name.localeCompare(b.name))
  const group = (label: string, opts: string[]): string => (opts.length ? `<optgroup label="${esc(label)}">${opts.join('')}</optgroup>` : '')
  $('#tlfilter').innerHTML =
    opt('', tlFilter, 'All events') +
    opt('scene', tlFilter, 'In the open scene') +
    group('Strand', tracks.map((t) => opt('track:' + t, tlFilter, t))) +
    group('Case', cases.map((c) => opt('case:' + c.id, tlFilter, c.title))) +
    group('Who or where', people.map((e) => opt('entry:' + e.id, tlFilter, e.name || 'Unnamed')))
  if ($<HTMLSelectElement>('#tlfilter').value !== tlFilter) tlFilter = ''
}

function chips(kind: 'scenes' | 'cases' | 'entries', ids: string[]): string {
  return ids
    .map((id) => {
      const label = kind === 'scenes' ? (data!.scenes[id] && chapterOfScene(id) ? sceneLong(id) : '') : kind === 'cases' ? data!.cases[id]?.title : data!.entries[id]?.name
      if (label === undefined || label === '') return '' // its scene, case or entry was deleted
      return `<span class="chip"><button class="go" data-tgo="${kind}" data-id="${esc(id)}" title="Open">${esc(label.slice(0, 60))}</button><button class="x" data-trm="${kind}" data-id="${esc(id)}" title="Remove link" aria-label="Remove link">×</button></span>`
    })
    .join('')
}
function eventEditor(e: TimelineEvent): string {
  const lists = P().glossaries
  const people = lists
    .map((g) => {
      const es = entriesIn(g.id).filter((x) => !e.entries.includes(x.id))
      return es.length ? `<optgroup label="${esc(g.name)}">${es.map((x) => opt(x.id, '', x.name || 'Unnamed')).join('')}</optgroup>` : ''
    })
    .join('')
  const cases = Object.values(data!.cases)
    .filter((c) => !e.cases.includes(c.id))
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((c) => opt(c.id, '', c.title))
    .join('')
  const inp = (f: string, v: string, type = 'text', ph = ''): string => `<input type="${type}" data-tf="${f}" value="${esc(v)}"${ph ? ` placeholder="${esc(ph)}"` : ''}>`
  return (
    `<div class="tedit">` +
    `<label class="full">What happens${inp('title', e.title, 'text', 'e.g. Body found under the Key Bridge')}</label>` +
    `<label>Date${inp('date', e.date, 'date')}</label>` +
    `<label>Time${inp('time', e.time, 'time')}</label>` +
    `<label>When, in words${inp('when', e.when, 'text', e.date ? 'Optional' : 'e.g. Twenty years earlier')}</label>` +
    `<label>Strand${inp('track', e.track, 'text', 'e.g. Crime').replace('<input', '<input list="tltracks"')}</label>` +
    `<datalist id="tltracks">${[...new Set([...TRACKS, ...Object.values(data!.events).map((x) => x.track)].filter(Boolean))].map((t) => `<option value="${esc(t)}">`).join('')}</datalist>` +
    `<div class="full lk"><span>Scenes</span><div class="chips">${chips('scenes', e.scenes)}<select data-tadd="scenes" aria-label="Link a scene">${sceneOptions('').replace('<option value="">—</option>', '<option value="">+ Scene</option>')}</select></div></div>` +
    `<div class="full lk"><span>Cases</span><div class="chips">${chips('cases', e.cases)}${cases ? `<select data-tadd="cases" aria-label="Link a case"><option value="">+ Case</option>${cases}</select>` : ''}</div></div>` +
    `<div class="full lk"><span>Who and where</span><div class="chips">${chips('entries', e.entries)}${people ? `<select data-tadd="entries" aria-label="Link a glossary entry"><option value="">+ From the glossary</option>${people}</select>` : ''}</div></div>` +
    `<label class="full">Notes<textarea data-tf="notes" rows="3">${esc(e.notes)}</textarea></label>` +
    `<div class="full tbtns"><button data-tdel>Delete event</button><button data-tclose class="pri">Done</button></div>` +
    `</div>`
  )
}
function eventRow(e: TimelineEvent, o: { scene?: string; flashback?: boolean } = {}): string {
  const meta = [
    e.track,
    o.scene === undefined ? e.scenes.filter((s) => chapterOfScene(s)).map(sceneRef).join(', ') : '',
    ...e.cases.map((c) => data!.cases[c]?.title || ''),
    ...e.entries.map((x) => data!.entries[x]?.name || '')
  ].filter(Boolean)
  const when = o.scene !== undefined ? [e.date ? fmtShortDay(e.date) : e.when || 'Undated', fmtTime(e.time)].filter(Boolean).join(', ') : e.date ? fmtTime(e.time) || e.when : e.when
  const open = e.id === curEv
  return (
    `<div class="tev${open ? ' open' : ''}${o.flashback ? ' flash' : ''}" data-ev="${esc(e.id)}">` +
    `<div class="tevh" tabindex="0" role="button" aria-expanded="${open}"><span class="tm">${esc(when)}</span><span class="tt">${esc(e.title || 'Untitled event')}</span>${o.flashback ? '<span class="stag" title="Happens on an earlier day than something the reader has already seen">earlier</span>' : ''}<span class="tmeta">${esc(meta.join(' · '))}</span></div>` +
    (open ? eventEditor(e) : '') +
    `</div>`
  )
}

function renderTimeline(): void {
  if (!data || !tlOpen()) return
  renderTlFilter()
  $$('#tlview button').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === tlView)
    b.setAttribute('aria-pressed', String(b.dataset.v === tlView))
  })
  const shown = eventsShown()
  const total = Object.keys(data.events).length
  let html = ''
  if (tlView === 'story') {
    let day: string | null = null
    for (const e of storyOrder(shown)) {
      const d = e.date || ''
      if (d !== day) {
        if (d && day) {
          const gap = dayNum(d) - dayNum(day)
          if (gap > 1) html += `<p class="tgap">${esc(gapWords(gap))}</p>`
        }
        html += `<h3 class="tday">${d ? esc(fmtDay(d)) : 'Not dated'}</h3>`
        day = d
      }
      html += eventRow(e)
    }
  } else {
    const rows = readingOrder(shown, P().binder)
    let at = ''
    for (const r of rows) {
      if (r.scene !== at) {
        html += `<h3 class="tday"><button class="tscene" data-tgo="scenes" data-id="${esc(r.scene)}">${esc(sceneLong(r.scene))}</button></h3>`
        at = r.scene
      }
      html += eventRow(r.event, { scene: r.scene, flashback: r.flashback })
    }
    const loose = shown.length - rows.length
    if (loose) html += `<p class="note">${loose} event${loose === 1 ? ' isn’t' : 's aren’t'} in any scene yet, so ${loose === 1 ? 'it isn’t' : 'they aren’t'} shown here.</p>`
  }
  if (!shown.length)
    html = total
      ? '<p class="note">No events match.</p>'
      : '<p class="note">Nothing on the timeline yet. Add the moments the plot turns on: the crime, when the body is found, interviews, alibis, the things that happened years before. Give each a date and time, and link it to its scenes, cases and characters.</p>'
  $('#tllist').innerHTML = html
}

function addEvent(o: Partial<TimelineEvent> = {}): TimelineEvent | undefined {
  let e: TimelineEvent | undefined
  void structural('add timeline event', () => void (e = addEventNow(o)))
  return e
}
function addEventNow(o: Partial<TimelineEvent>): TimelineEvent | undefined {
  if (!data) return
  const e = { ...newEvent(), ...o }
  const [k, v] = tlFilter.split(/:(.*)/s)
  // A new event starts linked to whatever the list is showing.
  if (!o.scenes && cur.scene && (k === 'scene' || !k)) e.scenes = [cur.scene]
  if (!o.cases && k === 'case') e.cases = [v]
  if (!o.entries && k === 'entry') e.entries = [v]
  if (!o.track && k === 'track') e.track = v
  data.events[e.id] = e
  dirtyEvents.add(e.id)
  scheduleSave()
  openTimeline(undefined, e.id)
  renderTlSide()
  $<HTMLInputElement>(`#tllist [data-ev="${cssq(e.id)}"] [data-tf="title"]`)?.focus()
  return e
}
function dropEvent(id: string): void {
  dirtyEvents.delete(id)
  delete data!.events[id]
  if (curEv === id) curEv = ''
  renderTimelineAll()
}
function deleteEvent(id: string): void {
  const e = data?.events[id]
  if (!e) return
  void structural('delete timeline event', async () => {
    await api.trashEvent(id).catch(fail('Couldn’t move the event to trash'))
    dropEvent(id)
  }).then(() => toast(`Deleted “${e.title || 'Untitled event'}” from the timeline.`, undoStruct))
}
function eventChanged(e: TimelineEvent): void {
  e.updated = new Date().toISOString()
  dirtyEvents.add(e.id)
  scheduleSave()
}
const evOf = (el: Element): TimelineEvent | undefined => data?.events[(el.closest('[data-ev]') as HTMLElement | null)?.dataset.ev || '']

$('#tllist').addEventListener('input', (ev) => {
  const el = ev.target as HTMLInputElement
  const f = el.dataset.tf
  const e = evOf(el)
  if (!f || !e || f === 'date' || f === 'time') return
  ;(e as unknown as Record<string, string>)[f] = f === 'track' ? el.value.trim() : el.value
  eventChanged(e)
  if (f === 'title') el.closest('.tev')!.querySelector('.tt')!.textContent = el.value || 'Untitled event'
})
$('#tllist').addEventListener('change', (ev) => {
  const el = ev.target as HTMLInputElement
  const e = evOf(el)
  if (!e) return
  const f = el.dataset.tf
  if (f === 'date' || f === 'time') {
    // The list re-sorts when the event is closed, not while its date is being typed.
    e[f] = f === 'date' ? cleanDate(el.value) : cleanTime(el.value)
    eventChanged(e)
    const row = el.closest('.tev')!
    row.querySelector('.tm')!.textContent = e.date ? fmtTime(e.time) || e.when : e.when
    renderTlSide()
    return
  }
  const add = el.dataset.tadd as 'scenes' | 'cases' | 'entries' | undefined
  if (add && el.value) {
    if (!e[add].includes(el.value)) e[add].push(el.value)
    eventChanged(e)
    renderTimeline()
    $<HTMLSelectElement>(`#tllist [data-ev="${cssq(e.id)}"] [data-tadd="${add}"]`)?.focus()
  }
})
$('#tllist').addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement
  const go = t.closest('[data-tgo]') as HTMLElement | null
  if (go) {
    const id = go.dataset.id!
    if (go.dataset.tgo === 'scenes') {
      if (!chapterOfScene(id)) return
      if (app.classList.contains('pages')) setMode('both')
      return openScene(id, 0)
    }
    if (go.dataset.tgo === 'cases') return openCase(id)
    return openEntry(id)
  }
  const e = evOf(t)
  if (!e) return
  const rm = t.closest('[data-trm]') as HTMLElement | null
  if (rm) {
    const k = rm.dataset.trm as 'scenes' | 'cases' | 'entries'
    e[k] = e[k].filter((x) => x !== rm.dataset.id)
    eventChanged(e)
    return renderTimeline()
  }
  if (t.closest('[data-tdel]')) return deleteEvent(e.id)
  if (t.closest('[data-tclose]') || t.closest('.tevh')) {
    curEv = curEv === e.id && t.closest('.tevh, [data-tclose]') ? '' : e.id
    renderTimeline()
    $(`#tllist [data-ev="${cssq(e.id)}"] .tevh`)?.focus()
  }
})
$('#tllist').addEventListener('keydown', (ev) => {
  const t = ev.target as HTMLElement
  if ((ev as KeyboardEvent).key === 'Enter' && t.classList.contains('tevh')) t.click()
})
$('#tlfilter').addEventListener('change', (ev) => {
  tlFilter = (ev.target as HTMLSelectElement).value
  renderTimeline()
})
$('#tlview').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest('[data-v]') as HTMLElement | null
  if (b) setTlView(b.dataset.v as 'story' | 'reading')
})
$('#tladd').onclick = (): void => void addEvent()
$('#xtl').onclick = (): void => panel('tlp', false)
$('#addev').onclick = (): void => {
  tlFilter = ''
  void addEvent()
}
$('#tlside').addEventListener('click', (ev) => {
  if ((ev.target as HTMLElement).closest('[data-tlopen]')) toggleTimeline()
})
$('#tlside').addEventListener('keydown', (ev) => {
  if ((ev as KeyboardEvent).key === 'Enter') toggleTimeline()
})

/** A short, clickable list of the events linked to a case or entry. */
function eventLinks(list: TimelineEvent[]): string {
  return storyOrder(list)
    .map((e) => `<button data-tlev="${esc(e.id)}">${esc(e.title || 'Untitled event')}<span>${esc(e.date ? fmtShortDay(e.date) + (e.time ? ', ' + fmtTime(e.time) : '') : e.when || 'Undated')}</span></button>`)
    .join('')
}
function renderCaseEvents(): void {
  const box = document.querySelector('#casetl')
  if (!box || !data) return
  const list = Object.values(data.events).filter((e) => e.cases.includes(curCase))
  box.innerHTML = list.length ? eventLinks(list) : '<p class="note">No events on the story timeline are linked to this case yet.</p>'
}
function renderEntryEvents(): void {
  if (!data) return
  const list = Object.values(data.events).filter((e) => e.entries.includes(curEntry))
  $('#etl').innerHTML = list.length ? eventLinks(list) : '<p class="note">Not linked to any event on the story timeline.</p>'
}
$('#etl').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest('[data-tlev]') as HTMLElement | null
  if (b) openTimeline('entry:' + curEntry, b.dataset.tlev)
})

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
  if (chapterView) renderChapterView()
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
  syncPrinterNotes()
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
  const view = pane()?.v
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
const proofClick = (e: MouseEvent): void => {
  const view = pane()?.v
  const el = (e.target as HTMLElement).closest('.pf')
  if (!el || !view || e.ctrlKey || e.metaKey || !view.state.selection.empty) return closeProofMenu()
  const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })
  const issue = pos ? issueAt(view.state, pos.pos) : null
  if (issue) openProofMenu(issue, el.getBoundingClientRect())
}
$('#ed').addEventListener('click', proofClick)
$('#ed2').addEventListener('click', proofClick)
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
  if (findOpen()) requestAnimationFrame(placeFind)
}
function setBinder(on: boolean): void {
  P().view.binder = on
  app.classList.toggle('nobinder', !on)
  setDrawer(false)
  requestAnimationFrame(scale)
  if (findOpen()) requestAnimationFrame(placeFind)
}
/** Too narrow to pin the sidebar beside the page (the same width as in app.css). */
const narrow = matchMedia('(max-width:900px)')
/** In a narrow window the sidebar button opens it over the page instead. Not saved: the pin is for wide windows. */
let drawer = false
function setDrawer(on: boolean): void {
  const btn = $('#bbinder')
  const viaKeys = btn.matches(':focus-visible')
  drawer = on
  if (!on && binderEl.contains(document.activeElement)) btn.focus()
  binderEl.classList.toggle('peek', on)
  const shown = narrow.matches ? on : !!data && P().view.binder
  btn.classList.toggle('on', shown)
  btn.setAttribute('aria-expanded', String(shown))
  if (on && viaKeys) (document.querySelector<HTMLElement>('#tree .row.cur') ?? document.querySelector<HTMLElement>('#tree .row'))?.focus()
}
function toggleBinder(): void {
  if (!data) return
  if (narrow.matches) return setDrawer(!drawer)
  setBinder(!P().view.binder)
  projectChanged()
}
narrow.addEventListener('change', () => setDrawer(false))
// It closes once you go back to the page: a click outside it, a new scene's title taking the focus, or Esc.
const leftDrawer = (e: Event): void => {
  if (drawer && !(e.target as HTMLElement).closest?.('.binder, #bbinder, dialog, .toast')) setDrawer(false)
}
document.addEventListener('pointerdown', leftDrawer)
document.addEventListener('focusin', leftDrawer)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && drawer && !document.querySelector('dialog[open]')) setDrawer(false)
})
$('#vwrite').onclick = (): void => (closeSecond(), setMode('write'), projectChanged())
$('#vboth').onclick = (): void => (closeSecond(), setMode('both'), projectChanged())
$('#vpages').onclick = (): void => (closeSecond(), setMode('pages'), projectChanged())
$('#bbinder').onclick = toggleBinder
/** The button each panel was opened from with the keyboard, to go back to. */
const openedFrom = new Map<string, HTMLElement>()
const panel = (id: string, on: boolean): void => {
  const p = $('#' + id)
  const was = p.classList.contains('open')
  const at = document.activeElement as HTMLElement | null
  const inside = p.contains(at)
  p.classList.toggle('open', on)
  // The panels come last on the page. For someone using the keyboard, go into
  // the one just opened, and back to the button when it closes.
  if (on && !was && at?.matches('button:focus-visible')) {
    openedFrom.set(id, at)
    p.querySelector<HTMLElement>('.hd2 button')?.focus()
  } else if (!on && was) {
    if (inside) openedFrom.get(id)?.focus()
    openedFrom.delete(id)
  }
}
/** F6 and Shift+F6, as in other Windows programs: on to the next part of the window. */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'F6' || e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]')) return
  e.preventDefault()
  const stops: { area: HTMLElement; at: HTMLElement | null }[] = [
    { area: $('#bar'), at: $('#bbinder') },
    { area: $('.binder'), at: document.querySelector<HTMLElement>('#tree .row.cur') ?? document.querySelector<HTMLElement>('#tree .row') },
    { area: $('.writer'), at: document.querySelector<HTMLElement>('#ed .ProseMirror[contenteditable=true]') },
    { area: $('.writer2'), at: document.querySelector<HTMLElement>('#ed2 .ProseMirror') },
    { area: $('.desk'), at: $('#lsingle') },
    { area: $('#plan'), at: document.querySelector<HTMLElement>('#plan button') },
    ...$$('.setup.open').map((p) => ({ area: p, at: p.querySelector<HTMLElement>('button, input, select') }))
  ].filter((s) => s.at?.checkVisibility({ visibilityProperty: true }))
  if (!stops.length) return
  const i = stops.findIndex((s) => s.area.contains(document.activeElement))
  stops[i < 0 ? 0 : (i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].at!.focus()
})
const closePanels = (): void => {
  ;['setup', 'filep', 'casep', 'tlp', 'snapp', 'msp', 'aip', 'serp', 'boxp', 'goalp'].forEach((p) => panel(p, false))
  if (!refPinned()) panel('refp', false)
}
$('#bsetup').onclick = (): void => {
  const on = !$('#setup').classList.contains('open')
  closePanels()
  panel('setup', on)
}
$('#xsetup').onclick = (): void => panel('setup', false)
$('#bfile').onclick = (): void => {
  const on = !$('#filep').classList.contains('open')
  closePanels()
  if (on) syncExportScope()
  panel('filep', on)
}
$('#xfile').onclick = (): void => panel('filep', false)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePanels()
})

/* ---------- writing goals ---------- */

/** Book words when this sitting began (set at the first count after opening), and words others added since. */
let sittingBase: number | null = null
let sittingOthers = 0
/** The last count this sitting, so a day that starts while the book is open starts where the last one ended. */
let lastCount: number | undefined
let logWrittenAt = 0
/** Goals already reached, so each is announced once. */
let toldDay = ''
let toldSitting = false
let goalsSeen = false

const G = (): ProjectFile['goals'] => P().goals
const n0 = (v: number): string => v.toLocaleString()
const pct = (v: number, of: number): string => (of > 0 ? Math.max(0, Math.min(100, (v / of) * 100)) + '%' : '0')

function startSitting(): void {
  sittingBase = null
  sittingOthers = 0
  lastCount = undefined
  logWrittenAt = 0
  toldDay = ''
  toldSitting = false
  goalsSeen = false
}

/** Record the book's word count in today's log and show progress. Cheap: no write unless a day starts or a minute has passed. */
function goalsCount(total: number): void {
  if (!data) return
  const today = dayKey()
  if (sittingBase === null) sittingBase = total
  const r = tick(G(), total, today, lastCount)
  lastCount = total
  if (r) logPending = true
  if (r === 'new' || (r === 'changed' && Date.now() - logWrittenAt > 60_000)) {
    logWrittenAt = Date.now()
    projectChanged()
  }
  goalsShow(total, today)
}

/** Words an AI assistant or an import added (or removed): part of the book, not of the writer's day. */
function othersAdded(delta: number): void {
  if (!data || !delta) return
  const total = bookWordCount(data)
  addOthers(G(), delta, total, dayKey())
  sittingOthers += delta
  lastCount = total
  logPending = true
  goalsShow(total, dayKey())
}

function sittingWords(total: number): number {
  return total - (sittingBase ?? total) - sittingOthers
}

/** "Mar 1", or "Mar 1, 2028" when it isn't this year. */
function niceDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const t = new Date(y, m - 1, d)
  return t.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(y !== new Date().getFullYear() ? { year: 'numeric' } : {}) })
}

function paceText(total: number, today: string): string {
  const p = pace(G(), +P().target || 0, total, today)
  if (!p) return ''
  if (!p.remaining) return `Goal reached. Deadline ${niceDay(G().deadline)}.`
  if (p.daysLeft <= 0) return `The deadline (${niceDay(G().deadline)}) has passed with ${n0(p.remaining)} words to go.`
  return `${n0(p.perDay)} a day to finish by ${niceDay(G().deadline)} · ${p.daysLeft} ${p.daysLeft === 1 ? 'day' : 'days'} left`
}

function goalsShow(total: number, today: string): void {
  const g = G()
  const target = +P().target || 0
  const daily = dailyTarget(g, target, total, today)
  const mine = dayWords(g, today)
  const sit = sittingWords(total)

  // Footer: quiet, and only for goals that are set.
  const bits: string[] = []
  if (daily) bits.push(`Today ${n0(mine)} of ${n0(daily)}${mine >= daily ? ' ✓' : ''}`)
  if (g.session) bits.push(`Sitting ${n0(sit)} of ${n0(g.session)}${sit >= g.session ? ' ✓' : ''}`)
  const wg = $<HTMLButtonElement>('#wgoal')
  // With no goal for the day or sitting, a plain word to open the goals.
  wg.textContent = bits.join(' · ') || 'Goals'
  wg.classList.toggle('met', (!daily || mine >= daily) && (!g.session || sit >= g.session) && bits.length > 0)

  if (daily && mine >= daily && toldDay !== today) {
    // Not when the book opens on a day already met: only when the words take it over the line.
    if (goalsSeen) toast(`Today’s goal reached: ${n0(mine)} words.`)
    toldDay = today
  }
  goalsSeen = true
  if (g.session && sit >= g.session && !toldSitting) {
    toast(`Sitting goal reached: ${n0(sit)} words.`)
    toldSitting = true
  }

  const pt = paceText(total, today)
  const gp = $('#gpace')
  gp.hidden = !pt
  gp.textContent = pt
  if ($('#goalp').classList.contains('open')) goalPanel(total, today)
}

function goalPanel(total: number, today: string): void {
  const g = G()
  const target = +P().target || 0
  const daily = dailyTarget(g, target, total, today)
  const mine = dayWords(g, today)
  const sit = sittingWords(total)
  for (const [id, v] of [
    ['g-target', target ? String(target) : '0'],
    ['g-deadline', g.deadline],
    ['g-daily', String(g.daily)],
    ['g-session', String(g.session)]
  ] as const) {
    const el = $<HTMLInputElement>('#' + id)
    if (document.activeElement !== el) el.value = v
  }
  const pt = paceText(total, today)
  $('#gp-pace').textContent = target
    ? `${n0(total)} of ${n0(target)} words (${Math.round((total / target) * 100)}%).${pt ? ' ' + pt + '.' : ' Set a date to see the pace it needs.'}`
    : 'Set a word goal for the book to track it here and in the sidebar.'
  $('#gp-today').textContent = n0(mine)
  $('#gp-todaysub').textContent = daily ? `of ${n0(daily)} today${g.daily ? '' : ' (the deadline’s pace)'}` : 'words today'
  $('#gp-todaybar').style.width = pct(mine, daily)
  $('#gp-sess').textContent = n0(sit)
  $('#gp-sesssub').textContent = g.session ? `of ${n0(g.session)} this sitting` : 'words this sitting'
  $('#gp-sessbar').style.width = pct(sit, g.session)

  const days = history(g, today, 14)
  const top = Math.max(1, daily, ...days.map((d) => d.words))
  const box = $('#gp-hist')
  box.setAttribute('aria-label', 'Words each day, last 14 days: ' + days.map((d) => `${niceDay(d.day)} ${n0(d.words)}`).join(', '))
  box.innerHTML =
    (daily ? `<i class="gline" style="bottom:${(daily / top) * 100}%" title="Goal: ${n0(daily)}"></i>` : '') +
    days
      .map((d) => {
        const wd = new Date(d.day + 'T12:00').toLocaleDateString(undefined, { weekday: 'narrow' })
        const met = daily > 0 && d.words >= daily
        return `<span class="gday${met ? ' met' : ''}${d.day === today ? ' today' : ''}" title="${esc(niceDay(d.day))}: ${n0(d.words)} words"><i style="height:${pct(Math.max(0, d.words), top)}"></i><b>${esc(wd)}</b></span>`
      })
      .join('')
  const run = streak(g, today, g.daily)
  $('#gp-streak').textContent = run > 1 ? `${run} days in a row ${g.daily ? 'at your daily goal' : 'with words written'}.` : ''
}

function openGoals(): void {
  if (!data) return
  const on = !$('#goalp').classList.contains('open')
  closePanels()
  panel('goalp', on)
  if (on) goalPanel(bookWordCount(data), dayKey())
}
$('#bgoal').onclick = openGoals
$('#wgoal').onclick = openGoals
$('#xgoal').onclick = (): void => panel('goalp', false)
$('#goalp').addEventListener('input', (e) => {
  if (!data) return
  const el = e.target as HTMLInputElement
  const num = (): number | null => {
    const v = Math.round(parseFloat(el.value))
    return isFinite(v) && v >= 0 ? Math.min(v, el.id === 'g-target' ? 10_000_000 : 1_000_000) : null
  }
  if (el.id === 'g-deadline') G().deadline = cleanDay(el.value)
  else {
    const v = num()
    if (v === null) return
    if (el.id === 'g-target') P().target = v
    else if (el.id === 'g-daily') G().daily = v
    else if (el.id === 'g-session') G().session = v
    else return
  }
  projectChanged()
  renderTree()
  goalPanel(bookWordCount(data), dayKey())
})
$('#g-reset').onclick = (): void => {
  if (!data) return
  sittingBase = bookWordCount(data)
  sittingOthers = 0
  toldSitting = false
  goalsShow(sittingBase, dayKey())
  status('New sitting started.')
}
// Moves the day on at midnight while the book stays open.
setInterval(() => {
  if (data) goalsCount(bookWordCount(data))
}, 60_000)

/* ---------- snapshots ---------- */

let snapScene = ''
let snapShown = ''
let snapList: SnapshotInfo[] = []
const snapOpen = (): boolean => $('#snapp').classList.contains('open')
const fmtWhen = (iso: string): string => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })

function toggleSnaps(): void {
  if (!data) return
  if (snapOpen()) return panel('snapp', false)
  closePanels()
  panel('snapp', true)
  void renderSnaps()
}
async function renderSnaps(): Promise<void> {
  const sc = sceneNow()
  if (!sc || !snapOpen()) return
  snapScene = sc.id
  $('#snwhich').textContent = `Scene: ${sceneLabel(sc, chapterOf(cur.chapter)?.scenes.findIndex((x) => x.id === sc.id) ?? 0)}`
  $('#snhome').hidden = false
  $('#sncmp').hidden = true
  snapList = await api.listSnapshots(sc.id).catch((e) => (fail('Couldn’t list snapshots')(e), []))
  if (snapScene !== sc.id) return
  $('#snlist').innerHTML = snapList.length
    ? snapList
        .map(
          (x) =>
            `<li><div><b>${esc(x.name || 'Snapshot')}</b><small>${esc(fmtWhen(x.created))} · ${x.words.toLocaleString()} words${x.by === 'claude' ? ' · by ' + esc(agentLabel(x)) : ''}</small></div><button data-sncmp="${esc(x.id)}">Compare</button><button data-snrst="${esc(x.id)}">Restore</button><button data-sndel="${esc(x.id)}" aria-label="Delete snapshot" title="Delete snapshot">×</button></li>`
        )
        .join('')
    : '<li class="note">No snapshots of this scene yet.</li>'
}
async function takeSnapshot(name: string): Promise<boolean> {
  const sc = sceneNow()
  if (!sc || sc.unreadable) return false
  try {
    await api.writeSnapshot(newSnapshot(sc, name.trim() || 'Snapshot'))
  } catch (e) {
    fail('Couldn’t save the snapshot')(e)
    return false
  }
  toast(`Snapshot saved: ${name.trim() || 'Snapshot'}, ${fmtWhen(new Date().toISOString())}.`)
  void renderSnaps()
  return true
}
const paras = (doc: DocJSON): string[] => docText(doc).split('\n')
async function compareSnap(id: string): Promise<void> {
  const sc = sceneNow()
  if (!sc) return
  const snap = await api.readSnapshot(sc.id, id).catch((e) => void fail('Couldn’t read the snapshot')(e))
  if (!snap) return
  snapShown = id
  const d = compareParas(paras(snap.doc), paras(sc.doc))
  const st = diffStats(d)
  const out: string[] = []
  let same: string[] = []
  const flushSame = (end: boolean): void => {
    // Long runs of unchanged paragraphs fold down to the ones next to a change.
    if (same.length > 3) {
      const head = out.length > 0
      if (head) out.push(`<p class="same">${esc(same[0])}</p>`)
      const n = same.length - (head ? 1 : 0) - (end ? 0 : 1)
      out.push(`<p class="skip">${n} unchanged paragraph${n === 1 ? '' : 's'}</p>`)
      if (!end) out.push(`<p class="same">${esc(same[same.length - 1])}</p>`)
    } else for (const t of same) out.push(`<p class="same">${esc(t)}</p>`)
    same = []
  }
  for (const p of d) {
    if (p.kind === 'same') {
      same.push(p.text)
      continue
    }
    flushSame(false)
    if (p.kind === 'added') out.push(`<p class="add">${esc(p.text) || '&nbsp;'}</p>`)
    else if (p.kind === 'removed') out.push(`<p class="del">${esc(p.text) || '&nbsp;'}</p>`)
    else out.push('<p>' + p.parts.map((x) => (x.op === '=' ? esc(x.items.join('')) : x.op === '+' ? `<ins>${esc(x.items.join(''))}</ins>` : `<del>${esc(x.items.join(''))}</del>`)).join('') + '</p>')
  }
  flushSame(true)
  $('#sndiff').innerHTML = out.join('')
  $('#snsum').textContent =
    st.added || st.removed
      ? `“${snap.name || 'Snapshot'}”, ${fmtWhen(snap.created)}. Since then: ${st.added.toLocaleString()} words added, ${st.removed.toLocaleString()} removed.`
      : `“${snap.name || 'Snapshot'}”, ${fmtWhen(snap.created)}. The scene hasn’t changed since.`
  $('#snhome').hidden = true
  $('#sncmp').hidden = false
}
async function restoreSnap(id: string): Promise<void> {
  const sc = sceneNow()
  if (!sc || sc.unreadable) return
  const snap = await api.readSnapshot(sc.id, id).catch((e) => void fail('Couldn’t read the snapshot')(e))
  if (!snap) return
  // The text as it is now is kept too, so restoring never loses anything.
  try {
    await api.writeSnapshot(newSnapshot(sc, `Before restoring “${snap.name || 'Snapshot'}”`))
  } catch (e) {
    return fail('Couldn’t keep a copy of the current text, so nothing was restored')(e)
  }
  setSceneDoc(sc.id, snap.doc, { history: true })
  scheduleSave()
  renderTree()
  toast(`Restored “${snap.name || 'Snapshot'}”. The text from before is saved as a snapshot, and Ctrl+Z undoes it.`)
  void renderSnaps()
}
$('#bsnap').onclick = toggleSnaps
$('#xsnap').onclick = (): void => panel('snapp', false)
$('#sntake').onclick = async (): Promise<void> => {
  if (await takeSnapshot($<HTMLInputElement>('#snname').value)) $<HTMLInputElement>('#snname').value = ''
}
$('#snname').addEventListener('keydown', (e) => {
  if ((e as KeyboardEvent).key === 'Enter') $<HTMLButtonElement>('#sntake').click()
})
$('#snback').onclick = (): void => void renderSnaps()
$('#snrestore').onclick = (): void => void restoreSnap(snapShown)
$('#snlist').addEventListener('click', async (ev) => {
  const t = ev.target as HTMLElement
  const c = t.closest('[data-sncmp]') as HTMLElement | null
  if (c) return void compareSnap(c.dataset.sncmp!)
  const r = t.closest('[data-snrst]') as HTMLElement | null
  if (r) return void restoreSnap(r.dataset.snrst!)
  const del = t.closest('[data-sndel]') as HTMLElement | null
  if (!del || !sceneNow()) return
  const x = snapList.find((y) => y.id === del.dataset.sndel)
  if ((await ask(`Delete the snapshot “${x?.name || 'Snapshot'}”? It moves to the book’s trash folder.`, 'Delete')) === null) return
  await api.trashSnapshot(sceneNow()!.id, del.dataset.sndel!).catch(fail('Couldn’t delete the snapshot'))
  void renderSnaps()
})

/* ---------- standard manuscript ---------- */

const msFields = Object.keys(DEFAULT_MS) as (keyof ManuscriptInfo)[]
function msInfo(): ManuscriptInfo {
  try {
    return { ...DEFAULT_MS, ...JSON.parse(localStorage.getItem('galley:ms') || '{}') }
  } catch {
    return { ...DEFAULT_MS }
  }
}
function openManuscript(): void {
  if (!data) return
  closePanels()
  const info = msInfo()
  for (const k of msFields) {
    const el = document.getElementById('ms-' + k) as HTMLInputElement
    if (el.type === 'checkbox') el.checked = !!info[k]
    else el.value = String(info[k] ?? '')
  }
  syncExportScope()
  panel('msp', true)
}
$('#msp').addEventListener('input', () => {
  const info = { ...DEFAULT_MS } as Record<string, unknown>
  for (const k of msFields) {
    const el = document.getElementById('ms-' + k) as HTMLInputElement
    info[k] = el.type === 'checkbox' ? el.checked : el.value
  }
  // Kept in this app's own storage on this computer, not in the book folder.
  localStorage.setItem('galley:ms', JSON.stringify(info))
})
async function exportManuscript(): Promise<void> {
  if (!data) return
  status('Making manuscript…')
  try {
    // The title page gives the whole book's word count, as agents expect with a partial manuscript.
    const sc = exportScope()
    const bytes = await buildManuscript({ blocks: bookBlocks(data!, document, { chapters: sc.chapters, scene: sc.scene, noMatter: true, notes: pagelessNotes() }).blocks, title: P().title, author: P().author, words: bookWordCount(data), info: msInfo(), end: !sc.name })
    const p = await api.saveExport(`${exportName(sc)} - manuscript`, 'docx', bytes)
    status(p ? 'Exported ' + p.split(/[\\/]/).pop() : 'Export cancelled')
  } catch (e) {
    fail('Manuscript export failed')(e)
  }
}
$('#xms').onclick = openManuscript
$('#xms2').onclick = (): void => panel('msp', false)
$('#msgo').onclick = (): void => void exportManuscript()

/* ---------- Claude Desktop ---------- */

async function connectClaude(): Promise<void> {
  const file = await api.saveClaudeExtension().catch((e) => (fail('Couldn’t save the Claude Desktop extension')(e), null))
  if (!file) return
  await ask(
    `The extension is saved as:\n\n${file}\n\nTo add it, open Claude Desktop, then Settings → Extensions → Advanced settings → Install extension…, and choose that file. If an earlier Galleywright extension is there, this one replaces it.\n\nThen start a chat and ask about your book, for example “Read chapter 2 and add margin comments on continuity.” Claude works on the book you last opened here. Every scene it changes gets a snapshot first (Book → Snapshots), and its changes appear here as you write.`,
    'OK'
  )
}
$('#fclaude').onclick = (): void => void connectClaude()

/* ---------- other AI apps (Gemini CLI, LM Studio, …) ---------- */

let aiConn: AiConnection | null = null
$<HTMLSelectElement>('#aiapp').innerHTML = AI_APPS.map((a) => `<option value="${a.id}">${esc(a.label)}</option>`).join('')
const aiOpts = (): AiOptions => (aiConn?.book && $<HTMLInputElement>('#aibook').checked ? { book: aiConn.book } : {})
function showAi(): void {
  if (!aiConn) return
  const app = $<HTMLSelectElement>('#aiapp').value as AiApp
  const c = configFor(app, aiConn, aiOpts())
  $('#aihow').textContent = c.how
  $<HTMLTextAreaElement>('#aitext').value = c.text
  $<HTMLInputElement>('#aibook').disabled = !aiConn.book
  const add = $('#aiadd')
  add.hidden = app !== 'gemini' && app !== 'lmstudio'
  add.textContent = app === 'gemini' ? 'Add to Gemini CLI' : 'Add to LM Studio'
  $('#aidone').textContent = ''
}
async function openAi(): Promise<void> {
  aiConn = await api.aiConnection().catch((e) => (fail('Couldn’t find the server')(e), null))
  if (!aiConn) return
  closePanels()
  showAi()
  panel('aip', true)
}
$('#fai').onclick = (): void => void openAi()
$('#xai').onclick = (): void => panel('aip', false)
$('#aiapp').onchange = showAi
$('#aibook').onchange = showAi
$('#aicopy').onclick = (): void =>
  void api.copyText($<HTMLTextAreaElement>('#aitext').value).then(() => ($('#aidone').textContent = 'Copied.'), fail('Couldn’t copy'))
$('#aiadd').onclick = async (): Promise<void> => {
  const app = $<HTMLSelectElement>('#aiapp').value
  try {
    if (app === 'gemini') {
      const file = await api.addToGemini(aiOpts())
      $('#aidone').textContent = `Added to ${file}. Start gemini (or restart it) and type /mcp to check.`
    } else {
      await api.openLmStudio(aiOpts())
      $('#aidone').textContent = 'LM Studio should now ask to add Galleywright. If nothing happened, copy the text above into its mcp.json.'
    }
  } catch (e) {
    fail('Couldn’t add Galleywright')(e)
  }
}

/* ---------- changes an AI assistant makes (Claude Desktop, Gemini CLI, …) ---------- */

/** The assistant that last changed the book, for messages about changes that don't record who made them. */
let lastAgent = ''
/**
 * Which assistant changed a scene: the newer of its latest assistant snapshot
 * (taken before each run of edits) and its latest assistant comment.
 */
async function whoChanged(sc: SceneFile): Promise<string> {
  const snap = (await api.listSnapshots(sc.id).catch(() => [] as SnapshotInfo[])).find((x) => x.by === 'claude')
  const note = sc.comments.filter((x) => x.author === 'claude').sort((a, b) => b.created.localeCompare(a.created))[0]
  const pick = snap && (!note || snap.created >= note.created) ? snap : note
  if (pick) lastAgent = agentLabel(pick)
  return lastAgent || 'Your AI assistant'
}
const someone = (): string => lastAgent || 'Your AI assistant'

// One change at a time, in the order they came: handling one can wait on the
// disk, and a later change to the same scene must not land before it.
let externalQueue: Promise<void> = Promise.resolve()
api.onExternal((c) => {
  externalQueue = externalQueue
    .then(async () => {
      const d = data
      const before = d ? bookWordCount(d) : 0
      await onExternal(c)
      if (d && data === d) othersAdded(bookWordCount(d) - before)
    })
    .catch((e) => console.error('Outside change', e))
})
async function onExternal(c: ExternalChange): Promise<void> {
  if (!data) return
  const d = data
  // An earlier structural undo could otherwise remove what the assistant added.
  if (c.kind === 'plan') {
    if (!planFromOutside(c.value)) toast('An assistant changed a chapter plan while you were typing in it. Your version stays and is saved over it.')
    return
  }
  if (c.kind === 'trashed') return trashedOutside(c.what, c.id)
  if (c.kind !== 'scene' && c.kind !== 'snapshot') {
    structUndo.length = 0
    structRedo.length = 0
  }
  switch (c.kind) {
    case 'scene': {
      const sc = d.scenes[c.id]
      if (!sc || sc.unreadable) {
        d.scenes[c.id] = c.value
        states.delete(c.id)
        if (sc && cur.scene === c.id) openScene(c.id)
        syncSecond()
        renderTree()
        return
      }
      const who = await whoChanged(c.value)
      if (data !== d) return
      if (dirtyScenes.has(c.id)) {
        // Both changed it at once: what's on screen wins (it saves next), and
        // the assistant's version is kept as a snapshot to compare and take from.
        await api.writeSnapshot(newSnapshot(c.value, `${who}’s version (you were typing in this scene at the same time)`, 'claude', who)).catch(fail(`Couldn’t keep ${who}’s version`))
        toast(`${who} changed “${sceneLabel(sc, 0)}” while you were typing in it. Your text stays; ${who}’s version is in this scene’s Snapshots.`)
        return
      }
      sc.title = c.value.title
      sc.status = c.value.status
      sc.synopsis = c.value.synopsis
      sc.plots = c.value.plots
      sc.pov = c.value.pov
      sc.label = c.value.label
      // An older Claude extension leaves it out of the file: put it back.
      if (c.value.slug !== undefined) sc.slug = c.value.slug
      else if (sc.slug) {
        dirtyScenes.add(c.id)
        scheduleSave()
      }
      plan.render()
      sc.comments = c.value.comments
      sc.updated = c.value.updated
      setSceneDoc(c.id, c.value.doc, { history: true, external: true })
      if (c.id === cur.scene) {
        syncSceneHead()
        renderRail()
      }
      renderTree()
      wordsFoot()
      schedule()
      toast(`${who} changed “${sceneLabel(sc, 0)}”.${c.id === cur.scene ? ' Ctrl+Z undoes it.' : ''}`)
      return
    }
    case 'project': {
      const before = JSON.stringify(P().binder)
      const was = savedProject ? (JSON.parse(savedProject) as ProjectFile) : undefined
      savedProject = JSON.stringify(c.value)
      if (dirtyProject) d.project = mergeProject(P(), c.value, was)
      else d.project = { ...c.value, view: P().view, settings: P().settings, goals: P().goals }
      for (const ch of P().binder)
        for (const r of ch.scenes)
          if (!d.scenes[r.id]) d.scenes[r.id] = (await api.readScene(r.id).catch(() => null)) || unreadableScene(r.id, 'missing file')
      if (data !== d) return
      afterBinderChange()
      renderGlossary()
      syncEntryLists()
      renderRef()
      if (JSON.stringify(P().binder) !== before) toast(`${someone()} added to the book.`)
      return
    }
    case 'entry': {
      if (dirtyEntries.has(c.id)) return void toast(`${someone()} changed the glossary entry “${c.value.name}” while you were editing it; your version stays.`)
      d.entries[c.id] = c.value
      refreshMatcher()
      renderGlossary()
      if (curEntry === c.id) openEntry(c.id)
      else renderRef()
      return
    }
    case 'case': {
      if (dirtyCases.has(c.id)) return void toast(`${someone()} changed the case “${c.value.title}” while you were editing it; your version stays.`)
      d.cases[c.id] = c.value
      renderCases()
      if (curCase === c.id) renderCaseForm()
      renderRef()
      return
    }
    case 'event': {
      if (dirtyEvents.has(c.id)) return void toast(`${someone()} changed the timeline event “${c.value.title}” while you were editing it; your version stays.`)
      d.events[c.id] = c.value
      renderTimelineAll()
      return
    }
    case 'snapshot':
      if (snapOpen() && snapScene === c.id && !$('#snhome').hidden) void renderSnaps()
      return
    case 'series': {
      // Series plot being typed here stays, and saves next.
      if (seriesDirty && series) {
        series = { ...c.value, title: series.title, arc: series.arc, threads: series.threads }
        toast(`The series plot was changed elsewhere while you were typing in it. Your version stays and is saved over it.`)
      } else series = c.value
      const own = P().glossaries.filter((g) => !g.series)
      if (!dirtyProject) P().glossaries = [...c.lists.filter((g) => !own.some((x) => x.id === g.id)), ...own]
      else for (const g of c.lists) if (!P().glossaries.some((x) => x.id === g.id)) P().glossaries.unshift({ ...g })
      renderGlossary()
      syncEntryLists()
      renderRef()
      if (serOpen()) renderSeries()
      return
    }
  }
}

/** An assistant moved something to the trash. It is a step of its own in the app's undo, which brings it back. */
async function trashedOutside(what: 'entry' | 'case' | 'event', id: string): Promise<void> {
  const d = data!
  const x = what === 'entry' ? d.entries[id] : what === 'case' ? d.cases[id] : d.events[id]
  if (!x) return // deleted here
  const name = ('name' in x ? x.name : x.title) || 'Untitled'
  const label = { entry: 'glossary entry', case: 'case', event: 'timeline event' }[what]
  if ((what === 'entry' ? dirtyEntries : what === 'case' ? dirtyCases : dirtyEvents).has(id))
    return void toast(`${someone()} deleted the ${label} “${name}” while you were editing it; your version stays.`)
  await structural(`delete ${label}`, () => {
    if (what === 'case') dropCase(id)
    else if (what === 'event') dropEvent(id)
    else {
      dropEntry(id)
      refreshMatcher()
      renderGlossary()
    }
    renderRef()
  })
  toast(`${someone()} moved the ${label} “${name}” to the trash.`, undoStruct)
}

/* ---------- saving ---------- */

let saveT = 0
let saving: Promise<void> | null = null
/** project.json as last read or saved: what an assistant's change to it is compared with. */
let savedProject = ''
/** Why the last save failed, or '' after a save that worked. */
let saveError = ''
/** Copies of repaired scenes being made (see keepOriginals); saves wait for them. */
let backups: Promise<void> = Promise.resolve()
const unsaved = (): boolean => dirtyProject || seriesDirty || dirtyScenes.size > 0 || dirtyEntries.size > 0 || dirtyCases.size > 0 || dirtyEvents.size > 0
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
  // Chapter plans save on their own; saving the book (or closing) saves them now too.
  const planError = await savePlans()
  if (planError) fail('Couldn’t save a chapter plan')(new Error(planError))
  if (!data) return true
  if (saving) {
    await saving
    // If that save failed, don't spin: the caller hears about it.
    if (unsaved() && !saveError) return saveNow()
    return !unsaved() && !plansDirty()
  }
  if (!unsaved()) return !plansDirty()
  // The book these changes belong to, whatever is opened meanwhile.
  const d = data
  saving = (async () => {
    const ids = [...dirtyScenes]
    dirtyScenes.clear()
    const eids = [...dirtyEntries]
    dirtyEntries.clear()
    const cids = [...dirtyCases]
    dirtyCases.clear()
    const vids = [...dirtyEvents]
    dirtyEvents.clear()
    const proj = dirtyProject
    dirtyProject = false
    status('Saving…')
    try {
      await backups
      for (const id of ids) if (d.scenes[id] && !d.scenes[id].unreadable) await api.writeScene(d.scenes[id])
      for (const id of eids) if (d.entries[id]) await api.writeEntry(d.entries[id])
      for (const id of cids) if (d.cases[id]) await api.writeCase(d.cases[id])
      for (const id of vids) if (d.events[id]) await api.writeEvent(d.events[id])
      if (proj) {
        d.project.updated = new Date().toISOString()
        logPending = false
        const text = JSON.stringify(d.project)
        await api.writeProject(d.project)
        if (data === d) savedProject = text
      }
      if (seriesDirty) await writeSeriesNow()
      saveError = ''
      status('Saved · ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
    } catch (e) {
      if (data !== d) return // left behind on purpose (see guard)
      saveError = String((e as Error)?.message || e)
      ids.forEach((id) => dirtyScenes.add(id))
      eids.forEach((id) => dirtyEntries.add(id))
      cids.forEach((id) => dirtyCases.add(id))
      vids.forEach((id) => dirtyEvents.add(id))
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
  // A chapter plan that didn't save is unsaved work too: leaving or closing must ask.
  return !unsaved() && !plansDirty()
}
// Before the window closes: null means all saved; otherwise the main process asks before closing.
/**
 * Save everything, the day's word count included. Autosave writes the count to
 * project.json at most once a minute; saving by hand or closing writes it now.
 */
function saveAll(): Promise<boolean> {
  if (data && logPending) dirtyProject = true
  return saveNow()
}
api.onFlush(async () => ((await saveAll()) ? null : saveError || 'Some changes haven’t been saved yet.'))

/* ---------- opening books ---------- */

function load(o: OpenedProject): void {
  // Anything still waiting to save belongs to the book being left.
  clearTimeout(saveT)
  clearTimeout(seriesT)
  seriesDirty = false
  api.setBook(o.path)
  savedProject = JSON.stringify(o.project)
  data = { project: o.project, scenes: o.scenes, entries: o.entries || {}, cases: o.cases || {}, events: o.events || {} }
  series = o.series ?? null
  logPending = false
  startSitting()
  if (series?.problem) toast(series.problem)
  // Scenes whose files couldn't be read keep their place, as locked stand-ins
  // that are never saved, so the next save can't drop them from the book.
  const unreadable = o.unreadable || {}
  for (const c of o.project.binder) for (const r of c.scenes) if (!data.scenes[r.id]) data.scenes[r.id] = unreadableScene(r.id, unreadable[r.id] || 'missing file')
  bookPath = o.path
  speak.stop()
  closeSecond()
  states.clear()
  clearImages()
  for (const im of o.images || []) setImage(im.name, im.data)
  structUndo.length = 0
  structRedo.length = 0
  textUndoAt.clear()
  textRedoAt.clear()
  dirtyScenes.clear()
  dirtyEntries.clear()
  dirtyCases.clear()
  dirtyEvents.clear()
  curEv = ''
  tlFilter = ''
  closePanels()
  refreshMatcher()
  dirtyProject = false
  // A chapter with no scenes at all still needs one to type into.
  for (const c of P().binder)
    if (!c.scenes.length) {
      c.scenes.push(addSceneFile())
      dirtyProject = true
    }
  if (!P().binder.length) {
    const c = newChapter('', [])
    c.scenes.push(addSceneFile())
    P().binder.push(c)
    dirtyProject = true
  }
  const bad = Object.keys(unreadable).length
  if (bad) toast(`${bad} scene file(s) couldn’t be read. They are shown locked, in their places, and won’t be saved over.`)
  backups = keepOriginals().catch((e) => fail('Couldn’t check the scenes')(e))
  void loadPlans()
  $('#welcome').hidden = true
  $('#fwhere').textContent = `Saved automatically to ${o.path}`
  syncForm()
  applyVars()
  setMode(P().view.mode)
  setBinder(P().view.binder)
  $('.writer').classList.toggle('typewriter', !!P().view.typewriter)
  const first = P().binder[0].scenes[0].id
  cur = { chapter: '', scene: '' }
  setChapterView('')
  openScene(first)
  render()
  renderGlossary()
  renderCases()
  renderTimelineAll()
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
  // saveAll, not saveNow: today's word count must reach project.json before the book closes.
  if (!data || (await saveAll())) return true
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
/** Save, then put the whole book in a .zip the writer keeps somewhere else. */
async function backupBook(): Promise<void> {
  if (!data) return
  if (!(await saveNow())) return void toast('Couldn’t save the latest changes, so no backup was made. Try again once saving works.')
  status('Backing up…')
  const r = await api.backupBook().catch(fail('Backup failed'))
  if (!r) return void status('Backup cancelled')
  const mb = r.bytes / (1024 * 1024)
  status('Backed up ' + r.path.split(/[\\/]/).pop())
  toast(`Backed up ${r.files.toLocaleString()} files (${mb < 1 ? '<1' : mb.toFixed(1)} MB) to ${r.path.split(/[\\/]/).pop()}.`)
}
/** Restore a backup as a new copy of the book, and open it. */
async function restoreBook(): Promise<void> {
  if (!(await guard())) return
  const r = await api.restoreBackup().catch(fail('Couldn’t restore the backup'))
  if (!r) return
  load(r.opened)
  toast(
    `Restored “${r.opened.project.title}” as a new copy.` +
      (r.seriesRestored ? ' Its series folder was restored beside it.' : r.linkedSeries ? ' It is linked to the series folder already there.' : '')
  )
}
$('#fbackup').onclick = (): void => void backupBook()
$('#frestore').onclick = (): void => void restoreBook()
$('#wrestore').onclick = (): void => void restoreBook()
async function importDraft(): Promise<void> {
  const f = await api.importFile().catch(fail('Couldn’t read the file'))
  if (!f) return
  let r: ReturnType<typeof parseImport>
  try {
    r = await parseImportFile(f)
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
    dropRepeats(r.chapters, false, r.chapters)
    d.scenes = Object.fromEntries(r.scenes!.map((s) => [s.id, s]))
    const o = await api.createProject(d).catch(fail('Couldn’t create the book'))
    if (o) load(o)
    return
  }
  const d = data
  const chapters = r.chapters
  const before = bookWordCount(d)
  await structural('import', () => {
    for (const s of r.scenes!) {
      d.scenes[s.id] = s
      dirtyScenes.add(s.id)
    }
    // Before any back matter (acknowledgments, about the author…) at the end.
    const at = storyEnd(P().binder)
    P().binder.splice(at, 0, ...chapters)
    dropRepeats(P().binder, S().partRestart, chapters)
    afterBinderChange()
    openScene(chapters[0].scenes[0].id, 0)
  })
  if (data === d) othersAdded(bookWordCount(d) - before)
  toast(`Added ${chapters.length} chapter(s) from ${f.name}.`, undoStruct)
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
$('#fsave').onclick = (): void => void saveAll()
$('#fshow').onclick = (): void => void api.showProjectFolder()

/* ---------- find and replace (Ctrl+F, Ctrl+H) ---------- */

// Searches every scene in binder order, like Word's Find searches the whole document.
type BookMatch = { scene: string; from: number; to: number }
let fAll: BookMatch[] = []
const parsedDocs = new WeakMap<DocJSON, PMNode>()
function findOpen(): boolean {
  return !$('#findbar').hidden
}
const bookSceneOrder = (): string[] => P().binder.flatMap((c) => c.scenes.map((s) => s.id))

function sceneNode(id: string): PMNode | null {
  const v = paneOf(id)
  if (v) return v.state.doc
  const sc = data!.scenes[id]
  if (!sc || sc.unreadable) return null
  const st = states.get(id)
  if (st) return st.doc
  let d = parsedDocs.get(sc.doc)
  if (!d) {
    d = readDoc(sc.doc).doc
    parsedDocs.set(sc.doc, d)
  }
  return d
}
function fQuery(): FindQuery | null {
  const text = $<HTMLInputElement>('#fq').value
  return text ? { text, matchCase: $<HTMLInputElement>('#fcase').checked, wholeWord: $<HTMLInputElement>('#fword').checked } : null
}
function findScan(): void {
  fAll = []
  const q = fQuery()
  if (!q || !data) return
  for (const id of bookSceneOrder()) {
    const d = sceneNode(id)
    if (d) for (const m of searchDoc(d, q)) fAll.push({ scene: id, from: m.from, to: m.to })
  }
}
/** The match that is selected in the open scene, or -1. */
function fCurIndex(): number {
  if (!view || !cur.scene) return -1
  const { from, to } = view.state.selection
  return fAll.findIndex((m) => m.scene === cur.scene && m.from === from && m.to === to)
}
/** Update the count and the highlights in the open scene. */
function fShow(): void {
  const q = fQuery()
  const i = fCurIndex()
  const c = $('#fcount')
  c.textContent = !q ? '' : !fAll.length ? 'No results' : i >= 0 ? `${i + 1} of ${fAll.length}` : `${fAll.length} result${fAll.length === 1 ? '' : 's'}`
  c.classList.toggle('none', !!q && !fAll.length)
  if (!view || !cur.scene) return
  const fs = findKey.getState(view.state)
  const query = findOpen() ? q : null
  const current = i >= 0 ? fAll[i].from : -1
  if (JSON.stringify(fs?.query ?? null) !== JSON.stringify(query) || fs?.current !== current) view.dispatch(view.state.tr.setMeta(findKey, { query, current }).setMeta('addToHistory', false))
}
let findTimer = 0
function findLater(): void {
  clearTimeout(findTimer)
  findTimer = window.setTimeout(() => {
    findScan()
    fShow()
  }, 250)
}
function fGo(m: BookMatch): void {
  if (!view) return
  if (P().view.mode === 'pages') (setMode('both'), placeFind())
  if (m.scene !== cur.scene) openScene(m.scene)
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, m.from, m.to)).scrollIntoView())
  fShow()
  fReveal()
}
/** Scroll the current match into view. ProseMirror's own scrollIntoView does nothing
 *  while the focus is in the find bar, so do it here: leave it alone if it's
 *  comfortably visible, otherwise bring it to the middle of the text column. */
function fReveal(): void {
  const el = view?.dom.querySelector<HTMLElement>('.fm.cur')
  if (!el) return
  const box = $('.writer').getBoundingClientRect()
  const r = el.getBoundingClientRect()
  const bar = $('#findbar').getBoundingClientRect()
  const top = Math.max(box.top, bar.bottom) + 8
  if (r.top < top || r.bottom > box.bottom - 24) el.scrollIntoView({ block: 'center', inline: 'nearest' })
}
// Where searching starts while the search is typed: the cursor when Find opened.
let fAnchor = { scene: '', pos: 0 }
function setAnchor(): void {
  fAnchor = { scene: cur.scene, pos: view ? view.state.selection.from : 0 }
}
/** Go to the next (1) or previous (-1) match after the selection, across scenes; wraps around. */
function fStep(dir: 1 | -1, fromAnchor = false): void {
  findScan()
  if (!fAll.length || !view) return fShow()
  const order = bookSceneOrder()
  const at = (m: BookMatch): number => order.indexOf(m.scene)
  let t: BookMatch | undefined
  if (fromAnchor) {
    const si = order.indexOf(fAnchor.scene)
    t = fAll.find((m) => at(m) > si || (at(m) === si && m.from >= fAnchor.pos))
  } else {
    const si = cur.scene ? order.indexOf(cur.scene) : -1
    const sel = view.state.selection
    if (dir > 0) t = fAll.find((m) => at(m) > si || (at(m) === si && m.from >= sel.to && !(m.from === sel.from && m.to === sel.to)))
    else t = [...fAll].reverse().find((m) => at(m) < si || (at(m) === si && m.to <= sel.from && !(m.from === sel.from && m.to === sel.to)))
  }
  fGo(t ?? (dir > 0 ? fAll[0] : fAll[fAll.length - 1]))
  if (!fromAnchor) setAnchor()
}
function setReplace(on: boolean): void {
  $('#frep').hidden = !on
  $('#fmode').setAttribute('aria-expanded', String(on))
  $('#fmode').title = on ? 'Hide replace' : 'Show replace (Ctrl+H)'
}
/** Keep the bar at the top right of the text column, clear of the page preview. */
function placeFind(): void {
  const r = $('.writer').getBoundingClientRect()
  if (!r.width) return
  const bar = $('#findbar')
  bar.style.top = r.top + 10 + 'px'
  bar.style.right = Math.max(8, window.innerWidth - r.right + 14) + 'px'
  bar.style.width = Math.min(440, r.width - 28) + 'px'
}
window.addEventListener('resize', () => findOpen() && placeFind())
function openFind(replace: boolean): void {
  if (!data) return
  if (P().view.mode === 'pages') setMode('both')
  // Matches are shown in the editor, so leave the read-only chapter for its first scene.
  if (chapterView && cur.scene) openScene(cur.scene, 0)
  $('#findbar').hidden = false
  placeFind()
  setReplace(replace)
  // Like Word: a short selection in the text becomes the search.
  const fq = $<HTMLInputElement>('#fq')
  if (view && cur.scene && view.hasFocus()) {
    const { from, to } = view.state.selection
    const t = view.state.doc.textBetween(from, to, '\n')
    if (t.trim() && t.length <= 100 && !t.includes('\n')) fq.value = t
  }
  setAnchor()
  findScan()
  fShow()
  const target = replace && fq.value ? $<HTMLInputElement>('#fr') : fq
  target.focus()
  target.select()
}
function closeFind(): void {
  if (!findOpen()) return
  $('#findbar').hidden = true
  fShow()
  view?.focus()
}
function fReplaceOne(): void {
  findScan()
  const i = fCurIndex()
  // As in Word, the first press finds the next match; the next one replaces it.
  if (i < 0 || locked() || !view) return fStep(1)
  const m = fAll[i]
  const r = $<HTMLInputElement>('#fr').value
  const st = view.state
  const marks = st.doc.resolve(m.from + 1).marks().filter((x) => x.type === schema.marks.comment || ownMark(x))
  const tr = st.tr.replaceWith(m.from, m.to, r ? schema.text(r, marks) : Fragment.empty)
  tr.setSelection(TextSelection.create(tr.doc, m.from + r.length))
  closeHistory(tr)
  view.dispatch(tr)
  fStep(1)
}
async function fReplaceAll(): Promise<void> {
  const q = fQuery()
  if (!q || !data) return
  const r = $<HTMLInputElement>('#fr').value
  const changes: [string, DocJSON][] = []
  let n = 0
  for (const id of bookSceneOrder()) {
    const sc = data.scenes[id]
    if (!sc || sc.unreadable) continue
    const out = replaceAllIn(sc.doc, q, r, tracker())
    if (!out.count) continue
    changes.push([id, out.doc])
    n += out.count
  }
  if (!n) return void toast('Nothing to replace.')
  const ids = changes.map(([id]) => id)
  await structural(
    `replace “${q.text}” with “${r}”`,
    () => {
      for (const [id, doc] of changes) setSceneDoc(id, doc, { history: false })
    },
    ids
  )
  scheduleSave()
  schedule()
  renderTree()
  findScan()
  fShow()
  toast(`Replaced ${n.toLocaleString()} ${n === 1 ? 'match' : 'matches'} in ${ids.length} ${ids.length === 1 ? 'scene' : 'scenes'}.`, undoStruct)
}
$('#fq').addEventListener('input', () => {
  findScan()
  if (fAll.length) fStep(1, true)
  else fShow()
})
for (const id of ['#fcase', '#fword']) $(id).addEventListener('change', () => (findScan(), fAll.length ? fStep(1, true) : fShow()))
$('#fq').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    fStep(e.shiftKey ? -1 : 1)
  }
})
$('#fr').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    fReplaceOne()
  }
})
$('#findbar').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeFind()
  }
})
$('#fnext').onclick = (): void => fStep(1)
$('#fprev').onclick = (): void => fStep(-1)
$('#fclose').onclick = closeFind
$('#fmode').onclick = (): void => {
  setReplace($('#frep').hidden === true)
  if (!$('#frep').hidden) $('#fr').focus()
}
$('#fone').onclick = fReplaceOne
$('#fall').onclick = (): void => void fReplaceAll()
window.addEventListener(
  'keydown',
  (e) => {
    if (!data || !$('#welcome').hidden) return
    const k = e.key.toLowerCase()
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (k === 'f' || k === 'h')) {
      if ((e.target as HTMLElement | null)?.closest?.('dialog')) return
      e.preventDefault()
      e.stopPropagation()
      openFind(k === 'h')
    } else if (e.key === 'F3' && fQuery()) {
      e.preventDefault()
      if (!findOpen()) $('#findbar').hidden = false
      fStep(e.shiftKey ? -1 : 1)
    }
  },
  true
)

/* ---------- export ---------- */

// What the export buttons (and the File menu) export: the whole book, the
// chapter or scene being written, or a run of chapters.
interface ExportScope {
  chapters?: string[]
  scene?: string
  /** Added to the file name, e.g. "Chapter 3". */
  name: string
  /** For the panel: "Chapter 3, “The Library”". */
  label: string
}
const WHOLE_BOOK: ExportScope = { name: '', label: 'the whole book' }
function chapterName(ch: ChapterEntry): string {
  const nums = numbers()
  if (isPart(ch)) return partName(nums.get(ch.id), ch.title, S().partLabel)
  // With numbers that start again, "Chapter 1" alone could be any part's.
  const part = S().partRestart ? partsOf(P().binder).get(ch.id) : undefined
  return ch.kind === 'chapter' ? `${part ? `Part ${nums.get(part.id)}, ` : ''}Chapter ${nums.get(ch.id)}` : ch.title.trim() || matterInfo(ch.matter)?.label || 'Untitled section'
}
const chapterLong = (ch: ChapterEntry): string => (ch.kind === 'chapter' && own(ch) ? `${chapterName(ch)}, “${own(ch)}”` : chapterName(ch))
function exportScope(): ExportScope {
  const kind = $<HTMLSelectElement>('#xscope').value
  const whole = WHOLE_BOOK
  if (!data) return whole
  const ch = chapterOf(cur.chapter)
  if (kind === 'chapter' && ch) return { chapters: [ch.id], name: chapterName(ch), label: chapterLong(ch) }
  if (kind === 'scene' && ch && data.scenes[cur.scene]) {
    const si = ch.scenes.findIndex((s) => s.id === cur.scene)
    const sl = sceneLabel(data.scenes[cur.scene], si)
    return { scene: cur.scene, name: `${chapterName(ch)} - ${sl}`, label: `the scene “${sl}” in ${chapterName(ch)}` }
  }
  const part = ch && (startsPart(ch) ? ch : partsOf(data.project.binder).get(ch.id))
  if (kind === 'part' && part) {
    const b = P().binder
    const i = b.indexOf(part)
    const all = b.slice(i, partEnd(b, i))
    const n = all.filter((c) => !isPart(c)).length
    return { chapters: all.map((c) => c.id), name: chapterName(part), label: `${chapterName(part)} (${n} ${n === 1 ? 'chapter' : 'chapters'})` }
  }
  if (kind === 'range') {
    const b = P().binder
    let i = b.findIndex((c) => c.id === $<HTMLSelectElement>('#xfrom').value)
    let j = b.findIndex((c) => c.id === $<HTMLSelectElement>('#xto').value)
    if (i < 0 || j < 0) return whole
    if (i > j) [i, j] = [j, i]
    const name = i === j ? chapterName(b[i]) : `${chapterName(b[i])} to ${chapterName(b[j])}`
    return { chapters: b.slice(i, j + 1).map((c) => c.id), name, label: i === j ? chapterLong(b[i]) : `${chapterName(b[i])} through ${chapterName(b[j])} (${j - i + 1} chapters)` }
  }
  return whole
}
function syncExportScope(): void {
  if (!data) return
  const ch = chapterOf(cur.chapter)
  const opts = Array.from($<HTMLSelectElement>('#xscope').options)
  opts[1].textContent = ch ? `This chapter (${chapterName(ch)})` : 'This chapter'
  opts[2].textContent = ch && data.scenes[cur.scene] ? `This scene (${sceneLabel(data.scenes[cur.scene], ch.scenes.findIndex((s) => s.id === cur.scene))})` : 'This scene'
  const part = ch && (startsPart(ch) ? ch : partsOf(P().binder).get(ch.id))
  opts[4].textContent = part ? `This part (${chapterName(part)})` : 'This part'
  opts[4].hidden = opts[4].disabled = !part
  if (!part && $<HTMLSelectElement>('#xscope').value === 'part') $<HTMLSelectElement>('#xscope').value = 'book'
  const list = P().binder.map((c) => `<option value="${esc(c.id)}">${esc(chapterLong(c))}</option>`).join('')
  for (const id of ['#xfrom', '#xto']) {
    const sel = $<HTMLSelectElement>(id)
    const was = sel.value
    sel.innerHTML = list
    sel.value = P().binder.some((c) => c.id === was) ? was : cur.chapter
  }
  $('#xrange').hidden = $<HTMLSelectElement>('#xscope').value !== 'range'
  syncCover()
  const sc = exportScope()
  $('#xwhat').textContent = `These buttons export ${sc.label}. (The File menu’s export commands always export the whole book.)`
  $('#mswhat').innerHTML = `Exports ${esc(sc.label)}. To export part of the book, choose it under File → <b>What to export</b>.`
}
for (const id of ['#xscope', '#xfrom', '#xto']) $(id).addEventListener('change', syncExportScope)
const exportName = (sc: ExportScope): string => (sc.name ? `${P().title} - ${sc.name}` : P().title)
const scopedBlocks = (sc: ExportScope, notes?: NotePlace): HTMLElement[] => bookBlocks(data!, document, { chapters: sc.chapters, scene: sc.scene, notes }).blocks
/** Plain text and the manuscript have no pages, so footnotes go at the end of each chapter there. */
const pagelessNotes = (): NotePlace | undefined => (S().notes === 'foot' ? 'chapter' : undefined)


/** A box set to export in place of this book. */
interface BoxExport {
  title: string
  author: string
  id: string
  cover?: string
  blocks: () => HTMLElement[]
}
interface PdfOptions {
  /** PDF/X-1a in black and white. */
  pdfx?: boolean
  /** A large print edition at this many points. */
  large?: number
  /** Its page size, or '' for the book's. */
  trim?: string
}
const pdfOptions = (): PdfOptions => ({ pdfx: $<HTMLSelectElement>('#xpdfk').value === 'x', large: +$<HTMLSelectElement>('#xpdfe').value, trim: $<HTMLSelectElement>('#xpdft').value })
$('#xpdft').innerHTML = '<option value="">The book’s own</option>' + TRIMS.filter((t) => t[2] >= 6).map((t) => `<option value="${t[0]}">${esc(t[1])}</option>`).join('')
function syncPdfOptions(): void {
  const o = pdfOptions()
  $('#xpdftw').hidden = !o.large
  $('#xpdfn').textContent =
    (o.pdfx
      ? 'Experimental: no print shop has checked a file made this way yet. It is PDF/X-1a:2001 in gray only, for a black and white interior. Ask the print shop to preflight it before you order, or send the ordinary PDF.'
      : 'The PDF is page for page as the preview shows it, in pure black, with every font embedded.') +
    (o.large ? ' Large print sets the whole book again: ragged right, no hyphens, and nothing smaller than the text. The book itself stays as it is.' : '')
}
for (const id of ['#xpdfk', '#xpdfe']) $(id).addEventListener('change', syncPdfOptions)
syncPdfOptions()

/** Lay out part of the book, or all of it, with other settings than the book's. */
async function layOut(blocks: () => HTMLElement[], s: BookSettings, large: boolean, by: { title: string; author: string } = P()): Promise<Page[]> {
  await loadFont(s.font, s.size)
  const root = document.documentElement
  const { style, classes } = bookVars(s)
  // The pages are measured in this window, so it takes on the other look until that's done.
  for (const [k, v] of Object.entries(style)) root.style.setProperty(k, v)
  for (const [k, v] of Object.entries(classes)) root.classList.toggle(k, v)
  root.classList.toggle('large', large)
  try {
    return paginate({ blocks: blocks(), settings: s, title: by.title, author: by.author, stage })
  } finally {
    stage.innerHTML = ''
    root.classList.remove('large')
    applyVars()
  }
}
async function exportPdf(sc = exportScope(), o: PdfOptions = pdfOptions(), set?: BoxExport): Promise<void> {
  if (!data) return
  if (!set) render()
  const s = o.large ? largePrint(S(), o.large, o.trim || '') : S()
  // Part of the book is paginated on its own, numbered from page 1.
  status('Making PDF…')
  const pages = set ? await layOut(set.blocks, s, !!o.large, set) : sc.name || o.large ? await layOut(() => scopedBlocks(sc), s, !!o.large) : PAGES
  if (!data) return
  const vars = bookVars(s)
  if (o.large) vars.classes.large = true
  const p = await api
    .exportPdf({
      title: (set?.title ?? exportName(sc)) + (o.large ? ' - large print' : '') + (o.pdfx ? ' - PDFX' : ''),
      width: s.w,
      height: s.h,
      bleed: s.bleed ? BLEED : 0,
      pdfx: !!o.pdfx,
      rootClass: Object.entries(vars.classes)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(' '),
      rootStyle: Object.entries(vars.style)
        .map(([k, v]) => `${k}:${v}`)
        .join(';'),
      pages: pages.map((pg) => {
        const c = pg.el.cloneNode(true) as HTMLElement
        c.classList.remove('cur')
        return c.outerHTML
      }).join('')
    })
    .catch(fail('PDF export failed'))
  if (p) status('Exported ' + p.split(/[\\/]/).pop())
  else status('Export cancelled')
}
async function exportDocx(sc = exportScope(), set?: BoxExport): Promise<void> {
  if (!data) return
  status('Making Word file…')
  try {
    const bytes = await buildDocx({ blocks: set ? set.blocks() : scopedBlocks(sc), settings: S(), title: (set ?? P()).title, author: (set ?? P()).author })
    const p = await api.saveExport(set?.title ?? exportName(sc), 'docx', bytes)
    status(p ? 'Exported ' + p.split(/[\\/]/).pop() : 'Export cancelled')
  } catch (e) {
    fail('Word export failed')(e)
  }
}
async function exportText(sc = exportScope()): Promise<void> {
  if (!data) return
  try {
    const p = await api.saveExport(exportName(sc), 'txt', buildText(scopedBlocks(sc, pagelessNotes())))
    status(p ? 'Exported ' + p.split(/[\\/]/).pop() : 'Export cancelled')
  } catch (e) {
    fail('Text export failed')(e)
  }
}
async function exportEpub(sc = exportScope(), set?: BoxExport): Promise<void> {
  if (!data) return
  status('Making ebook…')
  try {
    const bytes = await buildEpub(set ? { ...set, blocks: set.blocks(), settings: S() } : { blocks: scopedBlocks(sc, 'foot'), settings: S(), title: exportName(sc), author: P().author, cover: P().cover, id: P().id + (sc.name ? '-' + sc.name.replace(/[^A-Za-z0-9]+/g, '-') : '') })
    const p = await api.saveExport(set?.title ?? exportName(sc), 'epub', bytes)
    status(p ? 'Exported ' + p.split(/[\\/]/).pop() : 'Export cancelled')
  } catch (e) {
    fail('Ebook export failed')(e)
  }
}
const boxSet = initBoxSet({
  api,
  data: () => data,
  path: () => bookPath,
  inSeries: () => (series && !series.problem ? series.title : null),
  save: () => saveAll(),
  pickImage,
  export: (kind, set) => (kind === 'pdf' ? exportPdf(WHOLE_BOOK, pdfOptions(), set) : kind === 'docx' ? exportDocx(WHOLE_BOOK, set) : exportEpub(WHOLE_BOOK, set)),
  toast,
  esc
})
function openBoxSet(): void {
  if (!data) return
  closePanels()
  panel('boxp', true)
  boxSet.render()
}
$('#fbox').onclick = openBoxSet
$('#xbox').onclick = (): void => panel('boxp', false)
$('#xepub').onclick = (): void => void exportEpub()
$('#xpdf').onclick = (): void => void exportPdf()
$('#xdocx').onclick = (): void => void exportDocx()
$('#xtxt').onclick = (): void => void exportText()

/* ---------- series ---------- */

// A series folder holds glossary lists, cases and the series plot shared by
// every book in it (see SeriesFile in core/model.ts). The main process decides
// which folder each entry and case is saved in; the page only marks lists and
// cases as shared.

const serOpen = (): boolean => $('#serp').classList.contains('open')
function openSeries(): void {
  if (!data) return
  closePanels()
  renderSeries()
  panel('serp', true)
}
$('#fseries').onclick = openSeries
$('#xser').onclick = (): void => panel('serp', false)

let seriesT = 0
/** The series' name, plot or threads changed and aren't saved yet. */
let seriesDirty = false
/** Save the series' name, plot and threads a moment after the last keystroke. */
function seriesChanged(): void {
  seriesDirty = true
  clearTimeout(seriesT)
  seriesT = window.setTimeout(() => void saveSeriesInfo(), 600)
}
async function saveSeriesInfo(): Promise<void> {
  seriesDirty = true
  await saveNow()
}
async function writeSeriesNow(): Promise<void> {
  clearTimeout(seriesT)
  const s = series
  seriesDirty = false
  if (!s || s.problem) return
  try {
    const r = await api.writeSeries({ title: s.title, arc: s.arc, threads: s.threads })
    // Only what main keeps: the title, plot and threads may have been typed in since.
    if (series === s) Object.assign(s, { id: r.id, books: r.books, folder: r.folder })
  } catch (e) {
    if (series === s) seriesDirty = true
    throw e
  }
}

function renderSeries(): void {
  if (!data) return
  const box = $('#serbody')
  const copy = `<h3>Copy from another book</h3><p class="note">Copy glossary lists, their entries and case files from any ${APP_NAME} book into this one, once. Entries and cases already here by the same name are left alone. Later changes in either book stay in that book.</p><div class="badd"><button data-s="copy">Copy from a book…</button></div>`
  if (!series) {
    box.innerHTML =
      `<p class="note">Put this book in a series to share its glossary lists (characters, places, terms…), case files and the series plot with the other books. Shared things live in a series folder, usually next to the book’s folder. Every book in the series sees the same entries, so a change made in one book shows in all of them.</p>` +
      `<label class="f v"><span>Series name</span><input type="text" id="sname0" placeholder="e.g. The Hawk Files"></label>` +
      `<div class="badd"><button data-s="start" class="pri">Start a series with this book</button><button data-s="join">Join a series…</button></div>` +
      copy +
      leftHtml()
    return
  }
  if (series.problem) {
    box.innerHTML =
      `<p class="note">${esc(series.problem)}</p><div class="badd"><button data-s="relink" class="pri">Find the series folder…</button><button data-s="leave">Leave the series…</button></div>` +
      copy +
      leftHtml()
    return
  }
  const s = series
  const books = s.books
    .map(
      (b) =>
        `<li><span class="bt">${b.number}. ${esc(b.title || 'Untitled book')}</span>${
          b.id === P().id ? '<span class="here">this book</span>' : `<button data-sopen="${esc(b.id)}">Open</button>`
        }</li>`
    )
    .join('')
  const lists = P()
    .glossaries.map(
      (g) =>
        `<label class="f c"><input type="checkbox" data-slist="${esc(g.id)}"${g.series ? ' checked' : ''}><span>${esc(g.name)} <small>${entriesIn(g.id).length} ${entriesIn(g.id).length === 1 ? 'entry' : 'entries'}</small></span></label>`
    )
    .join('')
  const cases = Object.values(data.cases)
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((c) => `<label class="f c"><input type="checkbox" data-scase="${esc(c.id)}"${c.series ? ' checked' : ''}><span>${esc(c.title)} <small>${c.status}</small></span></label>`)
    .join('')
  const bookTitle = (id: string): string => s.books.find((b) => b.id === id)?.title || ''
  const threads = s.threads
    .map(
      (t, i) =>
        `<div class="sthread${t.status === 'resolved' ? ' resolved' : ''}"><div class="srow"><input type="text" data-tf="title" data-ti="${i}" value="${esc(t.title)}" placeholder="What is it? e.g. Who framed Tanner" aria-label="Plot thread"><select data-tf="status" data-ti="${i}" aria-label="Status"><option value="open"${
          t.status === 'open' ? ' selected' : ''
        }>Open</option><option value="resolved"${t.status === 'resolved' ? ' selected' : ''}>Resolved</option></select><button class="x" data-tdel="${i}" title="Remove" aria-label="Remove">×</button></div>` +
        `<textarea data-tf="notes" data-ti="${i}" rows="2" placeholder="Where it stands, what pays it off" aria-label="Notes">${esc(t.notes)}</textarea>` +
        (bookTitle(t.book) ? `<div class="from">From ${esc(bookTitle(t.book))}</div>` : '') +
        `</div>`
    )
    .join('')
  box.innerHTML =
    `<label class="f v"><span>Series name</span><input type="text" id="sname" value="${esc(s.title)}"></label>` +
    `<label class="f v"><span>This book’s number in the series</span><input type="number" id="snum" min="1" max="999" value="${P().series?.number ?? 1}"></label>` +
    `<p class="note tiny">Series folder: ${esc(s.folder)}</p>` +
    `<h3>Books</h3><ul class="sbooks">${books}</ul><div class="badd" style="margin-top:8px"><button data-s="next" class="pri">Start the next book…</button></div>` +
    `<p class="note">The next book gets this book’s page setup, author and dictionary, the shared lists and cases, and empty copies of this book’s own lists.</p>` +
    `<h3>Shared with the series</h3><div class="sshare">${lists || '<p class="note">No glossary lists.</p>'}${cases ? `<p class="note">Case files</p>${cases}` : ''}</div>` +
    `<p class="note">Ticked lists and cases are kept in the series folder and every book sees them. Unticking one moves it back into this book only, and the other books stop seeing it.</p>` +
    `<h3>Series plot</h3><label class="f v"><span>Where the series starts, where it’s headed</span><textarea id="sarc" rows="6">${esc(s.arc)}</textarea></label>` +
    `<h3>Plot threads</h3><p class="note">Storylines that run across books: set up in one, paid off in a later one.</p>${threads}<div class="badd"><button data-s="thread">+ Add plot thread</button></div>` +
    copy +
    `<h3>Leave the series</h3><p class="note">Take this book out of the series. It keeps its own copies of the shared lists, entries, cases and series plot, so nothing is lost; after that, changes no longer pass between this book and the series. The other books keep the series as it is.</p><div class="badd"><button data-s="leave">Leave the series…</button></div>` +
    leftHtml()
}

/** The series plot as it was when this book left its series: a read-only copy. */
function leftHtml(): string {
  const l = P().leftSeries
  if (!l) return ''
  const from = (id: string): string => l.books.find((b) => b.id === id)?.title || ''
  const threads = l.threads
    .map(
      (t) =>
        `<div class="sthread${t.status === 'resolved' ? ' resolved' : ''}"><div class="srow"><b>${esc(t.title || 'Untitled')}</b><span class="st">${t.status}</span></div>${t.notes ? `<p class="note">${esc(t.notes)}</p>` : ''}${
          from(t.book) ? `<div class="from">From ${esc(from(t.book))}</div>` : ''
        }</div>`
    )
    .join('')
  return (
    `<div id="sleft"><h3>Kept from “${esc(l.title)}”</h3><p class="note">This book was book ${l.number} of “${esc(l.title)}” until ${esc(new Date(l.left).toLocaleDateString())}. This is the series plot as it was then; it doesn’t change with the series.</p>` +
    `<h4>Series plot</h4><p class="note sarc0">${esc(l.arc) || '(none)'}</p>` +
    (threads ? `<h4>Plot threads</h4>${threads}` : '') +
    `</div>`
  )
}

$('#serbody').addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement
  const b = t.closest('button') as HTMLButtonElement | null
  if (!b) return
  if (b.dataset.sopen) return void openSeriesBook(b.dataset.sopen)
  if (b.dataset.tdel) return void removeThread(+b.dataset.tdel)
  switch (b.dataset.s) {
    case 'start':
      return void startSeries($<HTMLInputElement>('#sname0').value)
    case 'join':
      return void joinSeries()
    case 'relink':
      return void joinSeries()
    case 'next':
      return void nextBook()
    case 'leave':
      return void leaveSeries()
    case 'copy':
      return void copyFromBook()
    case 'thread':
      if (!series) return
      series.threads.push(newThread('', P().id))
      renderSeries()
      $<HTMLInputElement>(`[data-tf="title"][data-ti="${series.threads.length - 1}"]`).focus()
      return seriesChanged()
  }
})
$('#serbody').addEventListener('input', (ev) => {
  const t = ev.target as HTMLInputElement
  if (!series) return
  if (t.id === 'sname') return ((series.title = t.value), seriesChanged())
  if (t.id === 'sarc') return ((series.arc = t.value), seriesChanged())
  if (t.id === 'snum' && P().series) {
    const n = Math.round(+t.value)
    if (n >= 1 && n <= 999) {
      P().series!.number = n
      projectChanged()
    }
    return
  }
  const i = t.dataset.ti
  if (i != null && series.threads[+i]) {
    const th = series.threads[+i]
    if (t.dataset.tf === 'title') th.title = t.value
    else if (t.dataset.tf === 'notes') th.notes = t.value
    seriesChanged()
  }
})
$('#serbody').addEventListener('change', (ev) => {
  const t = ev.target as HTMLInputElement
  if (t.dataset.slist) return void shareList(t.dataset.slist, t.checked)
  if (t.dataset.scase) return void shareCase(t.dataset.scase, t.checked)
  if (t.dataset.tf === 'status' && series) {
    const th = series.threads[+t.dataset.ti!]
    if (th) th.status = t.value === 'resolved' ? 'resolved' : 'open'
    renderSeries()
    seriesChanged()
  }
  if (t.id === 'snum') renderSeries()
})

async function removeThread(i: number): Promise<void> {
  const th = series?.threads[i]
  if (!th) return
  if (th.title.trim() || th.notes.trim()) {
    if ((await ask(`Remove the plot thread “${th.title || 'Untitled'}”? This can’t be undone.`, 'Remove')) === null) return
  }
  series!.threads.splice(i, 1)
  renderSeries()
  await saveSeriesInfo()
}

/** Share a glossary list with the series, or keep it in this book only. Its entries move when the book saves. */
async function shareList(id: string, on: boolean): Promise<void> {
  const g = P().glossaries.find((x) => x.id === id)
  if (!g || !series || series.problem || !!g.series === on) return
  if (!on) {
    const ok = await ask(
      `Keep “${g.name}” in this book only? Its ${entriesIn(id).length} entries move into this book’s folder, and the other books in the series stop seeing the list.`,
      'Keep in this book'
    )
    if (ok === null) return void renderSeries()
  }
  await structural(on ? 'share list' : 'unshare list', () => {
    if (on) g.series = true
    else delete g.series
  })
  projectChanged()
  await saveNow()
  renderGlossary()
  renderSeries()
}

/** Share a case with the series, or keep it in this book only. */
async function shareCase(id: string, on: boolean): Promise<void> {
  const c = data?.cases[id]
  if (!c || !series || series.problem || !!c.series === on) return
  // The same object, not a copy: an older undo step holds it, and must not bring back the unshared one.
  if (on) c.series = true
  else delete c.series
  dirtyCases.add(id)
  await saveNow()
  renderCases()
  renderSeries()
}

/** After linking or relinking a series, read the book again so the series' lists and cases show. */
async function reloadWithSeries(): Promise<void> {
  if (!(await saveNow())) return void toast(`Couldn’t save the book: ${saveError}`)
  const o = await api.reloadBook().catch(fail('Couldn’t read the book again'))
  if (!o) return
  load(o)
  await mergeSameNamedLists()
  openSeries()
}

async function startSeries(title = ''): Promise<void> {
  if (!data) return
  let name = title.trim()
  if (!name) {
    const a = await ask('What is the series called? You’ll choose where to keep its folder next.', 'Next', { input: '', label: 'Series name' })
    if (a === null) return
    name = a.trim() || `${P().title} series`
  }
  if (!(await saveNow())) return void toast(`Couldn’t save the book: ${saveError}`)
  const link = await api.seriesCreate(name).catch(fail('Couldn’t create the series'))
  if (!link) return
  P().series = link
  // A series is mostly about a shared cast and world: share every list to start
  // with. Cases usually belong to one book, so they stay put unless ticked.
  for (const g of P().glossaries) g.series = true
  projectChanged()
  await reloadWithSeries()
  toast(`“${name}” started. This book’s glossary lists are now shared with the series; untick any that belong to this book only.`)
}

async function joinSeries(): Promise<void> {
  if (!data) return
  if (!(await saveNow())) return void toast(`Couldn’t save the book: ${saveError}`)
  const link = await api.seriesPick().catch(fail('Couldn’t use that series'))
  if (!link) return
  const relink = !!P().series
  P().series = link
  projectChanged()
  await reloadWithSeries()
  if (series && !series.problem) toast(relink ? `Found “${series.title}” again.` : `This book is now book ${link.number} of “${series.title}”.`)
}

/**
 * When a book joins a series, its own list called, say, "Characters" and the
 * series' "Characters" become one list: the book's entries move into the
 * series' list. Entries with a name the series list already has are kept, and named.
 */
async function mergeSameNamedLists(): Promise<void> {
  if (!data) return
  const key = (n: string): string => n.trim().toLowerCase()
  const shared = P().glossaries.filter((g) => g.series)
  const pairs = P()
    .glossaries.filter((g) => !g.series)
    .map((g) => [g, shared.find((x) => key(x.name) === key(g.name))] as const)
    .filter((p) => p[1])
  if (!pairs.length) return
  const dupes: string[] = []
  let moved = 0
  await structural('merge lists into the series', () => {
    for (const [own, sh] of pairs) {
      const have = new Set(entriesIn(sh!.id).map((e) => key(e.name)))
      for (const e of entriesIn(own.id)) {
        if (e.name.trim() && have.has(key(e.name))) dupes.push(e.name)
        data!.entries[e.id] = { ...e, list: sh!.id }
        dirtyEntries.add(e.id)
        moved++
      }
      P().glossaries = P().glossaries.filter((g) => g.id !== own.id)
    }
  })
  projectChanged()
  await saveNow()
  refreshMatcher()
  renderGlossary()
  syncEntryLists()
  renderRef()
  toast(
    `Merged ${pairs.length} list(s) with the series’ lists of the same name (${moved} entries).` +
      (dupes.length ? ` These names are now in a list twice; check them: ${[...new Set(dupes)].slice(0, 8).join(', ')}.` : ''),
    undoStruct
  )
}

/** Take this book out of its series, keeping copies of everything it used from it. */
async function leaveSeries(): Promise<void> {
  if (!data || !series) return
  const name = series.title
  let msg: string
  if (series.problem) {
    msg = `Leave the series? Its folder can’t be found, so its shared lists, cases and plot can’t be copied into this book. Only the book’s own lists and cases stay.`
  } else {
    const lists = P().glossaries.filter((g) => g.series)
    const entries = lists.reduce((n, g) => n + entriesIn(g.id).length, 0)
    const cases = Object.values(data.cases).filter((c) => c.series).length
    msg =
      `Take this book out of “${name}”? It keeps its own copies of ${lists.length} shared ${lists.length === 1 ? 'list' : 'lists'} (${entries} ${entries === 1 ? 'entry' : 'entries'}), ` +
      `${cases} shared ${cases === 1 ? 'case' : 'cases'} and the series plot. After that, a change in this book or in the series no longer shows in the other. ` +
      `The series folder and its other books aren’t changed, except that this book leaves its list of books.`
  }
  if ((await ask(msg, 'Leave series')) === null) return
  if (!series.problem) await saveSeriesInfo()
  if (!(await saveNow())) return void toast(`Couldn’t save the book: ${saveError}`)
  const r = await api.seriesLeave().catch(fail('Couldn’t leave the series'))
  if (!r) return
  load(r.book)
  openSeries()
  toast(
    `This book has left “${name}”. It now has its own copies of ${r.lists} ${r.lists === 1 ? 'list' : 'lists'}, ${r.entries} ${r.entries === 1 ? 'entry' : 'entries'} and ${r.cases} ${r.cases === 1 ? 'case' : 'cases'}.` +
      (r.warning ? ` ${r.warning}` : '')
  )
}

async function openSeriesBook(id: string): Promise<void> {
  if (!(await guard())) return
  const o = await api.seriesOpenBook(id).catch(fail('Couldn’t open the book'))
  if (o) load(o)
}

async function nextBook(title = ''): Promise<void> {
  if (!data || !series || series.problem) return
  let name = title.trim()
  if (!name) {
    const a = await ask('What is the next book called? You’ll choose where to save it next.', 'Next', { input: 'Untitled book', label: 'Title' })
    if (a === null) return
    name = a.trim() || 'Untitled book'
  }
  if (!(await guard())) return
  const d = newProject(name, P().author)
  d.project.settings = JSON.parse(JSON.stringify(P().settings))
  d.project.view = { ...P().view }
  d.project.target = P().target
  d.project.dictionary = [...P().dictionary]
  d.project.glossaries = P().glossaries.map((g) => (g.series ? { ...g } : { id: newId(), name: g.name }))
  const o = await api.seriesNextBook(d).catch(fail('Couldn’t create the book'))
  if (!o) return
  load(o)
  toast(`“${name}” is book ${o.project.series?.number ?? ''} of “${o.series?.title ?? 'the series'}”.`)
}

/** Copy lists, entries and cases from another book into this one, once. */
async function copyFromBook(): Promise<void> {
  if (!data) return
  const lib = await api.readLibrary().catch(fail('Couldn’t read that book'))
  if (!lib || !data) return
  const key = (n: string): string => n.trim().toLowerCase()
  let entries = 0
  let cases = 0
  let skipped = 0
  await structural('copy from a book', () => {
    const listFor = new Map<string, string>()
    for (const g of lib.glossaries) {
      const here = P().glossaries.find((x) => key(x.name) === key(g.name))
      if (here) listFor.set(g.id, here.id)
      else {
        const id = newId()
        P().glossaries.push({ id, name: g.name })
        listFor.set(g.id, id)
      }
    }
    const idFor = new Map<string, string>()
    for (const e of lib.entries) {
      const list = listFor.get(e.list)
      if (!list) continue
      const same = Object.values(data!.entries).find((x) => x.list === list && key(x.name) === key(e.name) && e.name.trim())
      if (same || data!.entries[e.id]) {
        idFor.set(e.id, same?.id || e.id)
        skipped++
        continue
      }
      const copy: GlossaryEntry = { ...e, id: newId(), list, aliases: [...e.aliases], updated: new Date().toISOString() }
      data!.entries[copy.id] = copy
      dirtyEntries.add(copy.id)
      idFor.set(e.id, copy.id)
      entries++
    }
    for (const c of lib.cases) {
      if (data!.cases[c.id] || Object.values(data!.cases).some((x) => key(x.title) === key(c.title))) {
        skipped++
        continue
      }
      // Scene references point into the other book, so they are left out.
      const copy: CaseFile = JSON.parse(JSON.stringify(c))
      copy.id = newId()
      delete copy.series
      copy.suspects = copy.suspects.map((s) => ({ ...s, entry: idFor.get(s.entry) || '' }))
      copy.evidence = copy.evidence.map((x) => ({ ...x, scene: '' }))
      copy.clues = copy.clues.map((x) => ({ ...x, planted: '', revealed: '' }))
      copy.timeline = copy.timeline.map((x) => ({ ...x, scene: '' }))
      copy.updated = new Date().toISOString()
      data!.cases[copy.id] = copy
      dirtyCases.add(copy.id)
      cases++
    }
  })
  projectChanged()
  refreshMatcher()
  renderGlossary()
  renderCases()
  syncEntryLists()
  renderRef()
  if (serOpen()) renderSeries()
  toast(`Copied ${entries} entries and ${cases} cases from “${lib.title}”.${skipped ? ` ${skipped} already here by name were left alone.` : ''}`, undoStruct)
}

/* ---------- menu ---------- */

api.onMenu((a: MenuAction) => {
  const needBook = !['new', 'open', 'import', 'about', 'toggle-theme', 'restore'].includes(a)
  if (needBook && !data) return
  if (['add-comment', 'add-note', 'read-aloud', 'snapshot', 'snapshots'].includes(a)) toFirst()
  switch (a) {
    case 'new':
      return void newBook()
    case 'open':
      return void openBook()
    case 'backup':
      return void backupBook()
    case 'restore':
      return void restoreBook()
    case 'import':
      return void importDraft()
    case 'save':
      return void saveAll()
    case 'snapshot':
      return void takeSnapshot('')
    case 'split-view':
      return toggleSecond()
    case 'track':
      return review.toggle()
    case 'snapshots':
      return toggleSnaps()
    case 'goals':
      return openGoals()
    case 'export-manuscript':
      return openManuscript()
    case 'connect-claude':
      return void connectClaude()
    case 'connect-ai':
      return void openAi()
    case 'series':
      return openSeries()
    case 'box-set':
      return openBoxSet()
    case 'timeline':
      return toggleTimeline()
    case 'undo':
      return menuUndo(false)
    case 'redo':
      return menuUndo(true)
    case 'show-folder':
      return void api.showProjectFolder()
    // The File menu always exports the whole book; the File panel can export part of it.
    case 'export-pdf':
      return void exportPdf(WHOLE_BOOK, {})
    case 'export-docx':
      return void exportDocx(WHOLE_BOOK)
    case 'export-text':
      return void exportText(WHOLE_BOOK)
    case 'export-epub':
      return void exportEpub(WHOLE_BOOK)
    case 'find':
      return openFind(false)
    case 'replace':
      return openFind(true)
    case 'setup':
      return void $('#bsetup').click()
    case 'view-write':
      return (closeSecond(), setMode('write'), projectChanged())
    case 'view-both':
      return (closeSecond(), setMode('both'), projectChanged())
    case 'view-pages':
      return (closeSecond(), setMode('pages'), projectChanged())
    case 'view-plan':
      return togglePlan()
    case 'chapter-plan':
      return $('#chplanb').click()
    case 'toggle-binder':
      return toggleBinder()
    case 'add-chapter':
      return addChapter()
    case 'add-scene':
      return addScene()
    case 'add-entry':
      return void addFromSelection()
    case 'reference':
      return toggleRef()
    case 'add-comment':
      return userComment()
    case 'add-note':
      return insertNote()
    case 'read-aloud':
      return speak.toggle()
    case 'thesaurus':
      return thesaurus.open()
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
  saveAll,
  exportPdf,
  exportDocx,
  exportEpub,
  importDraft,
  backupBook,
  restoreBook,
  newBook,
  splitScene,
  addEntry: (list: string, name: string) => addEntry(list, name),
  addCase: () => addCase(),
  addEvent: (o?: Partial<TimelineEvent>) => addEvent(o),
  openTimeline,
  timelineView: (v: 'story' | 'reading') => setTlView(v),
  addComment: (text: string) => addComment(text),
  proofRun: () => proofer.run(),
  openEntry: (id: string) => openEntry(id),
  toggleRef,
  addChapter,
  addScene,
  addPart,
  addMatter,
  insertPicture,
  setImageAttrs,
  openScene,
  openSecond,
  setSettings,
  undo: undoAny,
  redo: redoAny,
  takeSnapshot,
  compareSnap,
  restoreSnap,
  exportManuscript,
  saveClaudeExtension: () => api.saveClaudeExtension(),
  series: () => series,
  startSeries: (title: string) => startSeries(title),
  joinSeries,
  nextBook: (title: string) => nextBook(title),
  leaveSeries,
  openSeries,
  shareList: (id: string, on: boolean) => shareList(id, on),
  shareCase: (id: string, on: boolean) => shareCase(id, on),
  copyFromBook,
  openSeriesBook,
  // Deletes without asking, for the tests.
  deleteSceneNow: (id: string) =>
    structural('delete scene', () => {
      const ch = chapterOfScene(id)!
      ch.scenes = ch.scenes.filter((s) => s.id !== id)
      delete data!.scenes[id]
      states.delete(id)
      void api.trashScene(id)
      afterBinderChange()
    })
}
