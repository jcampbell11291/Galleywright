// Regression tests for the December 2026 review: data loss and unescaped ids.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { bookWordCount, cleanSettings, DEFAULT_SETTINGS, migrateProject, migrateScene, newProject, newScene, SAFE_ID_RE, unreadableScene } from '../../src/core/model'
import { readDoc } from '../../src/editor/editor'
import { bookBlocks } from '../../src/layout/blocks'
import { buildDocx, orderProps } from '../../src/export/docx'
import { assertBook, backupScene, createProjectFolder, readProjectFolder, trashScene, writeAtomic, writeScene } from '../../src/main/store'

const tmp = (): string => mkdtempSync(path.join(tmpdir(), 'galley-unit-'))

describe('reading scenes this version does not fully understand', () => {
  it('keeps the words when a mark is unknown', () => {
    const json = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original words.', marks: [{ type: 'highlight' }, { type: 'em' }] }] }] }
    const r = readDoc(json)
    expect(r.repaired).toBe(true)
    expect(r.doc.textContent).toBe('Original words.')
    expect(r.doc.firstChild!.firstChild!.marks.map((m) => m.type.name)).toEqual(['em'])
  })
  it('turns unknown blocks into paragraphs and drops comment marks without an id', () => {
    const json = {
      type: 'doc',
      content: [
        { type: 'callout', content: [{ type: 'text', text: 'Boxed text' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Noted', marks: [{ type: 'comment' }] }] },
        { type: 'figure', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Inside a figure' }] }] }
      ]
    }
    const r = readDoc(json)
    expect(r.repaired).toBe(true)
    expect(r.doc.childCount).toBe(3)
    expect(r.doc.textBetween(0, r.doc.content.size, '|')).toBe('Boxed text|Noted|Inside a figure')
  })
  it('leaves a valid scene alone', () => {
    const r = readDoc({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fine' }] }] })
    expect(r.repaired).toBe(false)
  })
})

describe('ids and settings read from a book file', () => {
  it('replaces ids that could break out of the page markup', () => {
    const bad = 'c"><img src=x>'
    const p = migrateProject({ binder: [{ id: bad, title: 'T', scenes: [] }], glossaries: [{ id: bad, name: 'People' }] })
    expect(p.binder[0].id).not.toBe(bad)
    expect(SAFE_ID_RE.test(p.binder[0].id)).toBe(true)
    expect(SAFE_ID_RE.test(p.glossaries[0].id)).toBe(true)
    const s = migrateScene({ comments: [{ id: bad, text: 'x' }, { id: 'ok-1', text: 'y' }] }, 'A')
    expect(s.comments.map((c) => c.id)).toEqual(['ok-1'])
  })
  it('keeps only settings of the right type and range', () => {
    const s = cleanSettings({ font: 'x"; background:url(file://evil/a)', size: 400, w: '6', orn: '<b>', align: 'left', hyph: 'yes' })
    expect(s.font).toBe(DEFAULT_SETTINGS.font)
    expect(s.size).toBe(18)
    expect(s.w).toBe(DEFAULT_SETTINGS.w)
    expect(s.orn).toBe(DEFAULT_SETTINGS.orn)
    expect(s.align).toBe('left')
    expect(s.hyph).toBe(DEFAULT_SETTINGS.hyph)
  })
})

describe('saving', () => {
  it('writes atomically, even many writes to one file at once', async () => {
    const f = path.join(tmp(), 'a.json')
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeAtomic(f, JSON.stringify({ i, pad: 'x'.repeat(i * 500) }))))
    expect(() => JSON.parse(readFileSync(f, 'utf8'))).not.toThrow()
    expect(readdirSync(path.dirname(f))).toEqual(['a.json'])
  })
  it('refuses to save into a book folder that has moved', async () => {
    const dir = path.join(tmp(), 'B.galley')
    await createProjectFolder(dir, newProject('B'))
    await expect(assertBook(dir)).resolves.toBeUndefined()
    await expect(assertBook(dir + '-gone')).rejects.toThrow(/isn’t at/)
  })
  it('reports unreadable scenes by id, and keeps copies and trash without overwriting', async () => {
    const dir = path.join(tmp(), 'C.galley')
    const d = newProject('C')
    const extra = newScene('Two')
    d.scenes[extra.id] = extra
    d.project.binder[0].scenes.push({ id: extra.id })
    await createProjectFolder(dir, d)
    writeFileSync(path.join(dir, 'manuscript', extra.id + '.json'), '{"schema":1,"id"')
    const o = await readProjectFolder(dir)
    expect(Object.keys(o.unreadable)).toEqual([extra.id])
    expect(o.project.binder[0].scenes.map((s) => s.id)).toContain(extra.id)

    const first = d.project.binder[0].scenes[0].id
    await backupScene(dir, first)
    await trashScene(dir, first)
    await writeScene(dir, d.scenes[first])
    await trashScene(dir, first)
    const trash = readdirSync(path.join(dir, 'trash'))
    expect(trash.filter((n) => n.startsWith(first)).length).toBe(3)
    expect(existsSync(path.join(dir, 'trash', first + '-2.json'))).toBe(true)
  })
})

describe('unreadable scenes', () => {
  it('count no words and stay out of exports', () => {
    const d = newProject('U')
    const id = d.project.binder[0].scenes[0].id
    d.scenes[id] = unreadableScene(id, 'bad JSON')
    expect(bookWordCount(d)).toBe(0)
    expect(bookBlocks(d).blocks.map((b) => b.tagName)).toEqual(['H1'])
  })
})

describe('Word export', () => {
  it('orders paragraph and run properties as Word expects', () => {
    expect(orderProps('<w:p><w:pPr><w:pStyle w:val="A"/><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr></w:p>')).toBe(
      '<w:p><w:pPr><w:pStyle w:val="A"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr></w:p>'
    )
    expect(orderProps('<w:rPr><w:u w:val="single"/><w:strike/><w:caps/><w:sz w:val="2"/></w:rPr>')).toBe('<w:rPr><w:caps/><w:strike/><w:sz w:val="2"/><w:u w:val="single"/></w:rPr>')
    const nested = '<w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr><w:keepNext/><w:tabs><w:tab w:val="center" w:pos="1"/></w:tabs></w:pPr>'
    expect(orderProps(nested)).toBe('<w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single"/></w:pBdr><w:tabs><w:tab w:val="center" w:pos="1"/></w:tabs></w:pPr>')
  })
  it('writes every part in schema order, with no folder entries', async () => {
    const d = newProject('W')
    const id = d.project.binder[0].scenes[0].id
    d.scenes[id].doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { align: 'c' }, content: [{ type: 'text', text: 'Centred', marks: [{ type: 'underline' }, { type: 'strike' }, { type: 'smallcaps' }] }] },
        { type: 'blockquote', content: [{ type: 'text', text: 'Quote' }] }
      ]
    }
    for (const opening of ['modern', 'classic'] as const) {
      const bytes = await buildDocx({ blocks: bookBlocks(d).blocks, settings: { ...d.project.settings, opening, dropcap: '3', folio: 'to' }, title: 'W', author: 'A' })
      const z = await JSZip.loadAsync(bytes)
      expect(Object.keys(z.files).filter((n) => n.endsWith('/'))).toEqual([])
      for (const name of Object.keys(z.files).filter((n) => n.startsWith('word/') && n.endsWith('.xml'))) {
        const xml = await z.file(name)!.async('string')
        expect(orderProps(xml), name).toBe(xml)
      }
      const settings = await z.file('word/settings.xml')!.async('string')
      expect(settings.indexOf('defaultTabStop')).toBeLessThan(settings.indexOf('evenAndOddHeaders'))
    }
  })
})
