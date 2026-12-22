// Whole-book backups: the book folder (and its series folder, if it has one)
// in one .zip file, and putting a backup back as a book you can open.
//
//   Chain of Custody backup 2026-12-18.zip
//     galleywright-backup.json     what is inside, and where the series sat
//     Chain of Custody.galley/…    everything but trash/
//     The Hawk Files.series/…      only for a book in a series
//
// No Electron here, so the tests can run it.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import JSZip from 'jszip'
import { PROJECT_EXT, SERIES_EXT } from '../core/model'
import { isProjectFolder, isSeriesFolder, readBookProject, writeAtomic } from './store'

export const MANIFEST = 'galleywright-backup.json'
/** Restoring refuses archives bigger than this once unpacked, or with more files than this. */
export const MAX_RESTORE_BYTES = 2 * 1024 * 1024 * 1024
export const MAX_RESTORE_FILES = 200_000

export interface BackupManifest {
  app: 'Galleywright'
  kind: 'book-backup'
  v: 1
  made: string
  appVersion: string
  title: string
  /** The book's folder name inside the zip, e.g. "Chain of Custody.galley". */
  book: string
  /** The series folder's name inside the zip, if the book is in a series. */
  series?: string
  /** The book's link to its series, relative to the book folder, as project.json had it. */
  seriesPath?: string
  files: number
  bytes: number
}

/** Files under `root`, as forward-slash paths relative to it. Links are not followed; `skip` names top-level folders to leave out. */
async function listFiles(root: string, skip: string[] = []): Promise<string[]> {
  const out: string[] = []
  const walk = async (rel: string): Promise<void> => {
    const ents = await fs.readdir(path.join(root, rel), { withFileTypes: true })
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (!rel && skip.includes(e.name)) continue
      if (e.isDirectory()) await walk(r)
      else if (e.isFile()) out.push(r)
    }
  }
  await walk('')
  return out.sort()
}

/** The whole book as a zip. Deleted things (trash/) are left out; snapshots, pictures and research go in. */
export async function backupBook(dir: string, appVersion: string, made = new Date()): Promise<{ data: Uint8Array; manifest: BackupManifest }> {
  const { project, sdir } = await readBookProject(dir)
  const z = new JSZip()
  const book = path.basename(dir)
  let files = 0
  let bytes = 0
  const add = async (root: string, name: string): Promise<void> => {
    for (const rel of await listFiles(root, ['trash'])) {
      const data = await fs.readFile(path.join(root, ...rel.split('/')))
      z.file(`${name}/${rel}`, data, { createFolders: false, date: made })
      files++
      bytes += data.length
    }
  }
  await add(dir, book)
  let series: string | undefined
  if (sdir && (await isSeriesFolder(sdir))) {
    series = path.basename(sdir)
    if (series === book) series = undefined
    else await add(sdir, series)
  }
  const manifest: BackupManifest = {
    app: 'Galleywright',
    kind: 'book-backup',
    v: 1,
    made: made.toISOString(),
    appVersion,
    title: project.title,
    book,
    ...(series ? { series, seriesPath: project.series?.path } : {}),
    files,
    bytes
  }
  z.file(MANIFEST, JSON.stringify(manifest, null, 2), { date: made })
  const data = await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  return { data, manifest }
}

/** A backup's file name for a day: "Chain of Custody backup 2026-12-18.zip". */
export const backupName = (title: string, when = new Date()): string => {
  const d = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`
  return `${title} backup ${d}.zip`
}

/** True if `child` is `parent` or inside it. */
export const isInside = (parent: string, child: string): boolean => {
  const r = path.relative(path.resolve(parent), path.resolve(child))
  return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r))
}

/** A folder name from a backup that is safe to create: one plain name with the right ending. */
const safeFolder = (name: unknown, ext: string): string | null =>
  typeof name === 'string' && name.endsWith(ext) && name.length > ext.length && name.length < 200 && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && name !== '.' && name !== '..' && !/^\.+$/.test(name.slice(0, -ext.length).trim()) && name.trim() === name
    ? name
    : null

/** `base` in `parent`, or "Name (restored).galley", "Name (restored 2).galley"… if that is taken. */
async function freeFolder(parent: string, base: string, ext: string): Promise<string> {
  const stem = base.slice(0, -ext.length)
  for (let i = 0; i < 1000; i++) {
    const name = i === 0 ? base : `${stem} (restored${i === 1 ? '' : ' ' + i})${ext}`
    try {
      await fs.access(path.join(parent, name))
    } catch {
      return path.join(parent, name)
    }
  }
  throw new Error('Couldn’t find a free folder name to restore into')
}

/** What JSZip knows of a file in a zip it has read, before unpacking it. */
interface Packed {
  uncompressedSize: number
  compressedContent: Uint8Array
  compression: { magic: string }
}

/**
 * Unpack one file, stopping at the size the zip gives for it. JSZip only
 * compares the two after unpacking everything, so a file that lies about its
 * size could fill the computer's memory first.
 */
function unpack(f: JSZip.JSZipObject): Buffer {
  const d = (f as unknown as { _data: Packed })._data
  const damaged = (): Error => new Error(`That backup is damaged (${f.name.slice(0, 80)}), so it wasn’t restored.`)
  if (!d?.compressedContent || !(d.uncompressedSize >= 0)) throw damaged()
  let out: Buffer
  try {
    out = d.compression.magic === '\x00\x00' ? Buffer.from(d.compressedContent) : inflateRawSync(d.compressedContent, { maxOutputLength: Math.max(1, d.uncompressedSize) })
  } catch {
    throw damaged()
  }
  if (out.length !== d.uncompressedSize) throw damaged()
  return out
}

export interface RestoreResult {
  /** The restored book's folder. */
  dir: string
  title: string
  /** Where its series is now: restored beside it, or the one already there. */
  series?: { dir: string; restored: boolean }
}

/**
 * Put a backup back as a new book folder in `parent`. Never writes over a folder
 * that's already there: the restored book gets "(restored)" added to its name.
 */
export async function restoreBackup(bytes: Uint8Array, parent: string): Promise<RestoreResult> {
  let z: JSZip
  try {
    z = await JSZip.loadAsync(bytes)
  } catch {
    throw new Error('That file isn’t a zip file.')
  }
  const mf = z.file(MANIFEST)
  if (!mf) throw new Error('That zip isn’t a Galleywright backup (it has no galleywright-backup.json).')
  let m: Partial<BackupManifest>
  try {
    m = JSON.parse(unpack(mf).toString('utf8'))
  } catch {
    throw new Error('That backup’s description file is damaged.')
  }
  if (m.app !== 'Galleywright' || m.kind !== 'book-backup') throw new Error('That zip isn’t a Galleywright backup.')
  if (m.v !== 1) throw new Error('That backup was made by a newer Galleywright. Update the app to restore it.')
  const book = safeFolder(m.book, PROJECT_EXT)
  if (!book) throw new Error('That backup names its book folder in a way that can’t be restored.')
  const series = m.series === undefined ? null : safeFolder(m.series, SERIES_EXT)
  if (m.series !== undefined && !series) throw new Error('That backup names its series folder in a way that can’t be restored.')

  // Check every entry before writing anything.
  type Item = { root: 'book' | 'series'; rel: string; file: JSZip.JSZipObject }
  const items: Item[] = []
  let total = 0
  for (const [name, f] of Object.entries(z.files)) {
    if (f.dir || name === MANIFEST) continue
    const parts = name.split('/')
    const top = parts.shift()!
    const root = top === book ? 'book' : series && top === series ? 'series' : null
    if (!root || !parts.length || parts.some((p) => !p || p === '.' || p === '..' || /[\\:\u0000-\u001f]/.test(p))) throw new Error(`That backup has a file in an unexpected place (${name.slice(0, 80)}), so it wasn’t restored.`)
    const size = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0
    total += size
    if (items.length >= MAX_RESTORE_FILES || total > MAX_RESTORE_BYTES) throw new Error('That backup is too big to restore.')
    items.push({ root, rel: parts.join('/'), file: f })
  }
  if (!items.some((i) => i.root === 'book' && i.rel === 'project.json')) throw new Error('That backup has no project.json, so there’s no book in it.')

  await fs.mkdir(parent, { recursive: true })
  const dir = await freeFolder(parent, book, PROJECT_EXT)
  // The series goes back where the book expects it, unless a series is already there: then the book links to that one.
  let sdir: string | null = null
  let restoredSeries = false
  if (series) {
    const want = typeof m.seriesPath === 'string' && m.seriesPath ? path.resolve(dir, m.seriesPath) : path.join(parent, series)
    if (await isSeriesFolder(want)) sdir = want
    else {
      sdir = await freeFolder(parent, series, SERIES_EXT)
      restoredSeries = true
    }
  }
  try {
    for (const it of items) {
      if (it.root === 'series' && !restoredSeries) continue
      const base = it.root === 'book' ? dir : sdir!
      const out = path.join(base, ...it.rel.split('/'))
      if (!isInside(base, out)) throw new Error('That backup tried to write outside its folder.')
      await fs.mkdir(path.dirname(out), { recursive: true })
      await fs.writeFile(out, unpack(it.file))
    }
    if (!(await isProjectFolder(dir))) throw new Error('The restored folder isn’t a book.')
    // Point the book at its series wherever that ended up.
    if (sdir) {
      const pj = path.join(dir, 'project.json')
      const p = JSON.parse(await fs.readFile(pj, 'utf8'))
      if (p.series && typeof p.series === 'object') {
        p.series.path = path.relative(dir, sdir).split(path.sep).join('/')
        await writeAtomic(pj, JSON.stringify(p, null, 2))
      }
    }
  } catch (e) {
    // Half a book looks like a whole one in the folder list: take out what this restore made (both folders were new).
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    if (restoredSeries) await fs.rm(sdir!, { recursive: true, force: true }).catch(() => undefined)
    throw e
  }
  return { dir, title: typeof m.title === 'string' ? m.title : book.slice(0, -PROJECT_EXT.length), ...(sdir ? { series: { dir: sdir, restored: restoredSeries } } : {}) }
}
