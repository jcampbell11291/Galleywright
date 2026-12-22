import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mergeProject, migrateProject, migrateScene, newProject } from '../../src/core/model'
import { createProjectFolder, readProjectFolder } from '../../src/main/store'
import * as B from '../../src/mcp/book'

const line = (n: string) => ({ id: `L${n}`, name: n, color: '#3b6fb6' })

describe('the plot grid', () => {
  it('is read from files with only what makes sense', () => {
    const { project } = newProject('T')
    expect(migrateProject(project).plotlines).toBeUndefined()
    const p = migrateProject({ ...project, plotlines: [{ id: 'A', name: 'Case', color: 'red;x' }, { name: 4 }, null] })
    expect(p.plotlines).toEqual([{ id: 'A', name: 'Case', color: '#6b6b6b' }])
    const s = migrateScene({ plots: { A: 'Finds it', B: '  ', '<x>': 'no', C: 5 } }, 'S')
    expect(s.plots).toEqual({ A: 'Finds it' })
    expect('plots' in migrateScene({ plots: {} }, 'S')).toBe(false)
  })
  it('merges plotlines added on both sides, and keeps deleted ones deleted', () => {
    const base = { ...newProject('T').project, plotlines: [line('A'), line('B')] }
    const ours = { ...base, plotlines: [line('A'), line('mine')] }
    const theirs = { ...base, plotlines: [line('A'), line('B'), line('theirs')] }
    expect(mergeProject(ours, theirs, base).plotlines!.map((p) => p.name).sort()).toEqual(['A', 'mine', 'theirs'])
  })
})

describe('the plot grid for assistants', () => {
  let root = ''
  let dir = ''
  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'grid-'))
    dir = path.join(root, 'G.galley')
    await createProjectFolder(dir, newProject('G'))
    process.env.GALLEY_BOOK = dir
  })
  afterAll(async () => {
    delete process.env.GALLEY_BOOK
    await rm(root, { recursive: true, force: true })
  })
  it('adds a plotline, fills it in, reads it and clears it', async () => {
    expect(await B.plotGrid({})).toContain('no plotlines')
    await B.createPlotline({ name: 'The case' })
    expect(await B.createPlotline({ name: 'the CASE' })).toContain('already')
    await B.updateSceneInfo({ scene: '1.1', plots: { 'the case': 'Finds the ledger' } })
    expect(await B.plotGrid({})).toContain('The case: Finds the ledger')
    await expect(B.updateSceneInfo({ scene: '1.1', plots: { Romance: 'x' } })).rejects.toThrow('No plotline')
    await B.updateSceneInfo({ scene: '1.1', plots: { 'The case': '' } })
    const d = await readProjectFolder(dir)
    expect(Object.values(d.project.binder[0].scenes).map((s) => d.scenes[s.id].plots)).toEqual([undefined])
  })
})
