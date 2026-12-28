// One scene open on the phone: what its file held when it was read, what has
// been typed since, and saving. The book's folder is usually kept in step with
// a computer by some sync app, so the file can change at any moment. Nothing is
// ever written over a version this phone hasn't seen: when both sides changed
// the text, both are kept, one as the scene and the other in its snapshots,
// where the desktop app shows it.
import { migrateScene, newId, newSnapshot, type DocJSON, type SceneFile } from '../core/model'
import type { Files } from './files'

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'clash' | 'failed'

/** Text typed but not known to be in the file yet, kept in the app's own storage in case the app is closed. */
export interface Draft {
  base: string
  doc: DocJSON
}
export interface Drafts {
  get(key: string): Draft | null
  set(key: string, d: Draft): void
  drop(key: string): void
}

export interface SessionEvents {
  state(s: SaveState, why?: string): void
  /** The text was replaced by what another device wrote. */
  replaced(scene: SceneFile): void
  /** Both sides changed the text. Answer with settle(). */
  clash(theirs: SceneFile): void
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
export const scenePath = (id: string): string => `manuscript/${id}.json`

export class SceneSession {
  scene: SceneFile
  /** The file's exact text as last read or written here. */
  private base: string
  private baseDoc: DocJSON
  private raw: Record<string, unknown>
  private dirty = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private firstEdit = 0
  private queue: Promise<void> = Promise.resolve()
  private theirs: { text: string; scene: SceneFile } | null = null
  private closed = false

  private constructor(
    private files: Files,
    private drafts: Drafts,
    private book: string,
    readonly id: string,
    text: string,
    private on: SessionEvents,
    private delay: number
  ) {
    this.base = text
    this.raw = JSON.parse(text)
    this.scene = migrateScene(this.raw, id)
    this.baseDoc = this.scene.doc
  }

  /** Read a scene. Anything typed earlier that never reached the file is put back. */
  static async open(files: Files, drafts: Drafts, book: string, id: string, on: SessionEvents, delay = 1200): Promise<SceneSession> {
    const [text] = await files.read(book, [scenePath(id)])
    if (text === null) throw new Error('This scene’s file isn’t in the book folder. It may still be syncing.')
    const s = new SceneSession(files, drafts, book, id, text, on, delay)
    const d = drafts.get(s.key)
    if (d) {
      // The draft was typed over `base`. If the file has moved on, saving finds the clash.
      s.base = d.base
      s.raw = JSON.parse(d.base)
      const was = migrateScene(s.raw, id)
      s.baseDoc = was.doc
      s.scene = { ...was, doc: d.doc }
      s.dirty = true
    }
    return s
  }

  private get key(): string {
    return `${this.book}|${this.id}`
  }
  get unsaved(): boolean {
    return this.dirty
  }
  get clashing(): boolean {
    return !!this.theirs
  }

  edit(doc: DocJSON, opts: { started?: boolean } = {}): void {
    if (this.closed) return
    this.scene = { ...this.scene, doc, updated: new Date().toISOString(), ...(opts.started && this.scene.status === 'outline' ? { status: 'draft' as const } : {}) }
    this.dirty = true
    if (this.theirs) return
    this.on.state('unsaved')
    const now = Date.now()
    this.firstEdit ||= now
    clearTimeout(this.timer)
    // A pause in the typing saves; so does typing for ten seconds without one.
    this.timer = setTimeout(() => void this.save(), Math.max(0, Math.min(this.delay, this.firstEdit + 10_000 - now)))
  }

  /** Keep what is typed in the app's own storage, at once: Android may stop the app before a save ends. */
  keep(): void {
    if (this.dirty && !this.theirs) this.drafts.set(this.key, { base: this.base, doc: this.scene.doc })
  }

  save(): Promise<void> {
    clearTimeout(this.timer)
    this.firstEdit = 0
    return this.run(() => this.write())
  }

  /** See if another device changed the file, e.g. on coming back to the app. */
  check(): Promise<void> {
    return this.run(async () => {
      if (this.theirs) return
      if (this.dirty) return this.write()
      const [text] = await this.files.read(this.book, [scenePath(this.id)])
      if (text === null || text === this.base || this.dirty || this.closed) return
      const next = this.parse(text)
      if (next) this.take(text, next)
    })
  }

  /** Save, then stop. False if something is still not in the file. */
  async close(): Promise<boolean> {
    if (this.dirty) {
      this.keep()
      await this.save()
    } else await this.queue
    if (this.dirty) return false
    this.closed = true
    return true
  }

  /** Stop now, leaving what isn't saved as a draft for the next time the scene is opened. */
  abandon(): void {
    this.keep()
    clearTimeout(this.timer)
    this.closed = true
  }

  /** After a clash: keep this phone's text or the other one as the scene. The one not chosen stays in the snapshots. */
  settle(keep: 'mine' | 'theirs'): Promise<void> {
    return this.run(async () => {
      const t = this.theirs
      if (!t) return
      if (keep === 'theirs') {
        this.theirs = null
        this.take(t.text, t.scene)
        return
      }
      await this.snapshot(t.scene, 'From the other device')
      this.theirs = null
      this.rebase(t.text, t.scene)
      this.dirty = true
      await this.write()
    })
  }

  private run(f: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(f).catch((e: unknown) => {
      this.keep()
      this.on.state(this.theirs ? 'clash' : 'failed', (e as Error).message)
    })
    return this.queue
  }

  private parse(text: string): SceneFile | null {
    try {
      const raw = JSON.parse(text)
      // An empty or half-synced file must never pass for an empty scene.
      return raw?.doc?.type === 'doc' ? migrateScene(raw, this.id) : null
    } catch {
      return null
    }
  }

  private async write(): Promise<void> {
    if (!this.dirty || this.theirs) return
    this.on.state('saving')
    for (let tries = 0; tries < 4; tries++) {
      const doc = this.scene.doc
      // Fields this version doesn't know are written back as they were.
      const text = JSON.stringify({ ...this.raw, ...this.scene }, null, 1)
      const r = await this.files.save(this.book, scenePath(this.id), text, this.base)
      if (r.ok) {
        this.base = text
        this.raw = JSON.parse(text)
        this.baseDoc = doc
        this.dirty = this.scene.doc !== doc
        if (this.dirty) {
          this.keep()
          this.edit(this.scene.doc)
        } else {
          this.drafts.drop(this.key)
          this.on.state('saved')
        }
        return
      }
      if (r.current === null) throw new Error('The scene’s file isn’t in the book folder any more. Your text is kept in this app.')
      const theirs = this.parse(r.current)
      if (!theirs) throw new Error('The scene’s file can’t be read right now. It may still be syncing. Your text is kept in this app.')
      if (same(theirs.doc, this.baseDoc) || same(theirs.doc, this.scene.doc)) {
        // Only its title, status or notes changed there: take those, with this text.
        this.rebase(r.current, theirs)
        continue
      }
      await this.snapshot(this.scene, 'From the phone')
      this.theirs = { text: r.current, scene: theirs }
      this.drafts.drop(this.key)
      this.on.state('clash')
      this.on.clash(theirs)
      return
    }
    throw new Error('The scene’s file keeps changing. Your text is kept in this app; it will be saved when the file settles.')
  }

  /** Go on from the other device's file, with this phone's text. */
  private rebase(text: string, theirs: SceneFile): void {
    const { doc, updated } = this.scene
    this.base = text
    this.raw = JSON.parse(text)
    this.baseDoc = theirs.doc
    this.scene = { ...theirs, doc, updated }
  }

  private take(text: string, theirs: SceneFile): void {
    this.base = text
    this.raw = JSON.parse(text)
    this.scene = theirs
    this.baseDoc = theirs.doc
    this.dirty = false
    this.drafts.drop(this.key)
    this.on.replaced(theirs)
    this.on.state('saved')
  }

  private async snapshot(scene: SceneFile, name: string): Promise<void> {
    const s = { ...newSnapshot(scene, `${name} (changed in two places)`), id: newId() }
    await this.files.create(this.book, `snapshots/${this.id}/${s.id}.json`, JSON.stringify(s, null, 1))
  }
}
