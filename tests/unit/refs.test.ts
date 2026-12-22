// Chapter and scene references for assistants: only chapters use up chapter
// numbers, so parts and front matter never shift "8.4" onto another scene.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { chapterRefs, newChapter, newProject, newScene, setNumbered, typedNumber, type ChapterEntry, type MatterKind, type ProjectData } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { createProjectFolder, readProjectFolder, writeProject } from '../../src/main/store'
import * as B from '../../src/mcp/book'

const ch = (title: string, o: { hand?: boolean; matter?: MatterKind } = {}): ChapterEntry =>
  Object.assign(newChapter(title, []), o.hand || o.matter ? { kind: 'unnumbered' } : {}, o.matter ? { matter: o.matter } : {})
const refs = (b: ChapterEntry[]): string[] => b.map((c) => chapterRefs(b).get(c.id)!)

describe('chapter references', () => {
  it('count chapters only; parts, matter and other sections have their own', () => {
    expect(refs([ch('', { matter: 'title' }), ch('', { matter: 'prologue' }), ch('A', { matter: 'part' }), ch('One'), ch('Interlude', { hand: true }), ch('Two'), ch('B', { matter: 'part' }), ch(''), ch('', { matter: 'epilogue' }), ch('', { matter: 'about' })])).toEqual(
      ['F1', 'F2', 'P1', '1', 'U1', '2', 'P2', '3', 'B1', 'B2']
    )
  })
  it('go by numbers typed in titles, through conversion, reordering and renaming', () => {
    const b = [1, 2, 3, 4].map((n) => ch(`Chapter ${n}`, { hand: true }))
    expect(refs(b)).toEqual(['1', '2', '3', '4'])
    for (const i of [2, 0, 3, 1]) {
      setNumbered(b[i], true)
      expect(b[i]).toMatchObject({ kind: 'chapter', title: '' })
      expect(refs(b)).toEqual(['1', '2', '3', '4'])
    }
    const h = [1, 2, 3, 4].map((n) => ch(`Chapter ${n}`, { hand: true }))
    expect(refs([h[3], h[0], h[1], h[2]])).toEqual(['4', '1', '2', '3'])
    // A new numbered chapter gets a free number and leaves the others alone.
    expect(refs([h[0], ch('New'), h[1], h[2], h[3], ch('New')])).toEqual(['1', '5', '2', '3', '4', '6'])
    h[1].title = 'The fakes'
    expect(refs(h)).toEqual(['1', 'U1', '3', '4'])
    // Numbers typed afresh in each part: counted, so each reference is one chapter.
    expect(refs([1, 2, 1, 2].map((n) => ch(`Chapter ${n}`, { hand: true })))).toEqual(['1', '2', '3', '4'])
  })
  it('read typed numbers, and leave other titles alone', () => {
    expect(typedNumber('Chapter 8')).toEqual({ n: 8, rest: '' })
    expect(typedNumber('CHAPTER IV. The raid')).toEqual({ n: 4, rest: 'The raid' })
    expect(typedNumber('Chapter Twenty-One: Ash')).toEqual({ n: 21, rest: 'Ash' })
    expect(typedNumber('Chapter 8 The raid')).toEqual({ n: 8, rest: 'The raid' })
    for (const t of ['', 'Chapter', 'Chapter I never wrote', 'Chapter and verse', 'Chapter 1972', 'Chapter 0', 'The raid']) expect(typedNumber(t)).toBeNull()
    const c = ch('Interlude', { hand: true })
    setNumbered(c, true)
    expect(c.title).toBe('Interlude')
  })
})

/** Nine chapters of four scenes, numbered by the app or by hand. Each scene's text says where it is. */
let dir = ''
async function make(hand: boolean, extra: (d: ProjectData) => void = () => undefined): Promise<ProjectData> {
  const home = mkdtempSync(path.join(tmpdir(), 'galley-refs-'))
  dir = path.join(home, 'Book.galley')
  const d = newProject('Book', 'J. C.')
  d.project.binder = []
  d.scenes = {}
  for (let c = 1; c <= 9; c++) {
    const e = ch(hand ? `Chapter ${c}` : '', { hand })
    for (let s = 1; s <= 4; s++) {
      const sc = newScene(c === 8 && s === 4 ? 'A new death' : '', markupToDoc(`Text of ${c}, ${s}.`))
      d.scenes[sc.id] = sc
      e.scenes.push({ id: sc.id })
    }
    d.project.binder.push(e)
  }
  extra(d)
  await createProjectFolder(dir, d)
  process.env.GALLEY_BOOK = dir
  process.env.GALLEY_USERDATA = path.join(home, 'none')
  return d
}
const allRight = async (): Promise<void> => {
  for (let c = 1; c <= 9; c++) for (let s = 1; s <= 4; s++) expect(await B.readSceneTool(`${c}.${s}`)).toContain(`Text of ${c}, ${s}.`)
}

describe.each([['numbered by the app', false], ['numbered by hand', true]])('a book %s', (_n, hand) => {
  beforeEach(async () => void (await make(hand)))

  it('keeps every reference while parts and front matter come, move and go', async () => {
    await allRight()
    await B.addPart({ before: '1', title: 'The Week from Hell' })
    await allRight()
    await B.addPart({ before: '5' })
    await B.addPart({ before: '8' })
    await B.addMatter({ kind: 'prologue' })
    await B.addMatter({ kind: 'dedication' })
    await B.addMatter({ kind: 'epilogue' })
    await allRight()
    expect(await B.moveChapter({ chapter: 'P2', after: 6 })).toContain('references are unchanged')
    await allRight()
    const o = await readProjectFolder(dir)
    o.project.binder = o.project.binder.filter((c) => c.title !== 'The Week from Hell')
    await writeProject(dir, o.project)
    await allRight()
  })

  it('names the chapter and scene it changed', async () => {
    await B.addPart({ before: '1' })
    expect(await B.replaceInScene({ scene: '8.4', find: 'Text', replace: 'Words' })).toContain('Changed 1 place in Chapter 8, scene 4 (A new death) [8.4].')
    expect(await B.writeSceneTool({ scene: '8.3', text: 'New.' })).toContain('Rewrote Chapter 8, scene 3 [8.3]')
    expect(await B.updateSceneInfo({ scene: '8.4', pov: 'Hawk' })).toContain('Chapter 8, scene 4 (A new death)')
    expect(await B.writePlanTool({ chapter: '7', summary: 'Day off.' })).toContain('for Chapter 7.')
    expect(await B.outline()).toMatch(/## 7\. Chapter 7 · .*\n {2}Plan: Day off\./)
  })

  it('keeps case files, timeline events and plot grid on their scenes', async () => {
    await B.createCase({ title: 'Ortega', add: { evidence: [{ item: 'Rope', scene: '8.4' }], clues: [{ text: 'Knot', planted: '3.1', revealed: '9.2' }], timeline: [{ when: 'Saturday', what: 'Found', scene: '8.3' }] } })
    await B.createEvent({ title: 'Ortega found', scenes: ['8.3', '8.4'], cases: ['Ortega'] })
    await B.createPlotline({ name: 'Case' })
    await B.updateSceneInfo({ scene: '8.4', plots: { Case: 'Found hanged' } })
    const was = [await B.readCase({ case: 'Ortega' }), await B.listTimeline({})]
    expect(was[0]).toContain('scene 8.4')
    expect(was[0]).toContain('planted 3.1; revealed 9.2')
    await B.addPart({ before: '1', title: 'One' })
    await B.addPart({ before: '6', title: 'Two' })
    expect([await B.readCase({ case: 'Ortega' }), await B.listTimeline({})]).toEqual(was)
    expect(await B.plotGrid({})).toContain('- [8.4] A new death\n  - Case: Found hanged')
    // The links themselves are ids, so they point at the same scenes.
    const o = await readProjectFolder(dir)
    const c8 = o.project.binder.filter((c) => !c.matter)[7]
    expect(Object.values(o.events)[0].scenes).toEqual([c8.scenes[2].id, c8.scenes[3].id])
    expect(Object.values(o.cases)[0].evidence[0].scene).toBe(c8.scenes[3].id)
  })

  it('lists a part’s page only when it says something', async () => {
    await B.addPart({ before: '1', title: 'One' })
    await B.addPart({ before: '6', title: 'Two', text: '[epigraph] The dead talk.' })
    const o = await B.outline()
    expect(o).toMatch(/## P1\. Part 1: One/)
    expect(o).not.toContain('[P1.1]')
    expect(o).toContain('[P2.1]')
    expect(await B.readSceneTool('P2.1')).toContain('The dead talk.')
    expect(o.includes('typed in the title')).toBe(hand)
  })

  it('puts new and moved chapters after the one named, whatever parts there are', async () => {
    await B.addPart({ before: '1' })
    await B.addPart({ before: '9' })
    await B.addMatter({ kind: 'acknowledgments' })
    expect(await B.createChapter({ title: 'Last' })).toContain('as chapter 10')
    await B.createChapter({ title: 'In', after: 8 })
    await B.createChapter({ title: 'First of part 2', after: 'P2' })
    const b = (await readProjectFolder(dir)).project.binder
    const at = b.findIndex((c) => c.title === 'In')
    expect(b[at - 1].scenes).toHaveLength(4)
    expect(b.slice(at + 1, at + 3).map((c) => c.matter ?? c.title)).toEqual(['part', 'First of part 2'])
    expect(b.slice(-2).map((c) => c.matter ?? c.title)).toEqual(['Last', 'acknowledgments'])
    await expect(B.moveChapter({ chapter: '3', after: 3 })).rejects.toThrow(/being moved/)
    await expect(B.moveChapter({ chapter: '3', after: 99 })).rejects.toThrow(/No chapter/)
  })
})

describe('numbering chapters', () => {
  it('turns typed numbers into real ones without printing them twice, and keeps references', async () => {
    await make(true)
    expect(await B.outline()).toMatch(/## 8\. Chapter 8 ·/)
    for (let c = 1; c <= 9; c++) expect(await B.updateChapter({ chapter: String(c), numbered: true })).toContain(`of Chapter ${c} [${c}]`)
    expect((await readProjectFolder(dir)).project.binder.every((c) => c.kind === 'chapter' && c.title === '')).toBe(true)
    await allRight()
    await B.addPart({ before: '1' })
    await expect(B.updateChapter({ chapter: 'P1', numbered: true })).rejects.toThrow(/its own number/)
  })
  it('says which part a chapter is in where numbers restart', async () => {
    await make(false, (d) => void (d.project.settings.partRestart = true))
    await B.addPart({ before: '1' })
    await B.addPart({ before: '5' })
    await allRight()
    expect(await B.readSceneTool('8.4')).toContain('[8.4] Part 2, Chapter 4, scene 4')
  })
})
