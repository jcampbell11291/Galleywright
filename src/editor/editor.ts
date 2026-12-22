import { baseKeymap, setBlockType, splitBlockAs, toggleMark, chainCommands, exitCode } from 'prosemirror-commands'
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { closeHistory, history, redo, redoDepth, undo, undoDepth } from 'prosemirror-history'
import { ellipsis, emDash, inputRules, smartQuotes } from 'prosemirror-inputrules'
import { keymap } from 'prosemirror-keymap'
import { Fragment, Node as PMNode, Slice, type MarkType } from 'prosemirror-model'
import { EditorState, TextSelection, type Command, type Plugin, type Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { docText, type DocJSON } from '../core/model'
import { schema, type BlockAlign } from './schema'

export { schema }

export type BlockKind = 'p' | 'h2' | 'bq' | 'epi' | 'attr' | 'verse' | 'letter' | 'ul' | 'ol' | 'msgin' | 'msgout'

/** Styles where Enter starts another paragraph of the same style: the next list item, message, stanza or letter paragraph. */
const CONTINUES = new Set(['ul', 'ol', 'msgin', 'msgout', 'verse', 'letter'])

const insertBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  if (dispatch) dispatch(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView())
  return true
})

/**
 * Enter in a list item, message, verse or letter starts another of the same;
 * Enter in an empty one ends the run and goes back to body text, as word
 * processors do with lists.
 */
const continueStyle: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  const node = $from.parent
  if (!empty || node.type !== schema.nodes.paragraph || !CONTINUES.has(node.attrs.style)) return false
  if (!node.content.size) {
    if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(), undefined, { ...node.attrs, style: 'p', align: '' }))
    return true
  }
  return splitBlockAs(() => ({ type: schema.nodes.paragraph, attrs: { style: node.attrs.style, align: node.attrs.align } }))(state, dispatch)
}

export function plugins() {
  return [
    inputRules({ rules: [...smartQuotes, ellipsis, emDash] }),
    keymap({
      'Mod-z': undo,
      'Mod-y': redo,
      'Mod-Shift-z': redo,
      'Mod-b': toggle('strong'),
      'Mod-i': toggle('em'),
      'Mod-u': toggle('underline'),
      'Shift-Enter': insertBreak,
      'Mod-Enter': (state, dispatch) => insertPageBreak(state, dispatch),
      Enter: continueStyle
    }),
    keymap(baseKeymap),
    history(),
    dropCursor(),
    gapCursor()
  ]
}

/**
 * Read a scene's saved document. If it doesn't fit this version's schema (a mark
 * or block from a newer version, a hand edit), keep every word anyway: unknown
 * marks are dropped, unknown blocks become paragraphs, and as a last resort the
 * plain text is kept paragraph by paragraph. `repaired` says this happened, so
 * the caller can keep a copy of the original file before anything is saved.
 */
export function readDoc(json: DocJSON): { doc: PMNode; repaired: boolean } {
  try {
    const d = PMNode.fromJSON(schema, json)
    d.check()
    return { doc: d, repaired: false }
  } catch {
    /* repair below */
  }
  try {
    const d = PMNode.fromJSON(schema, cleanDoc(json))
    d.check()
    return { doc: d, repaired: true }
  } catch {
    /* fall back to plain text */
  }
  const paras = docText(json && typeof json === 'object' ? json : { type: 'doc' })
    .split('\n')
    .map((t) => schema.node('paragraph', null, t ? [schema.text(t)] : []))
  return { doc: schema.node('doc', null, paras.length ? paras : [schema.node('paragraph')]), repaired: true }
}

export function docFromJSON(json: DocJSON): PMNode {
  return readDoc(json).doc
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function cleanAttrs(type: string, attrs: unknown, kind: 'node' | 'mark'): Record<string, unknown> | undefined {
  const spec = (kind === 'node' ? schema.nodes[type] : schema.marks[type]).spec.attrs || {}
  const src = isObj(attrs) ? attrs : {}
  const out: Record<string, unknown> = {}
  for (const [k, a] of Object.entries(spec)) {
    const def = (a as { default?: unknown }).default
    if (k in src && (def === undefined ? typeof src[k] === 'string' : typeof src[k] === typeof def)) out[k] = src[k]
    else if (def === undefined) return undefined // a required attribute is missing
  }
  return out
}

function cleanMarks(marks: unknown): DocJSON['marks'] {
  if (!Array.isArray(marks)) return undefined
  const out: NonNullable<DocJSON['marks']> = []
  for (const m of marks) {
    if (!isObj(m) || typeof m.type !== 'string' || !schema.marks[m.type]) continue
    const attrs = cleanAttrs(m.type, m.attrs, 'mark')
    if (attrs) out.push({ type: m.type, attrs })
  }
  return out.length ? out : undefined
}

/** Inline content of any node, with unknown wrappers flattened away. */
function inlineOf(j: unknown): DocJSON[] {
  if (!isObj(j)) return []
  if (j.type === 'text') return typeof j.text === 'string' && j.text ? [{ type: 'text', text: j.text, marks: cleanMarks(j.marks) }] : []
  if (j.type === 'hard_break') return [{ type: 'hard_break' }]
  if (j.type === 'note') return [{ type: 'note', attrs: cleanAttrs('note', j.attrs, 'node') || { text: '' } }]
  if (typeof j.text === 'string' && j.text) return [{ type: 'text', text: j.text }]
  return Array.isArray(j.content) ? j.content.flatMap(inlineOf) : []
}

function blocksOf(j: unknown): DocJSON[] {
  if (!isObj(j)) return []
  const type = typeof j.type === 'string' ? j.type : ''
  const t = schema.nodes[type]
  if (t && t.isBlock && type !== 'doc') {
    // Atoms keep valid attributes (a picture's file name, size and caption).
    if (t.isAtom) return [{ type, attrs: cleanAttrs(type, j.attrs, 'node') || {} }]
    const attrs = cleanAttrs(type, j.attrs, 'node') || {}
    return [{ type, attrs, content: inlineOf(j) }]
  }
  // Unknown block (or an inline node where a block belongs): keep its text as a paragraph.
  const kids = Array.isArray(j.content) ? j.content : []
  if (kids.some((k) => isObj(k) && typeof k.type === 'string' && schema.nodes[k.type]?.isBlock)) return kids.flatMap(blocksOf)
  const inl = inlineOf(j)
  return inl.length ? [{ type: 'paragraph', content: inl }] : []
}

function cleanDoc(json: DocJSON): DocJSON {
  const content = isObj(json) && Array.isArray(json.content) ? json.content.flatMap(blocksOf) : []
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
}

export function makeState(json: DocJSON, extra: Plugin[] = []): EditorState {
  return EditorState.create({ schema, doc: docFromJSON(json), plugins: [...plugins(), ...extra] })
}

/* ---------- commands ---------- */

export function setBlock(kind: BlockKind): Command {
  const n = schema.nodes
  // A tracked paragraph break stays tracked when the paragraph's style changes.
  const brk = (old: PMNode): { brk: string } => ({ brk: old.attrs.brk })
  switch (kind) {
    case 'h2':
      return setBlockType(n.heading, brk)
    case 'bq':
      return setBlockType(n.blockquote, brk)
    case 'epi':
      return setBlockType(n.paragraph, (old: PMNode) => ({ style: 'epi', ...brk(old) }))
    case 'attr':
    case 'verse':
    case 'letter':
    case 'ul':
    case 'ol':
    case 'msgin':
    case 'msgout':
      return setBlockType(n.paragraph, (old: PMNode) => ({ style: kind, ...brk(old) }))
    default:
      return setBlockType(n.paragraph, (old: PMNode) => ({ style: 'p', ...brk(old) }))
  }
}

export function blockKind(state: EditorState): BlockKind {
  const node = state.selection.$from.parent
  if (node.type === schema.nodes.heading) return 'h2'
  if (node.type === schema.nodes.blockquote) return 'bq'
  if (node.type === schema.nodes.paragraph && node.attrs.style !== 'p') return node.attrs.style
  return 'p'
}

export function setAlign(align: BlockAlign): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection
    const tr = state.tr
    let changed = false
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock && 'align' in node.attrs) {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, align })
        changed = true
        return false
      }
      return true
    })
    if (changed && dispatch) dispatch(tr)
    return changed
  }
}

export function markActive(state: EditorState, type: MarkType): boolean {
  const { from, $from, to, empty } = state.selection
  if (empty) return !!type.isInSet(state.storedMarks || $from.marks())
  return state.doc.rangeHasMark(from, to, type)
}

/**
 * Bold, italic, underline, strike or small caps on or off. On a selection,
 * spaces at its ends are left out (prosemirror-commands does this already).
 * With no selection, turning a mark off right after a space that has it
 * (italic on, type "Not now. ", italic off) takes the mark off those spaces
 * too, so the mark ends at the last word, the way it reads on the page.
 */
export function toggle(name: 'strong' | 'em' | 'underline' | 'strike' | 'smallcaps'): Command {
  const type = schema.marks[name]
  const base = toggleMark(type)
  return (state, dispatch) => {
    const $cursor = (state.selection as TextSelection).$cursor
    if (!$cursor || !type.isInSet(state.storedMarks || $cursor.marks())) return base(state, dispatch)
    const before = $cursor.parent.textBetween(0, $cursor.parentOffset, undefined, '\n')
    const space = /[^\S\n]+$/.exec(before)?.[0].length || 0
    if (!space || !type.isInSet($cursor.marks())) return base(state, dispatch)
    if (dispatch) {
      const tr = state.tr.removeMark($cursor.pos - space, $cursor.pos, type)
      tr.setStoredMarks(type.removeFromSet(state.storedMarks || $cursor.marks()))
      dispatch(tr)
    }
    return true
  }
}

export function insertPageBreak(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (!dispatch) return true
  const pb = schema.nodes.page_break.create()
  const para = schema.nodes.paragraph.create()
  const tr = state.tr.replaceSelection(new Slice(Fragment.from([pb, para]), 0, 0))
  dispatch(tr.scrollIntoView())
  return true
}

export { undo, redo, undoDepth, redoDepth, closeHistory }

/** Put the cursor at the start of the top-level block with this index. */
export function focusBlock(view: EditorView, index: number): void {
  const doc = view.state.doc
  let pos = 0
  for (let i = 0; i < Math.min(index, doc.childCount); i++) pos += doc.child(i).nodeSize
  const $pos = doc.resolve(Math.min(pos + 1, doc.content.size))
  const sel = TextSelection.near($pos)
  view.dispatch(view.state.tr.setSelection(sel).scrollIntoView())
  view.focus()
}

/** Index of the top-level block that holds the cursor. */
export const cursorBlock = (state: EditorState): number => state.selection.$from.index(0)
