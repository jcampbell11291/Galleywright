// Whole-book backups: what goes in the zip, and restoring it safely.
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { newEntry, newProject, newSnapshot, type ProjectData } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { backupBook, backupName, isInside, MANIFEST, restoreBackup } from '../../src/main/backup'
import { createProjectFolder, createSeriesFolder, readProjectFolder, relPath, trashScene, writeProject, writeSnapshot } from '../../src/main/store'

const tmp = (): string => mkdtempSync(path.join(tmpdir(), 'galley-backup-'))

async function book(root: string): Promise<{ dir: string; d: ProjectData }> {
  const dir = path.join(root, 'Chain of Custody.galley')
  const d = newProject('Chain of Custody', 'J. Campbell')
  const sid = d.project.binder[0].scenes[0].id
  d.scenes[sid].doc = markupToDoc('Hawk ran.')
  const e = newEntry(d.project.glossaries[0].id, 'Hawk')
  d.entries[e.id] = e
  await createProjectFolder(dir, d)
  await writeSnapshot(dir, newSnapshot(d.scenes[sid], 'First draft'))
  mkdirSync(path.join(dir, 'images'), { recursive: true })
  writeFileSync(path.join(dir, 'images', '01J0000000000000000000000P.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  return { dir, d }
}

describe('backups', () => {
  it('hold the whole book folder but not its trash', async () => {
    const root = tmp()
    const { dir, d } = await book(root)
    const extra = (await readProjectFolder(dir)).project.binder[0].scenes[0].id
    // Something deleted earlier sits in trash/.
    const s = { ...d.scenes[extra], id: '01J0000000000000000000000Z' }
    writeFileSync(path.join(dir, 'manuscript', s.id + '.json'), JSON.stringify(s))
    await trashScene(dir, s.id)
    const { data, manifest } = await backupBook(dir, '0.3.0', new Date('2026-12-18T12:00:00Z'))
    const z = await JSZip.loadAsync(data)
    const names = Object.keys(z.files).filter((n) => !z.files[n].dir)
    expect(names).toContain('Chain of Custody.galley/project.json')
    expect(names).toContain(`Chain of Custody.galley/manuscript/${extra}.json`)
    expect(names.some((n) => n.startsWith('Chain of Custody.galley/snapshots/'))).toBe(true)
    expect(names.some((n) => n.startsWith('Chain of Custody.galley/research/'))).toBe(true)
    expect(names).toContain('Chain of Custody.galley/images/01J0000000000000000000000P.png')
    expect(names.some((n) => n.includes('/trash/'))).toBe(false)
    expect(manifest).toMatchObject({ app: 'Galleywright', kind: 'book-backup', v: 1, title: 'Chain of Custody', book: 'Chain of Custody.galley', appVersion: '0.3.0' })
    expect(manifest.files).toBe(names.length - 1)
    expect(backupName('Chain of Custody', new Date(2026, 11, 18))).toBe('Chain of Custody backup 2026-12-18.zip')
  })

  it('restore as a new copy beside the original, never over it', async () => {
    const root = tmp()
    const { dir } = await book(root)
    const { data } = await backupBook(dir, '0.3.0')
    const r1 = await restoreBackup(data, root)
    expect(path.basename(r1.dir)).toBe('Chain of Custody (restored).galley')
    const r2 = await restoreBackup(data, root)
    expect(path.basename(r2.dir)).toBe('Chain of Custody (restored 2).galley')
    const a = await readProjectFolder(dir)
    const b = await readProjectFolder(r1.dir)
    expect(b.project.binder).toEqual(a.project.binder)
    expect(Object.keys(b.entries)).toEqual(Object.keys(a.entries))
    expect(readdirSync(path.join(r1.dir, 'images'))).toEqual(['01J0000000000000000000000P.png'])
    const elsewhere = path.join(tmp(), 'Restored books')
    const r3 = await restoreBackup(data, elsewhere)
    expect(r3.dir).toBe(path.join(elsewhere, 'Chain of Custody.galley'))
  })

  it('bring the series folder along, or link to the one already there', async () => {
    const root = tmp()
    const { dir } = await book(root)
    const sdir = path.join(root, 'The Hawk Files.series')
    await createSeriesFolder(sdir, 'The Hawk Files')
    const o = await readProjectFolder(dir)
    o.project.series = { path: relPath(dir, sdir), number: 1 }
    o.project.glossaries[0].series = true
    await writeProject(dir, o.project)
    const { data, manifest } = await backupBook(dir, '0.3.0')
    expect(manifest.series).toBe('The Hawk Files.series')
    const names = Object.keys((await JSZip.loadAsync(data)).files)
    expect(names).toContain('The Hawk Files.series/series.json')
    expect(names.some((n) => n.startsWith('The Hawk Files.series/research/'))).toBe(true)
    // Restored next to the live series: linked to it, not copied.
    const here = await restoreBackup(data, root)
    expect(here.series).toEqual({ dir: sdir, restored: false })
    // Restored somewhere new: the series comes too, and the book points at it.
    const away = path.join(tmp(), 'new')
    const there = await restoreBackup(data, away)
    expect(there.series).toEqual({ dir: path.join(away, 'The Hawk Files.series'), restored: true })
    const pj = JSON.parse(readFileSync(path.join(there.dir, 'project.json'), 'utf8'))
    expect(pj.series.path).toBe('../The Hawk Files.series')
    const back = await readProjectFolder(there.dir)
    expect(back.series?.problem).toBeUndefined()
    expect(Object.values(back.entries).map((e) => e.name)).toContain('Hawk')
  })

  it('refuse zips that are not backups, or that reach outside their folder', async () => {
    const root = tmp()
    await expect(restoreBackup(new Uint8Array([1, 2, 3]), root)).rejects.toThrow(/isn’t a zip/)
    const plain = new JSZip()
    plain.file('notes.txt', 'hi')
    await expect(restoreBackup(await plain.generateAsync({ type: 'uint8array' }), root)).rejects.toThrow(/isn’t a Galleywright backup/)
    const evil = new JSZip()
    evil.file(MANIFEST, JSON.stringify({ app: 'Galleywright', kind: 'book-backup', v: 1, book: 'X.galley' }))
    evil.file('X.galley/project.json', '{}')
    evil.file('X.galley/../../escape.txt', 'no')
    await expect(restoreBackup(await evil.generateAsync({ type: 'uint8array' }), root)).rejects.toThrow(/unexpected place/)
    const badName = new JSZip()
    badName.file(MANIFEST, JSON.stringify({ app: 'Galleywright', kind: 'book-backup', v: 1, book: '../X.galley' }))
    await expect(restoreBackup(await badName.generateAsync({ type: 'uint8array' }), root)).rejects.toThrow(/can’t be restored/)
    const newer = new JSZip()
    newer.file(MANIFEST, JSON.stringify({ app: 'Galleywright', kind: 'book-backup', v: 2, book: 'X.galley' }))
    await expect(restoreBackup(await newer.generateAsync({ type: 'uint8array' }), root)).rejects.toThrow(/newer Galleywright/)
    expect(existsSync(path.join(root, 'X.galley'))).toBe(false)
    expect(existsSync(path.join(path.dirname(root), 'escape.txt'))).toBe(false)
  })

  it('know when a path is inside a folder', () => {
    expect(isInside('/a/Book.galley', '/a/Book.galley/x.zip')).toBe(true)
    expect(isInside('/a/Book.galley', '/a/Book.galley backup.zip')).toBe(false)
    expect(isInside('/a/Book.galley', '/a/b.zip')).toBe(false)
  })
})
