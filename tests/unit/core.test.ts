import { readFileSync } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { chapterLabel, ID_RE, mentions, migrateCase, migrateEntry, migrateProject, migrateScene, newEntry, newProject, safeName, sceneWords, SCHEMA } from '../../src/core/model'
import { fromText, htmlToBook, importV1, parseImport } from '../../src/core/import'
import { bookBlocks } from '../../src/layout/blocks'
import { buildDocx, buildText } from '../../src/export/docx'

const fixture = JSON.parse(readFileSync(path.join(import.meta.dirname, '../fixtures/sample.book.json'), 'utf8'))

describe('model', () => {
  it('makes a new project with one chapter and one scene', () => {
    const d = newProject('My Book')
    expect(d.project.binder).toHaveLength(1)
    const sid = d.project.binder[0].scenes[0].id
    expect(ID_RE.test(sid)).toBe(true)
    expect(d.scenes[sid].schema).toBe(SCHEMA)
    expect(d.project.settings.opening).toBe('modern')
  })
  it('fills in missing fields and refuses newer formats', () => {
    const p = migrateProject({ title: 'X', binder: [{ id: 'c', scenes: [{ id: 'not-an-id' }] }] })
    expect(p.settings.font).toBe('EB Garamond')
    expect(p.binder[0].scenes).toHaveLength(0)
    expect(() => migrateProject({ schema: SCHEMA + 1 })).toThrow(/newer version/)
    expect(migrateScene({ doc: 'junk' }, 'A').doc.type).toBe('doc')
  })
  it('labels chapters and cleans file names', () => {
    expect(chapterLabel(21, 'words')).toBe('Chapter Twenty-One')
    expect(chapterLabel(3, 'bare')).toBe('Three')
    expect(safeName('a/b:c*?')).toBe('abc')
  })
})

describe('import', () => {
  it('splits a v1 book into chapters and scenes', () => {
    const d = importV1(fixture)
    expect(d.project.title).toBe('The Ledger of Harrow City')
    expect(d.project.binder.map((c) => c.title)).toEqual(['Bad Debts', 'The Bridge Toll'])
    expect(d.project.binder[0].scenes).toHaveLength(2)
    const first = d.scenes[d.project.binder[0].scenes[0].id]
    expect(first.doc.content![0].attrs!.style).toBe('epi')
    expect(first.doc.content![1].attrs!.style).toBe('attr')
    const words = Object.values(d.scenes).reduce((a, s) => a + sceneWords(s), 0)
    expect(words).toBeGreaterThan(500)
    // v1 settings carry over; the opening style is the new default
    expect(d.project.settings.dropcap).toBe('3')
    expect(d.project.settings.opening).toBe('modern')
  })
  it('reads Markdown drafts', () => {
    const html = fromText('Prologue text.\n\n# One\n\nFirst.\n\n***\n\nSecond *scene*.\n\n# Two\n\n> A quote')
    const { chapters, scenes } = htmlToBook(html)
    expect(chapters.map((c) => [c.kind, c.title])).toEqual([
      ['unnumbered', ''],
      ['chapter', 'One'],
      ['chapter', 'Two']
    ])
    expect(chapters[1].scenes).toHaveLength(2)
    expect(scenes.length).toBe(4)
  })
  it('rejects JSON that is not a book', () => {
    expect(() => parseImport('x.json', '{"a":1}')).toThrow()
  })
})

describe('glossary', () => {
  it('finds whole-word mentions by name or alias, per scene', () => {
    const d = importV1(fixture)
    const e = newEntry(d.project.glossaries[0].id, 'Nell')
    e.aliases = ['Okafor']
    const found = mentions(e, d)
    expect(found.map((f) => f.count)).toEqual([4, 2, 1])
    expect(mentions({ ...e, name: 'Nel', aliases: [] }, d)).toEqual([])
  })
  it('gives new books three starter lists and cleans entries', () => {
    expect(newProject().project.glossaries.map((g) => g.name)).toEqual(['Characters', 'Places', 'Terms'])
    expect(migrateProject({}).glossaries).toHaveLength(3)
    expect(migrateEntry({ name: 'X', aliases: [' a ', '', 3] }, 'id').aliases).toEqual(['a'])
  })
})

describe('case files', () => {
  it('cleans a case read from disk', () => {
    const c = migrateCase({ title: '', status: 'weird', suspects: [{ name: 'X', status: 'culprit' }, null], clues: [{ kind: 'red herring' }] }, 'ID')
    expect(c.title).toBe('Untitled case')
    expect(c.status).toBe('open')
    expect(c.suspects).toHaveLength(1)
    expect(c.suspects[0].status).toBe('culprit')
    expect(c.suspects[0].id).toBeTruthy()
    expect(c.clues[0].kind).toBe('red herring')
    expect(c.timeline).toEqual([])
  })
})

describe('export', () => {
  it('builds a Word file whose parts are well-formed XML', async () => {
    const d = importV1(fixture)
    const { blocks } = bookBlocks(d)
    const bytes = await buildDocx({ blocks, settings: d.project.settings, title: d.project.title, author: 'A & B <x>' })
    const zip = await JSZip.loadAsync(bytes)
    const doc = await zip.file('word/document.xml')!.async('string')
    expect(doc).toContain('Bad Debts')
    expect(doc).toContain('ChapterNumber')
    const parser = new DOMParser()
    for (const name of Object.keys(zip.files)) {
      if (!/\.(xml|rels)$/.test(name)) continue
      const xml = await zip.file(name)!.async('string')
      const parsed = parser.parseFromString(xml, 'application/xml')
      expect(parsed.getElementsByTagName('parsererror').length, name).toBe(0)
    }
    expect(await zip.file('docProps/core.xml')!.async('string')).toContain('A &amp; B &lt;x&gt;')
  })
  it('exports plain text with chapter marks and scene breaks', () => {
    const d = importV1(fixture)
    const t = buildText(bookBlocks(d).blocks)
    expect(t).toMatch(/^# Chapter 1: Bad Debts/)
    expect(t).toContain('* * *')
    expect(t).toContain('# Chapter 2: The Bridge Toll')
  })
})
