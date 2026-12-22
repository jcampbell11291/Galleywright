// A numbered chapter with no title is called "Chapter 8", worked out where it shows.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { fromText, htmlToBook } from '../../src/core/import'
import { dropRepeats, newChapter, newProject, newScene, type MatterKind, type ProjectData } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { buildDocx } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { boxBlocks } from '../../src/layout/boxset'
import { bookBlocks } from '../../src/layout/blocks'

function book(titles: string[], S: Partial<ProjectData['project']['settings']> = {}): ProjectData {
  const d = newProject('Chain of Custody', 'J. Campbell')
  d.project.binder = []
  Object.assign(d.project.settings, S)
  const add = (title: string, matter?: MatterKind): void => {
    const s = newScene('', markupToDoc('Words.'))
    d.scenes[s.id] = s
    d.project.binder.push(Object.assign(newChapter(title, [s]), matter ? { matter, kind: 'unnumbered' } : {}))
  }
  add('Contents', 'toc')
  titles.forEach((t) => add(t))
  return d
}
const lines = (b: HTMLElement[]): string[] => b.filter((x) => x.classList.contains('toce')).map((x) => x.querySelector('.tt')!.textContent!)
const heads = (b: HTMLElement[]): (string | undefined)[] => b.filter((x) => x.tagName === 'H1').slice(1).map((x) => x.dataset.head)
const word = async (d: ProjectData): Promise<string> => {
  const z = await JSZip.loadAsync(await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: 'T', author: 'A' }))
  return z.file('word/document.xml')!.async('string')
}

describe('a numbered chapter with no title', () => {
  it('starts blank in a new book, and is never saved with one', () => {
    expect(newProject('B').project.binder[0].title).toBe('')
    const d = book(['', 'The raid'])
    bookBlocks(d)
    expect(d.project.binder.map((c) => c.title)).toEqual(['Contents', '', 'The raid'])
  })
  it('is Chapter N in the contents and running heads, and follows its place', () => {
    const d = book(['', 'The raid', ''])
    expect(lines(bookBlocks(d).blocks)).toEqual(['Chapter 1', 'The raid', 'Chapter 3'])
    expect(heads(bookBlocks(d).blocks)).toEqual(['Chapter 1', 'The raid', 'Chapter 3'])
    d.project.binder.splice(1, 1)
    expect(lines(bookBlocks(d).blocks)).toEqual(['The raid', 'Chapter 2'])
    expect(lines(boxBlocks([d], { title: 'Set', author: '', number: true, keepAll: false, notes: 'foot' })).slice(1)).toEqual(['The raid', 'Chapter 2'])
  })
  it('spells the number where the chapter openings do', () => {
    expect(lines(bookBlocks(book([''], { opening: 'classic', chLabel: 'words' })).blocks)).toEqual(['Chapter One'])
    expect(lines(bookBlocks(book([''], { opening: 'classic', chLabel: 'digit' })).blocks)).toEqual(['Chapter 1'])
  })
  it('is not printed twice on its opening page, which keeps only its number', async () => {
    const { blocks } = bookBlocks(book(['']))
    expect(blocks.filter((b) => b.tagName === 'H1')[1].textContent).toBe('')
    const x = await word(book(['']))
    // Word's contents field picks the name up from a hidden entry; the page shows "1".
    expect(x).toContain('TC "Chapter 1" \\l 1')
    expect(x.match(/<w:t[^>]*>Chapter 1<\/w:t>/g)).toHaveLength(1) // the contents line
    const e = await JSZip.loadAsync(await buildEpub({ blocks, settings: newProject('B').project.settings, title: 'B', author: '', id: 'x' }))
    expect(await e.file('OEBPS/nav.xhtml')!.async('string')).toContain('>Chapter 1</a>')
  })
  it('still has a heading in a book with chapter labels turned off', async () => {
    const x = await word(book(['', 'The raid'], { opening: 'classic', chLabel: 'none' }))
    expect(x.match(/<w:t[^>]*>Chapter 1<\/w:t>/g)).toHaveLength(2)
    expect(x).not.toContain('Chapter 2')
  })
  it('or a title that only repeats the number, prints it once; an imported draft too', () => {
    const { blocks } = bookBlocks(book(['Chapter 1', 'Chapter 2: The tape', 'Chapter 9']))
    expect(blocks.filter((b) => b.tagName === 'H1').slice(1).map((b) => b.textContent)).toEqual(['', 'Chapter 2: The tape', ''])
    expect(lines(blocks)).toEqual(['Chapter 1', 'Chapter 2: The tape', 'Chapter 3'])
    const { chapters } = htmlToBook(fromText('Chapter One\n\nWords.\n\nChapter 2\n\nWords.\n\n# Chapter 3: Ash\n\nWords.\n\nChapter 9\n\nWords.'))
    dropRepeats(chapters, false, chapters)
    expect(chapters.map((c) => c.title)).toEqual(['', '', 'Chapter 3: Ash', 'Chapter 9'])
  })
})
