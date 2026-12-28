// Turns the project model into one flat list of block elements, in the same
// shape the v1 page kept in its editor (h1 per chapter, hr.sb between scenes),
// so pagination and Word export work on the whole book at once.
import { DOMSerializer } from 'prosemirror-model'
import { chapterHead, defaultTitle, isBreak, isPart, matterInfo, numbering, ownTitle, partLabel, partName, partsOf, startsPart, timeOf, type ChapterEntry, type DocJSON, type ProjectData } from '../core/model'
import { accepted } from '../core/track'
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
  /** Where notes go, instead of the book's setting (an ebook keeps them with each chapter). */
  notes?: NotePlace
}

export type NotePlace = 'foot' | 'chapter' | 'book'
/** Back matter that comes after the notes at the end of the book. */
const AFTER_NOTES = ['acknowledgments', 'about', 'alsoby']
/** The id the end-of-book notes section uses in place of a chapter id. */
export const NOTES_ID = 'notes'

export function bookBlocks(data: ProjectData, doc: Document = document, scope: BlockScope = {}): BookBlocks {
  const ser = DOMSerializer.fromSchema(schema)
  const blocks: HTMLElement[] = []
  const refs: BlockRef[] = []
  // Parts that print no page of their own are only for organizing the book. An intermission always prints.
  const S = data.project.settings
  const nums = numbering(data.project.binder, S.partRestart)
  /** A chapter's title, or "Chapter 8" for a numbered one without. */
  const own = (c: ChapterEntry): string => ownTitle(c)
  const titled = (c: ChapterEntry): string => own(c) || (c.kind === 'chapter' ? defaultTitle(nums.get(c.id)!, S) : '')
  const inPart = S.partPage ? partsOf(data.project.binder) : new Map<string, never>()
  const binder = S.partPage ? data.project.binder : data.project.binder.filter((c) => !startsPart(c))
  const place: NotePlace = scope.notes ?? data.project.settings.notes ?? 'foot'
  const hasNotes = (id: string): boolean => {
    const s = data.scenes[id]
    return !!s && !s.unreadable && noteTexts(s.doc).length > 0
  }
  /** Notes at the end of the book: one group per chapter. */
  const bookNotes: { name: string; notes: HTMLElement[] }[] = []
  let notesDone = place !== 'book'
  const anyNotes = place === 'book' && binder.some((c) => c.scenes.some((r) => hasNotes(r.id)))
  const pushBookNotes = (): void => {
    notesDone = true
    if (!bookNotes.length) return
    const h = doc.createElement('h1')
    h.dataset.ch = NOTES_ID
    h.dataset.kind = 'unnumbered'
    h.dataset.head = 'Notes'
    h.dataset.notes = '1'
    h.textContent = 'Notes'
    blocks.push(h)
    refs.push({ chapter: NOTES_ID, scene: null, index: -1 })
    for (const g of bookNotes) {
      const h2 = doc.createElement('h2')
      h2.className = 'notesh'
      h2.textContent = g.name
      blocks.push(h2)
      refs.push({ chapter: NOTES_ID, scene: null, index: -1 })
      for (const n of g.notes) {
        blocks.push(n)
        refs.push({ chapter: NOTES_ID, scene: null, index: -1 })
      }
    }
  }
  binder.forEach((ch, ci) => {
    const num = (!isPart(ch) && nums.get(ch.id)) || 0
    if (scope.chapters && !scope.chapters.includes(ch.id)) return
    if (scope.scene && !ch.scenes.some((s) => s.id === scope.scene)) return
    const matter = matterInfo(ch.matter)
    if (matter && scope.noMatter && !isPart(ch)) return
    if (!notesDone && matter && AFTER_NOTES.includes(matter.kind)) pushBookNotes()
    const h = doc.createElement('h1')
    h.dataset.ch = ch.id
    if (ch.image && !scope.scene) h.dataset.image = ch.image
    if (matter && !scope.scene) h.dataset.matter = matter.kind
    // One scene on its own has no chapter opening, only the chapter's running head.
    if (!scope.scene) {
      if (ch.kind === 'chapter') h.dataset.num = String(num)
      h.dataset.slug = timeOf(ch, data.scenes[ch.scenes[0]?.id])
      h.textContent = own(ch)
    }
    h.dataset.kind = scope.scene ? 'unnumbered' : ch.kind
    // What this chapter's pages say in the running head.
    h.dataset.head = chapterHead({ title: own(ch), head: ch.head }, data.project.title, titled(ch))
    if (!isPart(ch)) h.dataset.toc = titled(ch)
    if (matter?.kind === 'title' && !scope.scene) {
      h.textContent = data.project.title
      h.dataset.author = data.project.author
    }
    if (isBreak(ch)) h.dataset.intermission = '1'
    if (isPart(ch)) h.dataset.label = partLabel(nums.get(ch.id), ch.title, S.partLabel)
    // How deep it sits in the contents: chapters under their part.
    if (inPart.has(ch.id)) h.dataset.level = '1'
    blocks.push(h)
    refs.push({ chapter: ch.id, scene: ch.scenes[0]?.id ?? null, index: -1 })
    if (matter?.kind === 'toc' && !scope.scene) {
      // One line per chapter after the contents page; the page layout fills in page numbers.
      for (const c of binder.slice(ci + 1)) {
        const n = nums.get(c.id) ?? 0
        const m = matterInfo(c.matter)
        if (m && !m.listed) continue
        const p = doc.createElement('p')
        p.className = 'toce' + (startsPart(c) ? ' part' : inPart.has(c.id) ? ' sub' : '')
        p.dataset.ch = c.id
        if (c.kind === 'chapter') p.dataset.num = String(n)
        const t = doc.createElement('span')
        t.className = 'tt'
        t.textContent = isPart(c) ? partName(nums.get(c.id), c.title, S.partLabel) : titled(c) || 'Untitled section'
        const pn = doc.createElement('span')
        pn.className = 'tp'
        p.append(t, pn)
        blocks.push(p)
        refs.push({ chapter: c.id, scene: null, index: -1 })
      }
      if (anyNotes) {
        // The notes section at the end of the book, after the last story chapter.
        const p = doc.createElement('p')
        p.className = 'toce'
        p.dataset.ch = NOTES_ID
        const t = doc.createElement('span')
        t.className = 'tt'
        t.textContent = 'Notes'
        const pn = doc.createElement('span')
        pn.className = 'tp'
        p.append(t, pn)
        const at = binder.slice(ci + 1).findIndex((c) => AFTER_NOTES.includes(c.matter || ''))
        const before = at < 0 ? null : blocks.find((b) => b.classList.contains('toce') && b.dataset.ch === binder[ci + 1 + at].id)
        if (before) {
          const k = blocks.indexOf(before)
          blocks.splice(k, 0, p)
          refs.splice(k, 0, { chapter: NOTES_ID, scene: null, index: -1 })
        } else {
          blocks.push(p)
          refs.push({ chapter: NOTES_ID, scene: null, index: -1 })
        }
      }
      return
    }
    /** This chapter's notes, numbered from 1. */
    const notes: HTMLElement[] = []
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
      // The first scene's time and place is in the chapter opening; the others' print where they start.
      const time = si > 0 || scope.scene ? timeOf(ch, scene).trim() : ''
      if (time) {
        const p = doc.createElement('p')
        p.className = 'slug'
        p.textContent = time
        blocks.push(p)
        refs.push({ chapter: ch.id, scene: ref.id, index: -1 })
      }
      // Pending tracked changes print as if accepted; `index` still points at the scene's own blocks.
      const text = accepted(scene.doc)
      const pm = docFromJSON(text.doc)
      let olN = 0
      pm.forEach((node, _off, i) => {
        const el = ser.serializeNode(node, { document: doc }) as HTMLElement
        // Numbered list items count up until something else comes between them.
        olN = node.attrs.style === 'ol' ? olN + 1 : 0
        if (olN) el.dataset.n = String(olN)
        // Margin comments belong to the manuscript, not the printed book.
        for (const cm of Array.from(el.querySelectorAll('span.cm'))) cm.replaceWith(...Array.from(cm.childNodes))
        // Notes are numbered through the chapter; an empty one is left out.
        for (const fn of Array.from(el.querySelectorAll<HTMLElement>('sup.fn'))) {
          const t = (fn.dataset.t || '').trim()
          if (!t) {
            fn.remove()
            continue
          }
          const n = notes.length + 1
          fn.removeAttribute('title')
          fn.className = 'fn'
          fn.dataset.n = String(n)
          fn.dataset.k = `${ci + 1}-${n}`
          fn.textContent = String(n)
          const p = doc.createElement('p')
          p.className = 'fnote'
          p.dataset.n = String(n)
          p.dataset.k = fn.dataset.k
          const num = doc.createElement('span')
          num.className = 'fnn'
          num.textContent = String(n)
          p.append(num, doc.createTextNode(' ' + t))
          notes.push(p)
        }
        blocks.push(el)
        refs.push({ chapter: ch.id, scene: ref.id, index: text.index[i] ?? i })
      })
    })
    if (!notes.length || place === 'foot') return
    if (place === 'book') {
      const t = own(ch)
      const name = isPart(ch) ? partName(nums.get(ch.id), ch.title, S.partLabel) : ch.kind === 'chapter' ? `Chapter ${num}${t ? ': ' + t : ''}` : t || matter?.label || 'Untitled section'
      return void bookNotes.push({ name, notes })
    }
    const h2 = doc.createElement('h2')
    h2.className = 'notesh'
    h2.textContent = 'Notes'
    blocks.push(h2)
    refs.push({ chapter: ch.id, scene: null, index: -1 })
    for (const p of notes) {
      blocks.push(p)
      refs.push({ chapter: ch.id, scene: null, index: -1 })
    }
  })
  if (!notesDone) pushBookNotes()
  return { blocks, refs }
}

/** The words of each non-empty note in a scene, in order. */
export function noteTexts(json: DocJSON): string[] {
  const out: string[] = []
  const walk = (n: DocJSON): void => {
    if (n.type === 'note') {
      const t = String((n.attrs as { text?: unknown } | undefined)?.text ?? '').trim()
      if (t) out.push(t)
    }
    for (const c of n.content || []) walk(c)
  }
  walk(accepted(json).doc)
  return out
}
