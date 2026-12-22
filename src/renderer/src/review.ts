// The bar over the text for tracked changes: what the change at the cursor
// is, and buttons to go through the changes and accept or reject them.
import type { EditorState } from 'prosemirror-state'
import type { DocJSON, ProjectData, SceneFile } from '../../core/model'
import { changesIn, hasChanges, ME, resolveDoc, type Change } from '../../core/track'

export interface ReviewHost {
  data(): ProjectData | null
  /** The open scene and its editor state, unless it can't be changed. */
  open(): { scene: SceneFile; state: EditorState } | null
  sceneOrder(): string[]
  /** Open a scene and select a stretch of it. */
  go(scene: string, from: number, to: number): void
  setDoc(id: string, doc: DocJSON, history: boolean): void
  structural(label: string, fn: () => void, docsFor: string[]): Promise<void>
  projectChanged(): void
  toast(msg: string, undo?: () => void): void
  undoStructure(): void
}

const counts = new WeakMap<DocJSON, number>()
function countIn(doc: DocJSON): number {
  let n = counts.get(doc)
  if (n === undefined) counts.set(doc, (n = changesIn(doc).length))
  return n
}

export function initReview(host: ReviewHost) {
  const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T
  const bar = $('#trkbar')

  const readable = (id: string): SceneFile | undefined => {
    const s = host.data()?.scenes[id]
    return s && !s.unreadable ? s : undefined
  }
  const pendingScenes = (): string[] => host.sceneOrder().filter((id) => readable(id) && hasChanges(readable(id)!.doc))

  /** The change the cursor is in or touching; with a selection, the first one it takes in. */
  function current(list: Change[], st: EditorState): number {
    const { from, to } = st.selection
    const inside = list.findIndex((c) => (from === to ? from > c.from && from < c.to : from < c.to && to > c.from))
    return inside >= 0 ? inside : list.findIndex((c) => from <= c.to && to >= c.from)
  }

  const words = (t: string): string => {
    const s = t.replace(/\n/g, ' ¶ ').replace(/\s+/g, ' ').trim()
    return s.length > 60 ? s.slice(0, 57) + '…' : s
  }
  function when(at: string): string {
    const d = new Date(at)
    if (isNaN(+d)) return ''
    const day = d.toDateString() === new Date().toDateString() ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', '
    return ` · ${day}${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  }
  function describe(c: Change): string {
    const who = c.by === ME ? 'You' : c.by || 'Someone'
    const what = words(c.text)
    const verb = c.kind === 'ins' ? 'added' : 'deleted'
    return `${who} ${verb} ${/^[¶ ]*$/.test(what) ? 'a paragraph break' : `“${what}”`}${when(c.at)}`
  }

  function sync(): void {
    const d = host.data()
    const on = !!d?.project.track
    $('#btrack').classList.toggle('on', on)
    $('#btrack').setAttribute('aria-pressed', String(on))
    const o = host.open()
    const inBook = d ? pendingScenes().reduce((a, id) => a + countIn(d.scenes[id].doc), 0) : 0
    bar.hidden = !d || (!on && !inBook)
    if (bar.hidden) return
    const list = o ? changesIn(o.scene.doc) : []
    const i = o ? current(list, o.state) : -1
    $('#trkwhat').textContent =
      i >= 0 ? describe(list[i]) : list.length ? `${list.length} change${list.length === 1 ? '' : 's'} in this scene` : inBook ? 'No changes in this scene' : 'Tracking changes: edits to the text are marked'
    $('#trkcount').textContent = inBook > list.length ? `${inBook} in the book` : i >= 0 ? `${i + 1} of ${list.length}` : ''
    $<HTMLButtonElement>('#trkprev').disabled = $<HTMLButtonElement>('#trknext').disabled = !inBook
    $<HTMLButtonElement>('#trkyes').disabled = $<HTMLButtonElement>('#trkno').disabled = i < 0
    for (const opt of Array.from($<HTMLSelectElement>('#trkall').options)) opt.disabled = opt.value.endsWith('scene') ? !list.length : !inBook
  }

  /** The next or previous change, going on into other scenes and around the end of the book. */
  function step(dir: 1 | -1): void {
    const o = host.open()
    const d = host.data()
    if (!d) return
    if (o) {
      const list = changesIn(o.scene.doc)
      const { from, to } = o.state.selection
      const c = dir > 0 ? list.find((x) => x.from >= to && !(x.from === from && x.to === to)) : [...list].reverse().find((x) => x.to <= from)
      if (c) return host.go(o.scene.id, c.from, c.to)
    }
    const order = host.sceneOrder()
    const here = o ? order.indexOf(o.scene.id) : -1
    const ring = dir > 0 ? [...order.slice(here + 1), ...order.slice(0, here + 1)] : [...order.slice(0, Math.max(0, here)).reverse(), ...order.slice(Math.max(0, here)).reverse()]
    const id = ring.find((x) => readable(x) && hasChanges(readable(x)!.doc))
    if (!id) return
    const list = changesIn(readable(id)!.doc)
    const c = dir > 0 ? list[0] : list[list.length - 1]
    host.go(id, c.from, c.to)
  }

  function one(accept: boolean): void {
    const o = host.open()
    if (!o) return
    const list = changesIn(o.scene.doc)
    const c = list[current(list, o.state)]
    if (!c) return
    host.setDoc(o.scene.id, resolveDoc(o.scene.doc, accept, (a, b) => a >= c.from && b <= c.to).doc, true)
    // On to the next one, if this scene has one after it.
    const now = host.open()
    const next = now && changesIn(now.scene.doc).find((x) => x.to > c.from)
    if (now && next) host.go(now.scene.id, next.from, next.to)
    else sync()
  }

  function all(accept: boolean, book: boolean): void {
    const d = host.data()
    if (!d) return
    const did = accept ? 'Accepted' : 'Rejected'
    if (!book) {
      const o = host.open()
      if (!o) return
      const n = countIn(o.scene.doc)
      host.setDoc(o.scene.id, resolveDoc(o.scene.doc, accept).doc, true)
      sync()
      return host.toast(`${did} ${n} change${n === 1 ? '' : 's'} in this scene. Ctrl+Z brings ${n === 1 ? 'it' : 'them'} back.`)
    }
    const ids = pendingScenes()
    const n = ids.reduce((a, id) => a + countIn(d.scenes[id].doc), 0)
    void host
      .structural(`${accept ? 'accept' : 'reject'} all changes`, () => ids.forEach((id) => host.setDoc(id, resolveDoc(d.scenes[id].doc, accept).doc, false)), ids)
      .then(() => {
        sync()
        host.toast(`${did} ${n} change${n === 1 ? '' : 's'} in ${ids.length} scene${ids.length === 1 ? '' : 's'}.`, () => host.undoStructure())
      })
  }

  function toggle(): void {
    const p = host.data()?.project
    if (!p) return
    if (p.track) delete p.track
    else p.track = true
    host.projectChanged()
    sync()
    host.toast(p.track ? 'Tracking changes. New words are marked and deleted ones stay, struck out, until you accept or reject them. Pages and exports show the text as if accepted.' : 'No longer tracking new changes. The ones already marked stay until you accept or reject them.')
  }

  // Keep the selection in the text when a button is pressed.
  bar.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).tagName !== 'SELECT') e.preventDefault()
  })
  $('#btrack').addEventListener('click', toggle)
  $('#trkprev').addEventListener('click', () => step(-1))
  $('#trknext').addEventListener('click', () => step(1))
  $('#trkyes').addEventListener('click', () => one(true))
  $('#trkno').addEventListener('click', () => one(false))
  $('#trkall').addEventListener('change', (e) => {
    const sel = e.target as HTMLSelectElement
    const [what, where] = sel.value.split('-')
    sel.value = ''
    if (what) all(what === 'accept', where === 'book')
  })

  return { sync, toggle }
}
