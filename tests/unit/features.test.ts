// Running heads, snapshots, comparing versions, merging Claude's changes, and
// the standard manuscript export.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { compareParas, diff, diffStats } from '../../src/core/diff'
import { chapterHead, cleanSettings, headText, mergeProject, migrateProject, newChapter, newProject, newScene, newSnapshot, DEFAULT_SETTINGS } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { bookBlocks } from '../../src/layout/blocks'
import { buildDocx } from '../../src/export/docx'
import { buildManuscript, DEFAULT_MS, roundCount } from '../../src/export/manuscript'
import { createProjectFolder, listSnapshots, readSnapshot, trashSnapshot, writeSnapshot } from '../../src/main/store'

const tmp = (): string => mkdtempSync(path.join(tmpdir(), 'galley-feat-'))

describe('running heads', () => {
  it('uses the chapter’s own head, then its title, then its number, then the book title', () => {
    expect(chapterHead({ title: '', head: '' }, 'Chain of Custody')).toBe('Chain of Custody')
    expect(chapterHead({ title: '', head: '' }, 'Chain of Custody', 'Chapter 8')).toBe('Chapter 8')
    expect(chapterHead({ title: 'The Raid', head: '' }, 'Chain of Custody')).toBe('The Raid')
    expect(chapterHead({ title: 'A Very Long Chapter Title', head: 'Long Title' }, 'X')).toBe('Long Title')
  })
  it('shows custom text on the side set to custom', () => {
    const S = { ...DEFAULT_SETTINGS, headVersoText: 'J. CAMPBELL', headRectoText: 'CUSTODY' }
    expect(headText('custom', 'ch', S, false, 'T', 'A')).toBe('J. CAMPBELL')
    expect(headText('custom', 'ch', S, true, 'T', 'A')).toBe('CUSTODY')
    expect(headText('chapter', 'ch', S, true, 'T', 'A')).toBe('ch')
  })
  it('keeps custom header text and chapter heads through a save', () => {
    const s = cleanSettings({ headVerso: 'custom', headVersoText: 'x'.repeat(500) })
    expect(s.headVerso).toBe('custom')
    expect(s.headVersoText).toHaveLength(200)
    const p = newProject('Book')
    p.project.binder[0].head = 'Short'
    expect(migrateProject(JSON.parse(JSON.stringify(p.project))).binder[0].head).toBe('Short')
  })
  it('puts the number in the Word header of an untitled chapter', async () => {
    const d = newProject('Chain of Custody', 'J. Campbell')
    d.project.binder[0].title = ''
    d.scenes[d.project.binder[0].scenes[0].id].doc = markupToDoc('Words.')
    const bytes = await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author })
    const z = await JSZip.loadAsync(bytes)
    const heads = await Promise.all(Object.keys(z.files).filter((n) => /header\d+\.xml$/.test(n)).map((n) => z.file(n)!.async('string')))
    expect(heads.some((h) => h.includes('Chapter 1'))).toBe(true)
  })
})

describe('comparing versions', () => {
  it('finds the shortest edit', () => {
    const ops = diff('abcabba'.split(''), 'cbabac'.split(''))
    const kept = ops.filter((o) => o.op === '=').reduce((n, o) => n + o.items.length, 0)
    expect(kept).toBe(4) // the longest common subsequence of these two has 4 letters
    expect(ops.filter((o) => o.op !== '+').flatMap((o) => o.items).join('')).toBe('abcabba')
    expect(ops.filter((o) => o.op !== '-').flatMap((o) => o.items).join('')).toBe('cbabac')
  })
  it('marks changed words inside a changed paragraph', () => {
    const d = compareParas(['Hawk ran.', 'Nowak waited.', 'Gone.'], ['Hawk sprinted.', 'Nowak waited.', 'New paragraph.', 'Gone.'])
    expect(d.map((p) => p.kind)).toEqual(['changed', 'same', 'added', 'same'])
    expect(diffStats(d)).toEqual({ added: 3, removed: 1 })
  })
})

describe('snapshots on disk', () => {
  it('saves, lists newest first, reads and trashes', async () => {
    const dir = path.join(tmp(), 'B.galley')
    const d = newProject('B')
    await createProjectFolder(dir, d)
    const sc = d.scenes[d.project.binder[0].scenes[0].id]
    sc.doc = markupToDoc('First.')
    const a = newSnapshot(sc, 'one')
    a.created = '2026-01-01T00:00:00.000Z'
    await writeSnapshot(dir, a)
    sc.doc = markupToDoc('Second.')
    await writeSnapshot(dir, newSnapshot(sc, 'two'))
    const list = await listSnapshots(dir, sc.id)
    expect(list.map((x) => x.name)).toEqual(['two', 'one'])
    expect(list[0]).not.toHaveProperty('doc')
    expect((await readSnapshot(dir, sc.id, a.id)).doc).toEqual(markupToDoc('First.'))
    await trashSnapshot(dir, sc.id, a.id)
    expect((await listSnapshots(dir, sc.id)).map((x) => x.name)).toEqual(['two'])
    await expect(listSnapshots(dir, '../../etc')).rejects.toThrow(/Bad scene id/)
  })
})

describe('merging Claude’s changes into unsaved ones', () => {
  it('adds new chapters and scenes in place without dropping ours', () => {
    const d = newProject('B')
    const ours = d.project
    const theirs = JSON.parse(JSON.stringify(ours))
    // We renamed chapter 1 and added a chapter; Claude added a scene and a chapter.
    ours.binder[0].title = 'Ours'
    const mine = newChapter('Mine', [newScene()])
    ours.binder.push(mine)
    const s = newScene()
    theirs.binder[0].scenes.push({ id: s.id })
    const theirCh = newChapter('Claude’s', [newScene()])
    theirs.binder.push(theirCh)
    const m = mergeProject(ours, theirs)
    expect(m.binder.map((c) => c.title)).toEqual(['Ours', 'Claude’s', 'Mine'])
    expect(m.binder[0].scenes.map((x) => x.id)).toContain(s.id)
  })
})

describe('standard manuscript', () => {
  it('rounds the word count the way the title page shows it', () => {
    expect(roundCount(7449)).toBe('7,400')
    expect(roundCount(81499)).toBe('81,000')
    expect(roundCount(30)).toBe('100')
  })
  it('makes a title page, a numbered header and chapters on new pages', async () => {
    const d = newProject('Chain of Custody', 'J. Campbell')
    const ch1 = d.project.binder[0]
    ch1.title = ''
    d.scenes[ch1.scenes[0].id].doc = markupToDoc('Shots *fired*.')
    const s2 = newScene('', markupToDoc('The briefing.'))
    d.scenes[s2.id] = s2
    ch1.scenes.push({ id: s2.id })
    const s3 = newScene('', markupToDoc('Tanner.'))
    d.scenes[s3.id] = s3
    d.project.binder.push(newChapter('The Library', [s3]))
    const bytes = await buildManuscript({
      blocks: bookBlocks(d).blocks,
      title: d.project.title,
      author: d.project.author,
      words: 81499,
      info: { ...DEFAULT_MS, name: 'James Campbell', address: '1 Main St\nWashington, DC 20001', email: 'me@example.com' }
    })
    const z = await JSZip.loadAsync(bytes)
    const doc = await z.file('word/document.xml')!.async('string')
    const head = await z.file('word/header1.xml')!.async('string')
    const text = doc.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')
    expect(text).toContain('|James Campbell|1 Main St|Washington, DC 20001|me@example.com|CHAIN OF CUSTODY|A Novel by J. Campbell|about 81,000 words|')
    expect(text).toContain('|Chapter 1|Shots |fired|.|#|The briefing.|Chapter 2|The Library|')
    expect(text.trim().endsWith('|END|')).toBe(true)
    expect(doc).toContain('<w:pgNumType w:start="1"/>')
    expect(doc.match(/<w:pageBreakBefore\/>/g)).toHaveLength(1)
    expect(doc).toMatch(/<w:i\/><\/w:rPr><w:t xml:space="preserve">fired/)
    expect(head).toContain('Campbell / Chain of Custody / ')
    expect(head).toContain('PAGE')
    const styles = await z.file('word/styles.xml')!.async('string')
    expect(styles).toContain('w:line="480"')
    expect(styles).toContain('Times New Roman')
  })
})
