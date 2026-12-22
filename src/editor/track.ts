// Track changes in the editor: turns an ordinary edit into one that keeps the
// deleted words, marked, and marks the new ones. See core/track.ts for how
// changes are stored.
import { Fragment, Slice, type Mark, type MarkType, type Node as PMNode } from 'prosemirror-model'
import { EditorState, NodeSelection, TextSelection, type Transaction } from 'prosemirror-state'
import { ReplaceStep } from 'prosemirror-transform'
import type { DocJSON } from '../core/model'
import { makeBrk, readBrk, type ChangeKind } from '../core/track'
import { schema } from './schema'

const { ins, del } = schema.marks
const tracked = (n: PMNode): Mark | undefined => n.marks.find((m) => m.type === ins || m.type === del)
/** Words struck out by a tracked change: there to see in the editor, but not part of the text any more. */
export const isStruck = (n: PMNode): boolean => n.marks.some((m) => m.type === del)
/** Formatting that belongs to words themselves, not a comment or a tracked change on them. */
export const ownMark = (m: Mark): boolean => m.type !== ins && m.type !== del && m.type !== schema.marks.comment
const stamp = (): string => new Date().toISOString().slice(0, 16) + 'Z'
/** Text the writer would call the paragraph's own: anything not already struck out. */
const isTextLike = (n: PMNode): boolean => n.isTextblock

/** The same change going on: use its mark, so a word typed letter by letter is one change with one time. */
function markFor(doc: PMNode, from: number, to: number, type: MarkType, by: string): Mark {
  for (const n of [doc.resolve(from).nodeBefore, doc.resolve(to).nodeAfter]) {
    const m = n?.isInline && n.marks.find((x) => x.type === type && x.attrs.by === by)
    if (m) return m
  }
  return type.create({ by, at: stamp() })
}

const setBrk = (tr: Transaction, pos: number, brk: string): void => {
  if (tr.doc.nodeAt(pos)!.attrs.brk !== brk) tr.setNodeAttribute(pos, 'brk', brk)
}

/** Strike out [from, to): mark words that were there before; really take out ones only just added. */
function strike(tr: Transaction, from: number, to: number, by: string): void {
  const at = stamp()
  interface Cut {
    from: number
    to: number
    join?: boolean
  }
  const cuts: Cut[] = []
  const marks: { from: number; to: number }[] = []
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isBlock) {
      // The break before this block is in the range, or all of the block is.
      if (pos < from || to < pos + 1) return true
      const b = readBrk(node.attrs.brk)
      if (node.isAtom) {
        if (b?.kind === 'ins') cuts.push({ from: pos, to: pos + node.nodeSize })
        else if (!b) setBrk(tr, pos, makeBrk({ kind: 'del', by, at }))
        return false
      }
      if (b?.kind === 'ins') cuts.push({ from: pos, to: pos, join: true })
      else if (!b) setBrk(tr, pos, makeBrk({ kind: 'del', by, at }))
      return true
    }
    const a = Math.max(from, pos)
    const z = Math.min(to, pos + node.nodeSize)
    const m = tracked(node)
    if (m?.type === ins) cuts.push({ from: a, to: z })
    else if (!m) marks.push({ from: a, to: z })
    return false
  })
  for (const m of marks) tr.addMark(m.from, m.to, markFor(tr.doc, m.from, m.to, del, by))
  // From the end back, so the earlier places stay where they are.
  for (const c of cuts.reverse()) {
    if (!c.join) {
      tr.delete(c.from, c.to)
      continue
    }
    const $p = tr.doc.resolve(c.from)
    const prev = $p.nodeBefore
    const node = $p.nodeAfter!
    if (prev && isTextLike(prev)) {
      const later = !prev.content.size ? node : null
      const start = c.from - prev.nodeSize
      tr.join(c.from)
      if (later) tr.setNodeMarkup(start, later.type, { ...later.attrs, brk: prev.attrs.brk })
    } else if (!node.content.size && tr.doc.childCount > 1) tr.delete(c.from, c.from + node.nodeSize)
    else setBrk(tr, c.from, '')
  }
}

/** Mark what was put in at [from, to) as new (or, with no author, as plain text). */
function claim(tr: Transaction, from: number, to: number, by: string | null): void {
  if (to <= from) return
  const mark = by ? markFor(tr.doc, from, to, ins, by) : null
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isBlock || pos < from) return true
    setBrk(tr, pos, by ? makeBrk({ kind: 'ins', by, at: mark!.attrs.at }) : '')
    return true
  })
  if (mark) tr.addMark(from, to, mark)
  else tr.removeMark(from, to, del)
}

/** An edit to the attributes of one picture, note or page break, which ProseMirror makes by replacing it. */
function sameLeaf(doc: PMNode, st: ReplaceStep): boolean {
  const old = doc.nodeAt(st.from)
  const now = st.slice.content.firstChild
  return !!old && !!now && old.isLeaf && !old.isText && st.slice.content.childCount === 1 && now.type === old.type && st.to - st.from === old.nodeSize
}

export const pendingDoc = (doc: PMNode): boolean => {
  let any = false
  doc.descendants((n) => {
    if (any) return false
    if (n.attrs.brk || tracked(n)) any = true
    return !any
  })
  return any
}

/**
 * The same edit with its changes tracked as `by`'s. With `by` null changes
 * aren't tracked, but words typed inside a struck-out passage still must not
 * come out struck out themselves.
 */
export function trackTransaction(state: EditorState, tr: Transaction, by: string | null): Transaction {
  if (!tr.docChanged || (!by && !pendingDoc(state.doc))) return tr
  const out = state.tr
  // Where a place in the untracked document is in the tracked one.
  let where: (p: number, assoc: number) => number = (p) => p
  let last: { from: number; to: number; inserted: boolean; fwd: boolean } | null = null
  tr.steps.forEach((step, i) => {
    const before = where
    const at = out.steps.length
    if (step instanceof ReplaceStep && !sameLeaf(tr.docs[i], step)) {
      const from = before(step.from, step.from === step.to ? -1 : 1)
      const to = step.from === step.to ? from : before(step.to, -1)
      let a = to
      let b = to
      if (!by) {
        out.replace(from, to, step.slice)
        a = from
        b = out.mapping.slice(at).map(to, 1)
      } else if (step.slice.size) {
        const had = out.doc.resolve(to).parent
        out.replace(to, to, step.slice)
        b = out.mapping.slice(at).map(to, 1)
        // Pasted paragraphs leave the rest of this one in the last of them. It
        // keeps its own style, so that rejecting the paste puts it back as it was.
        const $b = out.doc.resolve(b)
        if (had.isTextblock && step.slice.size > 2 && $b.depth === 1 && $b.before() > to && $b.parentOffset < $b.parent.content.size && !$b.parent.hasMarkup(had.type, had.attrs)) out.setNodeMarkup($b.before(), had.type, had.attrs)
      }
      claim(out, a, b, by)
      if (by && from < to) strike(out, from, to, by)
      const done = out.mapping.slice(at)
      const len = step.slice.size
      // `a` is before everything that went in: follow it through the deletions only.
      const start = by ? done.map(from, -1) : from
      const inFrom = by ? (from < to ? out.mapping.slice(at).map(to, -1) : from) : from
      last = { from: start, to: by ? done.map(to, 1) : b, inserted: len > 0, fwd: state.selection.empty && state.selection.from <= step.from }
      where = (p, assoc) => {
        if (len && p >= step.from && p <= step.from + len && !(p === step.from && assoc < 0) && !(p === step.from + len && assoc > 0)) return Math.min(inFrom + (p - step.from), out.doc.content.size)
        const o = p <= step.from ? p : p - len + (step.to - step.from)
        return done.map(before(o, assoc), assoc)
      }
      return
    }
    // Formatting and paragraph styles aren't tracked: the step goes through at its new place.
    const inv = step.getMap()
    const mapped = step.map({ map: (p: number, assoc = 1) => before(p, assoc), mapResult: (p: number, assoc = 1) => ({ pos: before(p, assoc), deleted: false, deletedBefore: false, deletedAfter: false, deletedAcross: false }) } as never)
    if (mapped) out.maybeStep(mapped)
    const done = out.mapping.slice(at)
    where = (p, assoc) => done.map(before(inv.invert().map(p, assoc), assoc), assoc)
  })
  // The caret: after typed words; before struck-out ones for Backspace, after them for Delete.
  const size = out.doc.content.size
  const clamp = (p: number): number => Math.max(0, Math.min(size, p))
  const l = last as { from: number; to: number; inserted: boolean; fwd: boolean } | null
  if (by && l && !l.inserted && tr.selection.empty) {
    out.setSelection(TextSelection.near(out.doc.resolve(clamp(l.fwd ? l.to : l.from)), l.fwd ? 1 : -1))
  } else if (tr.selection instanceof TextSelection) {
    const p = (x: number): number => clamp(where(x, -1))
    out.setSelection(TextSelection.between(out.doc.resolve(p(tr.selection.anchor)), out.doc.resolve(p(tr.selection.head))))
  } else if (tr.selection instanceof NodeSelection) {
    // A note just added, or a note or picture being edited, stays selected: its bar works on the selection.
    const p = clamp(where(tr.selection.from, 1))
    if (out.doc.nodeAt(p)?.type === tr.selection.node.type) out.setSelection(NodeSelection.create(out.doc, p))
  }
  if (tr.storedMarksSet) out.setStoredMarks(tr.storedMarks?.filter((m) => m.type !== ins && m.type !== del) ?? null)
  if (tr.scrolledIntoView) out.scrollIntoView()
  const meta = (tr as unknown as { meta: Record<string, unknown> }).meta
  for (const k of Object.keys(meta)) out.setMeta(k, meta[k])
  out.setTime(tr.time)
  return out
}

/* ---------- copying ---------- */

/** What leaves by copy, or comes in by paste: the words as they read now, with no changes in them. */
export function plainSlice(slice: Slice): Slice {
  const clean = (f: Fragment): Fragment => {
    const out: PMNode[] = []
    f.forEach((n) => {
      if (n.isInline) {
        const m = tracked(n)
        if (m?.type === del) return
        out.push(m ? n.mark(m.removeFromSet(n.marks)) : n)
      } else if (!(n.isAtom && readBrk(n.attrs.brk)?.kind === 'del')) out.push(n.attrs.brk ? n.type.create({ ...n.attrs, brk: '' }, clean(n.content), n.marks) : n.copy(clean(n.content)))
    })
    return Fragment.from(out)
  }
  const content = clean(slice.content)
  return content.eq(slice.content) ? slice : new Slice(content, Math.min(slice.openStart, content.childCount ? 1 : 0), Math.min(slice.openEnd, content.childCount ? 1 : 0))
}

/* ---------- a whole new text, as changes ---------- */

interface Tok {
  key: string
  from: number
  to: number
  nodes: PMNode[]
}
const INVISIBLE = new Set(['comment', 'ins', 'del'])
const markKey = (n: PMNode): string => n.marks.filter((m) => !INVISIBLE.has(m.type.name)).map((m) => m.type.name).sort().join()

/** Words, spaces, breaks and notes of a paragraph as it reads now, with where each is. */
function tokens(block: PMNode, start: number): Tok[] {
  const out: Tok[] = []
  block.forEach((n, off) => {
    if (tracked(n)?.type === del) return
    const at = start + 1 + off
    if (!n.isText) return void out.push({ key: n.type.name + JSON.stringify(n.attrs), from: at, to: at + 1, nodes: [n] })
    for (const m of n.text!.matchAll(/\s+|[\p{L}\p{N}'’]+|[^\s\p{L}\p{N}'’]/gu)) out.push({ key: markKey(n) + '|' + m[0], from: at + m.index, to: at + m.index + m[0].length, nodes: [n.cut(m.index, m.index + m[0].length)] })
  })
  return out
}

/** Longest common run: pairs of indexes in both lists, in order. Trims the ends first; very long middles count as all different. */
export function common(a: string[], b: string[]): [number, number][] {
  const out: [number, number][] = []
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) (out.push([s, s]), s++)
  let ea = a.length
  let eb = b.length
  const tail: [number, number][] = []
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) tail.push([--ea, --eb])
  const n = ea - s
  const m = eb - s
  if (n && m && n * m <= 4_000_000) {
    const w = m + 1
    const t = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = a[s + i] === b[s + j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (a[s + i] === b[s + j]) (out.push([s + i, s + j]), i++, j++)
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++
      else j++
    }
  }
  return [...out, ...tail.reverse()]
}

/**
 * Rewrite a scene as tracked changes: paragraphs that stay are left alone,
 * reworded ones change word by word, and the rest are struck out or added.
 */
export function rewriteTracked(oldDoc: PMNode, newDoc: PMNode, by: string): PMNode {
  const state = EditorState.create({ schema, doc: oldDoc })
  // The paragraphs as they read now, each with the blocks it is made of.
  interface Para {
    type: PMNode
    from: number
    to: number
    toks: Tok[]
  }
  const paras: Para[] = []
  oldDoc.forEach((b, pos) => {
    const gone = readBrk(b.attrs.brk)?.kind === 'del'
    if (b.isAtom) {
      if (!gone) paras.push({ type: b, from: pos, to: pos + b.nodeSize, toks: [] })
      return
    }
    const toks = tokens(b, pos)
    const prev = paras[paras.length - 1]
    if (gone && prev && !prev.type.isAtom) {
      if (!prev.toks.length) prev.type = b
      prev.toks.push(...toks)
      prev.to = pos + b.nodeSize
    } else if (!gone || toks.length) paras.push({ type: b, from: pos, to: pos + b.nodeSize, toks })
  })
  const head = (n: PMNode): string => n.type.name + JSON.stringify({ ...n.attrs, brk: '' })
  const fresh: { node: PMNode; toks: Tok[] }[] = []
  newDoc.forEach((n) => void fresh.push({ node: n, toks: n.isAtom ? [] : tokens(n, 0) }))
  const same = common(paras.map((p) => head(p.type) + p.toks.map((t) => t.key).join('\n')), fresh.map((f) => head(f.node) + f.toks.map((t) => t.key).join('\n')))
  type Edit = (tr: Transaction) => void
  const edits: Edit[] = []
  const reword = (p: Para, f: { node: PMNode; toks: Tok[] }): void => {
    const pairs: [number, number][] = [...common(p.toks.map((t) => t.key), f.toks.map((t) => t.key)), [p.toks.length, f.toks.length]]
    let i = 0
    let j = 0
    for (const [x, y] of pairs) {
      if (x > i || y > j) {
        const from = x > i ? p.toks[i].from : i ? p.toks[i - 1].to : p.from + 1
        const to = x > i ? p.toks[x - 1].to : from
        const put = Fragment.from(f.toks.slice(j, y).flatMap((t) => t.nodes))
        edits.push((tr) => void tr.replace(from, to, new Slice(put, 0, 0)))
      }
      i = x + 1
      j = y + 1
    }
    if (head(p.type) !== head(f.node)) {
      const at = p.from
      edits.push((tr) => void tr.setNodeMarkup(tr.mapping.map(at), f.node.type, { ...f.node.attrs, brk: tr.doc.nodeAt(tr.mapping.map(at))!.attrs.brk }))
    }
  }
  /** Enough words shared to show the change word by word. */
  const alike = (p: Para, f: { node: PMNode; toks: Tok[] }): boolean => {
    if (p.type.isAtom || f.node.isAtom) return false
    const w = (l: Tok[]): string[] => l.map((t) => t.key).filter((k) => /[\p{L}\p{N}]/u.test(k.slice(k.indexOf('|') + 1)))
    const a = w(p.toks)
    const b = w(f.toks)
    return common(a, b).length * 2 >= Math.min(a.length, b.length) && a.length > 0 && b.length > 0
  }
  let i = 0
  let j = 0
  for (const [x, y] of [...same, [paras.length, fresh.length] as [number, number]]) {
    // Between two paragraphs that stay: pair up the reworded ones in order.
    while (i < x || j < y) {
      if (i < x && j < y && alike(paras[i], fresh[j])) reword(paras[i++], fresh[j++])
      else {
        const k = i < x ? fresh.slice(j, y).findIndex((f) => alike(paras[i], f)) : -1
        if (j < y && (i >= x || k > 0)) {
          const at = i ? paras[i - 1].to : 0
          const nodes = fresh.slice(j, k > 0 ? j + k : y).map((f) => f.node)
          edits.push((tr) => void tr.insert(at, nodes))
          j += nodes.length
        } else {
          const p = paras[i++]
          edits.push((tr) => void tr.replace(p.from, p.to, Slice.empty))
        }
      }
    }
    i = x + 1
    j = y + 1
  }
  // Each edit through the tracker on its own, from the end of the scene back.
  let st = state
  for (const e of edits.reverse()) {
    const tr = st.tr
    e(tr)
    st = st.apply(trackTransaction(st, tr, by))
  }
  return st.doc
}
export const docJSON = (doc: PMNode): DocJSON => doc.toJSON() as DocJSON
export type { ChangeKind }
