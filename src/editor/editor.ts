import { baseKeymap, setBlockType, toggleMark, chainCommands, exitCode } from 'prosemirror-commands'
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { history, redo, undo } from 'prosemirror-history'
import { ellipsis, emDash, inputRules, smartQuotes } from 'prosemirror-inputrules'
import { keymap } from 'prosemirror-keymap'
import { Fragment, Node as PMNode, Slice, type MarkType } from 'prosemirror-model'
import { EditorState, TextSelection, type Command, type Plugin, type Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import type { DocJSON } from '../core/model'
import { schema, type BlockAlign } from './schema'

export { schema }

export type BlockKind = 'p' | 'h2' | 'bq' | 'epi' | 'attr'

const insertBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  if (dispatch) dispatch(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView())
  return true
})

export function plugins() {
  return [
    inputRules({ rules: [...smartQuotes, ellipsis, emDash] }),
    keymap({
      'Mod-z': undo,
      'Mod-y': redo,
      'Mod-Shift-z': redo,
      'Mod-b': toggleMark(schema.marks.strong),
      'Mod-i': toggleMark(schema.marks.em),
      'Mod-u': toggleMark(schema.marks.underline),
      'Shift-Enter': insertBreak,
      'Mod-Enter': (state, dispatch) => insertPageBreak(state, dispatch)
    }),
    keymap(baseKeymap),
    history(),
    dropCursor(),
    gapCursor()
  ]
}

export function docFromJSON(json: DocJSON): PMNode {
  try {
    const d = PMNode.fromJSON(schema, json)
    d.check()
    return d
  } catch {
    return schema.node('doc', null, [schema.node('paragraph')])
  }
}

export function makeState(json: DocJSON, extra: Plugin[] = []): EditorState {
  return EditorState.create({ schema, doc: docFromJSON(json), plugins: [...plugins(), ...extra] })
}

/* ---------- commands ---------- */

export function setBlock(kind: BlockKind): Command {
  const n = schema.nodes
  switch (kind) {
    case 'h2':
      return setBlockType(n.heading)
    case 'bq':
      return setBlockType(n.blockquote)
    case 'epi':
      return setBlockType(n.paragraph, { style: 'epi' })
    case 'attr':
      return setBlockType(n.paragraph, { style: 'attr' })
    default:
      return setBlockType(n.paragraph, { style: 'p' })
  }
}

export function blockKind(state: EditorState): BlockKind {
  const node = state.selection.$from.parent
  if (node.type === schema.nodes.heading) return 'h2'
  if (node.type === schema.nodes.blockquote) return 'bq'
  if (node.type === schema.nodes.paragraph && (node.attrs.style === 'epi' || node.attrs.style === 'attr')) return node.attrs.style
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

export const toggle = (name: 'strong' | 'em' | 'underline' | 'strike' | 'smallcaps'): Command => toggleMark(schema.marks[name])

export function insertPageBreak(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (!dispatch) return true
  const pb = schema.nodes.page_break.create()
  const para = schema.nodes.paragraph.create()
  const tr = state.tr.replaceSelection(new Slice(Fragment.from([pb, para]), 0, 0))
  dispatch(tr.scrollIntoView())
  return true
}

export { undo, redo }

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
