// Keeping a book in a Google Drive, OneDrive, Dropbox or iCloud Drive folder.
//
// Galleywright doesn't talk to any cloud service. A book is a plain folder, so
// putting it inside the folder that the provider's desktop app keeps in sync is
// all it takes for it to be backed up and to show up on the writer's other
// computers. Saving stays local and works offline; the sync app uploads later.
//
// What this file adds on top, for the ways syncing two computers can go wrong:
//   - which sync service a book's folder belongs to, to say so in the app;
//   - "conflict copies": when both computers changed one file before syncing,
//     the sync app keeps both, renaming one (OneDrive adds the computer's name,
//     others add " (1)" or "conflicted copy"). The app would never read those,
//     so they are turned into snapshots (scenes) or put in trash/ (anything
//     else), and the writer is told;
//   - a note in the book folder (open-on/<computer>.json) while a computer has
//     the book open, so another computer opening it can warn first;
//   - which outside changes the MCP server made, so the app can tell an AI
//     assistant's change from one that came from another computer.
// Saving over a file that changed on disk unseen is handled in store.ts.
import { createHash } from 'node:crypto'
import { promises as fs, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ID_RE, migrateCase, migrateEntry, migrateScene, newSnapshot, sceneLabel } from '../core/model'
import { readScene, writeAtomic, writeSnapshot } from './store'

/* ---------- which sync service ---------- */

export type Cloud = 'OneDrive' | 'Google Drive' | 'Dropbox' | 'iCloud Drive'

/**
 * The sync service whose folder holds `dir`, going by the folder names each
 * one's desktop app uses (and OneDrive's own environment variables on Windows).
 * A guess: a renamed folder or another sync app isn't recognised.
 */
export function cloudOf(dir: string, env: NodeJS.ProcessEnv = process.env): Cloud | null {
  const norm = (p: string): string => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
  const d = norm(dir)
  for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    const v = env[k]
    if (v && (d === norm(v) || d.startsWith(norm(v) + '/'))) return 'OneDrive'
  }
  for (const seg of d.split('/')) {
    if (seg === 'onedrive' || seg.startsWith('onedrive - ')) return 'OneDrive'
    if (seg === 'my drive' || seg === 'shared drives' || seg === 'google drive' || seg.startsWith('googledrive-')) return 'Google Drive'
    if (seg === 'dropbox' || seg.startsWith('dropbox (')) return 'Dropbox'
    if (seg === 'iclouddrive' || seg === 'icloud drive' || seg === 'mobile documents') return 'iCloud Drive'
  }
  return null
}

/* ---------- conflict copies ---------- */

export type CopyKind = 'scene' | 'entry' | 'case' | 'project' | 'series'

/**
 * If `name` (a file in `where`) is a sync app's conflict copy of a book file,
 * what it is a copy of. The app's own files are named exactly `<ULID>.json`,
 * `project.json` or `series.json`; a copy keeps that name and adds to it.
 */
export function conflictCopy(name: string, where: 'manuscript' | 'research' | 'cases' | 'root' | 'series-root'): { kind: CopyKind; id: string } | null {
  if (!/\.json$/i.test(name)) return null
  const base = name.replace(/\.json$/i, '')
  if (where === 'root' || where === 'series-root') {
    const own = where === 'root' ? 'project' : 'series'
    if (base.toLowerCase() !== own && base.toLowerCase().startsWith(own) && !/^[a-z]/i.test(base.slice(own.length))) return { kind: own, id: '' }
    return null
  }
  const id = base.slice(0, 26)
  if (base.length <= 26 || !ID_RE.test(id) || /[0-9A-Z]/.test(base[26])) return null
  return { kind: where === 'manuscript' ? 'scene' : where === 'research' ? 'entry' : 'case', id }
}

async function list(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir)
  } catch {
    return []
  }
}

async function freeName(base: string): Promise<string> {
  for (let i = 1; ; i++) {
    const p = base.replace(/\.json$/i, '') + (i === 1 ? '' : '-' + i) + '.json'
    try {
      await fs.access(p)
    } catch {
      return p
    }
  }
}

/** Move a file into `root`/trash/, keeping its name (made unique). */
async function toTrash(file: string, root: string): Promise<string> {
  await fs.mkdir(path.join(root, 'trash'), { recursive: true })
  const to = await freeName(path.join(root, 'trash', 'conflict-' + path.basename(file)))
  await fs.rename(file, to)
  return to
}

const same = async (a: string, text: string): Promise<boolean> => {
  try {
    return (await fs.readFile(a, 'utf8')) === text
  } catch {
    return false
  }
}

/**
 * Find the sync app's conflict copies in a book folder (and its series folder)
 * and deal with each: a copy that matches the file it copies is put in trash/
 * silently; a scene's copy becomes a snapshot of that scene; anything else is
 * put in trash/ under its own name. A copy that can't be read yet (still
 * downloading) is left for next time. Returns what to tell the writer.
 */
export async function settleConflictCopies(dir: string, sdir?: string | null): Promise<string[]> {
  const places: [string, string, 'manuscript' | 'research' | 'cases' | 'root' | 'series-root'][] = [
    [dir, path.join(dir, 'manuscript'), 'manuscript'],
    [dir, path.join(dir, 'research'), 'research'],
    [dir, path.join(dir, 'research', 'cases'), 'cases'],
    [dir, dir, 'root']
  ]
  if (sdir) places.push([sdir, path.join(sdir, 'research'), 'research'], [sdir, path.join(sdir, 'research', 'cases'), 'cases'], [sdir, sdir, 'series-root'])
  const scenes: string[] = []
  const kept: string[] = []
  for (const [root, folder, where] of places) {
    for (const name of await list(folder)) {
      const c = conflictCopy(name, where)
      if (!c) continue
      const file = path.join(folder, name)
      let text: string
      let raw: unknown
      try {
        text = await fs.readFile(file, 'utf8')
        raw = JSON.parse(text)
      } catch {
        continue // not all there yet, or not a book file after all
      }
      const original = c.kind === 'project' ? path.join(root, 'project.json') : c.kind === 'series' ? path.join(root, 'series.json') : path.join(folder, c.id + '.json')
      if (await same(original, text)) {
        await toTrash(file, root)
        continue
      }
      if (c.kind === 'scene') {
        const scene = migrateScene(raw, c.id)
        const now = await readScene(root, c.id)
        await writeSnapshot(root, newSnapshot(scene, 'Conflict copy from your sync app (this scene was changed on two computers before they synced)'))
        await toTrash(file, root)
        scenes.push(`“${now?.title || scene.title || sceneLabel(scene, 0)}”`)
        continue
      }
      try {
        if (c.kind === 'entry') migrateEntry(raw, c.id)
        if (c.kind === 'case') migrateCase(raw, c.id)
      } catch {
        continue
      }
      const to = await toTrash(file, root)
      kept.push(path.relative(path.dirname(root), to).split(path.sep).join('/'))
    }
  }
  const out: string[] = []
  if (scenes.length)
    out.push(`Your sync app found ${scenes.length === 1 ? 'a scene' : `${scenes.length} scenes`} changed on two computers before they synced: ${scenes.join(', ')}. The other computer’s version is in each scene’s Snapshots, to compare and take from.`)
  if (kept.length) out.push(`Your sync app kept ${kept.length === 1 ? 'a second copy' : 'second copies'} of book files changed on two computers. They are in the trash folder, untouched: ${kept.join(', ')}.`)
  return out
}

/* ---------- open on another computer ---------- */

export const OPEN_DIR = 'open-on'
/** A note older than this is from a computer that closed without tidying up (or is asleep). */
const FRESH_MS = 6 * 60 * 1000
const BEAT_MS = 2 * 60 * 1000

const computer = (): string => os.hostname() || 'This computer'
const noteName = (host: string): string => host.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) + '.json'

/**
 * Leave a note in the book folder saying this computer has the book open, and
 * renew it every two minutes until the returned function is called.
 */
export function markOpen(dir: string): () => void {
  const file = path.join(dir, OPEN_DIR, noteName(computer()))
  const since = new Date().toISOString()
  let stopped = false
  const beat = async (): Promise<void> => {
    try {
      if (stopped) return
      await fs.mkdir(path.dirname(file), { recursive: true })
      if (stopped) return
      await writeAtomic(file, JSON.stringify({ computer: computer(), since, seen: new Date().toISOString() }))
      if (stopped) rmSync(file, { force: true })
    } catch {
      /* a read-only or vanished folder: the note is only a courtesy */
    }
  }
  void beat()
  const t = setInterval(() => void beat(), BEAT_MS)
  t.unref?.()
  // Synchronous, so it finishes even while the app is quitting.
  return () => {
    stopped = true
    clearInterval(t)
    try {
      rmSync(file, { force: true })
    } catch {
      /* left behind: it goes stale in a few minutes */
    }
  }
}

/** Other computers that have this book open now, going by their notes. */
export async function openElsewhere(dir: string, nowMs = Date.now()): Promise<{ computer: string; minutes: number }[]> {
  const out: { computer: string; minutes: number }[] = []
  const me = noteName(computer())
  for (const n of await list(path.join(dir, OPEN_DIR))) {
    if (n === me || !n.endsWith('.json')) continue
    try {
      const o = JSON.parse(await fs.readFile(path.join(dir, OPEN_DIR, n), 'utf8')) as { computer?: unknown; seen?: unknown }
      const seen = Date.parse(String(o.seen))
      // A sync app's copy of this computer's own note isn't another computer.
      if (!Number.isFinite(seen) || nowMs - seen > FRESH_MS || o.computer === computer()) continue
      out.push({ computer: typeof o.computer === 'string' && o.computer ? o.computer.slice(0, 60) : n.replace(/\.json$/, ''), minutes: Math.max(0, Math.round((nowMs - seen) / 60000)) })
    } catch {
      /* half-synced */
    }
  }
  return out
}

export const openElsewhereMessage = (who: { computer: string; minutes: number }[]): string =>
  `This book is also open on ${who.map((w) => w.computer).join(' and ')} (seen ${who[0].minutes < 1 ? 'just now' : `${who[0].minutes} min ago`}). Writing on two computers at once can leave two versions of a scene; close it there first, or let it sync before you switch.`

/* ---------- which outside changes an AI assistant made ---------- */

const JOURNAL = 'assistant-writes.txt'
const digest = (file: string, data: string): string => createHash('sha256').update(path.resolve(file)).update('\0').update(data).digest('base64').slice(0, 24)

/** The MCP server notes each file it writes here (in the app's data folder, on this computer only). */
export async function noteAssistantWrite(dataDir: string, file: string, data: string): Promise<void> {
  const j = path.join(dataDir, JOURNAL)
  try {
    await fs.mkdir(dataDir, { recursive: true })
    await fs.appendFile(j, digest(file, data) + '\n')
    const st = await fs.stat(j)
    if (st.size > 64 * 1024) {
      const lines = (await fs.readFile(j, 'utf8')).trim().split('\n')
      await writeAtomic(j, lines.slice(-500).join('\n') + '\n')
    }
  } catch {
    /* only used to name who changed a file */
  }
}

/** Whether the MCP server wrote exactly this to `file`. */
export async function wasAssistantWrite(dataDir: string, file: string, data: string): Promise<boolean> {
  try {
    return (await fs.readFile(path.join(dataDir, JOURNAL), 'utf8')).includes(digest(file, data) + '\n')
  } catch {
    return false
  }
}
