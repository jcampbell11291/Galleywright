// Writing goals: words per sitting, words per day, and the manuscript goal with
// a deadline. No DOM and no Electron imports, so the page, the MCP server and the
// unit tests can all use it.
//
// Words are counted net, the way Scrivener does by default: the book's word count
// now, less what it was at the start of the day (or sitting). Cutting text counts
// against the day. Words an AI assistant or an import adds are kept apart and
// don't count as the writer's own.

/** One day of the log: [book words at the start of the day, book words at the last count, words others added that day]. */
export type DayLog = [start: number, end: number, others: number]

export interface Goals {
  /** Words to write in one sitting; 0 for none. */
  session: number
  /** Words to write each day; 0 for none (with a deadline, the pace it needs is used). */
  daily: number
  /** Day to reach the manuscript goal by, as YYYY-MM-DD; '' for none. */
  deadline: string
  /** Days the book was open, by local date (YYYY-MM-DD). */
  log: Record<string, DayLog>
}

/** Days of history kept in project.json. */
export const LOG_DAYS = 400

export const defaultGoals = (): Goals => ({ session: 0, daily: 0, deadline: '', log: {} })

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const count = (v: unknown, max = 10_000_000): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : 0)
const signed = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-10_000_000, Math.min(10_000_000, Math.round(v))) : 0)

/** A real calendar day in YYYY-MM-DD form, or ''. */
export function cleanDay(v: unknown): string {
  if (typeof v !== 'string' || !DAY_RE.test(v)) return ''
  const [y, m, d] = v.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? v : ''
}

/** Fill in anything missing or wrong in goals read from project.json. */
export function cleanGoals(raw: unknown): Goals {
  const g = (raw && typeof raw === 'object' ? raw : {}) as Partial<Goals>
  const log: Record<string, DayLog> = {}
  if (g.log && typeof g.log === 'object')
    for (const [k, v] of Object.entries(g.log)) if (cleanDay(k) && Array.isArray(v)) log[k] = [count(v[0]), count(v[1]), signed(v[2])]
  return { session: count(g.session, 1_000_000), daily: count(g.daily, 1_000_000), deadline: cleanDay(g.deadline), log: prune(log) }
}

function prune(log: Record<string, DayLog>): Record<string, DayLog> {
  const keys = Object.keys(log).sort()
  if (keys.length <= LOG_DAYS) return log
  for (const k of keys.slice(0, keys.length - LOG_DAYS)) delete log[k]
  return log
}

/** The local calendar day of a time, as YYYY-MM-DD. */
export function dayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Whole days from day a to day b (both YYYY-MM-DD); negative if b is earlier. */
export function daysBetween(a: string, b: string): number {
  const t = (s: string): number => {
    const [y, m, d] = s.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((t(b) - t(a)) / 86_400_000)
}

/** The day n days after (or before, if negative) a day. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`
}

/**
 * Record the book's word count for today. The first count of a day sets its
 * start: `carry` (the last count before midnight, when the book stayed open
 * across it) or else the count now. Returns 'new' when today's entry was just
 * made, 'changed' when its count moved, and '' when nothing changed.
 */
export function tick(g: Goals, total: number, today: string, carry?: number): '' | 'new' | 'changed' {
  const e = g.log[today]
  if (!e) {
    g.log[today] = [carry ?? total, total, 0]
    prune(g.log)
    return 'new'
  }
  if (e[1] === total) return ''
  e[1] = total
  return 'changed'
}

/** Words someone other than the writer added (or, if negative, removed) today. */
export function addOthers(g: Goals, delta: number, total: number, today: string): void {
  if (!delta) return
  // The day's start is the count before this change.
  if (!g.log[today]) g.log[today] = [total - delta, total, 0]
  g.log[today][2] += delta
  g.log[today][1] = total
}

/** The writer's own net words on a day; 0 for a day not in the log. */
export function dayWords(g: Goals, day: string): number {
  const e = g.log[day]
  return e ? e[1] - e[0] - e[2] : 0
}

export interface Pace {
  /** Days left, counting today and the deadline day. 0 or less: the deadline has passed. */
  daysLeft: number
  /** Words still to write at the start of today. */
  remaining: number
  /** Words a day, from today on, to reach the goal by the deadline. */
  perDay: number
}

/**
 * What it takes to reach the manuscript goal by the deadline. Worked out from
 * where the book stood at the start of today, so it doesn't shrink while you
 * write today. Null when there's no goal or no deadline.
 */
export function pace(g: Goals, target: number, total: number, today: string): Pace | null {
  if (!target || !g.deadline) return null
  const e = g.log[today]
  // Words others added today count toward the book, so they lower what's left.
  const base = e ? e[0] + e[2] : total
  const remaining = Math.max(0, target - base)
  const daysLeft = daysBetween(today, g.deadline) + 1
  return { daysLeft, remaining, perDay: daysLeft > 0 ? Math.ceil(remaining / daysLeft) : remaining }
}

/** Today's word goal: the daily goal if set, otherwise the pace the deadline needs, otherwise 0. */
export function dailyTarget(g: Goals, target: number, total: number, today: string): number {
  if (g.daily) return g.daily
  const p = pace(g, target, total, today)
  return p && p.daysLeft > 0 ? p.perDay : 0
}

/** The writer's own words for each of the last n days, oldest first, ending today. */
export function history(g: Goals, today: string, n: number): { day: string; words: number }[] {
  const out: { day: string; words: number }[] = []
  for (let i = n - 1; i >= 0; i--) {
    const day = addDays(today, -i)
    out.push({ day, words: dayWords(g, day) })
  }
  return out
}

/**
 * Days in a row the writer met the goal (or wrote anything, with no goal),
 * ending today, or yesterday if today isn't met yet.
 */
export function streak(g: Goals, today: string, goal: number): number {
  const met = (d: string): boolean => (goal > 0 ? dayWords(g, d) >= goal : dayWords(g, d) > 0)
  let d = met(today) ? today : addDays(today, -1)
  let n = 0
  while (met(d)) {
    n++
    d = addDays(d, -1)
  }
  return n
}

/** One plain line about the goals, for an AI assistant reading the outline; '' when none are set. */
export function goalLine(g: Goals, target: number, total: number, today: string = dayKey()): string {
  const n = (v: number): string => v.toLocaleString('en-US')
  const parts: string[] = []
  if (g.daily) parts.push(`${n(g.daily)} words a day`)
  if (g.session) parts.push(`${n(g.session)} words a sitting`)
  const p = pace(g, target, total, today)
  if (p)
    parts.push(
      p.daysLeft > 0
        ? `finish by ${g.deadline} (${p.daysLeft} ${p.daysLeft === 1 ? 'day' : 'days'} left, ${n(p.perDay)} words a day needed)`
        : `deadline ${g.deadline} has passed with ${n(p.remaining)} words to go`
    )
  if (!parts.length) return ''
  return `Writing goals: ${parts.join('; ')}. Written today: ${n(dayWords(g, today))}.`
}
