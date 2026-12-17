// Reads and writes a .galley project folder:
//
//   My Book.galley/
//     project.json            title, settings, binder order
//     manuscript/<id>.json    one file per scene
//     research/<id>.json      glossary entries (characters, places, terms…)
//     research/cases/<id>.json  case files
//     snapshots/<scene>/<id>.json  saved copies of a scene's text
//     trash/<id>.json         scenes and entries that were deleted
//
// A book in a series also reads and writes its series folder (see SeriesFile in
// core/model.ts): shared glossary lists' entries and shared case files live
// there, so every book in the series sees the same ones.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  ID_RE,
  migrateCase,
  migrateEntry,
  migrateProject,
  migrateScene,
  migrateSeries,
  migrateSnapshot,
  newSeries,
  newSnapshot,
  type CaseFile,
  type GlossaryEntry,
  type GlossaryList,
  type ProjectData,
  type ProjectFile,
  type SceneFile,
  type SeriesFile,
  type SeriesView,
  type Snapshot,
  type SnapshotInfo
} from '../core/model'
import type { OpenedProject } from '../shared/api'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let tmpSeq = 0

/**
 * What this process last read from or wrote to each book file: the version the
 * window has seen. Saving over a file that has since changed on disk (a sync
 * client brought in another computer's edit, or another program wrote it, and
 * the change wasn't seen in time) keeps the version on disk first; see keepStale.
 */
const known = new Map<string, string>()
const remember = (file: string, text: string): void => {
  const k = path.resolve(file)
  known.delete(k)
  known.set(k, text)
  if (known.size > 5000) known.delete(known.keys().next().value!)
}
/** Record that the window now has this version of a file (read, or adopted from an outside change). */
export const rememberText = remember
export const knownText = (file: string): string | undefined => known.get(path.resolve(file))
const readKnown = async (file: string): Promise<string> => {
  const text = await fs.readFile(file, 'utf8')
  remember(file, text)
  return text
}

/**
 * Called with each book file's path and new contents just before it is written.
 * The MCP server uses it to note its own saves, so the app can say who made a change.
 */
let onWrite: ((file: string, data: string) => void | Promise<void>) | null = null
export const setWriteHook = (f: typeof onWrite): void => void (onWrite = f)

/** Told, in a sentence for the writer, when a version from elsewhere was kept before saving over it. */
let onNotice: ((message: string) => void) | null = null
export const setNoticeHook = (f: typeof onNotice): void => void (onNotice = f)

const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-')

/**
 * `file` holds something this process never saw. Keep it before it is saved
 * over: a scene's as a snapshot (to compare and restore in the app), anything
 * else as a copy in trash/.
 */
async function keepStale(file: string, text: string): Promise<void> {
  const parts = path.resolve(file).split(path.sep)
  const name = parts[parts.length - 1]
  const id = name.replace(/\.json$/, '')
  const inDir = parts[parts.length - 2]
  if (inDir === 'manuscript' && ID_RE.test(id)) {
    const root = parts.slice(0, -2).join(path.sep)
    let scene: SceneFile
    try {
      scene = migrateScene(JSON.parse(text), id)
    } catch {
      scene = null as unknown as SceneFile
    }
    if (scene) {
      await writeSnapshot(root, newSnapshot(scene, 'Version from elsewhere (another computer or program), kept before this window saved over it'))
      onNotice?.(`“${scene.title || 'A scene'}” had been changed somewhere else (another computer or program) since this window last read it. This window’s text was saved; the other version is in that scene’s Snapshots.`)
      return
    }
  }
  const up = inDir === 'cases' ? 3 : inDir === 'research' ? 2 : 1
  const root = parts.slice(0, -up).join(path.sep)
  await fs.mkdir(path.join(root, 'trash'), { recursive: true })
  const to = path.join(root, 'trash', `${id}.replaced-${stamp()}.json`)
  await fs.writeFile(to, text)
  onNotice?.(`${name === 'project.json' ? 'The book’s outline and settings' : 'A glossary entry or case file'} had been changed somewhere else (another computer or program) since this window last read it. This window’s version was saved; the other one was kept as trash/${path.basename(to)} in the book folder.`)
}

/**
 * `guard`: check first that the file still holds what this process last read or
 * wrote, and keep it if not. Off for files whose writers merge in what's on disk
 * themselves (series.json).
 */
const writeBookFile = async (file: string, data: string, guard = true): Promise<void> => {
  if (guard) {
    const was = knownText(file)
    if (was !== undefined) {
      let disk: string | null = null
      try {
        disk = await fs.readFile(file, 'utf8')
      } catch {
        /* gone: nothing to keep */
      }
      if (disk !== null && disk !== was && disk !== data) await keepStale(file, disk)
    }
  }
  await onWrite?.(file, data)
  remember(file, data)
  await writeAtomic(file, data)
}

/**
 * Write to a temp file, flush it to the disk, then rename it over the target, so
 * neither a crash nor a power cut leaves half a file. Each write gets its own
 * temp name, so two writes to one file can never mix.
 */
export async function writeAtomic(file: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${file}.${process.pid}-${++tmpSeq}.tmp`
  const fh = await fs.open(tmp, 'w')
  try {
    await fh.writeFile(data)
    await fh.sync()
  } catch (e) {
    await fh.close().catch(() => {})
    await fs.rm(tmp, { force: true })
    throw e
  }
  await fh.close()
  // On Windows a sync client or virus scanner can hold the target open for a moment.
  for (let i = 0; ; i++) {
    try {
      await fs.rename(tmp, file)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (i < 6 && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) {
        await sleep(50 * (i + 1))
        continue
      }
      await fs.rm(tmp, { force: true })
      throw e
    }
  }
}

const sceneFile = (root: string, id: string): string => {
  if (!ID_RE.test(id)) throw new Error('Bad scene id')
  return path.join(root, 'manuscript', id + '.json')
}

const entryFile = (root: string, id: string): string => {
  if (!ID_RE.test(id)) throw new Error('Bad entry id')
  return path.join(root, 'research', id + '.json')
}

const snapDir = (root: string, scene: string): string => {
  if (!ID_RE.test(scene)) throw new Error('Bad scene id')
  return path.join(root, 'snapshots', scene)
}
const snapFile = (root: string, scene: string, id: string): string => {
  if (!ID_RE.test(id)) throw new Error('Bad snapshot id')
  return path.join(snapDir(root, scene), id + '.json')
}

const caseFile = (root: string, id: string): string => {
  if (!ID_RE.test(id)) throw new Error('Bad case id')
  return path.join(root, 'research', 'cases', id + '.json')
}

export async function isProjectFolder(dir: string): Promise<boolean> {
  try {
    await fs.access(path.join(dir, 'project.json'))
    return true
  } catch {
    return false
  }
}

/**
 * Every save checks that the book is still where it was opened. If the folder
 * was moved or renamed, saving must fail loudly rather than quietly re-create
 * an empty book folder at the old place.
 */
export async function assertBook(dir: string): Promise<void> {
  if (!(await isProjectFolder(dir))) {
    throw new Error(`The book folder isn’t at ${dir} any more. If you moved or renamed it, open it again from its new place. Your latest changes are still in this window.`)
  }
}

/** Keep a copy of a scene file as it is now, in trash/, before the app changes it. */
export async function backupScene(dir: string, id: string): Promise<string> {
  const from = sceneFile(dir, id)
  const trash = path.join(dir, 'trash')
  await fs.mkdir(trash, { recursive: true })
  const to = path.join(trash, `${id}.original-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  await fs.copyFile(from, to)
  return to
}

export async function createProjectFolder(dir: string, data: ProjectData): Promise<void> {
  await fs.mkdir(path.join(dir, 'manuscript'), { recursive: true })
  for (const s of Object.values(data.scenes)) await writeScene(dir, s)
  for (const e of Object.values(data.entries || {})) await writeEntry(dir, e)
  for (const c of Object.values(data.cases || {})) await writeCase(dir, c)
  await writeProject(dir, data.project)
}

async function readEntriesIn(root: string, problems: string[], where: string): Promise<Record<string, GlossaryEntry>> {
  const entries: Record<string, GlossaryEntry> = {}
  let names: string[] = []
  try {
    names = await fs.readdir(path.join(root, 'research'))
  } catch {
    /* no glossary yet */
  }
  for (const n of names) {
    const id = n.replace(/\.json$/, '')
    if (!ID_RE.test(id) || !n.endsWith('.json')) continue
    try {
      entries[id] = migrateEntry(JSON.parse(await readKnown(path.join(root, 'research', n))), id)
    } catch (e) {
      problems.push(`${where}glossary entry ${id} could not be read (${(e as Error).message})`)
    }
  }
  return entries
}

async function readCasesIn(root: string, problems: string[], where: string): Promise<Record<string, CaseFile>> {
  const cases: Record<string, CaseFile> = {}
  let caseNames: string[] = []
  try {
    caseNames = await fs.readdir(path.join(root, 'research', 'cases'))
  } catch {
    /* no cases yet */
  }
  for (const n of caseNames) {
    const id = n.replace(/\.json$/, '')
    if (!ID_RE.test(id) || !n.endsWith('.json')) continue
    try {
      cases[id] = migrateCase(JSON.parse(await readKnown(caseFile(root, id))), id)
    } catch (e) {
      problems.push(`${where}case ${id} could not be read (${(e as Error).message})`)
    }
  }
  return cases
}

export async function readProjectFolder(dir: string): Promise<OpenedProject> {
  const { project, sdir, series, problem } = await readBookProject(dir)
  const scenes: Record<string, SceneFile> = {}
  const unreadable: Record<string, string> = {}
  const problems: string[] = []
  for (const ch of project.binder) {
    for (const ref of ch.scenes) {
      try {
        const s = JSON.parse(await readKnown(sceneFile(dir, ref.id)))
        scenes[ref.id] = migrateScene(s, ref.id)
      } catch (e) {
        unreadable[ref.id] = (e as Error).message
        problems.push(`${ch.title || 'Untitled chapter'}: scene ${ref.id} could not be read (${(e as Error).message})`)
      }
    }
  }
  const entries = await readEntriesIn(dir, problems, '')
  const cases = await readCasesIn(dir, problems, '')
  for (const c of Object.values(cases)) delete c.series
  if (series && sdir) {
    // Only entries of the series' own lists: anything else in its folder was
    // left by a list that was since made book-only again in another book.
    const shared = new Set(series.glossaries.map((g) => g.id))
    for (const e of Object.values(await readEntriesIn(sdir, problems, 'Series: '))) if (shared.has(e.list)) entries[e.id] = e
    for (const c of Object.values(await readCasesIn(sdir, problems, 'Series: '))) cases[c.id] = { ...c, series: true }
  }
  if (problem) problems.push(problem)
  return { path: dir, project, scenes, entries, cases, problems, unreadable, series: seriesView(sdir, series, problem) }
}

/* ---------- series ---------- */

/**
 * The series lists each open book was last read with, by book folder. A list
 * missing from the book when it is saved was deleted in this book only if the
 * book knew it; a list another book added since is kept.
 */
const knownSeriesLists = new Map<string, Set<string>>()

export const seriesDirOf = (dir: string, p: Pick<ProjectFile, 'series'>): string | null => (p.series ? path.resolve(dir, p.series.path) : null)

/** The series folder's path as a book stores it: relative, with forward slashes, so it survives moving both folders together and works on any system. */
export const relPath = (from: string, to: string): string => path.relative(from, to).split(path.sep).join('/') || '.'

export async function readSeries(sdir: string): Promise<SeriesFile> {
  let text: string
  try {
    text = await fs.readFile(path.join(sdir, 'series.json'), 'utf8')
  } catch {
    throw new Error(`The series folder isn’t at ${sdir} any more. If you moved or renamed it, find it again from Series. Until then this book shows only its own lists and cases.`)
  }
  return migrateSeries(JSON.parse(text))
}

export async function writeSeries(sdir: string, s: SeriesFile): Promise<void> {
  const clean = migrateSeries(s)
  await writeBookFile(path.join(sdir, 'series.json'), JSON.stringify(clean, null, 2), false)
}

export async function isSeriesFolder(dir: string): Promise<boolean> {
  try {
    await fs.access(path.join(dir, 'series.json'))
    return true
  } catch {
    return false
  }
}

/** Make a new, empty series folder. */
export async function createSeriesFolder(sdir: string, title: string): Promise<SeriesFile> {
  try {
    if ((await fs.readdir(sdir)).length) throw new Error(`“${path.basename(sdir)}” already exists. Pick another name, or join that series instead.`)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  await fs.mkdir(path.join(sdir, 'research', 'cases'), { recursive: true })
  const s = newSeries(title)
  await writeSeries(sdir, s)
  return s
}

export function seriesView(sdir: string | null, s: SeriesFile | null, problem?: string): SeriesView | null {
  if (!sdir) return null
  if (!s) return { id: '', title: path.basename(sdir).replace(/\.series$/, ''), arc: '', threads: [], books: [], folder: sdir, problem }
  return { id: s.id, title: s.title, arc: s.arc, threads: s.threads, books: [...s.books].sort((a, b) => a.number - b.number || a.title.localeCompare(b.title)), folder: sdir }
}

/**
 * project.json with its series' shared lists added in front of the book's own
 * (each marked `series`), and the series itself, or why it couldn't be read.
 */
export async function readBookProject(dir: string): Promise<{ project: ProjectFile; sdir: string | null; series: SeriesFile | null; problem?: string }> {
  const project = migrateProject(JSON.parse(await readKnown(path.join(dir, 'project.json'))))
  return withSeries(dir, project)
}

/** Add the series' shared lists to a project read from project.json. */
export async function withSeries(dir: string, project: ProjectFile): Promise<{ project: ProjectFile; sdir: string | null; series: SeriesFile | null; problem?: string }> {
  // project.json never holds shared lists; drop any a hand edit marked.
  project.glossaries = project.glossaries.filter((g) => !g.series)
  const sdir = seriesDirOf(dir, project)
  if (!sdir) {
    knownSeriesLists.set(path.resolve(dir), new Set())
    return { project, sdir: null, series: null }
  }
  try {
    const series = await readSeries(sdir)
    const own = new Set(project.glossaries.map((g) => g.id))
    project.glossaries = [...series.glossaries.filter((g) => !own.has(g.id)).map((g) => ({ ...g, series: true })), ...project.glossaries]
    knownSeriesLists.set(path.resolve(dir), new Set(series.glossaries.map((g) => g.id)))
    return { project, sdir, series }
  } catch (e) {
    return { project, sdir, series: null, problem: (e as Error).message }
  }
}

/** The series of a book, if it has one that can be read now. */
async function bookSeries(dir: string): Promise<{ sdir: string; series: SeriesFile } | null> {
  let project: ProjectFile
  try {
    project = migrateProject(JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8')))
  } catch {
    return null
  }
  const sdir = seriesDirOf(dir, project)
  if (!sdir) return null
  try {
    return { sdir, series: await readSeries(sdir) }
  } catch {
    return null
  }
}

/** Move the glossary entries of some lists from one folder's research/ to another's. */
async function moveEntries(from: string, to: string, lists: Set<string>): Promise<void> {
  if (!lists.size) return
  let names: string[] = []
  try {
    names = await fs.readdir(path.join(from, 'research'))
  } catch {
    return
  }
  for (const n of names) {
    const id = n.replace(/\.json$/, '')
    if (!ID_RE.test(id) || !n.endsWith('.json')) continue
    let e: GlossaryEntry
    try {
      e = migrateEntry(JSON.parse(await fs.readFile(path.join(from, 'research', n), 'utf8')), id)
    } catch {
      continue // unreadable: left where it is
    }
    if (!lists.has(e.list)) continue
    await fs.mkdir(path.join(to, 'research'), { recursive: true })
    await writeBookFile(entryFile(to, id), JSON.stringify(e, null, 1), false)
    await fs.rm(entryFile(from, id), { force: true })
  }
}

/** Put a file aside in its folder's trash/, if it is there: used when an entry or case moved to the other folder. */
async function dropStale(file: string, root: string, name: string): Promise<void> {
  try {
    await fs.access(file)
  } catch {
    return
  }
  await fs.mkdir(path.join(root, 'trash'), { recursive: true })
  await fs.rename(file, await freeName(path.join(root, 'trash', name)))
}

/**
 * Save project.json. For a book in a series this also saves the series' shared
 * lists and this book's row in series.json, and moves the entries of any list
 * that was just shared (or unshared) to the series (or book) folder.
 */
export async function writeProject(dir: string, project: ProjectFile): Promise<void> {
  const clean = migrateProject(project)
  const shared = clean.glossaries.filter((g) => g.series).map((g) => ({ id: g.id, name: g.name }))
  const own: GlossaryList[] = clean.glossaries.filter((g) => !g.series)
  const sdir = seriesDirOf(dir, clean)
  const save = (lists: GlossaryList[]): Promise<void> => writeBookFile(path.join(dir, 'project.json'), JSON.stringify({ ...clean, glossaries: lists }, null, 2))
  if (!sdir) return save([...shared, ...own])
  let series: SeriesFile
  try {
    series = await readSeries(sdir)
  } catch (e) {
    await save(own)
    if (shared.length) throw e
    return
  }
  const wasShared = new Set(series.glossaries.map((g) => g.id))
  const known = knownSeriesLists.get(path.resolve(dir)) ?? wasShared
  const keep = series.glossaries.filter((g) => !shared.some((x) => x.id === g.id) && !own.some((x) => x.id === g.id) && !known.has(g.id))
  const nowShared = [...shared, ...keep]
  // A list deleted here while shared: its entries were trashed one by one already.
  const toSeries = new Set(shared.map((g) => g.id).filter((id) => !wasShared.has(id)))
  const toBook = new Set(own.map((g) => g.id).filter((id) => wasShared.has(id)))
  const next: SeriesFile = { ...series, glossaries: nowShared }
  const row = { id: clean.id, title: clean.title, number: clean.series!.number, path: relPath(sdir, dir) }
  const i = next.books.findIndex((b) => b.id === clean.id || path.resolve(sdir, b.path) === path.resolve(dir))
  next.books = i < 0 ? [...next.books, row] : next.books.map((b, j) => (j === i ? row : b))
  if (JSON.stringify(next.glossaries) !== JSON.stringify(series.glossaries) || JSON.stringify(next.books) !== JSON.stringify(series.books)) {
    next.updated = new Date().toISOString()
    await writeSeries(sdir, next)
  }
  // Lists first, then their entries: a crash between leaves entries a reload still finds.
  await moveEntries(dir, sdir, toSeries)
  await moveEntries(sdir, dir, toBook)
  await save(own)
  knownSeriesLists.set(path.resolve(dir), new Set(nowShared.map((g) => g.id)))
}

/** Change the series' title, plot and threads. */
export async function writeSeriesInfo(dir: string, info: Pick<SeriesFile, 'title' | 'arc' | 'threads'>): Promise<SeriesView> {
  const b = await bookSeries(dir)
  if (!b) throw new Error('This book isn’t in a series, or its series folder can’t be found')
  const next = migrateSeries({ ...b.series, title: info.title, arc: info.arc, threads: info.threads, updated: new Date().toISOString() })
  await writeSeries(b.sdir, next)
  return seriesView(b.sdir, next)!
}

export async function writeScene(dir: string, scene: SceneFile): Promise<void> {
  const clean = migrateScene(scene, scene.id)
  await fs.mkdir(path.join(dir, 'manuscript'), { recursive: true })
  await writeBookFile(sceneFile(dir, scene.id), JSON.stringify(clean, null, 1))
}

/** An entry is saved in the series folder when its list is shared, otherwise in the book. */
export async function writeEntry(dir: string, entry: GlossaryEntry): Promise<void> {
  const clean = migrateEntry(entry, entry.id)
  const b = await bookSeries(dir)
  const root = b && b.series.glossaries.some((g) => g.id === clean.list) ? b.sdir : dir
  await fs.mkdir(path.join(root, 'research'), { recursive: true })
  await writeBookFile(entryFile(root, entry.id), JSON.stringify(clean, null, 1))
  if (b) await dropStale(entryFile(root === dir ? b.sdir : dir, entry.id), root === dir ? b.sdir : dir, entry.id)
}

/** A case marked `series` is saved in the series folder, otherwise in the book. */
export async function writeCase(dir: string, c: CaseFile): Promise<void> {
  const clean = migrateCase(c, c.id)
  const b = await bookSeries(dir)
  const root = b && clean.series ? b.sdir : dir
  if (root === dir) delete clean.series
  await fs.mkdir(path.join(root, 'research', 'cases'), { recursive: true })
  await writeBookFile(caseFile(root, c.id), JSON.stringify(clean, null, 1))
  if (b) await dropStale(caseFile(root === dir ? b.sdir : dir, c.id), root === dir ? b.sdir : dir, 'case-' + c.id)
}

async function trashCaseIn(root: string, id: string): Promise<void> {
  const from = caseFile(root, id)
  const trash = path.join(root, 'trash')
  try {
    await fs.access(from)
  } catch {
    return
  }
  await fs.mkdir(trash, { recursive: true })
  try {
    await fs.rename(from, await freeName(path.join(trash, 'case-' + id)))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

/** Deleted cases go to the trash of whichever folder holds them, book or series. */
export async function trashCase(dir: string, id: string): Promise<void> {
  await trashCaseIn(dir, id)
  const b = await bookSeries(dir)
  if (b) await trashCaseIn(b.sdir, id)
}

export async function trashEntry(dir: string, id: string): Promise<void> {
  await moveToTrash(entryFile(dir, id), id)
  const b = await bookSeries(dir)
  if (b) await moveToTrash(entryFile(b.sdir, id), id)
}

/** `<base>.json`, or `<base>-2.json` and so on if that is taken, so trash never overwrites trash. */
async function freeName(base: string): Promise<string> {
  for (let i = 1; ; i++) {
    const p = base + (i === 1 ? '' : '-' + i) + '.json'
    try {
      await fs.access(p)
    } catch {
      return p
    }
  }
}

async function moveToTrash(from: string, id: string): Promise<void> {
  const trash = path.join(path.dirname(path.dirname(from)), 'trash')
  await fs.mkdir(trash, { recursive: true })
  try {
    await fs.rename(from, await freeName(path.join(trash, id)))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

/** Scenes are moved to trash/ rather than deleted, so nothing typed is ever lost by a click. */
export async function trashScene(dir: string, id: string): Promise<void> {
  await moveToTrash(sceneFile(dir, id), id)
}

/** One scene file as it is on disk, or null if it can't be read. */
export async function readScene(dir: string, id: string): Promise<SceneFile | null> {
  try {
    return migrateScene(JSON.parse(await readKnown(sceneFile(dir, id))), id)
  } catch {
    return null
  }
}

/* ---------- snapshots ---------- */

/** A scene's snapshots, newest first, without their text. */
export async function listSnapshots(dir: string, scene: string): Promise<SnapshotInfo[]> {
  const sdir = snapDir(dir, scene)
  let names: string[] = []
  try {
    names = await fs.readdir(sdir)
  } catch {
    return []
  }
  const out: SnapshotInfo[] = []
  for (const n of names) {
    const id = n.replace(/\.json$/, '')
    if (!n.endsWith('.json') || !ID_RE.test(id)) continue
    try {
      const { doc: _doc, ...info } = migrateSnapshot(JSON.parse(await fs.readFile(snapFile(dir, scene, id), 'utf8')), scene, id)
      out.push(info)
    } catch {
      /* a half-synced or damaged snapshot is skipped, not deleted */
    }
  }
  return out.sort((a, b) => b.created.localeCompare(a.created) || b.id.localeCompare(a.id))
}

export async function readSnapshot(dir: string, scene: string, id: string): Promise<Snapshot> {
  return migrateSnapshot(JSON.parse(await fs.readFile(snapFile(dir, scene, id), 'utf8')), scene, id)
}

export async function writeSnapshot(dir: string, snap: Snapshot): Promise<void> {
  const clean = migrateSnapshot(snap, snap.scene, snap.id)
  await fs.mkdir(snapDir(dir, snap.scene), { recursive: true })
  await writeAtomic(snapFile(dir, snap.scene, snap.id), JSON.stringify(clean, null, 1))
}

/** Deleted snapshots go to trash/ like everything else. */
export async function trashSnapshot(dir: string, scene: string, id: string): Promise<void> {
  const trash = path.join(dir, 'trash')
  await fs.mkdir(trash, { recursive: true })
  try {
    await fs.rename(snapFile(dir, scene, id), await freeName(path.join(trash, `snapshot-${scene}-${id}`)))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}
