// Saving a scene from the phone while a sync app may change it underneath.
import { beforeEach, describe, expect, it } from 'vitest'
import { migrateSnapshot, newScene, type DocJSON, type SceneFile } from '../../src/core/model'
import type { Files } from '../../src/mobile/files'
import { SceneSession, scenePath, type Draft, type Drafts } from '../../src/mobile/session'

const doc = (t: string): DocJSON => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })
const textOf = (s: string): string => JSON.parse(s).doc.content[0].content[0].text

let disk: Map<string, string>
let kept: Map<string, Draft>
let log: string[]
let failNext = ''
const files = {
  read: async (_b: string, paths: string[]) => paths.map((p) => disk.get(p) ?? null),
  save: async (_b: string, path: string, text: string, expected: string) => {
    if (failNext) {
      const m = failNext
      failNext = ''
      throw new Error(m)
    }
    const current = disk.get(path) ?? null
    if (current !== expected) return { ok: false as const, current }
    disk.set(path, text)
    return { ok: true as const }
  },
  create: async (_b: string, path: string, text: string) => {
    if (disk.has(path)) throw new Error('exists')
    disk.set(path, text)
  }
} as unknown as Files
const drafts: Drafts = { get: (k) => kept.get(k) ?? null, set: (k, d) => void kept.set(k, structuredClone(d)), drop: (k) => void kept.delete(k) }

let scene: SceneFile
let path: string
const open = (): Promise<SceneSession> =>
  SceneSession.open(files, drafts, 'b', scene.id, { state: (s) => void log.push(s), replaced: () => void log.push('replaced'), clash: () => void log.push('clash!') }, 1e6)
const other = (change: Partial<SceneFile>): void => void disk.set(path, JSON.stringify({ ...JSON.parse(disk.get(path)!), ...change }, null, 1))
const snaps = (): string[] => [...disk].filter(([p]) => p.startsWith(`snapshots/${scene.id}/`)).map(([, t]) => textOf(t)).sort()

beforeEach(() => {
  disk = new Map()
  kept = new Map()
  log = []
  failNext = ''
  scene = newScene('One', doc('start'))
  path = scenePath(scene.id)
  disk.set(path, JSON.stringify({ ...scene, fromTheFuture: 7 }, null, 1))
})

describe('phone scene saving', () => {
  it('saves, and keeps fields it does not know', async () => {
    const s = await open()
    s.edit(doc('typed'))
    expect(await s.close()).toBe(true)
    expect(textOf(disk.get(path)!)).toBe('typed')
    expect(JSON.parse(disk.get(path)!).fromTheFuture).toBe(7)
    expect(kept.size).toBe(0)
  })

  it('writes nothing when nothing was typed', async () => {
    const was = disk.get(path)
    const s = await open()
    await s.close()
    expect(disk.get(path)).toBe(was)
  })

  it('takes a change to the title made elsewhere, with this text', async () => {
    const s = await open()
    s.edit(doc('typed'))
    other({ title: 'Renamed' })
    await s.save()
    expect(JSON.parse(disk.get(path)!).title).toBe('Renamed')
    expect(textOf(disk.get(path)!)).toBe('typed')
    expect(snaps()).toEqual([])
  })

  it('never overwrites text changed elsewhere, and keeps both whichever is chosen', async () => {
    for (const keep of ['mine', 'theirs'] as const) {
      disk = new Map([[path, JSON.stringify(scene, null, 1)]])
      const s = await open()
      s.edit(doc('phone'))
      other({ doc: doc('computer') })
      await s.save()
      expect(log).toContain('clash!')
      expect(textOf(disk.get(path)!)).toBe('computer')
      expect(snaps()).toEqual(['phone'])
      await s.settle(keep)
      expect(textOf(disk.get(path)!)).toBe(keep === 'mine' ? 'phone' : 'computer')
      expect(snaps()).toContain(keep === 'mine' ? 'computer' : 'phone')
      expect(await s.close()).toBe(true)
    }
  })

  it('writes snapshots the desktop app can read', async () => {
    const s = await open()
    s.edit(doc('phone'))
    other({ doc: doc('computer') })
    await s.save()
    const [p, t] = [...disk].find(([p]) => p.startsWith('snapshots/'))!
    const id = p.split('/').pop()!.replace('.json', '')
    expect(migrateSnapshot(JSON.parse(t), scene.id, id)).toMatchObject({ id, scene: scene.id, by: 'me', words: 1 })
  })

  it('shows a newer file on coming back, if nothing was typed', async () => {
    const s = await open()
    other({ doc: doc('computer') })
    await s.check()
    expect(log).toContain('replaced')
    expect(s.scene.doc).toEqual(doc('computer'))
  })

  it('does not take a half-synced or missing file for the scene', async () => {
    const s = await open()
    s.edit(doc('typed'))
    for (const bad of ['', '{"doc": {"ty', '{}']) {
      disk.set(path, bad)
      await s.save()
      expect(log.at(-1)).toBe('failed')
      expect(disk.get(path)).toBe(bad)
    }
    disk.delete(path)
    await s.save()
    expect(log.at(-1)).toBe('failed')
    expect(disk.has(path)).toBe(false)
    expect(kept.size).toBe(1)
  })

  it('puts back words that never reached the file', async () => {
    const s = await open()
    s.edit(doc('typed'))
    failNext = 'no permission'
    expect(await s.close()).toBe(false)
    s.abandon()
    const again = await open()
    expect(again.scene.doc).toEqual(doc('typed'))
    expect(await again.close()).toBe(true)
    expect(textOf(disk.get(path)!)).toBe('typed')
    expect(kept.size).toBe(0)
  })

  it('finds the clash when the file changed before a draft was put back', async () => {
    const s = await open()
    s.edit(doc('phone'))
    s.abandon()
    other({ doc: doc('computer') })
    const again = await open()
    await again.save()
    expect(again.clashing).toBe(true)
    expect(textOf(disk.get(path)!)).toBe('computer')
    expect(snaps()).toEqual(['phone'])
  })

  it('keeps words typed while a save was running', async () => {
    const s = await open()
    s.edit(doc('one'))
    const p = s.save()
    s.edit(doc('two'))
    await p
    await s.close()
    expect(textOf(disk.get(path)!)).toBe('two')
  })

  it('makes a planned scene a first draft once it has words', async () => {
    other({ status: 'outline' })
    const s = await open()
    s.edit(doc('words'), { started: true })
    await s.close()
    expect(JSON.parse(disk.get(path)!).status).toBe('draft')
  })
})
