// The story timeline: cleaning events read from disk, story order and reading order.
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanDate, cleanTime, migrateEvent, newChapter, newEvent, newProject, newScene, readingOrder, storyOrder, type TimelineEvent } from '../../src/core/model'
import { createProjectFolder, readProjectFolder, trashEvent, writeEvent } from '../../src/main/store'

const ev = (title: string, o: Partial<TimelineEvent> = {}): TimelineEvent => ({ ...newEvent(title), ...o })

describe('timeline events', () => {
  it('accepts only real dates and times', () => {
    expect(cleanDate('2024-02-29')).toBe('2024-02-29')
    expect(cleanDate('2026-02-29')).toBe('')
    expect(cleanDate('3/3/2026')).toBe('')
    expect(cleanTime('23:42')).toBe('23:42')
    expect(cleanTime('11:42 p.m.')).toBe('23:42')
    expect(cleanTime('12am')).toBe('00:00')
    expect(cleanTime('9')).toBe('')
    expect(cleanTime('13pm')).toBe('')
  })

  it('cleans what it reads', () => {
    const e = migrateEvent({ title: 7, date: 'soon', time: '9:05 am', scenes: ['x', 'bad', newEvent().id], extra: 1 }, newEvent().id)
    expect(e.title).toBe('')
    expect(e.date).toBe('')
    expect(e.time).toBe('09:05')
    expect(e.scenes).toHaveLength(1)
    expect(e).not.toHaveProperty('extra')
  })

  it('orders by date and time, undated last', () => {
    const list = [
      ev('undated', { order: 1 }),
      ev('late', { date: '2026-03-03', time: '23:42', order: 2 }),
      ev('day only', { date: '2026-03-03', order: 3 }),
      ev('early', { date: '2026-03-03', time: '08:00', order: 4 }),
      ev('before', { date: '2025-12-31', time: '23:59', order: 5 })
    ]
    expect(storyOrder(list).map((e) => e.title)).toEqual(['before', 'day only', 'early', 'late', 'undated'])
  })

  it('shows reading order and marks a jump back a day', () => {
    const d = newProject('T', '')
    const s1 = d.project.binder[0].scenes[0].id
    const s2 = newScene('Two')
    const s3 = newScene('Three')
    d.project.binder.push(newChapter('', [s2, s3]))
    const list = [
      ev('murder', { date: '2026-03-02', time: '22:00', scenes: [s3.id] }),
      ev('body found', { date: '2026-03-03', time: '07:00', scenes: [s1] }),
      ev('same day, earlier', { date: '2026-03-03', time: '06:00', scenes: [s2.id] }),
      ev('in no scene', { date: '2026-03-01' })
    ]
    const r = readingOrder(list, d.project.binder)
    expect(r.map((x) => [x.event.title, x.flashback])).toEqual([
      ['body found', false],
      ['same day, earlier', false],
      ['murder', true]
    ])
  })

  it('saves each event in research/timeline and trashes it on delete', async () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'galley-tl-')), 'B.galley')
    const d = newProject('B', '')
    const e = ev('Raid', { date: '2026-03-05' })
    d.events[e.id] = e
    await createProjectFolder(dir, d)
    expect((await readProjectFolder(dir)).events[e.id].title).toBe('Raid')
    await writeEvent(dir, { ...e, title: 'Dawn raid' })
    expect((await readProjectFolder(dir)).events[e.id].title).toBe('Dawn raid')
    await trashEvent(dir, e.id)
    expect((await readProjectFolder(dir)).events[e.id]).toBeUndefined()
    expect(existsSync(path.join(dir, 'trash', `event-${e.id}.json`))).toBe(true)
  })
})
