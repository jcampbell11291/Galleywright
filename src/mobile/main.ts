// The Android companion app: pick a book folder, open a scene, type, save.
// It never writes project.json; only scenes, and snapshots when two devices
// changed the same scene.
import { isHistoryTransaction } from 'prosemirror-history'
import { EditorState, type Command } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import {
  FONTS,
  STATUSES,
  defaultTitle,
  isPart,
  matterInfo,
  migrateProject,
  migrateScene,
  numbering,
  ownTitle,
  partName,
  sceneLabel,
  sceneWords,
  unreadableScene,
  type ChapterEntry,
  type DocJSON,
  type ProjectFile,
  type SceneFile
} from '../core/model'
import { ME } from '../core/track'
import { blockKind, markActive, plugins, readDoc, redo, redoDepth, schema, setBlock, toggle, undo, undoDepth, type BlockKind } from '../editor/editor'
import { blankDoc, ghostPlugin, scenePlugin } from '../editor/ghost'
import { plainSlice, trackTransaction } from '../editor/track'
import { files, type BookRef } from './files'
import { loadFonts } from './fonts'
import { SAMPLE, makeSample } from './sample'
import { SceneSession, scenePath, type Draft, type Drafts, type SaveState } from './session'
import './oneui.css'

loadFonts(FONTS)

/* ---------- small helpers ---------- */

type Kid = Node | string | null | false | undefined
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener)
    else if (k === 'class') el.className = String(v)
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const k of kids) if (k) el.append(k)
  return el
}
const ICONS = {
  back: 'M15 5l-7 7 7 7',
  undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 010 10h-4',
  redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 000 10h4',
  book: 'M5 5.5A2.5 2.5 0 017.5 3H19v15H7.5A2.5 2.5 0 005 20.5zM5 20.5A2.5 2.5 0 007.5 21H19v-3',
  folder: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z',
  more: 'M12 5.5v.01M12 12v.01M12 18.5v.01'
}
function icon(name: keyof typeof ICONS): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const s = document.createElementNS(NS, 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('aria-hidden', 'true')
  if (name === 'more') s.classList.add('dots')
  const d = document.createElementNS(NS, 'path')
  d.setAttribute('d', ICONS[name])
  s.append(d)
  return s
}
const app = document.getElementById('app')!
const plural = (n: number, one: string): string => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`

let toastT: ReturnType<typeof setTimeout> | undefined
function toast(text: string): void {
  const t = document.getElementById('toast')!
  t.textContent = text
  t.classList.add('on')
  clearTimeout(toastT)
  toastT = setTimeout(() => t.classList.remove('on'), 4000)
}
const why = (e: unknown): string => (e as Error).message || String(e)

/** One of the phone's own dialogs or sheets, at the bottom where a thumb reaches. */
let closeSheet: (() => void) | null = null
function sheet(build: (close: () => void) => Kid[], opts: { label: string; sticky?: boolean }): void {
  closeSheet?.()
  const box = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.label, tabindex: '-1' })
  const shade = h('div', { class: 'shade' }, box)
  const was = document.activeElement as HTMLElement | null
  const close = (): void => {
    shade.remove()
    app.inert = false
    closeSheet = null
    was?.focus?.({ preventScroll: true })
  }
  // A choice that must be made has no way out by the shade or Back.
  closeSheet = opts.sticky ? () => {} : close
  shade.addEventListener('click', (e) => {
    if (e.target === shade && !opts.sticky) close()
  })
  box.append(...(build(close).filter(Boolean) as (Node | string)[]))
  app.inert = true
  document.body.append(shade)
  box.focus()
}

/** A screen with One UI's tall title, which shrinks into the bar as the page scrolls. */
function screen(o: { title: string; sub?: string; back?: () => void; body: Kid[] }): HTMLElement {
  const small = h('div', { class: 'small', 'aria-hidden': 'true' }, o.title)
  const bar = h('header', { class: 'bar' }, o.back && h('button', { class: 'ic', 'aria-label': 'Back', onclick: o.back }, icon('back')), small)
  const tall = h('div', { class: 'tall' }, h('h1', {}, o.title), o.sub ? h('p', {}, o.sub) : null)
  const page = h('div', { class: 'scr' }, tall, bar, h('main', {}, ...o.body))
  const fade = (): void => {
    const t = Math.min(1, page.scrollTop / Math.max(1, tall.offsetHeight))
    tall.style.opacity = String(Math.max(0, 1 - t * 1.6))
    small.style.opacity = String(Math.max(0, (t - 0.6) / 0.4))
  }
  page.addEventListener('scroll', fade, { passive: true })
  return page
}

/** The chapter list is on screen. */
let onBook = false
let goBack: () => void = () => window.GalleyNative?.exit()
function show(el: HTMLElement, back: () => void): void {
  goBack = back
  onBook = false
  app.replaceChildren(el)
}

/* ---------- the book list ---------- */

async function home(): Promise<void> {
  let list: BookRef[] = []
  let problem = ''
  try {
    list = await files.books()
  } catch (e) {
    problem = why(e)
  }
  const row = (b: BookRef): HTMLElement =>
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'main', onclick: () => void openBook(b) }, h('span', { class: 'chip' }, icon('book')), h('span', { class: 'txt' }, h('b', {}, b.name.replace(/\.galley$/, '')), h('small', {}, 'Book folder'))),
      h('button', { class: 'ic', 'aria-label': `More for ${b.name}`, onclick: () => forget(b) }, icon('more'))
    )
  show(
    screen({
      title: 'Galleywright',
      sub: 'Your books, on your phone',
      body: [
        problem && h('p', { class: 'note' }, problem),
        list.length > 0 && h('h2', {}, 'Books'),
        list.length > 0 && h('div', { class: 'card' }, ...list.map(row)),
        h('h2', {}, 'Open'),
        h(
          'div',
          { class: 'card' },
          h('div', { class: 'row' }, h('button', { class: 'main', onclick: () => void pick() }, h('span', { class: 'chip blue' }, icon('folder')), h('span', { class: 'txt' }, h('b', {}, 'Open a book folder'), h('small', {}, 'Choose the folder that ends in .galley')))),
          h('div', { class: 'row' }, h('button', { class: 'main', onclick: () => void sample() }, h('span', { class: 'chip' }, icon('book')), h('span', { class: 'txt' }, h('b', {}, 'Try the sample book'), h('small', {}, 'Two short chapters, kept in this app'))))
        ),
        h('p', { class: 'note' }, 'This is an early test version. Use a copy of a book, not your only one.')
      ]
    }),
    () => window.GalleyNative?.exit()
  )
}

function forget(b: BookRef): void {
  sheet(
    (close) => [
      h('h3', {}, 'Remove from this list?'),
      h('p', {}, `“${b.name.replace(/\.galley$/, '')}” stays in its folder. Only this shortcut goes.`),
      h(
        'div',
        { class: 'btns' },
        h('button', { onclick: close }, 'Cancel'),
        h(
          'button',
          {
            onclick: () => {
              close()
              void files.forget(b.id).then(home, (e) => toast(why(e)))
            }
          },
          'Remove'
        )
      )
    ],
    { label: 'Remove from this list?' }
  )
}

async function pick(): Promise<void> {
  try {
    const b = await files.pick()
    if (b) await openBook(b)
  } catch (e) {
    toast(why(e))
  }
}

async function sample(): Promise<void> {
  try {
    const [there] = await files.read(SAMPLE, ['project.json'])
    if (there === null) await makeSample(files)
    await openBook({ id: SAMPLE, name: 'The Night Desk' })
  } catch (e) {
    toast(why(e))
  }
}

/* ---------- one book ---------- */

interface Open {
  ref: BookRef
  project: ProjectFile
  scenes: Map<string, SceneFile>
}
let book: Open | null = null
let bookScroll = 0

function readScene(id: string, text: string | null): SceneFile {
  if (text === null) return unreadableScene(id, 'missing file')
  try {
    const raw = JSON.parse(text)
    if (raw?.doc?.type !== 'doc') throw new Error('not a scene')
    return migrateScene(raw, id)
  } catch (e) {
    return unreadableScene(id, why(e))
  }
}

async function loadBook(ref: BookRef): Promise<Open> {
  const [text] = await files.read(ref.id, ['project.json'])
  if (text === null) throw new Error('That book’s folder can’t be read any more. Open it again with “Open a book folder”.')
  const project = migrateProject(JSON.parse(text))
  const ids = project.binder.flatMap((c) => c.scenes.map((s) => s.id))
  const texts = await files.read(ref.id, ids.map(scenePath))
  return { ref, project, scenes: new Map(ids.map((id, i) => [id, readScene(id, texts[i])])) }
}

async function openBook(ref: BookRef): Promise<void> {
  try {
    book = await loadBook(ref)
    bookScroll = 0
    showBook()
  } catch (e) {
    toast(why(e))
  }
}

/** Read the open book again: a sync app may have brought changes while this one was away. */
async function refreshBook(): Promise<void> {
  const was = book!
  const now = await loadBook(was.ref).catch(() => null)
  // A sheet or another screen may have opened meanwhile.
  if (!now || book !== was) return
  book = now
  if (onBook && !opening) showBook()
}

function chapterName(c: ChapterEntry, nums: Map<string, number>, p: ProjectFile): string {
  const n = nums.get(c.id)
  if (isPart(c)) return partName(n ?? 1, c.title, p.settings.partLabel)
  const own = ownTitle(c)
  if (c.kind === 'chapter' && n !== undefined) return own ? `${n}. ${own}` : defaultTitle(n, p.settings)
  return own || matterInfo(c.matter)?.label || 'Untitled section'
}

function showBook(): void {
  const b = book!
  const p = b.project
  const nums = numbering(p.binder, p.settings.partRestart)
  const body: Kid[] = []
  for (const c of p.binder) {
    // The contents page is made from the chapter list; there is nothing in it to type.
    if (c.matter === 'toc') continue
    const name = chapterName(c, nums, p)
    body.push(h('h2', isPart(c) ? { class: 'part' } : {}, name))
    body.push(
      h(
        'div',
        { class: 'card' },
        ...c.scenes.map((r, i) => {
          const s = b.scenes.get(r.id)!
          const words = sceneWords(s)
          const status = STATUSES.find((x) => x.id === s.status)!.label
          return h(
            'div',
            { class: 'row' },
            h(
              'button',
              { class: 'main', disabled: !!s.unreadable, onclick: () => void openScene(r.id, name, i) },
              h('span', { class: 'txt' }, h('b', {}, sceneLabel(s, i)), h('small', {}, s.unreadable ? 'This file can’t be read. It may still be syncing.' : `${status} · ${plural(words, 'word')}`))
            )
          )
        }),
        !c.scenes.length && h('div', { class: 'row empty' }, 'No scenes')
      )
    )
  }
  const total = [...b.scenes.values()].reduce((n, s) => n + sceneWords(s), 0)
  const el = screen({ title: p.title, sub: plural(total, 'word'), back: () => void home(), body })
  show(el, () => void home())
  onBook = true
  el.scrollTop = bookScroll
  el.addEventListener('scroll', () => (bookScroll = el.scrollTop), { passive: true })
}

/* ---------- one scene ---------- */

const drafts: Drafts = {
  get: (k) => {
    try {
      return JSON.parse(localStorage.getItem('draft:' + k) || 'null') as Draft | null
    } catch {
      return null
    }
  },
  set: (k, d) => {
    try {
      localStorage.setItem('draft:' + k, JSON.stringify(d))
    } catch {
      toast('This phone is out of space, so the latest words couldn’t be kept safe.')
    }
  },
  drop: (k) => localStorage.removeItem('draft:' + k)
}

const STYLES: [BlockKind, string][] = [
  ['p', 'Body text'],
  ['h2', 'Subheading'],
  ['bq', 'Block quote'],
  ['epi', 'Epigraph'],
  ['attr', 'Epigraph source'],
  ['verse', 'Verse'],
  ['letter', 'Letter or document'],
  ['ul', 'Bulleted list'],
  ['ol', 'Numbered list'],
  ['msgin', 'Text message, received'],
  ['msgout', 'Text message, sent']
]

const SIZES = [15, 17, 19, 21, 24, 28]
const textSize = (): number => {
  const n = +(localStorage.getItem('size') || 19)
  return SIZES.includes(n) ? n : 19
}

let session: SceneSession | null = null
let opening = false

async function openScene(id: string, chapter: string, index: number): Promise<void> {
  if (opening) return
  opening = true
  try {
    await sceneScreen(id, chapter, index)
  } catch (e) {
    toast(why(e))
  } finally {
    opening = false
  }
}

async function sceneScreen(id: string, chapter: string, index: number): Promise<void> {
  // Refreshed books replace this one, so what is typed goes to whichever is open at the end.
  const b = book!
  const status = h('div', { class: 'state', role: 'status' })
  let failed = ''
  const setState = (s: SaveState, reason = ''): void => {
    failed = s === 'failed' ? reason : ''
    status.textContent = s === 'failed' ? 'Not saved. Tap for why' : { saved: 'Saved', unsaved: 'Typing…', saving: 'Saving…', clash: 'Changed in two places' }[s]
    status.classList.toggle('bad', s === 'failed' || s === 'clash')
  }
  status.addEventListener('click', () => {
    if (!failed) return
    toast(failed)
    void ses.save()
  })

  let view: EditorView | null = null
  let readOnly = false
  const mount = (scene: SceneFile): void => {
    const { doc, repaired } = readDoc(scene.doc)
    // Something in it this version doesn't know: saving could lose it, so it is only for reading.
    readOnly = repaired
    banner.hidden = !repaired
    view?.updateState(EditorState.create({ schema, doc, plugins: [...plugins(), scenePlugin(id), ghostPlugin(() => scene.synopsis || '')] }))
    sync()
  }

  const ses: SceneSession = await SceneSession.open(files, drafts, b.ref.id, id, {
    state: setState,
    replaced: (scene) => {
      mount(scene)
      toast('This scene was changed on another device. You’re seeing the newer text.')
    },
    clash: () => clash(ses)
  })

  const words = h('div', { class: 'words' })
  const banner = h('p', { class: 'note' }, 'Part of this scene was made in a newer version of Galleywright, so it can only be read here.')
  const holder = h('div', { class: 'paper', style: `--book:"${b.project.settings.font}"` })
  const run = (c: Command) => () => {
    if (!view || readOnly) return
    c(view.state, view.dispatch, view)
    view.focus()
  }
  // Taps on the tools must not take the focus, or the keyboard would close.
  const tool = (label: string, kids: Kid[], onclick: () => void, cls = ''): HTMLButtonElement => h('button', { class: 'tool ' + cls, 'aria-label': label, onmousedown: (e: Event) => e.preventDefault(), onclick }, ...kids)
  const bold = tool('Bold', [h('b', {}, 'B')], run(toggle('strong')))
  const ital = tool('Italic', [h('i', {}, 'I')], run(toggle('em')))
  const undr = tool('Underline', [h('u', {}, 'U')], run(toggle('underline')))
  const style = tool('Paragraph style', ['Body text'], () => pickStyle(), 'wide')
  const size = tool('Text size', ['Aa'], () => pickSize())
  const un = tool('Undo', [icon('undo')], run(undo), 'ic')
  const re = tool('Redo', [icon('redo')], run(redo), 'ic')

  const sync = (): void => {
    if (!view) return
    const st = view.state
    for (const [el, m] of [[bold, 'strong'], [ital, 'em'], [undr, 'underline']] as const) el.setAttribute('aria-pressed', String(markActive(st, schema.marks[m])))
    style.textContent = STYLES.find(([k]) => k === blockKind(st))?.[1] ?? 'Body text'
    un.disabled = !undoDepth(st)
    re.disabled = !redoDepth(st)
    words.textContent = plural(sceneWords(ses.scene), 'word')
  }

  const pickStyle = (): void =>
    sheet(
      (close) => [
        h('h3', {}, 'Paragraph style'),
        h(
          'div',
          { class: 'opts', role: 'radiogroup' },
          ...STYLES.map(([k, label]) =>
            h(
              'button',
              {
                role: 'radio',
                'aria-checked': String(!!view && blockKind(view.state) === k),
                onclick: () => {
                  close()
                  run(setBlock(k))()
                }
              },
              label
            )
          )
        )
      ],
      { label: 'Paragraph style' }
    )
  const pickSize = (): void =>
    sheet(
      (close) => {
        const input = h('input', { type: 'range', min: '0', max: String(SIZES.length - 1), step: '1', value: String(SIZES.indexOf(textSize())), 'aria-label': 'Text size' })
        input.addEventListener('input', () => {
          localStorage.setItem('size', String(SIZES[+input.value]))
          applySize()
        })
        return [h('h3', {}, 'Text size'), h('p', {}, 'How big the text looks here. The printed book doesn’t change.'), h('div', { class: 'slide' }, h('span', { class: 'sm' }, 'A'), input, h('span', { class: 'lg' }, 'A')), h('div', { class: 'btns' }, h('button', { onclick: close }, 'Done'))]
      },
      { label: 'Text size' }
    )
  const applySize = (): void => holder.style.setProperty('--size', textSize() + 'px')
  applySize()

  const leave = async (): Promise<void> => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    if (!(await ses.close())) {
      if (ses.clashing) return
      ses.abandon()
      toast('This scene couldn’t be saved to its folder. Your words are kept in this app and saved when you open the scene again.')
    }
    book!.scenes.set(id, ses.scene)
    if (session === ses) session = null
    view?.destroy()
    view = null
    showBook()
  }

  const title = h('div', { class: 'where' }, h('b', {}, sceneLabel(ses.scene, index)), h('small', {}, chapter))
  const scroller = h('div', { class: 'edit' }, banner, holder)
  const el = h(
    'div',
    { class: 'write' },
    h('header', { class: 'bar' }, h('button', { class: 'ic', 'aria-label': 'Back', onclick: () => void leave() }, icon('back')), title, un, re),
    scroller,
    h('footer', {}, h('div', { class: 'line' }, words, status), h('div', { class: 'tools', role: 'toolbar', 'aria-label': 'Formatting' }, bold, ital, undr, style, size))
  )
  session = ses
  view = new EditorView(holder, {
    state: EditorState.create({ schema }),
    editable: () => !readOnly,
    // Left on for the phone's keyboard: its suggestions, corrections and capitals.
    attributes: { spellcheck: 'true', autocapitalize: 'sentences', autocorrect: 'on', lang: 'en', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Scene text' },
    transformCopied: plainSlice,
    transformPasted: plainSlice,
    scrollThreshold: 48,
    scrollMargin: 72,
    dispatchTransaction(tr) {
      const v = view!
      const prev = v.state
      if (tr.docChanged && readOnly) return
      const history = isHistoryTransaction(tr)
      if (tr.docChanged && !history) tr = trackTransaction(prev, tr, b.project.track ? ME : null)
      const next = prev.apply(tr)
      v.updateState(next)
      if (tr.docChanged) ses.edit(next.doc.toJSON() as DocJSON, { started: blankDoc(prev) && !blankDoc(next) && !history })
      sync()
    }
  })
  mount(ses.scene)
  setState('saved')
  show(el, () => void leave())
  if (ses.unsaved) {
    toast('Words you typed earlier were put back.')
    void ses.save()
  }
}

function clash(ses: SceneSession): void {
  sheet(
    (close) => {
      const choose = (k: 'mine' | 'theirs') => () => {
        close()
        void ses.settle(k)
      }
      return [
        h('h3', {}, 'This scene was changed in two places'),
        h('p', {}, 'It was changed on another device while you were writing here. Which one should be the scene? The other is kept: on your PC, look in this scene’s Snapshots.'),
        h('div', { class: 'btns up' }, h('button', { class: 'fill', onclick: choose('mine') }, 'Use this phone’s text'), h('button', { onclick: choose('theirs') }, 'Use the other device’s text'))
      ]
    },
    { label: 'This scene was changed in two places', sticky: true }
  )
}

/* ---------- the phone ---------- */

function setDark(dark: boolean): void {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  window.GalleyNative?.bars(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(), dark)
}

window.__event = (name) => {
  switch (name) {
    case 'back':
      if (closeSheet) closeSheet()
      else goBack()
      return
    case 'pause':
      if (session?.unsaved) {
        session.keep()
        void session.save()
      }
      return
    case 'resume':
      if (session) void session.check()
      else if (onBook) void refreshBook()
      return
    default:
      setDark(name === 'dark')
  }
}

setDark(window.GalleyNative?.dark() ?? false)
void home()
