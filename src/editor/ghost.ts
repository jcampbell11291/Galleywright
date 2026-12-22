// A scene planned but not yet written shows its plan, greyed, where its first
// words will go, the way an outline note waits on the page until the scene is
// written over it. The grey text is only a decoration: it is never part of the
// scene, so it isn't saved, printed or counted.
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'

export const ghostKey = new PluginKey<number>('ghost')

const sceneKey = new PluginKey<string>('scene')
/** Says which scene an editor state is of: two panes can show different ones. */
export const scenePlugin = (id: string): Plugin<string> => new Plugin<string>({ key: sceneKey, state: { init: () => id, apply: (_tr, v) => v } })

/** True when the scene has no words yet: one empty paragraph. */
export const blankDoc = (state: EditorState): boolean => {
  const d = state.doc
  return d.childCount === 1 && d.firstChild!.isTextblock && d.firstChild!.content.size === 0
}

/**
 * `text` gives the plan to show for a scene. When the plan
 * changes, dispatch a transaction with ghostKey meta set (any value) to redraw.
 */
export function ghostPlugin(text: (scene: string) => string): Plugin<number> {
  return new Plugin<number>({
    key: ghostKey,
    state: {
      init: () => 0,
      apply: (tr, v) => (tr.getMeta(ghostKey) !== undefined ? v + 1 : v)
    },
    props: {
      decorations(state) {
        if (!blankDoc(state)) return null
        const t = text(sceneKey.getState(state) ?? '').trim()
        if (!t) return null
        const p = state.doc.firstChild!
        return DecorationSet.create(state.doc, [Decoration.node(0, p.nodeSize, { class: 'ghost', 'data-ghost': t })])
      }
    }
  })
}
