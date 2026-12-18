// Structure planning: what each chapter is for, written before (or beside) the
// chapter itself, and a planning document per chapter and for the whole book.
//
// A plan lives in planning/<id>.json, where <id> is the chapter's id, or
// "_book" for the book as a whole. It is never printed, exported or counted in
// the book's word count, and it is not part of the manuscript text. Deleting a
// chapter leaves its plan file alone, so undoing the delete brings the chapter
// back with its plan.
import { SAFE_ID_RE, SCHEMA, countWords, docText, emptyDoc, now, type DocJSON } from './model'

/** The id of the plan for the whole book. Chapter ids never start with "_". */
export const BOOK_PLAN = '_book'

export interface PlanDoc {
  schema: number
  /** The chapter's id, or BOOK_PLAN. */
  id: string
  /** One line on what happens in the chapter: its line in the structure outline. */
  summary: string
  /** The planning document: beats, research, questions, anything. */
  doc: DocJSON
  updated: string
}

export const isPlanId = (id: string): boolean => SAFE_ID_RE.test(id)

export function newPlan(id: string): PlanDoc {
  return { schema: SCHEMA, id, summary: '', doc: emptyDoc(), updated: now() }
}

export function migratePlan(raw: unknown, id: string): PlanDoc {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<PlanDoc>
  const doc = p.doc && typeof p.doc === 'object' && (p.doc as DocJSON).type === 'doc' ? (p.doc as DocJSON) : emptyDoc()
  return {
    schema: SCHEMA,
    id,
    summary: typeof p.summary === 'string' ? p.summary.slice(0, 2000) : '',
    doc,
    updated: typeof p.updated === 'string' ? p.updated : now()
  }
}

export const planWords = (p: PlanDoc | undefined): number => (p ? countWords(docText(p.doc, ' ')) : 0)
/** True when a plan has nothing in it worth keeping a file for. */
export const planEmpty = (p: PlanDoc | undefined): boolean => !p || (!p.summary.trim() && !docText(p.doc, ' ').trim())

/** A line of a pasted outline: 0 is a chapter, 1 a scene in the chapter above it. */
export interface OutlineItem {
  level: 0 | 1
  text: string
}

/**
 * Read a pasted outline (from Word, a notes app, a text file) into chapters and
 * scenes. Lines indented more than the least-indented lines are scenes; so are
 * lines under a "Chapter …" heading line when nothing is indented. Bullets and
 * list numbers ("-", "*", "•", "1.", "a)") are taken off. Blank lines are skipped.
 */
export function parseOutline(text: string): OutlineItem[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((raw) => {
      const tabs = raw.replace(/\t/g, '    ')
      const indent = tabs.length - tabs.trimStart().length
      return { indent, body: tabs.trim() }
    })
    .filter((l) => l.body)
  if (!lines.length) return []
  const min = Math.min(...lines.map((l) => l.indent))
  const indented = lines.some((l) => l.indent > min)
  const chapterLine = /^(chapter|ch\.?|part|prologue|epilogue)\b/i
  const headed = !indented && lines.some((l) => chapterLine.test(strip(l.body)))
  let seenChapter = false
  return lines
    .map((l): OutlineItem => {
      const t = strip(l.body)
      let level: 0 | 1 = 0
      if (indented) level = l.indent > min ? 1 : 0
      else if (headed) level = chapterLine.test(t) ? 0 : 1
      if (level === 1 && !seenChapter) level = 0
      if (level === 0) seenChapter = true
      // "Chapter 3: The ME's office" plans chapter 3 as "The ME's office".
      const named = level === 0 ? t.replace(/^(?:chapter|ch\.?)\s+[\w]+\s*[:.\-–—]\s*/i, '') : t
      return { level, text: named || t }
    })
    .filter((it) => it.text)
}

/** Take a bullet or list number off the front of a line. */
function strip(s: string): string {
  return s.replace(/^(?:[-*•–—+]|\d{1,3}[.)]|[a-z][.)])\s+/i, '').trim()
}
