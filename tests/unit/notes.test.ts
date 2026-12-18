// Footnotes and endnotes: markup, numbering, where they print, and every export.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { docxToHtml } from '../../src/core/docx-import'
import { htmlToBook } from '../../src/core/import'
import { newChapter, newProject, newScene, type ProjectData } from '../../src/core/model'
import { readDoc } from '../../src/editor/editor'
import { docToMarkup, markupToDoc, replaceText } from '../../src/editor/textops'
import { buildDocx, buildText } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { buildManuscript, DEFAULT_MS } from '../../src/export/manuscript'
import { bookBlocks, NOTES_ID, type NotePlace } from '../../src/layout/blocks'

function book(notes: NotePlace = 'foot'): ProjectData {
  const d = newProject('Chain of Custody', 'J. Campbell')
  d.project.settings.notes = notes
  d.scenes[d.project.binder[0].scenes[0].id].doc = markupToDoc('The folio was a fake.[^Folger Library, MS V.a.89.] Hawk knew it.[^She had seen the real one in 2019.]')
  const s2 = newScene('', markupToDoc('Tanner lied.[^Interview tape 4, 11:42 p.m.]'))
  d.scenes[s2.id] = s2
  d.project.binder.push(newChapter('The Bridge Toll', [s2]))
  const about = newScene('', markupToDoc('J. Campbell lives in Washington.'))
  d.scenes[about.id] = about
  d.project.binder.push({ ...newChapter('About the author', [about]), kind: 'unnumbered', matter: 'about' })
  return d
}

describe('notes', () => {
  it('round-trip through the markup, with brackets and backslashes inside', () => {
    const src = 'He said so.[^See the file \\] marked “B”.] Then he left. A literal \\[^ is text.'
    const doc = markupToDoc(src)
    expect(readDoc(doc).repaired).toBe(false)
    const note = readDoc(doc).doc.child(0).child(1)
    expect(note.type.name).toBe('note')
    expect(note.attrs.text).toBe('See the file ] marked “B”.')
    expect(docToMarkup(doc)).toBe(src)
  })

  it('survive the rewrite an AI edit does (read as markup, written back), with spaces kept outside marks', () => {
    const src = 'The *folio was a fake.*[^Folger Library, MS V.a.89.] Hawk *knew[^See tape 4.] it* well.'
    const back = markupToDoc(docToMarkup(markupToDoc(src)))
    const notes: string[] = []
    readDoc(back).doc.descendants((n) => {
      if (n.type.name === 'note') notes.push(n.attrs.text)
    })
    expect(notes).toEqual(['Folger Library, MS V.a.89.', 'See tape 4.'])
    // A note right after an italic phrase is written inside it; either way it reads back the same.
    const once = docToMarkup(markupToDoc(src))
    expect(once).toBe('The *folio was a fake.[^Folger Library, MS V.a.89.]* Hawk *knew[^See tape 4.] it* well.')
    expect(docToMarkup(back)).toBe(once)
  })

  it('stay put when a word next to them is replaced, and a trailing italic space still moves out', () => {
    const doc = markupToDoc('Hawk *knew*[^See tape 4.] it.')
    expect(docToMarkup(replaceText(doc, 'knew', 'guessed').doc)).toBe('Hawk *guessed[^See tape 4.]* it.')
    expect(docToMarkup(markupToDoc('*fire *[^n] at'))).toBe('*fire* [^n] at')
  })

  it('are numbered through each chapter, and sit at the foot of the page by default', () => {
    const { blocks } = bookBlocks(book())
    const sups = blocks.flatMap((b) => Array.from(b.querySelectorAll<HTMLElement>('sup.fn')))
    expect(sups.map((s) => s.textContent)).toEqual(['1', '2', '1'])
    expect(sups[2].dataset.t).toBe('Interview tape 4, 11:42 p.m.')
    expect(new Set(sups.map((s) => s.dataset.k)).size).toBe(3)
    expect(blocks.some((b) => b.classList.contains('fnote'))).toBe(false)
  })

  it('can go at the end of each chapter', () => {
    const { blocks } = bookBlocks(book('chapter'))
    const kinds = blocks.map((b) => (b.tagName === 'H1' ? 'H1' : b.classList.contains('notesh') ? 'notes' : b.classList.contains('fnote') ? 'n' + b.dataset.n : 'text'))
    expect(kinds).toEqual(['H1', 'text', 'notes', 'n1', 'n2', 'H1', 'text', 'notes', 'n1', 'H1', 'text'])
  })

  it('can go at the end of the book, before the about-the-author page, listed in the contents', () => {
    const d = book('book')
    const toc = newScene('')
    d.scenes[toc.id] = toc
    d.project.binder.unshift({ ...newChapter('Contents', [toc]), kind: 'unnumbered', matter: 'toc' })
    const { blocks } = bookBlocks(d)
    const notesAt = blocks.findIndex((b) => b.tagName === 'H1' && b.dataset.notes)
    const aboutAt = blocks.findIndex((b) => b.tagName === 'H1' && b.dataset.matter === 'about')
    expect(notesAt).toBeGreaterThan(0)
    expect(notesAt).toBeLessThan(aboutAt)
    expect(blocks.slice(notesAt + 1, aboutAt).map((b) => b.textContent)).toEqual([`Chapter 1: ${d.project.binder[1].title}`, '1 Folger Library, MS V.a.89.', '2 She had seen the real one in 2019.', 'Chapter 2: The Bridge Toll', '1 Interview tape 4, 11:42 p.m.'])
    const lines = blocks.filter((b) => b.classList.contains('toce')).map((b) => b.dataset.ch)
    expect(lines.indexOf(NOTES_ID)).toBe(lines.length - 2)
  })

  it('become real Word footnotes, which import back as notes', async () => {
    const d = book()
    const bytes = await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: 'T', author: 'A' })
    const z = await JSZip.loadAsync(bytes)
    const doc = await z.file('word/document.xml')!.async('string')
    const fns = await z.file('word/footnotes.xml')!.async('string')
    expect(doc.match(/<w:footnoteReference w:id="\d+"\/>/g)).toHaveLength(3)
    expect(fns).toContain('Folger Library, MS V.a.89.')
    expect(fns).toContain('w:type="separator"')
    expect(await z.file('[Content_Types].xml')!.async('string')).toContain('/word/footnotes.xml')
    expect(await z.file('word/_rels/document.xml.rels')!.async('string')).toContain('Target="footnotes.xml"')
    expect(await z.file('word/settings.xml')!.async('string')).toMatch(/<w:footnotePr>.*<w:numRestart w:val="eachSect"\/>.*<\/w:footnotePr><w:compat>/)
    const back = htmlToBook(await docxToHtml(bytes))
    const texts = back.scenes.flatMap((s) => docToMarkup(s.doc).match(/\[\^[^\]]+\]/g) || [])
    expect(texts).toEqual(['[^Folger Library, MS V.a.89.]', '[^She had seen the real one in 2019.]', '[^Interview tape 4, 11:42 p.m.]'])
  })

  it('print as endnotes in Word when set to, with superscript numbers', async () => {
    const d = book('chapter')
    const z = await JSZip.loadAsync(await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: 'T', author: 'A' }))
    const doc = await z.file('word/document.xml')!.async('string')
    expect(z.file('word/footnotes.xml')).toBeNull()
    expect(doc).toContain('<w:vertAlign w:val="superscript"/>')
    expect(doc).toContain('<w:pStyle w:val="EndnoteText"/>')
  })

  it('pop up from the text in an ebook', async () => {
    const d = book('book')
    const z = await JSZip.loadAsync(await buildEpub({ blocks: bookBlocks(d, document, { notes: 'foot' }).blocks, settings: d.project.settings, title: 'T', author: 'A', id: 'x' }))
    const ch1 = await z.file('OEBPS/text/ch001.xhtml')!.async('string')
    expect(ch1).toContain('<a epub:type="noteref" href="#fn1-1" id="fr1-1">1</a>')
    expect(ch1).toContain('<aside epub:type="footnote" id="fn1-1"><p><a href="#fr1-1">1.</a> Folger Library, MS V.a.89.</p></aside>')
    const names = Object.keys(z.files).filter((n) => n.startsWith('OEBPS/text/ch'))
    expect(names).toHaveLength(3)
  })

  it('show as [1] in plain text and as endnotes in the manuscript', async () => {
    const d = book('chapter')
    const txt = buildText(bookBlocks(d).blocks)
    expect(txt).toContain('The folio was a fake.[1] Hawk knew it.[2]')
    expect(txt).toContain('[1] Folger Library, MS V.a.89.')
    const ms = await buildManuscript({ blocks: bookBlocks(d, document, { noMatter: true }).blocks, title: 'T', author: 'A', words: 10, info: DEFAULT_MS })
    const doc = await (await JSZip.loadAsync(ms)).file('word/document.xml')!.async('string')
    expect(doc).toContain('<w:vertAlign w:val="superscript"/>')
    expect(doc).toContain('Interview tape 4')
  })
})
