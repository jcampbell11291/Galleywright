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

export function bookBlocks(data: ProjectData, doc: Document = document): BookBlocks {
  const ser = DOMSerializer.fromSchema(schema)
  const blocks: HTMLElement[] = []
  const refs: BlockRef[] = []
  let num = 0
  for (const ch of data.project.binder) {
    const h = doc.createElement('h1')
    if (ch.kind === 'chapter') h.dataset.num = String(++num)
    h.dataset.kind = ch.kind
    h.dataset.slug = ch.slug
    // What this chapter's pages say in the running head.
    h.dataset.head = chapterHead(ch, data.project.title)
    h.textContent = ch.title
    blocks.push(h)
    refs.push({ chapter: ch.id, scene: ch.scenes[0]?.id ?? null, index: -1 })
    ch.scenes.forEach((ref, si) => {
      const scene = data.scenes[ref.id]
      if (si > 0) {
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
