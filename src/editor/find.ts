// Find and replace (Ctrl+F, Ctrl+H). The search itself works on one scene's
// document at a time; the renderer runs it over every scene to search the book.
// Like Word: case is ignored unless "Match case" is on, curly and straight
// quotes match each other, and a match never runs across paragraphs.
import { Fragment, type Node as PMNode } from 'prosemirror-model'
import { EditorState, Plugin, PluginKey } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { DocJSON } from '../core/model'
import { readDoc, schema } from './editor'
import { textBlocks } from './proof'
import { ownMark, trackTransaction } from './track'

export interface FindQuery {
  text: string
  matchCase?: boolean
  wholeWord?: boolean
}
export interface Match {
  from: number
  to: number
}

// One character for one character, so offsets stay the same.
const fold = (s: string): string => s.replace(/[‘’ʼ′]/g, "'").replace(/[“”″]/g, '"').replace(/[  ]/g, ' ')
const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The search as a regular expression, or null if there's nothing to find. */
export function queryRegExp(q: FindQuery): RegExp | null {
  const t = fold(q.text)
  if (!t) return null
  let src = escRe(t)
  if (q.wholeWord) src = `(?<![\\p{L}\\p{N}_])${src}(?![\\p{L}\\p{N}_])`
  return new RegExp(src, q.matchCase ? 'gu' : 'giu')
}

/** Every match of the search in a document, in order. */
export function searchDoc(doc: PMNode, q: FindQuery): Match[] {
  const re = queryRegExp(q)
  if (!re) return []
  const out: Match[] = []
  for (const b of textBlocks(doc)) {
    const hay = fold(b.text)
    re.lastIndex = 0
    for (let m = re.exec(hay); m; m = re.exec(hay)) {
      if (!m[0].length) {
        re.lastIndex++
        continue
      }
      out.push({ from: b.pos[m.index], to: b.pos[m.index + m[0].length - 1] + 1 })
    }
  }
  return out
}

/** Replace every match in a scene. Plain replacement text keeps the formatting of what it replaces. */
export function replaceAllIn(json: DocJSON, q: FindQuery, replacement: string, by: string | null = null): { doc: DocJSON; count: number } {
  const state = EditorState.create({ schema, doc: readDoc(json).doc })
  const hits = searchDoc(state.doc, q)
  if (!hits.length) return { doc: json, count: 0 }
  const tr = state.tr
  for (const h of [...hits].reverse()) {
    const marks = state.doc.resolve(h.from + 1).marks().filter(ownMark)
    tr.replaceWith(h.from, h.to, replacement ? schema.text(replacement, marks) : Fragment.empty)
  }
  return { doc: state.apply(trackTransaction(state, tr, by)).doc.toJSON() as DocJSON, count: hits.length }
}

/* ---------- highlights in the open scene ---------- */

export interface FindState {
  query: FindQuery | null
  /** Start of the match shown as the current one, or -1. */
  current: number
  matches: Match[]
  deco: DecorationSet
}
export const findKey = new PluginKey<FindState>('find')
/** Set with tr.setMeta(findKey, …): a new query (null clears) and/or the current match. */
export type FindMeta = { query?: FindQuery | null; current?: number }

function build(doc: PMNode, query: FindQuery | null, current: number): FindState {
  const matches = query ? searchDoc(doc, query) : []
  const deco = DecorationSet.create(
    doc,
    matches.map((m) => Decoration.inline(m.from, m.to, { class: m.from === current ? 'fm cur' : 'fm' }))
  )
  return { query, current, matches, deco }
}

export function findPlugin(): Plugin<FindState> {
  return new Plugin<FindState>({
    key: findKey,
    state: {
      init: () => ({ query: null, current: -1, matches: [], deco: DecorationSet.empty }),
      apply(tr, st) {
        const meta = tr.getMeta(findKey) as FindMeta | undefined
        if (meta) {
          const query = meta.query !== undefined ? meta.query : st.query
          const current = meta.current !== undefined ? meta.current : tr.mapping.map(st.current)
          return build(tr.doc, query, current)
        }
        if (!tr.docChanged || !st.query) return st
        return build(tr.doc, st.query, st.current < 0 ? -1 : tr.mapping.map(st.current))
      }
    },
    props: {
      decorations: (state) => findKey.getState(state)?.deco
    }
  })
}
