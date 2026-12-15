// Find and replace, and exporting part of the book.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { newChapter, newProject, newScene, type DocJSON } from '../../src/core/model'
import { readDoc } from '../../src/editor/editor'
import { replaceAllIn, searchDoc, type FindQuery } from '../../src/editor/find'
import { docToMarkup, markupToDoc } from '../../src/editor/textops'
import { bookBlocks } from '../../src/layout/blocks'
import { buildText } from '../../src/export/docx'
import { buildManuscript, DEFAULT_MS } from '../../src/export/manuscript'

const words = (json: DocJSON, q: FindQuery): string[] => {
  const doc = readDoc(json).doc
  return searchDoc(doc, q).map((m) => doc.textBetween(m.from, m.to))
}

describe('find', () => {
  const doc = markupToDoc('Hawk met *Hawkins* at the hawk’s nest.\n\nHAWK said “don’t”.')
  it('ignores case unless asked', () => {
    expect(words(doc, { text: 'hawk' })).toEqual(['Hawk', 'Hawk', 'hawk', 'HAWK'])
    expect(words(doc, { text: 'Hawk', matchCase: true })).toEqual(['Hawk', 'Hawk'])
  })
  it('finds whole words only when asked', () => {
    expect(words(doc, { text: 'hawk', wholeWord: true })).toEqual(['Hawk', 'hawk', 'HAWK'])
  })
  it('matches straight quotes with curly ones and runs across formatting', () => {
    expect(words(doc, { text: "hawk's" })).toEqual(['hawk’s'])
    expect(words(doc, { text: '"don\'t"' })).toEqual(['“don’t”'])
    expect(words(doc, { text: 'met Hawkins at' })).toEqual(['met Hawkins at'])
  })
  it('treats search text literally and finds nothing for an empty search', () => {
    expect(words(markupToDoc('Costs $5 (or more).'), { text: '(or' })).toEqual(['(or'])
    expect(words(doc, { text: '' })).toEqual([])
    expect(words(doc, { text: 'nest. HAWK' })).toEqual([]) // never across paragraphs
  })
  it('replaces every match and keeps the formatting it replaces', () => {
    const r = replaceAllIn(doc, { text: 'hawk', wholeWord: true }, 'Falcon')
    expect(r.count).toBe(3)
    expect(docToMarkup(r.doc)).toBe('Falcon met *Hawkins* at the Falcon’s nest.\n\nFalcon said “don’t”.')
    const it2 = replaceAllIn(doc, { text: 'Hawkins' }, 'Baxter')
    expect(docToMarkup(it2.doc)).toContain('*Baxter*')
    expect(replaceAllIn(doc, { text: 'zebra' }, 'x')).toEqual({ doc, count: 0 })
    expect(docToMarkup(replaceAllIn(doc, { text: ' at the' }, '').doc)).toContain('met *Hawkins* hawk’s')
  })
})

describe('exporting part of the book', () => {
  const book = (): ReturnType<typeof newProject> => {
    const d = newProject('Chain of Custody', 'J. Campbell')
    const c1 = d.project.binder[0]
    d.scenes[c1.scenes[0].id].doc = markupToDoc('One.')
    const add = (title: string, texts: string[]): void => {
      const scs = texts.map((t) => newScene('', markupToDoc(t)))
      for (const s of scs) d.scenes[s.id] = s
      d.project.binder.push(newChapter(title, scs))
    }
    add('The Library', ['Two A.', 'Two B.'])
    add('Three', ['Three.'])
    return d
  }
  it('keeps the whole book’s chapter numbers for one chapter or a range', () => {
    const d = book()
    const [, c2, c3] = d.project.binder
    expect(buildText(bookBlocks(d, document, { chapters: [c2.id] }).blocks)).toBe('# Chapter 2: The Library\n\nTwo A.\n\n* * *\n\nTwo B.')
    const t = buildText(bookBlocks(d, document, { chapters: [c2.id, c3.id] }).blocks)
    expect(t).toContain('# Chapter 2: The Library')
    expect(t).toContain('# Chapter 3: Three')
    expect(t).not.toContain('One.')
  })
  it('exports one scene without a chapter opening but with its running head', () => {
    const d = book()
    const c2 = d.project.binder[1]
    const { blocks } = bookBlocks(d, document, { scene: c2.scenes[1].id })
    expect(buildText(blocks)).toBe('Two B.')
    expect(blocks[0].tagName).toBe('H1')
    expect(blocks[0].dataset.head).toBe('The Library')
    expect(blocks[0].dataset.num).toBeUndefined()
  })
  it('leaves END off a partial manuscript', async () => {
    const d = book()
    const text = async (end: boolean): Promise<string> => {
      const bytes = await buildManuscript({ blocks: bookBlocks(d, document, { chapters: [d.project.binder[1].id] }).blocks, title: 'T', author: 'A', words: 1000, info: DEFAULT_MS, end })
      return (await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')
    }
    expect(await text(false)).toContain('|Chapter 2|The Library|')
    expect(await text(false)).not.toContain('|END|')
    expect(await text(true)).toContain('|END|')
  })
})
