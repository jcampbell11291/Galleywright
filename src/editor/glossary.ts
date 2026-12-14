// Marks glossary names in the scene being edited with a dotted underline.
// Hovering shows the entry's summary; Ctrl+click opens the entry.
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { GlossaryEntry } from '../core/model'

export interface GlossaryMatcher {
  re: RegExp | null
  byName: Map<string, GlossaryEntry>
}

export const glossaryKey = new PluginKey<{ matcher: GlossaryMatcher; deco: DecorationSet }>('glossary')

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function makeMatcher(entries: GlossaryEntry[]): GlossaryMatcher {
  const byName = new Map<string, GlossaryEntry>()
  for (const e of entries) {
    for (const n of [e.name, ...e.aliases]) {
      const t = n.trim()
      if (t.length > 1 && !byName.has(t)) byName.set(t, e)
    }
  }
  // Longest names first, so "Mara Quill" wins over "Mara".
  const names = [...byName.keys()].sort((a, b) => b.length - a.length)
  const re = names.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map(escRe).join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null
  return { re, byName }
}

function build(state: EditorState, m: GlossaryMatcher): DecorationSet {
  if (!m.re) return DecorationSet.empty
  const decos: Decoration[] = []
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    // Walk text runs so positions stay exact across marks and line breaks.
    let text = ''
    const starts: number[] = []
    node.forEach((child, off) => {
      if (child.isText) {
        for (let i = 0; i < child.text!.length; i++) starts.push(pos + 1 + off + i)
        text += child.text
      } else {
        starts.push(-1)
        text += '￼'
      }
    })
    m.re!.lastIndex = 0
    let hit: RegExpExecArray | null
    while ((hit = m.re!.exec(text))) {
      const e = m.byName.get(hit[0])
      const from = starts[hit.index]
      const to = starts[hit.index + hit[0].length - 1] + 1
      if (!e || from < 0 || to <= from) continue
      const tip = [e.name, e.summary].filter(Boolean).join(' — ') + '\n(Ctrl+click to open)'
      decos.push(Decoration.inline(from, to, { class: 'gl', 'data-entry': e.id, title: tip }))
    }
    return false
  })
  return DecorationSet.create(state.doc, decos)
}

export function glossaryPlugin(get: () => GlossaryMatcher, open: (id: string) => void): Plugin {
  return new Plugin({
    key: glossaryKey,
    state: {
      init: (_c, state) => {
        const matcher = get()
        return { matcher, deco: build(state, matcher) }
      },
      apply(tr, prev, _old, state) {
        const fresh = tr.getMeta(glossaryKey) as GlossaryMatcher | undefined
        if (fresh) return { matcher: fresh, deco: build(state, fresh) }
        if (tr.docChanged) return { matcher: prev.matcher, deco: build(state, prev.matcher) }
        return prev
      }
    },
    props: {
      decorations: (state) => glossaryKey.getState(state)?.deco,
      handleDOMEvents: {
        mousedown(_view, event) {
          if (!(event.ctrlKey || event.metaKey)) return false
          const el = (event.target as HTMLElement).closest('.gl') as HTMLElement | null
          if (!el?.dataset.entry) return false
          event.preventDefault()
          open(el.dataset.entry)
          return true
        }
      }
    }
  })
}
