// Turns the project model into one flat list of block elements, in the same
// shape the v1 page kept in its editor (h1 per chapter, hr.sb between scenes),
// so pagination and Word export work on the whole book at once.
import { DOMSerializer } from 'prosemirror-model'
import { chapterHead, chapterLabel, matterInfo, type ProjectData } from '../core/model'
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
  /** Leave out front and back matter (the standard manuscript has none). */
  noMatter?: boolean
}

/** What the table of contents calls a chapter: its title, or its number in words. */
export function tocLabel(title: string, num: number): string {
  return title.trim() || (num ? chapterLabel(num, 'words') : 'Untitled section')
}

export function bookBlocks(data: ProjectData, doc: Document = document, scope: BlockScope = {}): BookBlocks {
  const ser = DOMSerializer.fromSchema(schema)
  const blocks: HTMLElement[] = []
  const refs: BlockRef[] = []
  let num = 0
  const binder = data.project.binder
  binder.forEach((ch, ci) => {
    if (ch.kind === 'chapter') num++
    if (scope.chapters && !scope.chapters.includes(ch.id)) return
    if (scope.scene && !ch.scenes.some((s) => s.id === scope.scene)) return
    const matter = matterInfo(ch.matter)
    if (matter && scope.noMatter) return
    const h = doc.createElement('h1')
    h.dataset.ch = ch.id
    if (ch.image && !scope.scene) h.dataset.image = ch.image
    if (matter && !scope.scene) h.dataset.matter = matter.kind
    // One scene on its own has no chapter opening, only the chapter's running head.
    if (!scope.scene) {
      if (ch.kind === 'chapter') h.dataset.num = String(num)
      h.dataset.slug = ch.slug
      h.textContent = ch.title
    }
    h.dataset.kind = scope.scene ? 'unnumbered' : ch.kind
    // What this chapter's pages say in the running head.
    h.dataset.head = chapterHead(ch, data.project.title)
    if (matter?.kind === 'title' && !scope.scene) {
      h.textContent = data.project.title
      h.dataset.author = data.project.author
    }
    blocks.push(h)
    refs.push({ chapter: ch.id, scene: ch.scenes[0]?.id ?? null, index: -1 })
    if (matter?.kind === 'toc' && !scope.scene) {
      // One line per chapter after the contents page; the page layout fills in page numbers.
      let n = num
      for (const c of binder.slice(ci + 1)) {
        if (c.kind === 'chapter') n++
        const m = matterInfo(c.matter)
        if (m && !m.listed) continue
        const p = doc.createElement('p')
        p.className = 'toce'
        p.dataset.ch = c.id
        if (c.kind === 'chapter') p.dataset.num = String(n)
        const t = doc.createElement('span')
        t.className = 'tt'
        t.textContent = tocLabel(c.title, c.kind === 'chapter' ? n : 0)
        const pn = doc.createElement('span')
        pn.className = 'tp'
        p.append(t, pn)
        blocks.push(p)
        refs.push({ chapter: c.id, scene: null, index: -1 })
      }
      return
    }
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
      let olN = 0
      pm.forEach((node, _off, i) => {
        const el = ser.serializeNode(node, { document: doc }) as HTMLElement
        // Numbered list items count up until something else comes between them.
        olN = node.attrs.style === 'ol' ? olN + 1 : 0
        if (olN) el.dataset.n = String(olN)
        // Margin comments belong to the manuscript, not the printed book.
        for (const cm of Array.from(el.querySelectorAll('span.cm'))) cm.replaceWith(...Array.from(cm.childNodes))
        blocks.push(el)
        refs.push({ chapter: ch.id, scene: ref.id, index: i })
      })
    })
  })
  return { blocks, refs }
}
