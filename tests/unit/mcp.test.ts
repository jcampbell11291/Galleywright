// The MCP server's book operations, scene markup, and the stdio server itself.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { changesIn, resolveDoc } from '../../src/core/track'
import { migrateSnapshot, newChapter, newEntry, newProject, newScene, type ProjectData } from '../../src/core/model'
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

  it('marks its edits as tracked changes while the writer tracks changes, or has some waiting', async () => {
    let o = await readProjectFolder(dir)
    o.project.track = true
    await writeFile(path.join(dir, 'project.json'), JSON.stringify(o.project))
    const id = o.project.binder[0].scenes[0].id
    const before = docToMarkup(o.scenes[id].doc)
    const word = before.split(' ')[0]
    expect(await B.replaceInScene({ scene: '1.1', find: word, replace: 'Changed', all: true })).toContain('tracking changes')
    // Turned off, but this scene still has changes waiting.
    o = await readProjectFolder(dir)
    expect(o.project.track).toBe(true)
    delete o.project.track
    await writeFile(path.join(dir, 'project.json'), JSON.stringify(o.project))
    expect(await B.writeSceneTool({ scene: '1.1', text: before.replace(word, 'Changed') + '\n\nOne more line.' })).toContain('tracking changes')
    o = await readProjectFolder(dir)
    const doc = o.scenes[id].doc
    expect(docToMarkup(doc)).toMatch(/One more line\.$/)
    expect(docToMarkup(resolveDoc(doc, false).doc)).toBe(before)
    expect(new Set(changesIn(doc).map((c) => c.by))).toEqual(new Set(['Claude']))
    expect(await B.readSceneTool('1.1')).toMatch(/tracked changes waiting/)
    // Another scene, with tracking off, is just changed.
    expect(await B.writeSceneTool({ scene: '1.2', text: 'Plain.' })).not.toContain('tracking')
  })

  it('groups chapters under a part', async () => {
    const before = JSON.stringify((await readProjectFolder(dir)).project)
    expect(await B.addPart({ before: '2', title: 'The Body' })).toContain('Added Part 1: The Body as P1, with 1 chapter in it')
    expect(await B.outline()).toMatch(/## P1\. Part 1: The Body · 0 words/)
    await expect(B.createScene({ chapter: 'P1', text: 'x' })).rejects.toThrow(/takes no scenes/)
    await expect(B.moveScene({ scene: '1.1', chapter: 'P1' })).rejects.toThrow(/takes no scenes/)
    await expect(B.moveScene({ scene: 'p1.1', chapter: '1' })).rejects.toThrow(/stays with the part/)
    // An intermission instead, and back.
    expect(await B.updateChapter({ chapter: 'P1', intermission: true })).toContain('Intermission: The Body [I1]')
    await expect(B.updateChapter({ chapter: '1', intermission: true })).rejects.toThrow(/not a part/)
    expect(await B.updateChapter({ chapter: 'I1', intermission: false })).toContain('Part 1: The Body [P1]')
    expect(await B.addPart({ before: '1', intermission: true })).toContain('Added Intermission as I1. It has no number')
    expect(await B.addPart({ before: '2', intermission: true })).toContain('just before Part 1: The Body [P1]')
    await B.createChapter({ title: 'Later', after: '2' })
    expect(await B.addPart({ before: '3', intermission: true })).toContain('in a new part, Part 2 [P2]')
    expect(await B.updateChapter({ chapter: 'I3', same_part: true })).toContain('[I3]')
    await expect(B.addPart({ same_part: true })).rejects.toThrow(/only for an intermission/)
    expect(await B.outline()).toMatch(/## I1\. Intermission · 0 words[^]*## 1\. [^]*## P1\. Part 1: The Body/)
    // An intermission takes scenes, and then can't be a part.
    expect(await B.createScene({ chapter: 'I1', text: 'Snow fell.', title: 'Snow' })).toContain('Intermission, scene 2 (Snow) [I1.2]')
    await expect(B.updateChapter({ chapter: 'I1', intermission: false })).rejects.toThrow(/can’t hold scenes/)
    expect(await B.moveScene({ scene: 'I1.2', chapter: '1' })).toContain('Moved the scene')
    // Put the book back for the tests that follow.
    await writeFile(path.join(dir, 'project.json'), before)
  })

  it('changes chapter headings, adds front and back matter where books have it, and moves chapters and scenes', async () => {
    await B.updateChapter({ chapter: '1', title: 'Gunfire', slug: 'Capitol Hill · Monday · 11:42 p.m.', head: 'Gunfire' })
    let o = await readProjectFolder(dir)
    expect(o.project.binder[0]).toMatchObject({ title: 'Gunfire', slug: 'Capitol Hill · Monday · 11:42 p.m.', head: 'Gunfire' })
    await expect(B.updateChapter({ chapter: '1' })).rejects.toThrow(/Give a title/)

    await B.addMatter({ kind: 'acknowledgments', text: 'Thanks to the **DC** archivists.' })
    await B.addMatter({ kind: 'dedication' })
    await B.addMatter({ kind: 'title' })
    await expect(B.addMatter({ kind: 'title' })).rejects.toThrow(/already has a title page/)
    await expect(B.addMatter({ kind: 'toc', text: 'x' })).rejects.toThrow(/takes no text/)
    await expect(B.addMatter({ kind: 'cover' })).rejects.toThrow(/Kind must be one of/)
    o = await readProjectFolder(dir)
    expect(o.project.binder.map((c) => c.matter ?? c.title)).toEqual(['title', 'dedication', 'Gunfire', '', 'acknowledgments'])
    expect(o.project.binder[4].kind).toBe('unnumbered')
    expect(docToMarkup(o.scenes[o.project.binder[4].scenes[0].id].doc)).toBe('Thanks to the **DC** archivists.')
    expect(docToMarkup(o.scenes[o.project.binder[1].scenes[0].id].doc)).toBe('For …')
    expect(await B.outline()).toMatch(/## F2\. Dedication/)

    // Chapter 2 goes first among the chapters; then a scene crosses chapters.
    expect(await B.moveChapter({ chapter: '2', after: 0 })).toContain('Moved Chapter 2 after Dedication. It is now Chapter 1 [1]')
    o = await readProjectFolder(dir)
    expect(o.project.binder.map((c) => c.matter ?? c.title)).toEqual(['title', 'dedication', '', 'Gunfire', 'acknowledgments'])
    const briefing = o.project.binder[3].scenes[1].id
    expect(await B.moveScene({ scene: '2.2', chapter: '1', after: 0 })).toContain('Chapter 1, scene 1 (The briefing) [1.1]')
    o = await readProjectFolder(dir)
    expect(o.project.binder[2].scenes.map((s) => s.id)[0]).toBe(briefing)
    expect(o.project.binder[3].scenes).toHaveLength(1)
    // Within its own chapter, to the end.
    await B.moveScene({ scene: '1.1' })
    o = await readProjectFolder(dir)
    expect(o.project.binder[2].scenes.map((s) => s.id)[1]).toBe(briefing)
  })

  it('adds planning labels that update_scene_info can use', async () => {
    const before = (await readProjectFolder(dir)).project.labels?.length ?? 0
    expect(await B.createLabel({ name: 'The Hollis case' })).toContain('Added the label')
    expect(await B.createLabel({ name: 'the hollis case' })).toContain('already has')
    await expect(B.createLabel({ name: 'Bad', color: 'red' })).rejects.toThrow(/#rrggbb/)
    await B.updateSceneInfo({ scene: '1.1', label: 'The Hollis case', status: 'draft', pov: 'Hawk' })
    const o = await readProjectFolder(dir)
    expect(o.project.labels).toHaveLength(before + 1)
    expect(await B.outline()).toMatch(/\[1\.1\].*POV Hawk · label The Hollis case/)
  })

  it('reports writing goals and recent days', async () => {
    const { dayKey, addDays } = await import('../../src/core/goals')
    const o = await readProjectFolder(dir)
    const today = dayKey()
    o.project.target = 90000
    o.project.goals = { session: 500, daily: 1000, deadline: addDays(today, 9), log: { [addDays(today, -1)]: [0, 1200, 0], [today]: [1200, 1500, 100] } }
    const { writeProject } = await import('../../src/main/store')
    await writeProject(dir, o.project)
    const g = await B.goalsTool({ days: 3 })
    expect(g).toContain('Daily goal: 1,000 words. Session goal: 500 words.')
    expect(g).toMatch(/in 10 days/)
    expect(g).toContain(`- ${addDays(today, -1)}: 1,200 ✓`)
    expect(g).toContain(`- ${today}: 200`)
    expect(g).toContain('Streak: 1 day')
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

  it('keeps the story timeline in story order, linked to scenes, cases and characters', async () => {
    await B.createCase({ title: 'The stolen folio' })
    await B.createEvent({ title: 'Folio reported missing', date: '2026-03-04', time: '9:15 am', scenes: ['1.2'], cases: ['folio'], entries: ['Hawk'] })
    await B.createEvent({ title: 'Shots fired', date: '2026-03-03', time: '23:42', scenes: ['1.1'], track: 'Crime' })
    await B.createEvent({ title: 'Tanner buys the ink', when: 'Years earlier' })
    await expect(B.createEvent({ title: 'Bad', date: '2026-02-30' })).rejects.toThrow(/isn’t a date/)
    await expect(B.createEvent({ title: 'Bad', time: '25:00' })).rejects.toThrow(/isn’t a time/)
    const all = await B.listTimeline({})
    const lines = all.split('\n').filter((l) => l.startsWith('- '))
    expect(lines.map((l) => l.split(' · ')[1])).toEqual(['Shots fired [Crime]', 'Folio reported missing', 'Tanner buys the ink'])
    expect(all.indexOf('Events without a date')).toBeGreaterThan(all.indexOf('Folio reported missing'))
    expect(all.indexOf('Events without a date')).toBeLessThan(all.indexOf('Tanner buys the ink'))
    expect(lines[0]).toContain('2026-03-03 (Tuesday) 23:42')
    expect(lines[1]).toContain('09:15')
    expect(lines[1]).toContain('scenes 1.2 · cases: The stolen folio · with: Hawk')
    expect(await B.listTimeline({ case: 'folio' })).not.toContain('Shots fired')
    expect(await B.listTimeline({ entry: 'Hawk' })).toContain('Folio reported missing')
    const id = /id (\w{26})/.exec(lines[2])![1]
    await B.updateEvent({ event: id, date: '2006-05-01', append_notes: 'Paid cash.' })
    const o = await readProjectFolder(dir)
    expect(o.events[id]).toMatchObject({ date: '2006-05-01', when: 'Years earlier', notes: 'Paid cash.' })
    expect((await B.listTimeline({})).split('\n')[1]).toContain('Tanner buys the ink')
    expect(await B.outline()).toContain('Story timeline: 3 events')
  })

  it('refuses books that are not in the recent list or configured', async () => {
    await expect(B.resolveBook('Some other book')).rejects.toThrow(/No book called/)
  })
})

/** Talk JSON-RPC to an MCP server over its stdin/stdout. */
function session(cmd: string, args: string[], env: Record<string, string>) {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] })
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
  const exited = new Promise<number | null>((res) => p.on('exit', (code) => res(code)))
  const init = async (client: string): Promise<any> => {
    const r = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: '1' } })
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    return r
  }
  return { p, call, init, exited }
}

describe('the assistant’s name', () => {
  it('comes from the connecting app, or GALLEY_AI_NAME', () => {
    delete process.env.GALLEY_AI_NAME
    expect(B.setAgentFromClient('claude-ai')).toBe('Claude')
    expect(B.setAgentFromClient('local-agent-mode-Galleywright')).toBe('Claude')
    expect(B.setAgentFromClient('gemini-cli-mcp-client')).toBe('Gemini')
    expect(B.setAgentFromClient('LM Studio')).toBe('LM Studio')
    expect(B.setAgentFromClient('Visual Studio Code')).toBe('Copilot')
    expect(B.setAgentFromClient('some-app', 'Some App')).toBe('Some App')
    expect(B.setAgentFromClient('')).toBe('AI assistant')
    process.env.GALLEY_AI_NAME = '  My   helper '
    expect(B.setAgentFromClient('claude-ai')).toBe('My helper')
    delete process.env.GALLEY_AI_NAME
    B.setAgentFromClient('claude-ai')
  })
  it('is kept on its comments and snapshots', async () => {
    B.setAgentFromClient('gemini-cli')
    await B.addComment({ scene: '1.1', quote: 'Hawk ran', comment: 'Why?' })
    await B.replaceInScene({ scene: '1.1', find: 'Hawk ran.', replace: 'Hawk sprinted.' })
    const after = await readProjectFolder(dir)
    const sc = after.scenes[after.project.binder[0].scenes[0].id]
    expect(sc.comments[0]).toMatchObject({ author: 'claude', agent: 'Gemini' })
    const snaps = await listSnapshots(dir, sc.id)
    expect(snaps[0]).toMatchObject({ by: 'claude', agent: 'Gemini', name: 'Before Gemini edited it' })
    expect(await B.readSceneTool('1.1')).toContain('(Gemini)')
    // Another assistant editing soon after still gets its own snapshot first.
    B.setAgentFromClient('claude-ai')
    await B.replaceInScene({ scene: '1.1', find: 'sprinted', replace: 'ran' })
    expect((await listSnapshots(dir, sc.id)).map((x) => x.agent)).toEqual(['Claude', 'Gemini'])
  })
  it('says when an edit shares the snapshot of the edit before it', async () => {
    B.setAgentFromClient('claude-ai')
    const first = await B.replaceInScene({ scene: '1.1', find: 'Hawk ran.', replace: 'Hawk sprinted.' })
    expect(first).toContain('A snapshot of the earlier text')
    expect(await B.replaceInScene({ scene: '1.1', find: 'sprinted', replace: 'jogged' })).toContain('No new snapshot')
    expect(await B.writeSceneTool({ scene: '1.1', text: 'Hawk walked.' })).toContain('No new snapshot')
    const after = await readProjectFolder(dir)
    expect(await listSnapshots(dir, after.project.binder[0].scenes[0].id)).toHaveLength(1)
  })
  it('shows Claude for snapshots and comments made under its relay name', () => {
    const s = migrateSnapshot({ by: 'claude', agent: 'local-agent-mode-Galleywright', name: 'Before local-agent-mode-Galleywright edited it' }, 'a', 'b')
    expect(s).toMatchObject({ agent: 'Claude', name: 'Before Claude edited it' })
    expect(migrateSnapshot({ by: 'me', name: 'Before local-agent-mode-X' }, 'a', 'b').name).toBe('Before local-agent-mode-X')
  })
})

describe('the stdio server', () => {
  const server = path.join(root, 'out/mcp/server/index.mjs')
  it.skipIf(!existsSync(server))('answers initialize, lists tools and runs one', async () => {
    const { p, call, init } = session(process.execPath, [server], { GALLEY_BOOK: dir })
    const r0 = await init('test')
    expect(r0.result.serverInfo.name).toBe('galleywright')
    expect(r0.result.instructions).toContain('get_outline')
    const tools = await call('tools/list', {})
    expect(tools.result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['get_outline', 'read_scene', 'replace_in_scene', 'add_comment', 'update_case', 'read_plan', 'write_plan', 'update_scene_info', 'update_chapter', 'add_front_back_matter', 'add_part', 'move_chapter', 'move_scene', 'create_label', 'read_plot_grid', 'create_plotline', 'get_goals', 'update_series', 'list_timeline']))
    const r = await call('tools/call', { name: 'read_scene', arguments: { scene: '1.1' } })
    expect(r.result.content[0].text).toContain('Hawk ran.')
    const bad = await call('tools/call', { name: 'read_scene', arguments: { scene: '9.9' } })
    expect(bad.result.isError).toBe(true)
    p.kill()
  })
  it.skipIf(!existsSync(server))('names an argument a tool doesn’t know, and changes nothing', async () => {
    const { p, call, init } = session(process.execPath, [server], { GALLEY_BOOK: dir })
    await init('claude-ai')
    const tools = (await call('tools/list', {})).result.tools as { name: string; inputSchema: { properties?: object; additionalProperties?: unknown } }[]
    for (const t of tools) expect([t.name, t.inputSchema.additionalProperties]).toEqual([t.name, t.name === 'list_books' ? undefined : false])
    const run = async (name: string, args: object): Promise<{ isError?: boolean; content: { text: string }[] }> => (await call('tools/call', { name, arguments: args, _meta: { progressToken: 1 } })).result
    expect((await run('create_case', { title: 'Arc' })).isError).toBeFalsy()
    const bad = await run('update_case', { case: 'Arc', notes: 'x', made_up_field: 'y' })
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toMatch(/Unknown field “made_up_field”.*Nothing was changed.*append_notes/)
    expect(Object.values((await readProjectFolder(dir)).cases)[0].notes).toBe('')
    expect((await run('update_case', { case: 'Arc', add: { suspect: [{ name: 'Nowak' }] } })).content[0].text).toContain('Unknown field “suspect”')
    expect((await run('list_books', { random_string: 'x' })).isError).toBeFalsy()
    p.kill()
  })
  it.skipIf(!existsSync(server))('takes --book, names the assistant after its app, and quits when the app closes the pipe', async () => {
    const { p, call, init, exited } = session(process.execPath, [server, '--book', dir], { GALLEY_BOOK: '' })
    await init('gemini-cli-mcp-client')
    const r = await call('tools/call', { name: 'add_comment', arguments: { scene: '1.2', quote: 'the file', comment: 'Which file?' } })
    expect(r.result.isError).toBeFalsy()
    const after = await readProjectFolder(dir)
    expect(after.scenes[after.project.binder[0].scenes[1].id].comments[0].agent).toBe('Gemini')
    p.stdin.end()
    expect(await exited).toBe(0)
  })
  // Galleywright --mcp: the app itself serves the tools, with no Node installed.
  // Electron needs a display on Linux; run the tests under xvfb-run to include this.
  const electronBin = path.join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron')
  const canRun = existsSync(server) && existsSync(path.join(root, 'out/main/index.js')) && existsSync(electronBin) && (process.platform !== 'linux' || !!process.env.DISPLAY)
  it.skipIf(!canRun)('runs inside the app with --mcp', async () => {
    const extra = process.platform === 'linux' ? ['--no-sandbox'] : []
    const { call, init, exited, p } = session(electronBin, [root, '--mcp', ...extra], { GALLEY_BOOK: dir })
    const r0 = await init('LM Studio')
    expect(r0.result.serverInfo.name).toBe('galleywright')
    const r = await call('tools/call', { name: 'get_outline', arguments: {} })
    expect(r.result.content[0].text).toContain('Chain of Custody')
    p.stdin.end()
    expect(await exited).toBe(0)
  }, 30000)
})
