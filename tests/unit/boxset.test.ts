import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { newChapter, newProject, newScene, type ChapterEntry, type MatterKind, type ProjectData } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { buildDocx } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { boxBlocks, unreadableIn, type BoxOptions } from '../../src/layout/boxset'

function add(d: ProjectData, title: string, matter?: MatterKind, text = 'Words.'): ChapterEntry {
  const s = newScene('', markupToDoc(text))
  d.scenes[s.id] = s
  const ch = newChapter(title, [s])
  if (matter) Object.assign(ch, { matter, kind: 'unnumbered' })
  d.project.binder.push(ch)
  return ch
}
function book(title: string, author = 'J. Campbell'): ProjectData {
  const d = newProject(title, author)
  d.project.binder = []
  add(d, '', 'title', ' ')
  add(d, 'Copyright', 'copyright', `© ${title}`)
  add(d, '', 'dedication', `For ${title}`)
  add(d, 'Contents', 'toc', ' ')
  return d
}
const one = book('Chain of Custody')
add(one, 'Raid', undefined, `One[^First note] end.`)
add(one, 'About the Author', 'about', 'Old words')
const two = book('Provenance')
add(two, 'The Forger', 'part', ' ')
add(two, 'Gallery', undefined, 'Two[^Second note] end.')
add(two, 'About the Author', 'about', 'New words')
const O: BoxOptions = { title: 'The Hawk Files', author: 'J. Campbell', number: true, keepAll: false, notes: 'foot' }
const heads = (o = O, books = [one, two]) => boxBlocks(books, o).filter((b) => b.tagName === 'H1')
const text = (o = O) => boxBlocks([one, two], o).map((b) => b.textContent).join('\n')

describe('a box set', () => {
  it('has one title, copyright and contents page, then each book in turn', () => {
    expect(heads().map((h) => [h.dataset.matter || h.dataset.num, h.dataset.label || '', h.textContent, h.dataset.level || '0'])).toEqual([
      ['title', '', 'The Hawk Files', '0'],
      ['copyright', '', 'Copyright', '0'],
      ['toc', '', 'Contents', '0'],
      ['part', 'Book One', 'Chain of Custody', '0'],
      ['dedication', '', '', '1'],
      ['1', '', 'Raid', '1'],
      ['part', 'Book Two', 'Provenance', '0'],
      ['dedication', '', '', '1'],
      ['part', 'Part One', 'The Forger', '1'],
      ['1', '', 'Gallery', '2'],
      ['about', '', 'About the Author', '0']
    ])
    expect(text()).toContain('© Chain of Custody')
    expect(text()).not.toContain('© Provenance')
    expect(text()).toContain('New words')
    expect(text()).not.toContain('Old words')
  })
  it('can keep every book’s own pages, and leave the books unnumbered', () => {
    const t = text({ ...O, keepAll: true })
    for (const w of ['© Chain of Custody', '© Provenance', 'Old words', 'New words']) expect(t).toContain(w)
    expect(heads({ ...O, number: false }).filter((h) => h.dataset.matter === 'part')[0].dataset.label).toBe('')
  })
  it('lists the chapters under their books', () => {
    const lines = boxBlocks([one, two], O).filter((b) => b.classList.contains('toce'))
    expect(lines.map((b) => [b.className.replace('toce', '').trim(), b.querySelector('.tt')!.textContent])).toEqual([
      ['part', 'Book One: Chain of Custody'],
      ['sub', 'Raid'],
      ['part', 'Book Two: Provenance'],
      ['sub', 'Part One: The Forger'],
      ['sub', 'Gallery'],
      ['', 'About the Author']
    ])
  })
  it('keeps ids apart, even for two copies of one book', () => {
    const b = boxBlocks([one, one], { ...O, notes: 'book' })
    const ids = b.filter((x) => x.tagName === 'H1').map((x) => x.dataset.ch)
    expect(new Set(ids).size).toBe(ids.length)
    const keys = b.flatMap((x) => Array.from(x.querySelectorAll<HTMLElement>('sup.fn')).map((f) => f.dataset.k))
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
    expect(b.filter((x) => x.classList.contains('fnote')).map((x) => x.dataset.k)).toEqual(keys)
  })
  it('doesn’t change the books', () => {
    const before = JSON.stringify([one, two])
    boxBlocks([one, two], O)
    expect(JSON.stringify([one, two])).toBe(before)
  })
  it('nests the ebook’s contents: book, part, chapter', async () => {
    const z = await JSZip.loadAsync(await buildEpub({ blocks: boxBlocks([one, two], O), settings: one.project.settings, title: O.title, author: O.author, id: 'x' }))
    const nav = await z.file('OEBPS/nav.xhtml')!.async('string')
    expect(nav.replace(/<a [^>]*>|<\/a>/g, '')).toContain('<li>Book One: Chain of Custody<ol><li>Chapter 1: Raid</li></ol></li><li>Book Two: Provenance<ol><li>Part One: The Forger<ol><li>Chapter 1: Gallery</li></ol></li></ol></li><li>About the Author</li>')
    // The contents page comes before Book One, not after Book Two's dedication.
    const opf = await z.file('OEBPS/content.opf')!.async('string')
    expect([...opf.matchAll(/itemref idref="([^"]+)"/g)].map((m) => m[1]).slice(0, 4)).toEqual(['ch1', 'ch2', 'nav', 'ch3'])
    const all = (await Promise.all(Object.keys(z.files).filter((f) => f.startsWith('OEBPS/text/')).map((f) => z.file(f)!.async('string')))).join('')
    const ids = [...all.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])
    expect(ids.filter((i) => i.startsWith('fn'))).toHaveLength(2)
  })
  it('names each book in Word’s running heads', async () => {
    const S = { ...one.project.settings, headVerso: 'title' as const }
    const z = await JSZip.loadAsync(await buildDocx({ blocks: boxBlocks([one, two], O), settings: S, title: O.title, author: O.author }))
    const all = (await Promise.all(Object.keys(z.files).filter((f) => /header\d+\.xml$/.test(f)).map((f) => z.file(f)!.async('string')))).join('')
    expect(all).toContain('Chain of Custody')
    expect(all).toContain('Provenance')
  })
  it('counts scenes that would be missing', () => {
    expect(unreadableIn(one)).toBe(0)
    expect(unreadableIn({ ...one, scenes: {} })).toBeGreaterThan(3)
  })
})
