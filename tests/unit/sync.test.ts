// Keeping a book in a Google Drive / OneDrive / Dropbox folder: recognising the
// folder, the sync app's conflict copies, saving over a file that changed
// unseen, the "open on another computer" note, and telling an assistant's
// changes from synced ones.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os, { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { newEntry, newProject, type ProjectData, type SceneFile } from '../../src/core/model'
import { createProjectFolder, listSnapshots, readProjectFolder, readSnapshot, setNoticeHook, writeProject, writeScene } from '../../src/main/store'
import { cloudOf, conflictCopy, markOpen, noteAssistantWrite, openElsewhere, settleConflictCopies, wasAssistantWrite } from '../../src/main/sync'

const tmp = (): string => mkdtempSync(path.join(tmpdir(), 'galley-sync-'))

async function book(): Promise<{ dir: string; d: ProjectData; scene: SceneFile }> {
  const dir = path.join(tmp(), 'One.galley')
  const d = newProject('One', 'J')
  const scene = Object.values(d.scenes)[0]
  scene.title = 'Opening'
  d.entries = {}
  const e = newEntry(d.project.glossaries[0].id, 'Hawk')
  d.entries[e.id] = e
  await createProjectFolder(dir, d)
  return { dir, d, scene }
}

const withText = (s: SceneFile, t: string): SceneFile => ({ ...s, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] } })
const sceneText = (s: { doc: unknown }): string => JSON.stringify(s.doc).match(/"text":"([^"]*)"/)?.[1] ?? ''

describe('cloudOf', () => {
  it('recognises the sync apps’ folders', () => {
    expect(cloudOf('C:\\Users\\James\\OneDrive\\Books\\One.galley', {})).toBe('OneDrive')
    expect(cloudOf('C:\\Users\\James\\OneDrive - Contoso\\One.galley', {})).toBe('OneDrive')
    expect(cloudOf('D:\\Sync\\Books\\One.galley', { OneDrive: 'D:\\Sync' })).toBe('OneDrive')
    expect(cloudOf('G:\\My Drive\\Books\\One.galley', {})).toBe('Google Drive')
    expect(cloudOf('/Users/j/Library/CloudStorage/GoogleDrive-j@example.com/My Drive/One.galley', {})).toBe('Google Drive')
    expect(cloudOf('C:\\Users\\James\\Dropbox\\One.galley', {})).toBe('Dropbox')
    expect(cloudOf('C:\\Users\\James\\iCloudDrive\\One.galley', {})).toBe('iCloud Drive')
    expect(cloudOf('C:\\Users\\James\\Documents\\Galleywright\\One.galley', { OneDrive: 'C:\\Users\\James\\OneDrive' })).toBeNull()
    expect(cloudOf('D:\\Sync2\\One.galley', { OneDrive: 'D:\\Sync' })).toBeNull()
  })
})

describe('conflictCopy', () => {
  const id = '01JFAAAAAAAAAAAAAAAAAAAAAA'
  it('spots copies the sync apps make, and nothing the app writes', () => {
    expect(conflictCopy(`${id}-DESKTOP-4F2.json`, 'manuscript')).toEqual({ kind: 'scene', id })
    expect(conflictCopy(`${id} (1).json`, 'research')).toEqual({ kind: 'entry', id })
    expect(conflictCopy(`${id} (James's conflicted copy 2026-12-17).json`, 'cases')).toEqual({ kind: 'case', id })
    expect(conflictCopy('project-LAPTOP.json', 'root')).toEqual({ kind: 'project', id: '' })
    expect(conflictCopy('project (1).json', 'root')).toEqual({ kind: 'project', id: '' })
    expect(conflictCopy('series-LAPTOP.json', 'series-root')).toEqual({ kind: 'series', id: '' })
    expect(conflictCopy(`${id}.json`, 'manuscript')).toBeNull()
    expect(conflictCopy('project.json', 'root')).toBeNull()
    expect(conflictCopy('projects.json', 'root')).toBeNull()
    expect(conflictCopy(`${id}.json.123-4.tmp`, 'manuscript')).toBeNull()
    expect(conflictCopy('notes.json', 'research')).toBeNull()
  })
})

describe('settleConflictCopies', () => {
  it('turns a scene’s copy into a snapshot and puts other copies in trash, untouched', async () => {
    const { dir, d, scene } = await book()
    const copy = path.join(dir, 'manuscript', `${scene.id}-LAPTOP.json`)
    writeFileSync(copy, JSON.stringify(withText(scene, 'Written on the laptop')))
    const same = path.join(dir, 'manuscript', `${scene.id} (1).json`)
    writeFileSync(same, readFileSync(path.join(dir, 'manuscript', scene.id + '.json')))
    const eid = Object.keys(d.entries)[0]
    writeFileSync(path.join(dir, 'research', `${eid}-LAPTOP.json`), JSON.stringify({ ...d.entries[eid], name: 'Hawke' }))
    writeFileSync(path.join(dir, `project-LAPTOP.json`), '{"half')

    const msgs = await settleConflictCopies(dir)
    expect(msgs).toHaveLength(2)
    expect(msgs[0]).toContain('“Opening”')
    expect(msgs[1]).toContain(`trash/conflict-${eid}-LAPTOP.json`)
    expect(existsSync(copy) || existsSync(same)).toBe(false)
    const snaps = await listSnapshots(dir, scene.id)
    expect(snaps).toHaveLength(1)
    expect(sceneText(await readSnapshot(dir, scene.id, snaps[0].id))).toBe('Written on the laptop')
    const trash = readdirSync(path.join(dir, 'trash'))
    expect(trash).toContain(`conflict-${scene.id}-LAPTOP.json`)
    expect(trash).toContain(`conflict-${eid}-LAPTOP.json`)
    expect(JSON.parse(readFileSync(path.join(dir, 'trash', `conflict-${eid}-LAPTOP.json`), 'utf8')).name).toBe('Hawke')
    // Not readable yet (still downloading): left where it is for next time.
    expect(existsSync(path.join(dir, 'project-LAPTOP.json'))).toBe(true)
    // The book still opens with only its own files.
    expect((await readProjectFolder(dir)).problems).toEqual([])
  })
})

describe('saving over a file that changed unseen', () => {
  it('keeps a scene’s version on disk as a snapshot first', async () => {
    const { dir, scene } = await book()
    await readProjectFolder(dir)
    const notes: string[] = []
    setNoticeHook((m) => notes.push(m))
    // Another computer's edit arrives through the sync app; this window never saw it.
    writeFileSync(path.join(dir, 'manuscript', scene.id + '.json'), JSON.stringify(withText(scene, 'From the laptop')))
    await writeScene(dir, withText(scene, 'From this window'))
    const snaps = await listSnapshots(dir, scene.id)
    expect(snaps).toHaveLength(1)
    expect(sceneText(await readSnapshot(dir, scene.id, snaps[0].id))).toBe('From the laptop')
    expect(sceneText(JSON.parse(readFileSync(path.join(dir, 'manuscript', scene.id + '.json'), 'utf8')))).toBe('From this window')
    expect(notes[0]).toContain('Snapshots')
    // Saving again over its own save keeps nothing more.
    await writeScene(dir, withText(scene, 'Again'))
    expect(await listSnapshots(dir, scene.id)).toHaveLength(1)
    setNoticeHook(null)
  })

  it('keeps project.json’s version on disk in trash/', async () => {
    const { dir } = await book()
    const o = await readProjectFolder(dir)
    const pj = path.join(dir, 'project.json')
    writeFileSync(pj, readFileSync(pj, 'utf8').replace('"One"', '"One (laptop)"'))
    await writeProject(dir, { ...o.project, title: 'One (here)' })
    const kept = readdirSync(path.join(dir, 'trash')).filter((n) => n.startsWith('project.replaced-'))
    expect(kept).toHaveLength(1)
    expect(readFileSync(path.join(dir, 'trash', kept[0]), 'utf8')).toContain('One (laptop)')
  })

  it('doesn’t keep anything when the file is as this window last saw it', async () => {
    const { dir, scene } = await book()
    await readProjectFolder(dir)
    await writeScene(dir, withText(scene, 'Edit'))
    expect(await listSnapshots(dir, scene.id)).toHaveLength(0)
    expect(existsSync(path.join(dir, 'trash'))).toBe(false)
  })
})

describe('open on another computer', () => {
  it('leaves a note while open, and reads other computers’ fresh notes only', async () => {
    const { dir } = await book()
    const stop = markOpen(dir)
    await new Promise((r) => setTimeout(r, 50))
    const mine = readdirSync(path.join(dir, 'open-on'))
    expect(mine).toHaveLength(1)
    expect(await openElsewhere(dir)).toEqual([])
    const now = Date.now()
    writeFileSync(path.join(dir, 'open-on', 'LAPTOP.json'), JSON.stringify({ computer: 'LAPTOP', seen: new Date(now - 120000).toISOString() }))
    writeFileSync(path.join(dir, 'open-on', 'OLD-PC.json'), JSON.stringify({ computer: 'OLD-PC', seen: new Date(now - 3600000).toISOString() }))
    expect(await openElsewhere(dir, now)).toEqual([{ computer: 'LAPTOP', minutes: 2 }])
    stop()
    expect(readdirSync(path.join(dir, 'open-on')).sort()).toEqual(['LAPTOP.json', 'OLD-PC.json'])
    expect(os.hostname()).toBeTruthy()
  })
})

describe('assistant writes', () => {
  it('remembers exactly what the assistant wrote', async () => {
    const data = tmp()
    mkdirSync(data, { recursive: true })
    const f = path.join(data, 'x.json')
    await noteAssistantWrite(data, f, 'abc')
    expect(await wasAssistantWrite(data, f, 'abc')).toBe(true)
    expect(await wasAssistantWrite(data, f, 'abd')).toBe(false)
    expect(await wasAssistantWrite(tmp(), f, 'abc')).toBe(false)
  })
})
