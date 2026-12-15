// The MCP server's book operations, scene markup, and the stdio server itself.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { newChapter, newEntry, newProject, newScene, type ProjectData } from '../../src/core/model'
import { readDoc } from '../../src/editor/editor'
import { docToMarkup, markupToDoc, replaceText } from '../../src/editor/textops'
import * as B from '../../src/mcp/book'
import { createProjectFolder, listSnapshots, readProjectFolder } from '../../src/main/store'

const tmp = (): string => mkdtempSync(path.join(tmpdir(), 'galley-mcp-'))
const root = path.resolve(import.meta.dirname, '../..')

describe('scene markup', () => {
  it('round-trips blocks, alignment and inline formatting', () => {
    const src = [
      '[epigraph] *Nothing* is lost.',
      '[source] Old saying',
      '## A heading',
      'She said, “**Run**, now.” It was <u>under</u> ~~struck~~ <sc>small caps</sc> and a literal \\* star.',
      '> A quote\nwith a line break',
      '[center] Centered',
      '[page break]',
      '\\[not a tag] and ## not a heading'
    ].join('\n\n')
    const doc = markupToDoc(src)
    expect(readDoc(doc).repaired).toBe(false)
    expect(docToMarkup(doc)).toBe(src)
    const pm = readDoc(doc).doc
    expect(pm.child(0).attrs.style).toBe('epi')
    expect(pm.child(3).textContent).toContain('literal * star')
    expect(pm.child(5).attrs.align).toBe('c')
  })
  it('replaces words and keeps their formatting, matching curly quotes from straight ones', () => {
    const doc = markupToDoc('He said, “*Go home*,” and left.')
    expect(docToMarkup(replaceText(doc, 'Go home', 'Get out').doc)).toBe('He said, “*Get out*,” and left.')
    expect(docToMarkup(replaceText(doc, '"Go home,"', '“*Out*,”').doc)).toBe('He said, “*Out*,” and left.')
    expect(() => replaceText(doc, 'not there', 'x')).toThrow(/Couldn’t find/)
    const twice = markupToDoc('a cat and a cat')
    expect(() => replaceText(twice, 'cat', 'dog')).toThrow(/2 times/)
    expect(docToMarkup(replaceText(twice, 'cat', 'dog', true).doc)).toBe('a dog and a dog')
  })
})

let dir = ''
let data: ProjectData
beforeEach(async () => {
  const home = tmp()
  dir = path.join(home, 'Chain of Custody.galley')
  data = newProject('Chain of Custody', 'J. Campbell')
  const ch1 = data.project.binder[0]
  const s1 = data.scenes[ch1.scenes[0].id]
  s1.doc = markupToDoc('Shots fired near the Library of Congress.\n\nHawk ran.')
  const s2 = newScene('The briefing', markupToDoc('Nowak slid the file across.'))
  data.scenes[s2.id] = s2
  ch1.scenes.push({ id: s2.id })
  const s3 = newScene('', markupToDoc('Tanner was waiting.'))
  data.scenes[s3.id] = s3
  data.project.binder.push(newChapter('', [s3]))
  const hawk = newEntry(data.project.glossaries[0].id, 'Hawk')
  data.entries[hawk.id] = hawk
  await createProjectFolder(dir, data)
  process.env.GALLEY_BOOK = dir
  process.env.GALLEY_USERDATA = path.join(home, 'none')
})

describe('MCP book tools', () => {
  it('outlines the book with scene references', async () => {
    const o = await B.outline()
    expect(o).toContain('# Chain of Custody by J. Campbell')
    expect(o).toMatch(/\[1\.2\] The briefing/)
    expect(o).toMatch(/## 2\. Chapter 2 ·/)
    expect(await B.readSceneTool('1.1')).toContain('Hawk ran.')
    expect(await B.search('tanner')).toContain('[2.1]')
  })

  it('edits a scene, taking one snapshot first', async () => {
    await B.replaceInScene({ scene: '1.1', find: 'Hawk ran.', replace: 'Hawk *ran*.' })
    await B.replaceInScene({ scene: '1.1', find: 'Shots fired', replace: 'Gunfire' })
    const id = await B.sceneIdAt('1.1')
    const o = await readProjectFolder(dir)
    expect(docToMarkup(o.scenes[id].doc)).toBe('Gunfire near the Library of Congress.\n\nHawk *ran*.')
    const snaps = await listSnapshots(dir, id)
    expect(snaps).toHaveLength(1)
    expect(snaps[0].by).toBe('claude')
  })

  it('adds a margin comment anchored on the quoted words', async () => {
    await B.addComment({ scene: '1.2', quote: 'the file', comment: 'Which file? Name it.' })
    const text = await B.readSceneTool('1.2')
    expect(text).toContain('(Claude) on “the file”: Which file? Name it.')
  })

  it('adds scenes and chapters to the binder', async () => {
    await B.createScene({ chapter: '2', text: 'New scene text.', after: 0 })
    await B.createChapter({ title: 'Aftermath', text: 'The end.' })
    const o = await readProjectFolder(dir)
    expect(o.project.binder).toHaveLength(3)
    expect(o.project.binder[1].scenes).toHaveLength(2)
    expect(docToMarkup(o.scenes[o.project.binder[1].scenes[0].id].doc)).toBe('New scene text.')
  })

  it('keeps the glossary and case files', async () => {
    await B.updateEntry({ entry: 'hawk', aliases: ['Agent Hawk'], append_notes: 'FBI Art Crime.' })
    await B.createEntry({ list: 'Places', name: 'Library of Congress' })
    expect(await B.readEntry({ entry: 'Agent Hawk' })).toMatch(/Appears in: 1\.1/)
    await expect(B.createEntry({ name: 'Hawk' })).rejects.toThrow(/already/)
    await B.createCase({ title: 'The stolen folio', add: { suspects: [{ name: 'Tanner', motive: 'debt' }], clues: [{ text: 'Ink smudge', planted: '1.2' }] } })
    const c = await B.readCase({ case: 'folio' })
    expect(c).toContain('Tanner [suspect] motive: debt')
    expect(c).toContain('planted 1.2')
  })

  it('refuses books that are not in the recent list or configured', async () => {
    await expect(B.resolveBook('Some other book')).rejects.toThrow(/No book called/)
  })
})

describe('the stdio server', () => {
  const server = path.join(root, 'out/mcp/server/index.mjs')
  it.skipIf(!existsSync(server))('answers initialize, lists tools and runs one', async () => {
    const p = spawn(process.execPath, [server], { env: { ...process.env, GALLEY_BOOK: dir }, stdio: ['pipe', 'pipe', 'inherit'] })
    let buf = ''
    const waiting = new Map<number, (v: unknown) => void>()
    p.stdout.on('data', (d) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        const m = JSON.parse(line)
        waiting.get(m.id)?.(m)
      }
    })
    let n = 0
    const call = (method: string, params: unknown): Promise<any> =>
      new Promise((res) => {
        const id = ++n
        waiting.set(id, res)
        p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      })
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    expect(init.result.serverInfo.name).toBe('galleywright')
    expect(init.result.instructions).toContain('get_outline')
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    const tools = await call('tools/list', {})
    expect(tools.result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['get_outline', 'read_scene', 'replace_in_scene', 'add_comment', 'update_case']))
    const r = await call('tools/call', { name: 'read_scene', arguments: { scene: '1.1' } })
    expect(r.result.content[0].text).toContain('Hawk ran.')
    const bad = await call('tools/call', { name: 'read_scene', arguments: { scene: '9.9' } })
    expect(bad.result.isError).toBe(true)
    p.kill()
  })
})
