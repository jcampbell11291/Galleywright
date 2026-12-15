// Turns the project model into one flat list of block elements, in the same
// shape the v1 page kept in its editor (h1 per chapter, hr.sb between scenes),
// so pagination and Word export work on the whole book at once.
import { DOMSerializer } from 'prosemirror-model'
import { chapterHead, type ProjectData } from '../core/model'
import { docFromJSON, schema } from '../editor/editor'

export interface BlockRef {
  chapter: string
  scene: string | null
  /** Index of the block inside its scene, or -1 for chapter headings and scene breaks. */
  index: number
}

export interface BookBlocks {
  blocks: HTMLElement[]
  refs: BlockRef[]
}

/** Part of the book to lay out: some chapters, or one scene. Chapter numbers still count the whole book. */
export interface BlockScope {
  chapters?: string[]
  scene?: string
}

export function bookBlocks(data: ProjectData, doc: Document = document, scope: BlockScope = {}): BookBlocks {
  const ser = DOMSerializer.fromSchema(schema)
  const blocks: HTMLElement[] = []
  const refs: BlockRef[] = []
  let num = 0
  for (const ch of data.project.binder) {
    if (ch.kind === 'chapter') num++
    if (scope.chapters && !scope.chapters.includes(ch.id)) continue
    if (scope.scene && !ch.scenes.some((s) => s.id === scope.scene)) continue
    const h = doc.createElement('h1')
    // One scene on its own has no chapter opening, only the chapter's running head.
    if (!scope.scene) {
      if (ch.kind === 'chapter') h.dataset.num = String(num)
      h.dataset.slug = ch.slug
      h.textContent = ch.title
    }
    h.dataset.kind = scope.scene ? 'unnumbered' : ch.kind
    // What this chapter's pages say in the running head.
    h.dataset.head = chapterHead(ch, data.project.title)
    blocks.push(h)
    refs.push({ chapter: ch.id, scene: ch.scenes[0]?.id ?? null, index: -1 })
    ch.scenes.forEach((ref, si) => {
      if (scope.scene && ref.id !== scope.scene) return
      const scene = data.scenes[ref.id]
      if (si > 0 && !scope.scene) {
        const hr = doc.createElement('hr')
        hr.className = 'sb'
        blocks.push(hr)
        refs.push({ chapter: ch.id, scene: ref.id, index: -1 })
      }
      if (!scene || scene.unreadable) return
      const pm = docFromJSON(scene.doc)
      pm.forEach((node, _off, i) => {
        const el = ser.serializeNode(node, { document: doc }) as HTMLElement
        // Margin comments belong to the manuscript, not the printed book.
        for (const cm of Array.from(el.querySelectorAll('span.cm'))) cm.replaceWith(...Array.from(cm.childNodes))
        blocks.push(el)
        refs.push({ chapter: ch.id, scene: ref.id, index: i })
      })
    })
  }
  return { blocks, refs }
}
