// Series: shared lists, entries and cases live in the series folder; each book
// keeps its own. These tests drive the store the way the app and the MCP server do.
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { migrateSeries, newCase, newEntry, newProject, type ProjectData } from '../../src/core/model'
import { createProjectFolder, createSeriesFolder, readProjectFolder, relPath, trashCase, trashEntry, writeCase, writeEntry, writeProject } from '../../src/main/store'

const tmp = (): string => mkdtempSync(path.join(tmpdir(), 'galley-series-'))
const json = (f: string): Record<string, unknown> => JSON.parse(readFileSync(f, 'utf8'))

/** A book with a Characters list holding Hawk, plus a series folder next to it, not yet linked. */
async function setup(): Promise<{ root: string; book: string; sdir: string; d: ProjectData; chars: string }> {
  const root = tmp()
  const book = path.join(root, 'One.galley')
  const sdir = path.join(root, 'Hawk.series')
  const d = newProject('One', 'J')
  const chars = d.project.glossaries[0].id
  const hawk = newEntry(chars, 'Hawk')
  d.entries[hawk.id] = hawk
  await createProjectFolder(book, d)
  await createSeriesFolder(sdir, 'The Hawk Files')
  return { root, book, sdir, d, chars }
}

/** Link the book to the series and share the given lists, as the Series panel does. */
async function join(book: string, sdir: string, share: string[]): Promise<void> {
  const o = await readProjectFolder(book)
  o.project.series = { path: relPath(book, sdir), number: 1 }
  for (const g of o.project.glossaries) if (share.includes(g.id)) g.series = true
  await writeProject(book, o.project)
}

describe('series', () => {
  it('moves a shared list and its entries to the series folder, and reads them back', async () => {
    const { book, sdir, chars } = await setup()
    await join(book, sdir, [chars])
    const s = migrateSeries(json(path.join(sdir, 'series.json')))
    expect(s.glossaries.map((g) => g.id)).toEqual([chars])
    expect(s.books).toEqual([expect.objectContaining({ title: 'One', number: 1, path: '../One.galley' })])
    // project.json keeps only the book's own lists, and the link.
    const pj = json(path.join(book, 'project.json')) as { glossaries: { id: string }[]; series: unknown }
    expect(pj.glossaries.some((g) => g.id === chars)).toBe(false)
    expect(pj.series).toEqual({ path: '../Hawk.series', number: 1 })
    expect(readdirSync(path.join(book, 'research')).filter((n) => n.endsWith('.json'))).toEqual([])
    expect(readdirSync(path.join(sdir, 'research')).filter((n) => n.endsWith('.json'))).toHaveLength(1)

    const o = await readProjectFolder(book)
    expect(o.project.glossaries[0]).toEqual(expect.objectContaining({ id: chars, series: true }))
    expect(Object.values(o.entries).map((e) => e.name)).toEqual(['Hawk'])
    expect(o.series).toEqual(expect.objectContaining({ title: 'The Hawk Files', folder: sdir }))
  })

  it('shows one book’s changes to shared entries in another book', async () => {
    const { root, book, sdir, chars, d } = await setup()
    await join(book, sdir, [chars])
    // Book two, made the way "Start the next book" makes it.
    const two = path.join(root, 'Two.galley')
    const d2 = newProject('Two', 'J')
    d2.project.glossaries = d.project.glossaries.map((g) => (g.id === chars ? { ...g, series: true } : { id: g.id + 'x', name: g.name }))
    d2.project.series = { path: relPath(two, sdir), number: 2 }
    await createProjectFolder(two, d2)
    expect(migrateSeries(json(path.join(sdir, 'series.json'))).books.map((b) => b.title)).toEqual(['One', 'Two'])

    const o2 = await readProjectFolder(two)
    const hawk = Object.values(o2.entries).find((e) => e.name === 'Hawk')!
    await writeEntry(two, { ...hawk, notes: 'Promoted in book two' })
    const baxter = newEntry(chars, 'Baxter')
    await writeEntry(two, baxter)
    // A book-only list's entry stays in book two.
    const local = newEntry(o2.project.glossaries.find((g) => !g.series)!.id, 'Only in two')
    await writeEntry(two, local)

    const o1 = await readProjectFolder(book)
    expect(Object.values(o1.entries).map((e) => e.name).sort()).toEqual(['Baxter', 'Hawk'])
    expect(Object.values(o1.entries).find((e) => e.name === 'Hawk')!.notes).toBe('Promoted in book two')
    expect(existsSync(path.join(two, 'research', local.id + '.json'))).toBe(true)

    await trashEntry(book, baxter.id)
    expect(Object.values((await readProjectFolder(two)).entries).map((e) => e.name).sort()).toEqual(['Hawk', 'Only in two'])
    expect(readdirSync(path.join(sdir, 'trash'))).toContain(baxter.id + '.json')
  })

  it('moves entries back into the book when a list is unshared', async () => {
    const { book, sdir, chars } = await setup()
    await join(book, sdir, [chars])
    const o = await readProjectFolder(book)
    delete o.project.glossaries.find((g) => g.id === chars)!.series
    await writeProject(book, o.project)
    expect(migrateSeries(json(path.join(sdir, 'series.json'))).glossaries).toEqual([])
    const back = await readProjectFolder(book)
    expect(Object.values(back.entries).map((e) => e.name)).toEqual(['Hawk'])
    expect(readdirSync(path.join(book, 'research')).filter((n) => n.endsWith('.json'))).toHaveLength(1)
    expect(readdirSync(path.join(sdir, 'research')).filter((n) => n.endsWith('.json'))).toHaveLength(0)
  })

  it('keeps a shared list another book added after this one was opened', async () => {
    const { book, sdir, chars } = await setup()
    await join(book, sdir, [chars])
    const o = await readProjectFolder(book)
    // Meanwhile another book adds a shared "Places" list.
    const s = migrateSeries(json(path.join(sdir, 'series.json')))
    s.glossaries.push({ id: 'PLACES', name: 'Places' })
    const { writeSeries } = await import('../../src/main/store')
    await writeSeries(sdir, s)
    o.project.title = 'One (renamed)'
    await writeProject(book, o.project)
    const after = migrateSeries(json(path.join(sdir, 'series.json')))
    expect(after.glossaries.map((g) => g.name)).toEqual(['Characters', 'Places'])
    expect(after.books[0].title).toBe('One (renamed)')
  })

  it('stores shared cases in the series folder and moves them when unshared', async () => {
    const { book, sdir, chars } = await setup()
    await join(book, sdir, [chars])
    const c = { ...newCase('The Rothko job'), series: true }
    await writeCase(book, c)
    expect(existsSync(path.join(sdir, 'research', 'cases', c.id + '.json'))).toBe(true)
    expect((await readProjectFolder(book)).cases[c.id].series).toBe(true)
    delete (c as { series?: boolean }).series
    await writeCase(book, c)
    expect(existsSync(path.join(book, 'research', 'cases', c.id + '.json'))).toBe(true)
    expect(existsSync(path.join(sdir, 'research', 'cases', c.id + '.json'))).toBe(false)
    expect((await readProjectFolder(book)).cases[c.id].series).toBeUndefined()
    await trashCase(book, c.id)
    expect((await readProjectFolder(book)).cases[c.id]).toBeUndefined()
  })

  it('tells an AI assistant about the series', async () => {
    const { book, sdir, chars } = await setup()
    await join(book, sdir, [chars])
    process.env.GALLEY_BOOK = book
    process.env.GALLEY_USERDATA = path.join(sdir, 'none')
    const B = await import('../../src/mcp/book')
    const out = await B.readSeriesTool(book)
    expect(out).toContain('# The Hawk Files (series)')
    expect(out).toContain('1. One (this book)')
    expect(out).toContain('Shared lists: Characters')
    expect(await B.outline(book)).toContain('Characters (1, shared with the series)')
    // An entry the assistant adds to a shared list goes to the series folder.
    await B.createEntry({ list: 'Characters', name: 'Méndez', book })
    expect(readdirSync(path.join(sdir, 'research')).filter((n) => n.endsWith('.json'))).toHaveLength(2)
  })

  it('lets an AI assistant change the series plot and threads, for every book', async () => {
    const { book, sdir, chars } = await setup()
    await join(book, sdir, [chars])
    process.env.GALLEY_BOOK = book
    process.env.GALLEY_USERDATA = path.join(sdir, 'none')
    const B = await import('../../src/mcp/book')
    await B.updateSeriesTool({ arc: 'Hawk hunts the Collector.', add_threads: [{ title: 'Who is the Collector?' }], book })
    await B.updateSeriesTool({ append_arc: 'Book 3 ends it.', update_threads: [{ thread: 'who is the collector?', status: 'resolved', append_notes: 'Revealed in book 3.' }], book })
    const s = migrateSeries(json(path.join(sdir, 'series.json')))
    expect(s.arc).toBe('Hawk hunts the Collector.\n\nBook 3 ends it.')
    expect(s.threads).toMatchObject([{ title: 'Who is the Collector?', status: 'resolved', notes: 'Revealed in book 3.' }])
    expect(s.threads[0].book).toBe(s.books[0].id)
    expect(await B.readSeriesTool(book)).toContain(`id ${s.threads[0].id}`)
    await expect(B.updateSeriesTool({ update_threads: [{ thread: 'nope' }], book })).rejects.toThrow(/No plot thread/)
    await expect(B.updateSeriesTool({ book })).rejects.toThrow(/Nothing to change/)
  })

  it('opens a book whose series folder is missing, with only its own lists, and saves it safely', async () => {
    const { root, book, sdir, chars } = await setup()
    await join(book, sdir, [chars])
    const { rename } = await import('node:fs/promises')
    await rename(sdir, path.join(root, 'Moved.series'))
    const o = await readProjectFolder(book)
    expect(o.series?.problem).toMatch(/isn’t at/)
    expect(o.project.glossaries.some((g) => g.series)).toBe(false)
    expect(Object.keys(o.entries)).toEqual([])
    o.project.title = 'Still saves'
    await writeProject(book, o.project)
    expect((json(path.join(book, 'project.json')) as { series: unknown }).series).toEqual({ path: '../Hawk.series', number: 1 })
  })
})

