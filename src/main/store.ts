// Reads and writes a .galley project folder:
//
//   My Book.galley/
//     project.json            title, settings, binder order
//     manuscript/<id>.json    one file per scene
//     research/<id>.json      glossary entries (characters, places, terms…)
//     research/cases/<id>.json  case files
//     snapshots/<scene>/<id>.json  saved copies of a scene's text
//     trash/<id>.json         scenes and entries that were deleted
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { ID_RE, migrateCase, migrateEntry, migrateProject, migrateScene, migrateSnapshot, type CaseFile, type GlossaryEntry, type ProjectData, type ProjectFile, type SceneFile, type Snapshot, type SnapshotInfo } from '../core/model'
import type { OpenedProject } from '../shared/api'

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

export async function readProjectFolder(dir: string): Promise<OpenedProject> {
  const raw = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'))
  const project = migrateProject(raw)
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
        problems.push(`${ch.title || 'Untitled chapter'}: scene ${ref.id} could not be read (${(e as Error).message})`)
      }
    }
  }
  const entries: Record<string, GlossaryEntry> = {}
  let names: string[] = []
  try {
    names = await fs.readdir(path.join(dir, 'research'))
  } catch {
    /* no glossary yet */
  }
  for (const n of names) {
    const id = n.replace(/\.json$/, '')
    if (!ID_RE.test(id) || !n.endsWith('.json')) continue
    try {
      entries[id] = migrateEntry(JSON.parse(await fs.readFile(path.join(dir, 'research', n), 'utf8')), id)
    } catch (e) {
      problems.push(`Glossary entry ${id} could not be read (${(e as Error).message})`)
    }
  }
  const cases: Record<string, CaseFile> = {}
  let caseNames: string[] = []
  try {
    caseNames = await fs.readdir(path.join(dir, 'research', 'cases'))
  } catch {
    /* no cases yet */
  }
  for (const n of caseNames) {
    const id = n.replace(/\.json$/, '')
    if (!ID_RE.test(id) || !n.endsWith('.json')) continue
    try {
      cases[id] = migrateCase(JSON.parse(await fs.readFile(caseFile(dir, id), 'utf8')), id)
    } catch (e) {
      problems.push(`Case ${id} could not be read (${(e as Error).message})`)
    }
  }
  return { path: dir, project, scenes, entries, cases, problems, unreadable }
}

export async function writeProject(dir: string, project: ProjectFile): Promise<void> {
  const clean = migrateProject(project)
  await writeBookFile(path.join(dir, 'project.json'), JSON.stringify(clean, null, 2))
}

export async function writeScene(dir: string, scene: SceneFile): Promise<void> {
  const clean = migrateScene(scene, scene.id)
  await fs.mkdir(path.join(dir, 'manuscript'), { recursive: true })
  await writeBookFile(sceneFile(dir, scene.id), JSON.stringify(clean, null, 1))
}

export async function writeEntry(dir: string, entry: GlossaryEntry): Promise<void> {
  const clean = migrateEntry(entry, entry.id)
  await fs.mkdir(path.join(dir, 'research'), { recursive: true })
  await writeBookFile(entryFile(dir, entry.id), JSON.stringify(clean, null, 1))
}

export async function writeCase(dir: string, c: CaseFile): Promise<void> {
  const clean = migrateCase(c, c.id)
  await fs.mkdir(path.join(dir, 'research', 'cases'), { recursive: true })
  await writeBookFile(caseFile(dir, c.id), JSON.stringify(clean, null, 1))
}

export async function trashCase(dir: string, id: string): Promise<void> {
  const from = caseFile(dir, id)
  const trash = path.join(dir, 'trash')
  await fs.mkdir(trash, { recursive: true })
  try {
    await fs.rename(from, await freeName(path.join(trash, 'case-' + id)))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

export async function trashEntry(dir: string, id: string): Promise<void> {
  await moveToTrash(entryFile(dir, id), id)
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
