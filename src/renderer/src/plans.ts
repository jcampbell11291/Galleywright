// The open book's plans: each chapter's one-line summary and planning
// document, and the book's. They save on their own, about a second after the
// last change, and are kept out of the scene undo history and the word count.
import { BOOK_PLAN, newPlan, planEmpty, type PlanDoc } from '../../core/planning'

let plans: Record<string, PlanDoc> = {}
const dirty = new Set<string>()
let saveT = 0
let saving: Promise<void> | null = null
let error = ''
const listeners = new Set<(id: string, outside: boolean) => void>()

export { BOOK_PLAN }

/** Read the plans of the book just opened. */
export async function loadPlans(): Promise<void> {
  plans = {}
  dirty.clear()
  clearTimeout(saveT)
  try {
    plans = await window.galley.readPlans()
  } catch (e) {
    error = String((e as Error)?.message || e)
  }
  for (const f of listeners) f('', true)
}

export const getPlan = (id: string): PlanDoc | undefined => plans[id]
/** The plan for `id`, made (in memory only) if there isn't one yet. */
export const planFor = (id: string): PlanDoc => (plans[id] ??= newPlan(id))
export const summaryOf = (id: string): string => plans[id]?.summary || ''
export const plansDirty = (): boolean => dirty.size > 0
export const hasPlan = (id: string): boolean => !planEmpty(plans[id])

/** Something in a plan changed: save it soon. */
export function planChanged(id: string): void {
  const p = plans[id]
  if (!p) return
  p.updated = new Date().toISOString()
  dirty.add(id)
  clearTimeout(saveT)
  saveT = window.setTimeout(() => void savePlans(), 800)
  for (const f of listeners) f(id, false)
}

export function setSummary(id: string, text: string): void {
  const p = planFor(id)
  if (p.summary === text) return
  p.summary = text
  planChanged(id)
}

/** Save every changed plan. Resolves with '' when all are saved, otherwise what went wrong. */
export async function savePlans(): Promise<string> {
  clearTimeout(saveT)
  if (saving) await saving
  if (!dirty.size) return ''
  const ids = [...dirty]
  dirty.clear()
  saving = (async () => {
    try {
      for (const id of ids) if (plans[id]) await window.galley.writePlan(plans[id])
      error = ''
    } catch (e) {
      ids.forEach((id) => dirty.add(id))
      error = String((e as Error)?.message || e)
      saveT = window.setTimeout(() => void savePlans(), 5000)
    }
  })()
  try {
    await saving
  } finally {
    saving = null
  }
  return dirty.size ? error || 'A chapter plan hasn’t been saved yet.' : ''
}

/**
 * A plan file changed outside the app (an AI assistant wrote it). If the plan
 * has unsaved typing, what's on screen wins and saves over it; returns false then.
 */
export function planFromOutside(p: PlanDoc): boolean {
  if (dirty.has(p.id)) return false
  plans[p.id] = p
  for (const f of listeners) f(p.id, true)
  return true
}

/** Called when a plan changes: `outside` is true for a change the panel didn't make (a load, an assistant). */
export function onPlans(f: (id: string, outside: boolean) => void): void {
  listeners.add(f)
}
