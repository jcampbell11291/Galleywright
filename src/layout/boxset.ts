// A box set: several books as one, for export only. Each book keeps its own
// text, chapter numbers and notes; the set gives them one title page, one
// contents page and one look.

import { matterInfo, partLabel, type ChapterEntry, type MatterKind, type ProjectData } from '../core/model'
import { bookBlocks, tocLabel, type NotePlace } from './blocks'

export interface BoxOptions {
  title: string
  author: string
  /** Call the books Book One, Book Two… above their titles. */
  number: boolean
  /** Keep every book's copyright, about-the-author and also-by pages, instead of one of each. */
  keepAll: boolean
  notes: NotePlace
}

/** Pages the set makes itself. */
const OWN: MatterKind[] = ['title', 'toc']
/** Pages a set needs only once: before the books, and after them. */
const FRONT: MatterKind[] = ['copyright']
const BACK: MatterKind[] = ['about', 'alsoby']

export function boxBlocks(books: ProjectData[], o: BoxOptions, doc: Document = document): HTMLElement[] {
  const once = o.keepAll ? [] : [...FRONT, ...BACK]
  const h1 = (matter: MatterKind, text: string, ch: string): HTMLElement => {
    const h = doc.createElement('h1')
    h.dataset.ch = ch
    h.dataset.kind = 'unnumbered'
    h.dataset.matter = matter
    h.dataset.head = text
    h.dataset.book = o.title
    h.textContent = text
    return h
  }
  /** Some of a book's chapters as blocks, with ids that can't clash with another book's. */
  const blocksOf = (i: number, keep: (c: ChapterEntry) => boolean, inBook: boolean): HTMLElement[] => {
    const d = books[i]
    const all = bookBlocks({ ...d, project: { ...d.project, binder: d.project.binder.filter(keep) } }, doc, { notes: o.notes }).blocks
    for (const b of all) {
      if (b.dataset.ch) b.dataset.ch = `b${i + 1}-${b.dataset.ch}`
      for (const n of [b, ...Array.from(b.querySelectorAll<HTMLElement>('[data-k]'))]) if (n.dataset.k) n.dataset.k = `b${i + 1}-${n.dataset.k}`
      if (b.tagName !== 'H1') continue
      b.dataset.book = inBook ? d.project.title : o.title
      if (inBook) {
        b.dataset.byline = d.project.author
        b.dataset.level = String(+(b.dataset.level || 0) + 1)
      }
    }
    return all
  }
  /** The first book, or the last, that has this page. */
  const single = (kind: MatterKind, last: boolean): HTMLElement[] => {
    const order = books.map((_, i) => i)
    if (last) order.reverse()
    const i = order.find((k) => books[k].project.binder.some((c) => c.matter === kind))
    return i === undefined || o.keepAll ? [] : blocksOf(i, (c) => c.matter === kind, false)
  }

  const body = books.flatMap((b, i) => {
    const divider = h1('part', b.project.title, `b${i + 1}`)
    divider.dataset.book = b.project.title
    divider.dataset.byline = b.project.author
    divider.dataset.label = o.number ? partLabel(i + 1, 'x', 'words').replace('Part', 'Book') : ''
    return [divider, ...blocksOf(i, (c) => !OWN.includes(c.matter!) && !once.includes(c.matter!), true)]
  })
  const back = BACK.flatMap((k) => single(k, true))

  const title = h1('title', o.title, 'set-title')
  title.dataset.author = o.author
  const contents = h1('toc', 'Contents', 'set-toc')
  const lines = [...body, ...back]
    .filter((b) => b.tagName === 'H1' && (!b.dataset.matter || matterInfo(b.dataset.matter as MatterKind)?.listed))
    .map((h) => {
      const top = !+(h.dataset.level || 0)
      const p = doc.createElement('p')
      p.className = 'toce' + (h.dataset.matter === 'part' && top ? ' part' : top ? '' : ' sub')
      p.dataset.ch = h.dataset.ch
      if (h.dataset.num) p.dataset.num = h.dataset.num
      const t = doc.createElement('span')
      t.className = 'tt'
      const name = (h.textContent || '').trim()
      t.textContent = h.dataset.matter === 'part' ? [h.dataset.label, name].filter(Boolean).join(': ') : tocLabel(name, +(h.dataset.num || 0))
      const n = doc.createElement('span')
      n.className = 'tp'
      p.append(t, n)
      return p
    })
  return [title, ...FRONT.flatMap((k) => single(k, false)), contents, ...lines, ...body, ...back]
}

/** The names of scenes that can't be read, which would be missing from the set. */
export const unreadableIn = (d: ProjectData): number => d.project.binder.reduce((n, c) => n + c.scenes.filter((r) => !d.scenes[r.id] || d.scenes[r.id].unreadable).length, 0)
