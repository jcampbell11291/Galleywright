// Planning details on scenes: status, synopsis, point of view and colour labels.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { mergeProject, migrateProject, migrateScene, newProject, newScene, type ProjectData } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import * as B from '../../src/mcp/book'
import { createProjectFolder, readProjectFolder } from '../../src/main/store'

describe('planning data', () => {
  it('gives new books starter labels and keeps valid planning fields', () => {
    const d = newProject('T', 'A')
    expect(d.project.labels!.map((l) => l.name)).toEqual(['Main plot', 'Subplot', 'The case', 'Backstory'])
    const s = migrateScene({ ...newScene('x'), status: 'outline', synopsis: 'Hawk finds the folio.', pov: '  Hawk ', label: d.project.labels![0].id }, '01J0000000000000000000000S')
    expect(s.status).toBe('outline')
    expect(s.synopsis).toBe('Hawk finds the folio.')
    expect(s.pov).toBe('Hawk')
    expect(s.label).toBe(d.project.labels![0].id)
    const bad = migrateScene({ ...newScene('x'), status: 'nonsense' as never, label: '../evil', pov: '' }, '01J0000000000000000000000T')
    expect(bad.status).toBe('draft')
    expect(bad.label).toBeUndefined()
    expect(bad.pov).toBeUndefined()
  })
  it('cleans labels from disk and adds starters to older books', () => {
    const d = newProject('T', 'A')
    const raw = JSON.parse(JSON.stringify(d.project))
    raw.labels = [{ id: d.project.labels![0].id, name: 'Plot', color: 'red;background:url(x)' }, { nope: 1 }]
    const p = migrateProject(raw)
    expect(p.labels).toHaveLength(1)
    expect(p.labels![0].color).toMatch(/^#[0-9a-f]{6}$/i)
    delete raw.labels
    expect(migrateProject(raw).labels).toHaveLength(4)
  })
  it('keeps labels added on both sides when merging', () => {
    const d = newProject('T', 'A')
    const mine = { ...d.project, labels: [...d.project.labels!, { id: '01J000000000000000000000AA', name: 'Mine', color: '#000000' }] }
    const theirs = { ...d.project, labels: [...d.project.labels!, { id: '01J000000000000000000000BB', name: 'Theirs', color: '#ffffff' }] }
    expect(mergeProject(mine, theirs).labels!.map((l) => l.name)).toEqual(['Main plot', 'Subplot', 'The case', 'Backstory', 'Mine', 'Theirs'])
  })
})

let dir = ''
beforeEach(async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'galley-plan-'))
  dir = path.join(home, 'Plan.galley')
  const data: ProjectData = newProject('Plan', 'J. Campbell')
  data.scenes[data.project.binder[0].scenes[0].id].doc = markupToDoc('Hawk ran.')
  await createProjectFolder(dir, data)
  process.env.GALLEY_BOOK = dir
  process.env.GALLEY_USERDATA = path.join(home, 'none')
})

describe('the assistant and planning details', () => {
  it('sets synopsis, point of view, status and label, and shows them in the outline', async () => {
    await B.updateSceneInfo({ scene: '1.1', synopsis: 'Hawk chases\nthe shooter.', pov: 'Hawk', status: 'To write', label: 'the case' })
    const o = await readProjectFolder(dir)
    const s = o.scenes[o.project.binder[0].scenes[0].id]
    expect(s.status).toBe('outline')
    expect(s.pov).toBe('Hawk')
    expect(s.label).toBe(o.project.labels!.find((l) => l.name === 'The case')!.id)
    const out = await B.outline()
    expect(out).toContain('POV Hawk · label The case')
    expect(out).toContain('Synopsis: Hawk chases the shooter.')
    expect(out).toContain('Scene labels: Main plot, Subplot, The case, Backstory.')
    await B.updateSceneInfo({ scene: '1.1', label: '' })
    expect((await readProjectFolder(dir)).scenes[s.id].label).toBeUndefined()
    await expect(B.updateSceneInfo({ scene: '1.1', status: 'done-ish' })).rejects.toThrow(/Status must be/)
    await expect(B.updateSceneInfo({ scene: '1.1', label: 'Romance' })).rejects.toThrow(/No label/)
  })
})
