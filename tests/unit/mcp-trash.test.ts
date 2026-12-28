// The assistant's planning tools: small edits to plans, case notes and rows,
// parts at the end of the book, and the trash, from which everything comes back.
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { newChapter, newCase, newEntry, newProject, newScene } from '../../src/core/model'
import { docToMarkup, markupToDoc } from '../../src/editor/textops'
import * as B from '../../src/mcp/book'
import { createProjectFolder, createSeriesFolder, readPlans, readProjectFolder, relPath, trashScene, writeCase, writeProject } from '../../src/main/store'

let dir = ''
let ids = { ch: '', scene: '', hawk: '' }
const read = (): ReturnType<typeof readProjectFolder> => readProjectFolder(dir)
const trash = (d = dir): string[] => {
  try {
    return readdirSync(path.join(d, 'trash'))
  } catch {
    return []
  }
}
beforeEach(async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'galley-trash-'))
  dir = path.join(home, 'Book.galley')
  const d = newProject('Book', 'J. C.')
  const s = newScene('', markupToDoc('One.'))
  d.scenes[s.id] = s
  d.project.binder.push(newChapter('', [s]))
  const hawk = newEntry(d.project.glossaries[0].id, 'Hawk')
  hawk.aliases = ['Tom']
  d.entries[hawk.id] = hawk
  ids = { ch: d.project.binder[0].id, scene: d.project.binder[0].scenes[0].id, hawk: hawk.id }
  await createProjectFolder(dir, d)
  process.env.GALLEY_BOOK = dir
  process.env.GALLEY_USERDATA = path.join(home, 'none')
})

describe('replace_in_plan', () => {
  const plan = async (id = ids.ch): Promise<string> => docToMarkup((await readPlans(dir))[id].doc)
  it('changes a line and leaves the rest, keeping one copy per run of edits', async () => {
    await B.writePlanTool({ chapter: '1', summary: 'The call', text: '## Beats\n\n[bullet] Hawk gets the *call*.\n\n[bullet] Nowak lies.\n\nWhy here?' })
    expect(await B.replaceInPlan({ chapter: '1', find: 'Hawk gets', replace: 'Baxter gets' })).toContain('Changed 1 place')
    // The document is as this server's edit left it, so no second copy.
    await B.replaceInPlan({ chapter: '1', find: 'Nowak lies.', replace: '' })
    expect(await plan()).toBe('## Beats\n\n[bullet] Baxter gets the *call*.\n\nWhy here?')
    expect((await readPlans(dir))[ids.ch].summary).toBe('The call')
    expect(trash().filter((n) => n.startsWith('plan-'))).toHaveLength(1)
    await B.writePlanTool({ chapter: '1', append: 'New line.' })
    await B.replaceInPlan({ chapter: '1', find: 'New line.', replace: 'Newer line.' })
    expect(trash().filter((n) => n.startsWith('plan-'))).toHaveLength(2)
  })
  it('says what is wrong in terms of the plan', async () => {
    await expect(B.replaceInPlan({ chapter: 'book', find: 'x', replace: 'y' })).rejects.toThrow(/empty/)
    await B.writePlanTool({ chapter: 'book', text: 'a cat and a cat' })
    await expect(B.replaceInPlan({ chapter: 'book', find: 'dog', replace: 'y' })).rejects.toThrow(/planning document.*read_plan/)
    await expect(B.replaceInPlan({ chapter: 'book', find: 'cat', replace: 'y' })).rejects.toThrow(/2 times/)
    await B.replaceInPlan({ chapter: 'book', find: 'cat', replace: 'dog', all: true })
    expect(await plan('_book')).toBe('a dog and a dog')
  })
  it('puts an earlier plan back, and keeps the one it replaces', async () => {
    await B.writePlanTool({ chapter: '1', summary: 'Old', text: 'First version.' })
    await B.writePlanTool({ chapter: '1', summary: 'New', text: 'Second version.' })
    const ref = /ref (plan-\S+)/.exec(await B.trashList({}))![1]
    expect(await B.restoreFromTrash({ item: ref })).toContain('The plan it replaced is in the trash')
    expect(await plan()).toBe('First version.')
    expect((await readPlans(dir))[ids.ch].summary).toBe('Old')
    expect(await B.trashList({})).toContain('earlier plan')
  })
})

describe('case files', () => {
  it('add to notes, and move rows to the trash and back', async () => {
    await B.createCase({ title: 'Key Bridge', notes: 'First.', add: { evidence: [{ item: 'Ledger', scene: '1.1' }], suspects: [{ name: 'Nowak' }] } })
    await B.updateCase({ case: 'Key Bridge', append_notes: 'Second.' })
    let c = Object.values((await read()).cases)[0]
    expect(c.notes).toBe('First.\n\nSecond.')
    const row = c.evidence[0]
    await expect(B.updateCase({ case: 'Key Bridge', remove: [row.id, 'nope'] })).rejects.toThrow(/No row nope/)
    expect(trash()).toEqual([])
    expect(await B.updateCase({ case: 'Key Bridge', remove: [row.id] })).toContain('evidence “Ledger”')
    c = Object.values((await read()).cases)[0]
    expect(c.evidence).toEqual([])
    expect(c.suspects).toHaveLength(1)
    expect(await B.trashList({})).toContain('evidence of “Key Bridge”')
    expect(await B.restoreFromTrash({ item: 'Ledger' })).toContain('Added at the end of the evidence list of “Key Bridge”')
    expect(Object.values((await read()).cases)[0].evidence).toEqual([row])
    expect(trash()).toEqual([])
  })
  it('refuse row fields that would not be saved', async () => {
    await B.createCase({ title: 'Key Bridge', add: { suspects: [{ name: 'Nowak' }] } })
    const before = (await read()).cases
    const id = Object.values(before)[0].suspects[0].id
    await expect(B.updateCase({ case: 'Key Bridge', add: { suspects: [{ name: 'Tanner', age: '40' }] } })).rejects.toThrow(/Unknown field “age”.*name, motive, alibi, status\./)
    await expect(B.updateCase({ case: 'Key Bridge', update: [{ row: id, fields: { status: 'guilty' } }] })).rejects.toThrow(/one of: suspect, cleared, culprit/)
    await expect(B.updateCase({ case: 'Key Bridge', add: { timeline: [{ when: 1942 }] } })).rejects.toThrow(/must be text/)
    expect((await read()).cases).toEqual(before)
  })
  it('read without blank fields', async () => {
    await B.createCase({ title: 'Key Bridge', add: { evidence: [{ item: 'Ledger', scene: '1.1' }], timeline: [{ when: 'Tuesday', what: 'Found' }] } })
    const t = await B.readCase({ case: 'Key Bridge' })
    expect(t).toMatch(/- Ledger; scene 1\.1 · row/)
    expect(t).toMatch(/- Tuesday: Found · row/)
    expect(t).not.toMatch(/found:|Victim|: ;|;\s+·/)
  })
})

describe('the trash', () => {
  it('takes an entry, a case and an event, and links to them work again once they are back', async () => {
    await B.createCase({ title: 'Key Bridge' })
    await B.createEvent({ title: 'Body found', scenes: ['1.1'], cases: ['Key Bridge'], entries: ['Hawk'], notes: 'By the river.' })
    const before = await read()
    const ev = Object.values(before.events)[0]
    await B.moveToTrash({ kind: 'entry', item: 'Hawk' })
    await B.moveToTrash({ kind: 'case', item: 'Key Bridge' })
    expect(await B.listTimeline({})).not.toMatch(/Hawk|Key Bridge/)
    // Editing the event meanwhile, its links included, doesn't lose the unseen ones.
    await B.updateEvent({ event: ev.id, notes: 'By the canal.', cases: [], entries: [] })
    await B.moveToTrash({ kind: 'event', item: ev.id })
    expect(Object.keys((await read()).events)).toEqual([])
    expect((await B.trashList({})).match(/^- /gm)).toHaveLength(3)

    for (const item of ['Body found', 'Hawk', 'Key Bridge']) await B.restoreFromTrash({ item })
    const o = await read()
    expect(o.entries).toEqual(before.entries)
    expect(o.cases).toEqual(before.cases)
    expect(o.events[ev.id]).toMatchObject({ notes: 'By the canal.', scenes: ev.scenes, cases: ev.cases, entries: ev.entries })
    expect(await B.listTimeline({})).toMatch(/Key Bridge.*Hawk/)
    expect(trash()).toEqual([])
    expect(await B.trashList({})).toContain('No planning items')
  })
  it('needs the exact item, and leaves scenes alone', async () => {
    await B.createCase({ title: 'Key Bridge' })
    await expect(B.moveToTrash({ kind: 'case', item: 'Key' })).rejects.toThrow(/No case/)
    await expect(B.moveToTrash({ kind: 'entry', item: 'Tom' })).rejects.toThrow(/No glossary entry/)
    await B.createEvent({ title: 'Call' })
    await B.createEvent({ title: 'Call' })
    await expect(B.moveToTrash({ kind: 'event', item: 'Call' })).rejects.toThrow(/There are 2/)
    await trashScene(dir, ids.scene)
    expect(await B.trashList({})).toContain('No planning items')
    await expect(B.restoreFromTrash({ item: '../project' })).rejects.toThrow(/Nothing in the trash/)
  })
  it('puts an entry whose list was deleted in the first list', async () => {
    const o = await read()
    const list = o.project.glossaries[1]
    await B.createEntry({ list: list.name, name: 'Anacostia' })
    await B.moveToTrash({ kind: 'entry', item: 'Anacostia' })
    o.project.glossaries = o.project.glossaries.filter((g) => g.id !== list.id)
    await writeProject(dir, o.project)
    expect(await B.restoreFromTrash({ item: 'Anacostia' })).toContain('Its list is gone')
    expect(await B.readEntry({ entry: 'Anacostia' })).toContain('Anacostia')
  })
  it('returns what a series shares to the series', async () => {
    const sdir = path.join(path.dirname(dir), 'S.series')
    await createSeriesFolder(sdir, 'S')
    const o = await read()
    o.project.series = { path: relPath(dir, sdir), number: 1 }
    o.project.glossaries[0].series = true
    await writeProject(dir, o.project)
    const c = { ...newCase('Shared case'), series: true }
    c.questions.push({ id: 'q1', text: 'Who?', answered: false })
    await writeCase(dir, c)
    expect(await B.moveToTrash({ kind: 'entry', item: 'Hawk' })).toContain('every book in the series')
    await B.updateCase({ case: 'Shared case', remove: ['q1'] })
    await B.moveToTrash({ kind: 'case', item: 'Shared case' })
    expect(trash(sdir)).toHaveLength(3)
    await expect(B.restoreFromTrash({ item: 'Who?' })).rejects.toThrow(/case is in the trash too/)
    for (const item of ['Hawk', 'Shared case', 'Who?']) await B.restoreFromTrash({ item })
    const after = await read()
    expect(after.entries[ids.hawk].name).toBe('Hawk')
    expect(after.cases[c.id]).toMatchObject({ series: true, questions: [{ id: 'q1' }] })
    expect(readdirSync(path.join(sdir, 'research'))).toContain(ids.hawk + '.json')
    expect(trash(sdir)).toEqual([])
  })
})

describe('a series shared by two books', () => {
  it('gets back what one book trashed, unharmed, from the other', async () => {
    const two = path.join(path.dirname(dir), 'Two.galley')
    const sdir = path.join(path.dirname(dir), 'S.series')
    await createSeriesFolder(sdir, 'S')
    const list = (await read()).project.glossaries[0]
    const d2 = newProject('Two')
    d2.project.glossaries[0] = { ...list }
    await createProjectFolder(two, d2)
    for (const [i, book] of [dir, two].entries()) {
      const o = await readProjectFolder(book)
      o.project.series = { path: relPath(book, sdir), number: i + 1 }
      o.project.glossaries.find((g) => g.id === list.id)!.series = true
      await writeProject(book, o.project)
    }
    // The case was the first book's own and then shared, which leaves an old copy in that book's trash.
    await B.createCase({ title: 'Arc', notes: 'Old.' })
    const c = Object.values((await read()).cases)[0]
    await writeCase(dir, { ...c, notes: 'First.', series: true })
    process.env.GALLEY_BOOK = path.dirname(dir)
    for (const book of ['Book', 'Two']) await B.createEvent({ book, title: 'Met', scenes: ['1.1'], cases: ['Arc'], entries: ['Hawk'] })
    const before = [await read(), await readProjectFolder(two)]

    await B.moveToTrash({ book: 'Two', kind: 'entry', item: 'Hawk' })
    await B.moveToTrash({ book: 'Two', kind: 'case', item: 'Arc' })
    expect(await B.listTimeline({ book: 'Book' })).not.toMatch(/Arc|Hawk/)
    expect((await B.trashList({ book: 'Book' })).match(/^- /gm)).toHaveLength(2)
    for (const item of ['Hawk', 'case-' + c.id]) await B.restoreFromTrash({ book: 'Book', item })
    const after = [await read(), await readProjectFolder(two)]
    for (const i of [0, 1]) for (const k of ['entries', 'cases', 'events'] as const) expect(after[i][k]).toEqual(before[i][k])
    expect(after[1].cases[c.id].notes).toBe('First.')
    for (const book of ['Book', 'Two']) expect(await B.listTimeline({ book })).toMatch(/cases: Arc.*with: Hawk/)
  })
})

describe('add_part with no chapter to go before', () => {
  it('goes at the end of the story, before back matter, and new chapters join it', async () => {
    await B.addMatter({ kind: 'acknowledgments' })
    await B.addPart({ before: '1', title: 'The Call' })
    expect(await B.addPart({ title: 'The Body' })).toMatch(/as P2, with no chapters yet/)
    await B.createChapter({ title: 'Ash' })
    const b = (await read()).project.binder
    expect(b.map((c) => c.matter || c.title || '-')).toEqual(['part', '-', '-', 'part', 'Ash', 'acknowledgments'])
    expect(await B.outline()).toMatch(/P2[\s\S]*Ash[\s\S]*B1/)
  })
})
