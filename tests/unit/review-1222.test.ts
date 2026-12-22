// Regressions found in the 2026-12-22 review: lost edits, damaged files and hostile input.
import { existsSync, mkdtempSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import JSZip from 'jszip'
import { beforeEach, describe, expect, it } from 'vitest'
import { docText, mergeProject, newChapter, newEntry, newProject, newScene, type ProjectData } from '../../src/core/model'
import { newPlan } from '../../src/core/planning'
import { compareParas } from '../../src/core/diff'
import { docxToHtml } from '../../src/core/docx-import'
import { readDoc } from '../../src/editor/editor'
import { commentQuotes, markupToDoc } from '../../src/editor/textops'
import { MANIFEST, restoreBackup } from '../../src/main/backup'
import { createProjectFolder, createSeriesFolder, listSnapshots, readPlans, readProjectFolder, readSnapshot, seriesBookDir, writeEntry, writePlan, writeProject, writeScene } from '../../src/main/store'
import * as B from '../../src/mcp/book'
import { configFor } from '../../src/shared/aiapps'

let home = ''
let dir = ''
let data: ProjectData
const scene = async (c: number, s: number) => {
  const o = await readProjectFolder(dir)
  return o.scenes[o.project.binder[c].scenes[s].id]
}
beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'galley-review-'))
  dir = path.join(home, 'Book.galley')
  data = newProject('Book', 'A. Writer')
  data.scenes[data.project.binder[0].scenes[0].id].doc = markupToDoc('Hawk ran.\n\nThe rain came down.')
  await createProjectFolder(dir, data)
  process.env.GALLEY_BOOK = dir
  process.env.GALLEY_USERDATA = path.join(home, 'none')
  process.env.GALLEY_MCP_NO_START = '1'
})

async function client(): Promise<Client> {
  const { makeServer } = await import('../../src/mcp/server')
  const [a, b] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'claude-ai', version: '1' })
  await Promise.all([makeServer().connect(a), c.connect(b)])
  return c
}

describe('assistant edits', () => {
  it('keeps every scene when an assistant sends several calls at once', async () => {
    const c = await client()
    await Promise.all([1, 2, 3, 4, 5].map((n) => c.callTool({ name: 'create_scene', arguments: { chapter: '1', text: `Scene number ${n}.` } })))
    expect((await readProjectFolder(dir)).project.binder[0].scenes).toHaveLength(6)
  })

  it('snapshots what the author typed between two assistant edits', async () => {
    await B.replaceInScene({ scene: '1.1', find: 'Hawk ran.', replace: 'Hawk walked.' })
    const s = await scene(0, 0)
    s.doc = markupToDoc('Hawk walked.\n\nA paragraph the author wrote since.')
    await writeScene(dir, s)
    await B.writeSceneTool({ scene: '1.1', text: 'All new.' })
    const snaps = await Promise.all((await listSnapshots(dir, s.id)).map((x) => readSnapshot(dir, s.id, x.id)))
    expect(snaps.map((x) => docText(x.doc)).join()).toContain('the author wrote since')
    // Edits in a row, with nothing typed between them, still share one snapshot.
    await B.replaceInScene({ scene: '1.1', find: 'All new.', replace: 'Newer.' })
    expect(await listSnapshots(dir, s.id)).toHaveLength(snaps.length)
  })

  it('keeps margin comments on words that survive a rewrite', async () => {
    await B.addComment({ scene: '1.1', quote: 'rain', comment: 'Check the weather.' })
    await B.addComment({ scene: '1.1', quote: 'Hawk ran', comment: 'Why?' })
    await B.writeSceneTool({ scene: '1.1', text: 'Nowak waited.\n\nThe rain came down hard.' })
    const s = await scene(0, 0)
    expect(s.comments.map((c) => c.text)).toEqual(['Check the weather.'])
    expect(commentQuotes(s.doc).get(s.comments[0].id)).toBe('rain')
    // The writer's own comments are kept even when their words are gone.
    s.comments[0].author = 'me'
    await writeScene(dir, s)
    const again = await B.writeSceneTool({ scene: '1.1', text: 'All different.' })
    expect((await scene(0, 0)).comments.map((c) => c.text)).toEqual(['Check the weather.'])
    expect(again).toContain('Check the weather.')
  })

  it('stops a search pattern that would never finish', async () => {
    const s = await scene(0, 0)
    s.doc = markupToDoc('a'.repeat(40) + '!')
    await writeScene(dir, s)
    const t = Date.now()
    await expect(B.search('(a+)+$', { regex: true })).rejects.toThrow(/too long/)
    expect(Date.now() - t).toBeLessThan(6000)
    expect(await B.search('ra.n', { regex: true })).toContain('No matches')
  }, 15000)
})

describe('files', () => {
  it('will not save a shared entry into the book when the series folder is out of reach', async () => {
    const sdir = path.join(home, 'S.series')
    await createSeriesFolder(sdir, 'S')
    const p = (await readProjectFolder(dir)).project
    p.series = { path: '../S.series', number: 1 }
    p.glossaries[0].series = true
    await writeProject(dir, p)
    const e = newEntry(p.glossaries[0].id, 'Hawk')
    await writeEntry(dir, e)
    await fs.rename(sdir, sdir + '.away')
    await expect(writeEntry(dir, { ...e, summary: 'New words' })).rejects.toThrow(/series/i)
    expect(existsSync(path.join(dir, 'research', e.id + '.json'))).toBe(false)
  })

  it('keeps a plan file it could not read before saving a new one over it', async () => {
    const id = data.project.binder[0].id
    await fs.mkdir(path.join(dir, 'planning'), { recursive: true })
    await fs.writeFile(path.join(dir, 'planning', id + '.json'), '{"summary":"The old plan')
    expect(await readPlans(dir)).toEqual({})
    await writePlan(dir, { ...newPlan(id), summary: 'New' })
    const kept = await fs.readdir(path.join(dir, 'trash'))
    expect(await fs.readFile(path.join(dir, 'trash', kept[0]), 'utf8')).toContain('The old plan')
  })

  it('refuses a backup whose files unpack to more than it says, and leaves nothing behind', async () => {
    const z = new JSZip()
    z.file(MANIFEST, JSON.stringify({ app: 'Galleywright', kind: 'book-backup', v: 1, book: 'X.galley' }))
    z.file('X.galley/project.json', JSON.stringify(data.project))
    z.file('X.galley/manuscript/big.json', Buffer.alloc(30 * 1024 * 1024))
    const b = Buffer.from(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))
    // Say the big file is 10 bytes, in its local header and in the directory.
    for (const [sig, off] of [[0x04034b50, 22], [0x02014b50, 24]] as const)
      for (let i = 0; i + 46 < b.length; i++) if (b.readUInt32LE(i) === sig && b.readUInt32LE(i + off) === 30 * 1024 * 1024) b.writeUInt32LE(10, i + off)
    const into = path.join(home, 'into')
    await expect(restoreBackup(b, into)).rejects.toThrow(/damaged/)
    expect(await fs.readdir(into).catch(() => [])).toEqual([])
  })

  it('opens a scene whose saved attributes have the wrong types, and repairs it', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Kept words' }, { type: 'note', attrs: { text: 5 } }] }, { type: 'image', attrs: { src: 'x', size: '1%;position:fixed;inset:0', page: false, caption: '' } }] }
    const r = readDoc(doc as never)
    expect(r.repaired).toBe(true)
    expect(r.doc.textContent).toContain('Kept words')
    r.doc.descendants((n) => {
      if (n.type.name === 'note') expect(typeof n.attrs.text).toBe('string')
      if (n.type.name === 'image') expect(typeof n.attrs.size).toBe('number')
    })
  })
})

describe('text', () => {
  it('imports an ampersand in a Word heading as an ampersand', async () => {
    const z = new JSZip()
    z.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Salt &amp; Bone</w:t></w:r></w:p><w:p><w:r><w:t>Text.</w:t></w:r></w:p></w:body></w:document>`)
    const out = await docxToHtml(await z.generateAsync({ type: 'uint8array' }))
    expect(out).toContain('<h1>Salt &amp; Bone</h1>')
    expect(out).not.toContain('amp;amp;')
  })

  it('compares two long, completely different paragraphs without running out of memory', () => {
    const words = (p: string): string => Array.from({ length: 12000 }, (_, i) => p + i).join(' ')
    const before = process.memoryUsage().arrayBuffers
    const d = compareParas([words('a')], [words('b')])
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(200e6)
    expect(d.length).toBeGreaterThan(0)
  }, 20000)

  it('quotes curly quotes in the command for PowerShell, which reads them as quotes', () => {
    const t = configFor('gemini', { command: 'C:\\G.exe', args: ['--mcp'], script: '', book: '' }, { book: 'C:\\A”; calc; “.galley' }).text
    expect(t).toContain('`”; calc; `“')
  })
})

describe('an assistant and the author changing the book at the same time', () => {
  it('keeps both, and does not bring back what the author deleted', () => {
    const base = data.project
    base.binder.push(newChapter('Second', [newScene()]), newChapter('Third', [newScene()]))
    const copy = (): typeof base => JSON.parse(JSON.stringify(base))
    const ours = copy()
    ours.binder.splice(2, 1)
    ours.binder[0].slug = 'Foggy Bottom'
    const theirs = copy()
    theirs.binder[0].title = 'Renamed by the assistant'
    theirs.binder.push(newChapter('Added by the assistant', [newScene()]))
    const out = mergeProject(ours, theirs, base)
    expect(out.binder.map((c) => c.title)).toEqual(['Renamed by the assistant', 'Second', 'Added by the assistant'])
    expect(out.binder[0].slug).toBe('Foggy Bottom')
  })
})

describe('a series someone else made', () => {
  it('cannot send the app to a server the writer never chose', () => {
    expect(() => seriesBookDir('/home/me/S.series', '\\\\evil\\share\\X.galley')).toThrow(/network folder/)
    expect(() => seriesBookDir('/home/me/S.series', '//evil/share/X.galley')).toThrow(/network folder/)
    expect(seriesBookDir('/home/me/S.series', '../X.galley')).toBe(path.resolve('/home/me/X.galley'))
  })
})
