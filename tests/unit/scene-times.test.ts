// Each scene has its own time and place. A chapter's first scene keeps it in the chapter, as older books do.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { docxToHtml } from '../../src/core/docx-import'
import { htmlToBook } from '../../src/core/import'
import { carryTimes, migrateScene, newChapter, newProject, newScene, setTime, timeOf, type ChapterEntry, type ProjectData } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { buildDocx, buildText } from '../../src/export/docx'
import { epubChapters } from '../../src/export/epub'
import { buildManuscript } from '../../src/export/manuscript'
import { bookBlocks } from '../../src/layout/blocks'
import { createProjectFolder, readProjectFolder } from '../../src/main/store'
import * as B from '../../src/mcp/book'

/** One: scenes a, b, c. Two: scene d. Times: One opens with "Mon", b has "Tue"; Two opens with "Wed". */
function book(): { d: ProjectData; ids: string[]; times: () => string[][] } {
  const d = newProject('Times', 'J. Writer')
  const s = ['a', 'b', 'c', 'd'].map((t) => newScene(t, markupToDoc(`Text of ${t}.`)))
  const one = newChapter('One', s.slice(0, 3))
  const two = newChapter('Two', s.slice(3))
  one.slug = 'Mon'
  s[1].slug = 'Tue'
  two.slug = 'Wed'
  d.project.binder = [one, two]
  d.scenes = Object.fromEntries(s.map((x) => [x.id, x]))
  return { d, ids: s.map((x) => x.id), times: () => d.project.binder.map((c) => c.scenes.map((r) => `${d.scenes[r.id].title}:${timeOf(c, d.scenes[r.id])}`)) }
}
const copy = (b: ChapterEntry[]): ChapterEntry[] => JSON.parse(JSON.stringify(b))

describe('times and places', () => {
  it('sets one scene without touching the others', () => {
    const { d, ids, times } = book()
    const [one] = d.project.binder
    expect(setTime(one, d.scenes[ids[2]], 'Thu')).toEqual({ project: false, scene: true })
    expect(setTime(one, d.scenes[ids[0]], 'Sun')).toEqual({ project: true, scene: false })
    expect(times()).toEqual([['a:Sun', 'b:Tue', 'c:Thu'], ['d:Wed']])
    expect(one.slug).toBe('Sun')
  })

  it('goes with a scene that moves, within the chapter or to another', () => {
    let { d, ids, times } = book()
    let was = copy(d.project.binder)
    const [one, two] = d.project.binder
    one.scenes.push(one.scenes.shift()!)
    expect(carryTimes(was, d).sort()).toEqual([ids[0], ids[1]].sort())
    expect(times()[0]).toEqual(['b:Tue', 'c:', 'a:Mon'])
    // To the front of the next chapter, whose own first scene keeps its line.
    was = copy(d.project.binder)
    two.scenes.unshift(one.scenes.shift()!)
    carryTimes(was, d)
    expect(times()).toEqual([['c:', 'a:Mon'], ['b:Tue', 'd:Wed']])
    // A chapter started at a scene, and one whose only scene moved out.
    ;({ d, ids, times } = book())
    was = copy(d.project.binder)
    const nc = newChapter('New')
    nc.scenes = d.project.binder[0].scenes.splice(1)
    nc.scenes.push(...d.project.binder[1].scenes)
    d.project.binder.splice(1, 1, nc)
    carryTimes(was, d)
    expect(times()).toEqual([['a:Mon'], ['b:Tue', 'c:', 'd:Wed']])
    expect(nc.slug).toBe('Tue')
  })

  it('stays with the chapter when its first scene is deleted and the next has none', () => {
    const { d, ids, times } = book()
    const one = d.project.binder[0]
    let was = copy(d.project.binder)
    one.scenes.shift()
    delete d.scenes[ids[0]]
    carryTimes(was, d)
    expect(times()[0]).toEqual(['b:Tue', 'c:'])
    was = copy(d.project.binder)
    one.scenes.shift()
    delete d.scenes[ids[1]]
    carryTimes(was, d)
    expect(times()[0]).toEqual(['c:Tue'])
  })

  it('leaves a book without scene times as it was, and reads them back from a scene file', () => {
    const { d, ids } = book()
    d.scenes[ids[1]].slug = undefined
    const before = JSON.stringify(d)
    expect(carryTimes(copy(d.project.binder), d)).toEqual([])
    expect(JSON.stringify(d)).toBe(before)
    expect(migrateScene({ slug: 'Tue' }, ids[1]).slug).toBe('Tue')
    expect('slug' in migrateScene({}, ids[1])).toBe(false)
  })

  it('prints each where its scene starts, in every format', async () => {
    const { d, ids } = book()
    const { blocks, refs } = bookBlocks(d)
    const at = blocks.findIndex((b) => b.className === 'slug')
    expect(blocks[at - 1].className).toBe('sb')
    expect(refs[at]).toEqual({ chapter: d.project.binder[0].id, scene: ids[1], index: -1 })
    expect(blocks.filter((b) => b.className === 'slug').map((b) => b.textContent)).toEqual(['Tue'])
    expect(buildText(blocks)).toContain('Mon\n\nText of a.\n\n* * *\n\nTue\n\nText of b.\n\n* * *\n\nText of c.')
    expect(epubChapters(blocks, d.project.settings)[0].body.join('')).toMatch(/<p class="slug scene">Tue<\/p><p class="first">Text of b/)
    const xmlOf = async (b: Uint8Array): Promise<string> => (await JSZip.loadAsync(b)).file('word/document.xml')!.async('string')
    const ms = await buildManuscript({ blocks, title: 'T', author: 'A', words: 10, info: { name: '', byline: '', address: '', phone: '', email: '', surname: '', shortTitle: '', font: 'Times New Roman', underline: false } })
    expect(await xmlOf(ms)).toMatch(/#<[\s\S]*Tue<[\s\S]*Text of b/)
    const word = await buildDocx({ blocks, settings: d.project.settings, title: 'T', author: 'A' })
    expect(await xmlOf(word)).toMatch(/"SceneSlug"[\s\S]{0,200}Tue</)
    // One scene on its own.
    expect(bookBlocks(d, document, { scene: ids[1] }).blocks.map((b) => b.textContent)).toEqual(['', 'Tue', 'Text of b.'])
  })

  it('comes back from a Word file with its scene', async () => {
    const { d } = book()
    const word = await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: 'T', author: 'A' })
    const r = htmlToBook(await docxToHtml(word))
    expect(r.chapters.map((c) => c.scenes.length)).toEqual([3, 1])
    expect(r.scenes.map((s) => s.slug)).toEqual([undefined, 'Tue', undefined, undefined])
    expect(JSON.stringify(r.scenes[1].doc)).not.toContain('Tue')
  })

  it('can be set and moved by an assistant', async () => {
    const { d } = book()
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'galley-times-')), 'Times.galley')
    await createProjectFolder(dir, d)
    process.env.GALLEY_BOOK = dir
    const now = async (): Promise<string[][]> => {
      const o = await readProjectFolder(dir)
      return o.project.binder.map((c) => c.scenes.map((r) => `${o.scenes[r.id].title}:${timeOf(c, o.scenes[r.id])}`))
    }
    await B.updateSceneInfo({ scene: '1.3', slug: 'Thu' })
    await B.updateSceneInfo({ scene: '1.1', slug: 'Sun' })
    expect(await now()).toEqual([['a:Sun', 'b:Tue', 'c:Thu'], ['d:Wed']])
    await B.moveScene({ scene: '1.1', chapter: '2' })
    expect(await now()).toEqual([['b:Tue', 'c:Thu'], ['d:Wed', 'a:Sun']])
    await B.updateChapter({ chapter: '1', slug: 'Fri' })
    await B.createScene({ chapter: '1', title: 'n', text: 'New.', slug: 'Dawn', after: 0 })
    expect(await now()).toEqual([['n:Dawn', 'b:Fri', 'c:Thu'], ['d:Wed', 'a:Sun']])
    const out = await B.outline()
    expect(out).toContain('One (Dawn)')
    expect(out).toContain('time and place: Fri')
  })
})
