// Structure planning: pasted outlines, plan files, and the assistant's plan tools.
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { newProject, type ProjectData } from '../../src/core/model'
import { BOOK_PLAN, migratePlan, newPlan, parseOutline, planEmpty, planWords } from '../../src/core/planning'
import { docToMarkup, markupToDoc } from '../../src/editor/textops'
import * as B from '../../src/mcp/book'
import { createProjectFolder, readPlans, readProjectFolder, writePlan } from '../../src/main/store'

describe('pasted outlines', () => {
  it('reads indented lines as scenes of the chapter above', () => {
    const items = parseOutline('1. The body at the Library\n   - Hawk at the scene\n   - The ME’s first look\n2. The briefing\n\tNowak assigns the case\n')
    expect(items).toEqual([
      { level: 0, text: 'The body at the Library' },
      { level: 1, text: 'Hawk at the scene' },
      { level: 1, text: 'The ME’s first look' },
      { level: 0, text: 'The briefing' },
      { level: 1, text: 'Nowak assigns the case' }
    ])
  })
  it('uses "Chapter" lines as chapters when nothing is indented, and takes the label off', () => {
    expect(parseOutline('Chapter 1: Shots fired\nHawk runs\nChapter 2 – The file\nNowak\n')).toEqual([
      { level: 0, text: 'Shots fired' },
      { level: 1, text: 'Hawk runs' },
      { level: 0, text: 'The file' },
      { level: 1, text: 'Nowak' }
    ])
  })
  it('treats a flat list as chapters, and never starts with a scene', () => {
    expect(parseOutline('- One\n- Two\n\n- Three').map((i) => i.level)).toEqual([0, 0, 0])
    expect(parseOutline('    indented first\nnot indented\n    under it').map((i) => i.level)).toEqual([0, 0, 1])
    expect(parseOutline('  \n\n')).toEqual([])
  })
})

describe('plan files', () => {
  it('cleans what it reads', () => {
    const p = migratePlan({ summary: 7, doc: { type: 'nope' } }, 'abc')
    expect(p.summary).toBe('')
    expect(p.doc.type).toBe('doc')
    expect(planEmpty(p)).toBe(true)
    expect(planEmpty({ ...p, summary: 'x' })).toBe(false)
    expect(planWords({ ...p, doc: markupToDoc('Three words here') })).toBe(3)
  })
  it('saves in planning/ and reads back, skipping bad names and unreadable files', async () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'galley-struct-')), 'B.galley')
    const data: ProjectData = newProject('B', 'A')
    await createProjectFolder(dir, data)
    const ch = data.project.binder[0].id
    await writePlan(dir, { ...newPlan(ch), summary: 'Shots fired', doc: markupToDoc('- beat') })
    await writePlan(dir, { ...newPlan(BOOK_PLAN), summary: 'A detective who sees the dead.' })
    writeFileSync(path.join(dir, 'planning', 'broken.json'), '{')
    writeFileSync(path.join(dir, 'planning', 'notes.txt'), 'x')
    await expect(writePlan(dir, { ...newPlan('../x'), summary: 'no' })).rejects.toThrow(/Bad plan id/)
    const problems: string[] = []
    const plans = await readPlans(dir, problems)
    expect(Object.keys(plans).sort()).toEqual([BOOK_PLAN, ch].sort())
    expect(plans[ch].summary).toBe('Shots fired')
    expect(problems).toHaveLength(1)
    // Plans are not part of the manuscript.
    const o = await readProjectFolder(dir)
    expect(JSON.stringify(o)).not.toContain('Shots fired')
  })
})

let dir = ''
beforeEach(async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'galley-struct-mcp-'))
  dir = path.join(home, 'Plan.galley')
  const data: ProjectData = newProject('Plan', 'J. Campbell')
  data.scenes[data.project.binder[0].scenes[0].id].doc = markupToDoc('Hawk ran.')
  await createProjectFolder(dir, data)
  process.env.GALLEY_BOOK = dir
  process.env.GALLEY_USERDATA = path.join(home, 'none')
})

describe('the assistant and plans', () => {
  it('writes, appends to and reads a chapter plan, and shows it in the outline', async () => {
    expect(await B.readPlanTool({ chapter: '1' })).toMatch(/No plan/)
    await B.writePlanTool({ chapter: '1', summary: 'Hawk chases the shooter.', text: '## Beats\n\n[bullet] The shot\n\n[bullet] The chase' })
    await B.writePlanTool({ chapter: '1', append: 'Ask: who called it in?' })
    const read = await B.readPlanTool({ chapter: '1' })
    expect(read).toContain('Summary: Hawk chases the shooter.')
    expect(read).toContain('[bullet] The chase')
    expect(read).toMatch(/The chase[\s\S]*who called it in/)
    const out = await B.outline()
    expect(out).toContain('Plan: Hawk chases the shooter.')
    expect(out).toMatch(/planning document \d+ words \(read_plan 1\)/)
    // Replacing the document keeps the old one in the trash.
    await B.writePlanTool({ chapter: '1', text: 'Start over.' })
    expect(readdirSync(path.join(dir, 'trash')).some((n) => n.startsWith('plan-'))).toBe(true)
    const id = (await readProjectFolder(dir)).project.binder[0].id
    expect(docToMarkup((await readPlans(dir))[id].doc)).toBe('Start over.')
    await expect(B.writePlanTool({ chapter: '1' })).rejects.toThrow(/Give a summary/)
  })
  it('keeps a plan for the whole book', async () => {
    await B.writePlanTool({ chapter: 'book', summary: 'A supernatural procedural in DC.' })
    expect(await B.readPlanTool({ chapter: 'Book' })).toContain('A supernatural procedural in DC.')
    expect(await B.outline()).toContain('Book plan: A supernatural procedural in DC.')
    expect(existsSync(path.join(dir, 'planning', BOOK_PLAN + '.json'))).toBe(true)
  })
  it('adds planned chapters and scenes as "to write"', async () => {
    await B.createChapter({ summary: 'The briefing.' })
    await B.createScene({ chapter: '2' })
    const o = await readProjectFolder(dir)
    const ch = o.project.binder[1]
    expect(ch.scenes.map((r) => o.scenes[r.id].status)).toEqual(['outline', 'outline'])
    expect((await readPlans(dir))[ch.id].summary).toBe('The briefing.')
    await B.createScene({ chapter: '2', text: 'Words.' })
    expect((await readProjectFolder(dir)).scenes[(await readProjectFolder(dir)).project.binder[1].scenes[2].id].status).toBe('draft')
  })
})
