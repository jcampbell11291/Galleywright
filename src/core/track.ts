// Tracked changes, as they are kept in a scene's saved text.
//
// Inserted words carry an "ins" mark and deleted ones a "del" mark, with who
// made the change and when. A paragraph break can be changed too: a block's
// `brk` says that the break before it (or, for a picture or page break, the
// block itself) was inserted or deleted. Everything that reads a scene for its
// words (counts, search, pages, exports, AI assistants) reads it with the
// pending changes accepted; only the editor shows both.
//
// Works on plain JSON, so it needs no ProseMirror. Positions are the ones
// ProseMirror gives the same text.
import type { DocJSON } from './model'

export type ChangeKind = 'ins' | 'del'
/** Who the writer is in a change; an assistant is named, e.g. "Claude". */
export const ME = 'me'

export interface Brk {
  kind: ChangeKind
  by: string
  at: string
}
export const makeBrk = (b: Brk): string => `${b.kind}|${b.by.replace(/\|/g, ' ')}|${b.at}`
export function readBrk(v: unknown): Brk | null {
  const m = typeof v === 'string' ? /^(ins|del)\|([^|]*)\|(.*)$/.exec(v) : null
  return m ? { kind: m[1] as ChangeKind, by: m[2], at: m[3] } : null
}

const isAtom = (b: DocJSON): boolean => b.type === 'image' || b.type === 'page_break'
const sizeOf = (n: DocJSON): number => (n.type === 'text' ? (n.text || '').length : 1)
const trackMark = (n: DocJSON): { type: string; attrs?: Record<string, unknown> } | undefined => n.marks?.find((m) => m.type === 'ins' || m.type === 'del')
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const pending = new WeakMap<DocJSON, boolean>()
/** True if the text has changes waiting to be accepted or rejected. */
export function hasChanges(doc: DocJSON): boolean {
  let p = pending.get(doc)
  if (p === undefined) {
    p = (doc.content || []).some((b) => !!b?.attrs?.brk || (b?.content || []).some((n) => !!trackMark(n)))
    pending.set(doc, p)
  }
  return p
}

const sameMarks = (a: DocJSON, b: DocJSON): boolean => JSON.stringify(a.marks ?? []) === JSON.stringify(b.marks ?? [])
/** Inline content put together, with neighbouring text in the same marks made one. */
function joined(...lists: DocJSON[][]): DocJSON[] {
  const out: DocJSON[] = []
  for (const n of lists.flat()) {
    const last = out[out.length - 1]
    if (last && last.type === 'text' && n.type === 'text' && sameMarks(last, n)) out[out.length - 1] = { ...last, text: (last.text || '') + (n.text || '') }
    else out.push(n)
  }
  return out
}

export interface Resolved {
  doc: DocJSON
  /** For each block, the index of the first block it came from. */
  index: number[]
}

/**
 * The text with changes accepted, or rejected. `pick` chooses which ones, by
 * where they are; the others stay pending.
 */
export function resolveDoc(doc: DocJSON, accept: boolean, pick: (from: number, to: number) => boolean = () => true): Resolved {
  const goes = (kind: ChangeKind): boolean => (kind === 'ins') !== accept
  const out: DocJSON[] = []
  const index: number[] = []
  let pos = 0
  ;(doc.content || []).forEach((b, i) => {
    const start = pos
    const brk = readBrk(b.attrs?.brk)
    const here = brk && pick(start, start + 1) ? brk : null
    const plain = here ? { ...b, attrs: { ...b.attrs, brk: '' } } : b
    if (isAtom(b)) {
      pos += 1
      if (!here || !goes(here.kind)) (out.push(plain), index.push(i))
      return
    }
    pos += 1
    const kept: DocJSON[] = []
    for (const n of b.content || []) {
      const from = pos
      pos += sizeOf(n)
      const m = trackMark(n)
      if (!m || !pick(from, pos)) kept.push(n)
      else if (!goes(m.type as ChangeKind)) {
        const marks = n.marks!.filter((x) => x !== m)
        const { marks: _old, ...rest } = n
        kept.push(marks.length ? { ...rest, marks } : rest)
      }
    }
    pos += 1
    const block: DocJSON = { ...plain, content: joined(kept) }
    if (!here || !goes(here.kind)) return void (out.push(block), index.push(i))
    // The break before this block goes: its words join the paragraph before.
    const prev = out[out.length - 1]
    if (!prev || isAtom(prev)) {
      if (block.content!.length) (out.push(block), index.push(i))
    } else if (!prev.content?.length) out[out.length - 1] = { ...block, attrs: { ...block.attrs, brk: str(prev.attrs?.brk) } }
    else out[out.length - 1] = { ...prev, content: joined(prev.content, block.content!) }
  })
  for (const b of out) if (b.content && !b.content.length) delete b.content
  if (!out.length) (out.push({ type: 'paragraph' }), index.push(0))
  return { doc: { ...doc, content: out }, index }
}

const acceptedOf = new WeakMap<DocJSON, Resolved>()
/** The text as it reads with every pending change accepted. */
export function accepted(doc: DocJSON): Resolved {
  if (!hasChanges(doc)) return { doc, index: (doc.content || []).map((_b, i) => i) }
  let r = acceptedOf.get(doc)
  if (!r) acceptedOf.set(doc, (r = resolveDoc(doc, true)))
  return r
}

export interface Change {
  kind: ChangeKind
  by: string
  at: string
  from: number
  to: number
  text: string
}
/** Each pending change in order. Words and paragraph breaks changed together, by one person, are one change. */
export function changesIn(doc: DocJSON): Change[] {
  const out: Change[] = []
  if (!hasChanges(doc)) return out
  let pos = 0
  // Where the last change could still go on: the end of its words, or past the end of its paragraph.
  let edge = -1
  const add = (kind: ChangeKind, by: string, at: string, from: number, to: number, text: string): void => {
    const last = out[out.length - 1]
    if (last && edge === from && last.kind === kind && last.by === by) {
      last.to = to
      last.text += text
      if (at > last.at) last.at = at
    } else out.push({ kind, by, at, from, to, text })
    edge = to
  }
  for (const b of doc.content || []) {
    const brk = readBrk(b.attrs?.brk)
    if (brk) add(brk.kind, brk.by, brk.at, pos, pos + 1, isAtom(b) ? (b.type === 'image' ? '[picture]' : '[page break]') : '\n')
    pos += 1
    if (isAtom(b)) continue
    for (const n of b.content || []) {
      const from = pos
      pos += sizeOf(n)
      const m = trackMark(n)
      if (m) add(m.type as ChangeKind, str(m.attrs?.by), str(m.attrs?.at), from, pos, n.type === 'text' ? n.text || '' : n.type === 'note' ? '[note]' : ' ')
    }
    if (edge === pos) edge = pos + 1
    pos += 1
  }
  return out
}
