import { describe, expect, it } from 'vitest'
import { addDays, addOthers, cleanDay, cleanGoals, dailyTarget, dayKey, daysBetween, dayWords, defaultGoals, goalLine, history, LOG_DAYS, pace, streak, tick } from '../../src/core/goals'
import { migrateProject, newProject } from '../../src/core/model'

describe('writing goals', () => {
  it('new and old books get empty goals; bad values are cleaned', () => {
    expect(newProject().project.goals).toEqual(defaultGoals())
    expect(migrateProject({ title: 'Old' }).goals).toEqual(defaultGoals())
    const g = cleanGoals({ session: -5, daily: 1234.6, deadline: '2027-02-30', log: { '2026-12-01': [10, 20, 3], nope: [1, 2, 3], '2026-12-02': 'x' } })
    expect(g).toEqual({ session: 0, daily: 1235, deadline: '', log: { '2026-12-01': [10, 20, 3] } })
  })

  it('keeps goals through a save and reload', () => {
    const p = newProject().project
    p.goals = { session: 500, daily: 1000, deadline: '2027-03-01', log: { '2026-12-17': [100, 400, 50] } }
    expect(migrateProject(JSON.parse(JSON.stringify(p))).goals).toEqual(p.goals)
  })

  it('reads calendar days', () => {
    expect(cleanDay('2028-02-29')).toBe('2028-02-29')
    expect(cleanDay('2027-02-29')).toBe('')
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1)
    expect(daysBetween('2027-03-01', '2027-02-27')).toBe(-2)
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28')
    // Across the US spring clock change.
    expect(daysBetween('2027-03-13', '2027-03-15')).toBe(2)
    expect(dayKey(new Date(2027, 0, 5, 23, 59))).toBe('2027-01-05')
  })

  it('counts net words per day, carrying over midnight', () => {
    const g = defaultGoals()
    expect(tick(g, 1000, '2026-12-17')).toBe('new')
    expect(tick(g, 1000, '2026-12-17')).toBe('')
    expect(tick(g, 1300, '2026-12-17')).toBe('changed')
    expect(dayWords(g, '2026-12-17')).toBe(300)
    // Cutting counts against the day.
    tick(g, 1250, '2026-12-17')
    expect(dayWords(g, '2026-12-17')).toBe(250)
    // Still open after midnight: the new day starts where the last one ended.
    tick(g, 1400, '2026-12-18', 1250)
    expect(dayWords(g, '2026-12-18')).toBe(150)
    expect(dayWords(g, '2026-12-19')).toBe(0)
  })

  it("doesn't count words others added", () => {
    const g = defaultGoals()
    tick(g, 1000, '2026-12-17')
    tick(g, 1200, '2026-12-17')
    addOthers(g, 500, 1700, '2026-12-17')
    expect(dayWords(g, '2026-12-17')).toBe(200)
    tick(g, 1750, '2026-12-17')
    expect(dayWords(g, '2026-12-17')).toBe(250)
    // On a day with no entry yet, the start is the count before the change.
    addOthers(g, 300, 2050, '2026-12-18')
    expect(g.log['2026-12-18']).toEqual([1750, 2050, 300])
    expect(dayWords(g, '2026-12-18')).toBe(0)
  })

  it('works out the pace a deadline needs from the start of today', () => {
    const g = { ...defaultGoals(), deadline: '2026-12-26' }
    expect(pace(g, 0, 1000, '2026-12-17')).toBeNull()
    tick(g, 80_000, '2026-12-17')
    // 10 days left counting today and the 26th; 10,000 words to go.
    expect(pace(g, 90_000, 80_000, '2026-12-17')).toEqual({ daysLeft: 10, remaining: 10_000, perDay: 1000 })
    // Writing today doesn't shrink today's target.
    tick(g, 80_600, '2026-12-17')
    expect(pace(g, 90_000, 80_600, '2026-12-17')!.perDay).toBe(1000)
    expect(dailyTarget(g, 90_000, 80_600, '2026-12-17')).toBe(1000)
    // A daily goal wins over the pace.
    expect(dailyTarget({ ...g, daily: 400 }, 90_000, 80_600, '2026-12-17')).toBe(400)
    // Past the deadline.
    expect(pace(g, 90_000, 85_000, '2026-12-28')).toEqual({ daysLeft: -1, remaining: 5_000, perDay: 5_000 })
    expect(dailyTarget(g, 90_000, 85_000, '2026-12-28')).toBe(0)
  })

  it('shows history and streaks', () => {
    const g = defaultGoals()
    g.log = { '2026-12-14': [0, 600, 0], '2026-12-15': [600, 1200, 0], '2026-12-16': [1200, 1300, 0], '2026-12-17': [1300, 1900, 0] }
    expect(history(g, '2026-12-17', 5).map((d) => d.words)).toEqual([0, 600, 600, 100, 600])
    expect(streak(g, '2026-12-17', 0)).toBe(4)
    expect(streak(g, '2026-12-17', 500)).toBe(1)
    // Today not met yet: the run up to yesterday still counts.
    g.log['2026-12-18'] = [1900, 1950, 0]
    expect(streak(g, '2026-12-18', 500)).toBe(1)
    expect(streak(g, '2026-12-16', 500)).toBe(2)
  })

  it('keeps about a year of log', () => {
    const g = defaultGoals()
    let d = '2025-01-01'
    for (let i = 0; i < LOG_DAYS + 20; i++, d = addDays(d, 1)) tick(g, i, d)
    expect(Object.keys(g.log)).toHaveLength(LOG_DAYS)
    expect(cleanGoals(JSON.parse(JSON.stringify({ log: { ...g.log, '2020-01-01': [0, 0, 0] } }))).log['2020-01-01']).toBeUndefined()
  })

  it('tells an AI assistant the goals in one line', () => {
    const g = { session: 0, daily: 1000, deadline: '2026-12-26', log: { '2026-12-17': [80_000, 80_250, 0] as [number, number, number] } }
    expect(goalLine(g, 90_000, 80_250, '2026-12-17')).toBe('Writing goals: 1,000 words a day; finish by 2026-12-26 (10 days left, 1,000 words a day needed). Written today: 250.')
    expect(goalLine(defaultGoals(), 90_000, 0, '2026-12-17')).toBe('')
  })
})
