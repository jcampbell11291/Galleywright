// Leaving a series: the book keeps its own copies of everything it used from
// the series, and the series keeps its originals for the other books.
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { migrateSeries, newCase, newEntry, newProject, type ProjectData } from '../../src/core/model'
import { createProjectFolder, createSeriesFolder, leaveSeries, readProjectFolder, relPath, writeCase, writeProject, writeSeriesInfo } from '../../src/main/store'

const tmp = (): string => mkdtempSync(path.join(tmpdir(), 'galley-leave-'))
const json = (f: string): Record<string, unknown> => JSON.parse(readFileSync(f, 'utf8'))
const jsonFiles = (d: string): string[] => (existsSync(d) ? readdirSync(d).filter((n) => n.endsWith('.json')) : [])

/**
 * Two books in "The Hawk Files": Characters (with Hawk) is shared, Terms is
 * book one's own, and a shared case names Hawk as a suspect.
 */
async function setup(): Promise<{ root: string; one: string; two: string; sdir: string; chars: string; caseId: string; hawk: string }> {
  const root = tmp()
  const one = path.join(root, 'One.galley')
  const two = path.join(root, 'Two.galley')
  const sdir = path.join(root, 'Hawk.series')
  const d: ProjectData = newProject('One', 'J')
  const chars = d.project.glossaries[0].id
  const hawk = newEntry(chars, 'Hawk')
  d.entries[hawk.id] = hawk
  const terms = d.project.glossaries.find((g) => g.name === 'Terms')!.id
  const own = newEntry(terms, 'Chain of custody')
  d.entries[own.id] = own
  await createProjectFolder(one, d)
  await createSeriesFolder(sdir, 'The Hawk Files')

  const o = await readProjectFolder(one)
  o.project.series = { path: relPath(one, sdir), number: 1 }
  for (const g of o.project.glossaries) if (g.id === chars) g.series = true
  await writeProject(one, o.project)
  const c = { ...newCase('The Rothko job'), series: true }
  c.suspects = [{ id: 'S1', entry: hawk.id, name: 'Hawk', motive: '', alibi: '', status: 'suspect' as const }]
  await writeCase(one, c)
  await writeSeriesInfo(one, { title: 'The Hawk Files', arc: 'Hawk hunts the forger.', threads: [{ id: 'T1', title: 'Who framed Tanner', status: 'open', book: o.project.id, notes: 'Pays off in book 3' }] })

  const d2 = newProject('Two', 'J')
  d2.project.glossaries = [{ id: chars, name: 'Characters', series: true }]
  d2.project.series = { path: relPath(two, sdir), number: 2 }
  await createProjectFolder(two, d2)
  return { root, one, two, sdir, chars, caseId: c.id, hawk: hawk.id }
}

describe('leaving a series', () => {
  it('keeps copies of the shared lists, entries, cases and plot in the book', async () => {
    const { one, two, sdir, chars, caseId, hawk } = await setup()
    const r = await leaveSeries(one)
    expect(r).toEqual({ lists: 1, entries: 1, cases: 1 })

    const o = await readProjectFolder(one)
    expect(o.series).toBeNull()
    expect(o.project.series).toBeUndefined()
    expect(o.project.glossaries.map((g) => [g.name, !!g.series])).toEqual([
      ['Characters', false],
      ['Places', false],
      ['Terms', false]
    ])
    // The copy has a new id, so it can never be mistaken for the series' original.
    const charsCopy = o.project.glossaries.find((g) => g.name === 'Characters')!
    expect(charsCopy.id).not.toBe(chars)
    const names = Object.values(o.entries).map((e) => e.name).sort()
    expect(names).toEqual(['Chain of custody', 'Hawk'])
    const hawkCopy = Object.values(o.entries).find((e) => e.name === 'Hawk')!
    expect(hawkCopy.id).not.toBe(hawk)
    expect(hawkCopy.list).toBe(charsCopy.id)
    const cases = Object.values(o.cases)
    expect(cases).toHaveLength(1)
    expect(cases[0].id).not.toBe(caseId)
    expect(cases[0].series).toBeUndefined()
    expect(cases[0].title).toBe('The Rothko job')
    // The suspect still points at Hawk: the book's own copy now.
    expect(cases[0].suspects[0].entry).toBe(hawkCopy.id)
    expect(o.project.leftSeries).toEqual(
      expect.objectContaining({ title: 'The Hawk Files', number: 1, arc: 'Hawk hunts the forger.', threads: [expect.objectContaining({ title: 'Who framed Tanner', notes: 'Pays off in book 3' })] })
    )
    expect(o.project.leftSeries!.books.map((b) => b.title)).toEqual(['One', 'Two'])

    // The series keeps its originals; only book one's row goes.
    const s = migrateSeries(json(path.join(sdir, 'series.json')))
    expect(s.books.map((b) => b.title)).toEqual(['Two'])
    expect(s.glossaries.map((g) => g.id)).toEqual([chars])
    expect(jsonFiles(path.join(sdir, 'research'))).toEqual([hawk + '.json'])
    expect(jsonFiles(path.join(sdir, 'research', 'cases'))).toEqual([caseId + '.json'])
    const o2 = await readProjectFolder(two)
    expect(Object.values(o2.entries).map((e) => e.name)).toEqual(['Hawk'])
    expect(Object.keys(o2.cases)).toEqual([caseId])
  })

  it('can join the series again without disturbing the series’ originals', async () => {
    const { one, sdir, hawk, caseId } = await setup()
    await leaveSeries(one)
    const o = await readProjectFolder(one)
    o.project.series = { path: relPath(one, sdir), number: 1 }
    await writeProject(one, o.project)
    const back = await readProjectFolder(one)
    // Both the series' Hawk and the book's copy are there, as separate entries.
    expect(Object.values(back.entries).filter((e) => e.name === 'Hawk')).toHaveLength(2)
    for (const c of Object.values(back.cases)) await writeCase(one, c)
    expect(jsonFiles(path.join(sdir, 'research'))).toEqual([hawk + '.json'])
    expect(jsonFiles(path.join(sdir, 'research', 'cases'))).toEqual([caseId + '.json'])
    expect(jsonFiles(path.join(sdir, 'trash'))).toEqual([])
  })

  it('stops, changing nothing, if a shared file can’t be read', async () => {
    const { one, sdir, hawk } = await setup()
    writeFileSync(path.join(sdir, 'research', hawk + '.json'), '{ half written')
    const before = readFileSync(path.join(one, 'project.json'), 'utf8')
    await expect(leaveSeries(one)).rejects.toThrow(/couldn’t be read/)
    expect(readFileSync(path.join(one, 'project.json'), 'utf8')).toBe(before)
    expect(jsonFiles(path.join(one, 'research', 'cases'))).toEqual([])
    expect(migrateSeries(json(path.join(sdir, 'series.json'))).books).toHaveLength(2)
  })

  it('leaves a series whose folder is missing, with a warning', async () => {
    const { root, one, sdir } = await setup()
    await rename(sdir, path.join(root, 'Moved.series'))
    const r = await leaveSeries(one)
    expect(r.warning).toMatch(/couldn’t be found/)
    const o = await readProjectFolder(one)
    expect(o.project.series).toBeUndefined()
    expect(o.series).toBeNull()
    expect(o.project.glossaries.map((g) => g.name)).toEqual(['Places', 'Terms'])
  })

  it('shows an AI assistant the plot the book kept', async () => {
    const { one } = await setup()
    await leaveSeries(one)
    process.env.GALLEY_BOOK = one
    const B = await import('../../src/mcp/book')
    const out = await B.readSeriesTool(one)
    expect(out).toContain('isn’t part of a series any more')
    expect(out).toContain('Hawk hunts the forger.')
    expect(out).toContain('- [open] Who framed Tanner (from One): Pays off in book 3')
  })
})
