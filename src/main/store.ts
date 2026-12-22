// Reads and writes a .galley project folder:
//
//   My Book.galley/
//     project.json            title, settings, binder order
//     images/<id>.<ext>       pictures used in the text, chapter openings and the cover
//     manuscript/<id>.json    one file per scene
//     research/<id>.json      glossary entries (characters, places, terms…)
//     research/cases/<id>.json  case files
//     research/timeline/<id>.json  story timeline events
//     snapshots/<scene>/<id>.json  saved copies of a scene's text
//     planning/<chapter>.json  a chapter's plan (and _book.json, the book's); never printed
//     trash/<id>.json         scenes and entries that were deleted (cases, events and more: see listTrash)
//
// A book in a series also reads and writes its series folder (see SeriesFile in
// core/model.ts): shared glossary lists' entries and shared case files live
// there, so every book in the series sees the same ones.
import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import { IMAGE_RE, numbering, sniffImage } from '../core/model'
import {
  ID_RE,
  migrateCase,
  migrateEntry,
  migrateEvent,
  migrateProject,
  migrateScene,
  migrateSeries,
  migrateSnapshot,
  newId,
  newSeries,
  type CaseFile,
  type GlossaryEntry,
  type GlossaryList,
  type ProjectData,
  type ProjectFile,
  type SceneFile,
  type SeriesFile,
  type SeriesView,
  type Snapshot,
  type SnapshotInfo,
  type TimelineEvent
} from '../core/model'
import type { OpenedProject } from '../shared/api'
import { isPlanId, migratePlan, type PlanDoc } from '../core/planning'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let tmpSeq = 0

/**
 * Called with each book file's path and new contents just before it is written.
 * The app uses it to tell its own saves from changes another program made.
 */
let onWrite: ((file: string, data: string) => void) | null = null
export const setWriteHook = (f: typeof onWrite): void => void (onWrite = f)
const writeBookFile = async (file: string, data: string): Promise<void> => {
  onWrite?.(file, data)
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

const eventFile = (root: string, id: string): string => {
  if (!ID_RE.test(id)) throw new Error('Bad timeline event id')
  return path.join(root, 'research', 'timeline', id + '.json')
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
  for (const e of Object.values(data.events || {})) await writeEvent(dir, e)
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
      entries[id] = migrateEntry(JSON.parse(await fs.readFile(path.join(root, 'research', n), 'utf8')), id)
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
      cases[id] = migrateCase(JSON.parse(await fs.readFile(caseFile(root, id), 'utf8')), id)
    } catch (e) {
      problems.push(`${where}case ${id} could not be read (${(e as Error).message})`)
    }
  }
  return cases
}

/** Timeline events belong to the book alone, never to its series. */
async function readEventsIn(root: string, problems: string[]): Promise<Record<string, TimelineEvent>> {
  const events: Record<string, TimelineEvent> = {}
  let names: string[] = []
  try {
    names = await fs.readdir(path.join(root, 'research', 'timeline'))
  } catch {
    /* no timeline yet */
  }
  for (const n of names) {
    const id = n.replace(/\.json$/, '')
    if (!ID_RE.test(id) || !n.endsWith('.json')) continue
    try {
      events[id] = migrateEvent(JSON.parse(await fs.readFile(eventFile(root, id), 'utf8')), id)
    } catch (e) {
      problems.push(`timeline event ${id} could not be read (${(e as Error).message})`)
    }
  }
  return events
}

export async function readProjectFolder(dir: string): Promise<OpenedProject> {
  const { project, sdir, series, problem } = await readBookProject(dir)
  const scenes: Record<string, SceneFile> = {}
  const unreadable: Record<string, string> = {}
  const problems: string[] = []
  for (const ch of project.binder) {
    for (const ref of ch.scenes) {
      try {
        const s = JSON.parse(await fs.readFile(sceneFile(dir, ref.id), 'utf8'))
        scenes[ref.id] = migrateScene(s, ref.id)
      } catch (e) {
        unreadable[ref.id] = (e as Error).message
        problems.push(`${ch.title.trim() || (ch.kind === 'chapter' ? `Chapter ${numbering(project.binder, project.settings.partRestart).get(ch.id)}` : 'Untitled section')}: scene ${ref.id} could not be read (${(e as Error).message})`)
      }
    }
  }
  const entries = await readEntriesIn(dir, problems, '')
  const cases = await readCasesIn(dir, problems, '')
  const events = await readEventsIn(dir, problems)
  for (const c of Object.values(cases)) delete c.series
  if (series && sdir) {
    // Only entries of the series' own lists: anything else in its folder was
    // left by a list that was since made book-only again in another book.
    const shared = new Set(series.glossaries.map((g) => g.id))
    for (const e of Object.values(await readEntriesIn(sdir, problems, 'Series: '))) if (shared.has(e.list)) entries[e.id] = e
    for (const c of Object.values(await readCasesIn(sdir, problems, 'Series: '))) cases[c.id] = { ...c, series: true }
  }
  if (problem) problems.push(problem)
  return { path: dir, project, scenes, entries, cases, events, problems, unreadable, series: seriesView(sdir, series, problem) }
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

/* ---------- network folders ---------- */

// A book's series link (project.json, or a backup's description) is only text,
// so a book or backup made by someone else could point it at their own server,
// e.g. \\server\share\X.series. Reaching such a path makes Windows connect to
// that server and sign in to it as the writer. So a series on a network share is
// followed only on a share the writer chose on this computer: one they picked a
// series or a book in, or opened a book from. The shares are kept in
// trusted-network-folders.json in the app's data folder, which the AI apps'
// server reads too.

/** The \\server\share part of a network path ('\\server\share' style, either slash), lower case; null for a local path. */
export function networkShare(p: string): string | null {
  const s = String(p).replace(/\//g, '\\')
  if (!s.startsWith('\\\\')) return null
  // \\?\UNC\server\share and \\.\UNC\server\share are the long forms of \\server\share.
  const rest = s.replace(/^\\\\[?.]\\UNC\\/i, '\\\\').slice(2).split('\\').filter(Boolean)
  // \\?\C:\… is a long local path, not a network one.
  if (/^\\\\[?.]\\[a-z]:(\\|$)/i.test(s)) return null
  // Any other \\?\ or \\.\ path is a device path: treated as its own "share", never trusted by default.
  return '\\\\' + rest.slice(0, 2).join('\\').toLowerCase()
}

const trustedShares = new Set<string>()
let trustFile: string | null = null

/** Where the trusted shares are kept; reads the list. Call once at start. */
export function useTrustFile(file: string): void {
  trustFile = file
  readTrusted()
}
function readTrusted(): void {
  if (!trustFile) return
  try {
    const list = JSON.parse(readFileSync(trustFile, 'utf8'))
    if (Array.isArray(list)) for (const v of list) if (typeof v === 'string' && networkShare(v) === v) trustedShares.add(v)
  } catch {
    /* none yet */
  }
}

/** The writer chose this folder (or a book in it): its network share, if it is on one, may be followed from now on. */
export async function trustFolder(p: string): Promise<void> {
  const share = networkShare(p)
  if (!share || trustedShares.has(share)) return
  trustedShares.add(share)
  if (trustFile) {
    await fs.mkdir(path.dirname(trustFile), { recursive: true }).catch(() => undefined)
    await writeAtomic(trustFile, JSON.stringify([...trustedShares].sort(), null, 1)).catch(() => undefined)
  }
}

/** Throws for a series folder on a network share the writer hasn't chosen on this computer. */
export function assertSeriesAllowed(sdir: string): void {
  const share = networkShare(sdir)
  // The app may have trusted it since this process read the list (the AI apps' server runs apart from the app).
  if (share && !trustedShares.has(share)) readTrusted()
  if (share && !trustedShares.has(share))
    throw new Error(
      `This book’s series is on a network folder (${share}) that you haven’t chosen on this computer, so it wasn’t opened. If it is your series, choose it again from Series. Until then this book shows only its own lists and cases.`
    )
}

/**
 * The folder of another book in a series, from its row in series.json. That row
 * is only text too, so a series someone else made can't send the app to a
 * server the writer never chose.
 */
export function seriesBookDir(sdir: string, rel: string): string {
  const target = path.resolve(sdir, rel)
  for (const p of [rel, target]) {
    const share = networkShare(p)
    if (share && !trustedShares.has(share)) readTrusted()
    if (share && !trustedShares.has(share))
      throw new Error(`That book is on a network folder (${share}) that you haven’t chosen on this computer, so it wasn’t opened. If it is your book, open it with Open book….`)
  }
  return target
}

export async function readSeries(sdir: string): Promise<SeriesFile> {
  let text: string
  assertSeriesAllowed(sdir)
  try {
    text = await fs.readFile(path.join(sdir, 'series.json'), 'utf8')
  } catch {
    throw new Error(`The series folder isn’t at ${sdir} any more. If you moved or renamed it, find it again from Series. Until then this book shows only its own lists and cases.`)
  }
  return migrateSeries(JSON.parse(text))
}

export async function writeSeries(sdir: string, s: SeriesFile): Promise<void> {
  assertSeriesAllowed(sdir)
  const clean = migrateSeries(s)
  await writeBookFile(path.join(sdir, 'series.json'), JSON.stringify(clean, null, 2))
}

export async function isSeriesFolder(dir: string): Promise<boolean> {
  try {
    assertSeriesAllowed(dir)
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
  const project = migrateProject(JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8')))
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

/** The window now knows of these shared lists: another book added or removed one while this one is open. */
export const noteSeriesLists = (dir: string, lists: { id: string }[]): void => void knownSeriesLists.set(path.resolve(dir), new Set(lists.map((g) => g.id)))

/**
 * The series of a book, if it has one that can be read now. With `needed`, a
 * series that is linked but can't be read is an error: something shared is
 * being saved, and putting it in the book's folder instead would hide it
 * behind the series' older copy as soon as the series is back.
 */
async function bookSeries(dir: string, needed?: (own: Set<string>) => boolean): Promise<{ sdir: string; series: SeriesFile } | null> {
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
  } catch (e) {
    if (needed?.(new Set(project.glossaries.map((g) => g.id)))) throw e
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
    await writeBookFile(entryFile(to, id), JSON.stringify(e, null, 1))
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

/** What leaving a series copied into the book. */
export interface LeaveResult {
  lists: number
  entries: number
  cases: number
  /** Set when the book left but something about the series folder couldn't be done. */
  warning?: string
}

/**
 * Take a book out of its series. The book keeps its own copy of everything it
 * was using from the series: the shared lists and their entries, the shared
 * cases, and the series plot and threads (as `leftSeries` in project.json).
 * The series folder keeps its originals for the other books; only this book's
 * row in series.json goes.
 *
 * Copies get new ids. With the old ones, joining the series again would make
 * the book's copy and the series' original the same entry or case, and saving
 * one would put the other in the trash.
 */
export async function leaveSeries(dir: string): Promise<LeaveResult> {
  const project = migrateProject(JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8')))
  const sdir = seriesDirOf(dir, project)
  if (!sdir) throw new Error('This book isn’t in a series')
  let series: SeriesFile | null = null
  try {
    series = await readSeries(sdir)
  } catch {
    // The folder is gone or unreadable: there is nothing to copy, so only the link goes.
  }
  const own = project.glossaries.filter((g) => !g.series)
  const result: LeaveResult = { lists: 0, entries: 0, cases: 0 }
  const copies: GlossaryList[] = []
  const written: string[] = []
  let left = project.leftSeries
  try {
    if (series) {
      const problems: string[] = []
      const entries = await readEntriesIn(sdir, problems, '')
      const cases = await readCasesIn(sdir, problems, '')
      // Leaving must not lose anything: stop before changing a file if a shared one can't be read.
      if (problems.length) throw new Error(`Some of the series’ files couldn’t be read, so the book hasn’t left yet: ${problems.join('; ')}`)
      const ownIds = new Set(own.map((g) => g.id))
      const listFor = new Map<string, string>()
      for (const g of series.glossaries) {
        if (ownIds.has(g.id)) {
          listFor.set(g.id, g.id)
          continue
        }
        const id = newId()
        listFor.set(g.id, id)
        copies.push({ id, name: g.name })
      }
      const entryFor = new Map<string, string>()
      for (const e of Object.values(entries)) {
        const list = listFor.get(e.list)
        if (!list) continue // left by a list that is no longer shared
        const id = newId()
        entryFor.set(e.id, id)
        const copy = migrateEntry({ ...e, id, list, aliases: [...e.aliases] }, id)
        await fs.mkdir(path.join(dir, 'research'), { recursive: true })
        const f = entryFile(dir, id)
        await writeBookFile(f, JSON.stringify(copy, null, 1))
        written.push(f)
        result.entries++
      }
      for (const c of Object.values(cases)) {
        const id = newId()
        const copy = migrateCase({ ...JSON.parse(JSON.stringify(c)), id }, id)
        delete copy.series
        copy.suspects = copy.suspects.map((x) => ({ ...x, entry: entryFor.get(x.entry) ?? x.entry }))
        await fs.mkdir(path.join(dir, 'research', 'cases'), { recursive: true })
        const f = caseFile(dir, id)
        await writeBookFile(f, JSON.stringify(copy, null, 1))
        written.push(f)
        result.cases++
      }
      result.lists = copies.length
      left = {
        title: series.title,
        number: project.series!.number,
        arc: series.arc,
        threads: series.threads.map((t) => ({ ...t })),
        books: series.books.map((b) => ({ id: b.id, title: b.title, number: b.number })),
        left: new Date().toISOString()
      }
    }
    const next: ProjectFile = { ...project, glossaries: [...copies, ...own], ...(left ? { leftSeries: left } : {}) }
    delete next.series
    await writeProject(dir, next)
  } catch (e) {
    // Undo the copies, so a book that didn't leave doesn't hold stray files.
    for (const f of written) await fs.rm(f, { force: true }).catch(() => undefined)
    throw e
  }
  knownSeriesLists.set(path.resolve(dir), new Set())
  if (!series) return { ...result, warning: 'The series folder couldn’t be found, so nothing was copied from it.' }
  try {
    const now = await readSeries(sdir)
    const books = now.books.filter((b) => b.id !== project.id && path.resolve(sdir, b.path) !== path.resolve(dir))
    if (books.length !== now.books.length) await writeSeries(sdir, { ...now, books, updated: new Date().toISOString() })
  } catch (e) {
    result.warning = `The book left, but it is still listed in the series’ books (${(e as Error).message}).`
  }
  return result
}

export async function writeScene(dir: string, scene: SceneFile): Promise<void> {
  const clean = migrateScene(scene, scene.id)
  await fs.mkdir(path.join(dir, 'manuscript'), { recursive: true })
  await writeBookFile(sceneFile(dir, scene.id), JSON.stringify(clean, null, 1))
}

/** An entry is saved in the series folder when its list is shared, otherwise in the book. */
export async function writeEntry(dir: string, entry: GlossaryEntry): Promise<void> {
  const clean = migrateEntry(entry, entry.id)
  const b = await bookSeries(dir, (own) => !own.has(clean.list) && !!knownSeriesLists.get(path.resolve(dir))?.has(clean.list))
  const root = b && b.series.glossaries.some((g) => g.id === clean.list) ? b.sdir : dir
  await fs.mkdir(path.join(root, 'research'), { recursive: true })
  await writeBookFile(entryFile(root, entry.id), JSON.stringify(clean, null, 1))
  if (b) await dropStale(entryFile(root === dir ? b.sdir : dir, entry.id), root === dir ? b.sdir : dir, entry.id)
}

/** A case marked `series` is saved in the series folder, otherwise in the book. */
export async function writeCase(dir: string, c: CaseFile): Promise<void> {
  const clean = migrateCase(c, c.id)
  const b = await bookSeries(dir, () => !!clean.series)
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

export async function writeEvent(dir: string, e: TimelineEvent): Promise<void> {
  const clean = migrateEvent(e, e.id)
  await fs.mkdir(path.join(dir, 'research', 'timeline'), { recursive: true })
  await writeBookFile(eventFile(dir, e.id), JSON.stringify(clean, null, 1))
}

/** A deleted event goes to the book's trash/ as event-<id>.json. */
export async function trashEvent(dir: string, id: string): Promise<void> {
  const from = eventFile(dir, id)
  const trash = path.join(dir, 'trash')
  try {
    await fs.access(from)
  } catch {
    return
  }
  await fs.mkdir(trash, { recursive: true })
  try {
    await fs.rename(from, await freeName(path.join(trash, 'event-' + id)))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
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
    return migrateScene(JSON.parse(await fs.readFile(sceneFile(dir, id), 'utf8')), id)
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

/* ---------- pictures ---------- */

/** Largest picture the app takes: big enough for a full-page map at print resolution. */
export const MAX_IMAGE = 25 * 1024 * 1024

/** Copy a picture into the book's images folder under a new name. Returns that name. */
export async function addImage(dir: string, bytes: Uint8Array): Promise<string> {
  if (bytes.length > MAX_IMAGE) throw new Error('That picture is over 25 MB. Save a smaller copy and try again.')
  const kind = sniffImage(bytes)
  if (!kind) throw new Error('That isn’t a picture the app can use. Use a PNG, JPEG, GIF or WebP file.')
  const name = `${newId()}.${kind}`
  await fs.mkdir(path.join(dir, 'images'), { recursive: true })
  await writeAtomic(path.join(dir, 'images', name), bytes)
  return name
}

/** Every picture in the book's images folder. Files with other names are left alone. */
export async function listImages(dir: string): Promise<{ name: string; data: Uint8Array }[]> {
  let names: string[]
  try {
    names = await fs.readdir(path.join(dir, 'images'))
  } catch {
    return []
  }
  const out: { name: string; data: Uint8Array }[] = []
  for (const name of names.filter((n) => IMAGE_RE.test(n)).sort()) {
    try {
      const data = new Uint8Array(await fs.readFile(path.join(dir, 'images', name)))
      if (data.length <= MAX_IMAGE && sniffImage(data)) out.push({ name, data })
    } catch {
      // A picture that can't be read shows as missing; the text still opens.
    }
  }
  return out
}

/* ---------- planning ---------- */

const planFile = (root: string, id: string): string => {
  if (!isPlanId(id)) throw new Error('Bad plan id')
  return path.join(root, 'planning', id + '.json')
}

/** Plan files that couldn't be read. Nobody has seen what is in them, so a save over one keeps a copy first. */
const unreadPlans = new Set<string>()

/** Every chapter plan and the book plan (planning/<id>.json). One that can't be read is left out and left alone. */
export async function readPlans(dir: string, problems: string[] = []): Promise<Record<string, PlanDoc>> {
  const out: Record<string, PlanDoc> = {}
  let names: string[] = []
  try {
    names = await fs.readdir(path.join(dir, 'planning'))
  } catch {
    return out // no plans yet
  }
  for (const n of names) {
    const id = n.replace(/\.json$/, '')
    if (!n.endsWith('.json') || !isPlanId(id)) continue
    try {
      out[id] = migratePlan(JSON.parse(await fs.readFile(planFile(dir, id), 'utf8')), id)
      unreadPlans.delete(path.resolve(planFile(dir, id)))
    } catch (e) {
      unreadPlans.add(path.resolve(planFile(dir, id)))
      problems.push(`plan ${id} could not be read (${(e as Error).message})`)
    }
  }
  return out
}

export async function writePlan(dir: string, p: PlanDoc): Promise<void> {
  await assertBook(dir)
  const clean = migratePlan(p, p.id)
  await fs.mkdir(path.join(dir, 'planning'), { recursive: true })
  const file = planFile(dir, clean.id)
  if (unreadPlans.has(path.resolve(file))) {
    const trash = path.join(dir, 'trash')
    await fs.mkdir(trash, { recursive: true })
    try {
      await fs.copyFile(file, await freeName(path.join(trash, `plan-${clean.id}-unreadable`)))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    unreadPlans.delete(path.resolve(file))
  }
  await writeBookFile(file, JSON.stringify(clean, null, 1))
}

/* ---------- planning items in the trash ---------- */

export type CaseRows = 'suspects' | 'evidence' | 'clues' | 'questions' | 'timeline'
export const CASE_ROWS: CaseRows[] = ['suspects', 'evidence', 'clues', 'questions', 'timeline']

/** A planning item in a trash/ folder that can be put back. */
export type TrashItem = {
  /** Its file's name in the trash folder, without ".json". */
  ref: string
  file: string
  /** It is in the series' trash: it was shared, and goes back to every book. */
  series: boolean
  /** About when it was put there. */
  at: string
} & (
  | { kind: 'entry'; value: GlossaryEntry }
  | { kind: 'case'; value: CaseFile }
  | { kind: 'event'; value: TimelineEvent }
  | { kind: 'row'; caseId: string; rows: CaseRows; value: Record<string, unknown> & { id: string } }
  | { kind: 'plan'; value: PlanDoc }
)

async function trashJson(root: string, base: string, value: unknown): Promise<void> {
  const trash = path.join(root, 'trash')
  await fs.mkdir(trash, { recursive: true })
  await writeAtomic(await freeName(path.join(trash, base)), JSON.stringify(value, null, 1))
}

/** Keep a row that is about to be taken out of a case, in the trash of the folder that holds the case. */
export async function trashCaseRow(dir: string, c: CaseFile, rows: CaseRows, row: { id: string }): Promise<void> {
  const b = c.series ? await bookSeries(dir, () => true) : null
  await trashJson(b ? b.sdir : dir, `row-${c.id}-${row.id}`, { case: c.id, rows, row })
}

/** Keep a copy of a plan as it is, before its document is replaced or edited. */
export async function trashPlanCopy(dir: string, p: PlanDoc): Promise<void> {
  await trashJson(dir, `plan-${p.id}.${new Date().toISOString().replace(/[:.]/g, '-')}`, p)
}

const TRASH_ID = '[0-9A-HJKMNP-TV-Z]{26}'
const TRASH_ITEM_RE = new RegExp(`^(event-|case-)?(${TRASH_ID})(?:-\\d+)?$`)
const TRASH_ROW_RE = new RegExp(`^row-(${TRASH_ID})-(.+)$`)
const TRASH_PLAN_RE = /^plan-([A-Za-z0-9_-]{1,64})\.[\dTZ-]+$/

/**
 * Glossary entries, cases, case rows, timeline events and earlier plans in the
 * book's trash and its series', newest first. Deleted scenes, snapshots and
 * copies of damaged files are there too, and are left out.
 */
export async function listTrash(dir: string): Promise<TrashItem[]> {
  const out: TrashItem[] = []
  const b = await bookSeries(dir)
  for (const root of b ? [dir, b.sdir] : [dir]) {
    const trash = path.join(root, 'trash')
    for (const n of await fs.readdir(trash).catch(() => [] as string[])) {
      if (!n.endsWith('.json')) continue
      const ref = n.slice(0, -5)
      const item = TRASH_ITEM_RE.exec(ref)
      const row = TRASH_ROW_RE.exec(ref)
      const plan = TRASH_PLAN_RE.exec(ref)
      if (!item && !row && !plan) continue
      const file = path.join(trash, n)
      try {
        const raw = JSON.parse(await fs.readFile(file, 'utf8'))
        // Moving a file there changes its ctime, not its mtime.
        const base = { ref, file, series: root !== dir, at: (await fs.stat(file)).ctime.toISOString() }
        if (plan) out.push({ ...base, kind: 'plan', value: migratePlan(raw, plan[1]) })
        else if (row) {
          if (CASE_ROWS.includes(raw?.rows) && typeof raw.row?.id === 'string') out.push({ ...base, kind: 'row', caseId: row[1], rows: raw.rows, value: raw.row })
        } else if (item![1] === 'event-') out.push({ ...base, kind: 'event', value: migrateEvent(raw, item![2]) })
        else if (item![1] === 'case-') out.push({ ...base, kind: 'case', value: { ...migrateCase(raw, item![2]), series: base.series || undefined } })
        // Scenes are kept under a bare id too; only entries belong to a list.
        else if (typeof raw?.list === 'string') out.push({ ...base, kind: 'entry', value: migrateEntry(raw, item![2]) })
      } catch {
        /* damaged or half-synced: left where it is */
      }
    }
  }
  return out.sort((x, y) => y.at.localeCompare(x.at) || y.ref.localeCompare(x.ref))
}
