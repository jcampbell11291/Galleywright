// Galleywright project model. No DOM and no Electron imports here, so this file
// can be used by the main process, the page and the unit tests alike.
import { ulid } from 'ulid'
import { cleanGoals, defaultGoals, type Goals } from './goals'
import { accepted } from './track'

export const APP_ID = 'galleywright'
export const APP_NAME = 'Galleywright'
export const PROJECT_EXT = '.galley'
export const SERIES_EXT = '.series'
export const SERIES_APP_ID = 'galleywright-series'
export const SCHEMA = 1

export type Align = 'justify' | 'left'
export type Opening = 'modern' | 'classic'
export type HeadSource = 'title' | 'author' | 'chapter' | 'custom' | 'none'

export interface BookSettings {
  trim: string
  w: number
  h: number
  mt: number
  mb: number
  mi: number
  mo: number
  /** Pictures that fill a page run past the cut edges, and PDFs have room for it. */
  bleed: boolean
  font: string
  size: number
  lead: number
  align: Align
  indent: number
  hyph: boolean
  widows: boolean
  opening: Opening
  chLabel: 'words' | 'num' | 'bare' | 'digit' | 'none'
  sink: number
  recto: boolean
  dropcap: 'none' | '2' | '3' | '4' | 'raised'
  leadin: boolean
  /** Chapter titles, times and places, epigraph sources, the author's name and part names in the contents, in capitals or small caps. Off: as typed. */
  capsTitle: boolean
  orn: string
  headVerso: HeadSource
  headRecto: HeadSource
  /** Text for a side whose header is set to 'custom'. */
  headVersoText: string
  headRectoText: string
  headStyle: 'sc' | 'it' | 'plain'
  folio: 'bc' | 'bo' | 'to' | 'none'
  openerHead: boolean
  openerFolio: boolean
  /** Spelling and grammar check: flag swearing in a scene only above this many per 1,000 words (0 = never). */
  swear: number
  /** Where notes print: at the foot of the page, at the end of each chapter, or at the end of the book. */
  notes: 'foot' | 'chapter' | 'book'
  /** Print a page for each part of the book. Off: parts only organize the sidebar and the plan. */
  partPage: boolean
  /** What a part is called before its own name: Part One, Part I, Part 1 or nothing. */
  partLabel: 'words' | 'roman' | 'num' | 'none'
  /** Start chapter numbers at 1 again in each part. */
  partRestart: boolean
}

export interface ViewState {
  mode: 'write' | 'both' | 'pages'
  layout: 'single' | 'spread'
  zoom: number
  binder: boolean
  typewriter: boolean
}

export interface SceneRef {
  id: string
}

export interface ChapterEntry {
  id: string
  /** 'chapter' gets a number; 'unnumbered' is for a prologue, epilogue or front matter. */
  kind: 'chapter' | 'unnumbered'
  title: string
  /**
   * Time and place of the chapter's first scene, printed under the chapter title, e.g.
   * "Foggy Bottom station · Tuesday · 11:42 p.m." Later scenes keep theirs in their own
   * files. Read and set with timeOf and setTime; carryTimes keeps it right when scenes move.
   */
  slug: string
  /** Running head for this chapter's pages, in place of its title. Empty: the title, or the book title when the chapter has none. */
  head: string
  scenes: SceneRef[]
  /** Set for front and back matter (always unnumbered): what kind of page it is. */
  matter?: MatterKind
  /** On a part's entry: it is an intermission instead, a break with a page of its own (see isBreak). */
  intermission?: true
  /** On an intermission: the chapters after it stay in the part before it. Otherwise that part ends there. */
  samePart?: true
  /** A picture above the chapter opening: a file name in the book's images folder. */
  image?: string
}

/**
 * Pictures are copied into the book's images/ folder and named by a new id,
 * e.g. images/01J9….png, so a name read from a file is always safe to use.
 */
export const IMAGE_RE = /^[0-9A-HJKMNP-TV-Z]{26}\.(png|jpg|gif|webp)$/
export const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
export const imageMime = (name: string): string => IMAGE_TYPES[name.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream'
/** What kind of picture the bytes are, from their first bytes (not the file name), or null if not one we take. */
export function sniffImage(b: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | null {
  const at = (i: number, ...v: number[]): boolean => v.every((x, k) => b[i + k] === x)
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpg'
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'gif'
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp'
  return null
}

/**
 * Front and back matter. The title page and contents are made from the book
 * itself; the others are ordinary text the writer edits, laid out to suit.
 */
export type MatterKind = 'part' | 'title' | 'copyright' | 'dedication' | 'epigraph' | 'toc' | 'foreword' | 'prologue' | 'epilogue' | 'afterword' | 'acknowledgments' | 'about' | 'alsoby'

export interface MatterInfo {
  kind: MatterKind
  /** Shown in the sidebar and menu. */
  label: string
  /** 'body' is for a part's page, which stands before the part's first chapter. */
  side: 'front' | 'back' | 'body'
  /** Laid out as a page of its own with no chapter opening, running head or page number. */
  plain: boolean
  /** Listed in the table of contents. */
  listed: boolean
  /** Title to start with ('' for none). */
  title: (book: { title: string; author: string }) => string
  /** Text to start with, in the MCP markup (see editor/textops markupToDoc). */
  text: (book: { title: string; author: string }, year: number) => string
}

const none = (): string => ''
/**
 * A part of the book, such as "Part Two: The Body". It is one entry in the
 * binder, before the part's first chapter: every chapter after it, up to the
 * next part or the back matter, belongs to it. Its scene holds whatever the
 * part's page says under its name (usually nothing, or a quotation).
 */
export const PART: MatterInfo = { kind: 'part', label: 'Part', side: 'body', plain: true, listed: true, title: none, text: none }
/** In the order they usually appear in a book. */
export const MATTER: MatterInfo[] = [
  { kind: 'title', label: 'Title page', side: 'front', plain: true, listed: false, title: none, text: none },
  {
    kind: 'copyright',
    label: 'Copyright page',
    side: 'front',
    plain: true,
    listed: false,
    title: none,
    text: (b, y) =>
      `Copyright © ${y} ${b.author || 'Your Name'}\n\nAll rights reserved. No part of this book may be reproduced in any form or by any means without written permission from the author, except for brief quotations in a review.\n\nThis is a work of fiction. Names, characters, places and incidents are the products of the author’s imagination or are used fictitiously. Any resemblance to actual persons, living or dead, or to actual events is coincidental.\n\nISBN:\n\nFirst edition ${y}`
  },
  { kind: 'dedication', label: 'Dedication', side: 'front', plain: true, listed: false, title: none, text: () => 'For …' },
  { kind: 'epigraph', label: 'Epigraph', side: 'front', plain: true, listed: false, title: none, text: () => '[epigraph] The quotation.\n\n[source] Who said it' },
  { kind: 'toc', label: 'Contents', side: 'front', plain: false, listed: false, title: () => 'Contents', text: none },
  { kind: 'foreword', label: 'Foreword', side: 'front', plain: false, listed: true, title: () => 'Foreword', text: none },
  { kind: 'prologue', label: 'Prologue', side: 'front', plain: false, listed: true, title: () => 'Prologue', text: none },
  { kind: 'epilogue', label: 'Epilogue', side: 'back', plain: false, listed: true, title: () => 'Epilogue', text: none },
  { kind: 'afterword', label: 'Afterword', side: 'back', plain: false, listed: true, title: () => 'Afterword', text: none },
  { kind: 'acknowledgments', label: 'Acknowledgments', side: 'back', plain: false, listed: true, title: () => 'Acknowledgments', text: () => 'Thank you to …' },
  { kind: 'about', label: 'About the author', side: 'back', plain: false, listed: true, title: () => 'About the Author', text: (b) => `${b.author || 'The author'} lives in …` },
  { kind: 'alsoby', label: 'Also by', side: 'back', plain: false, listed: true, title: (b) => (b.author ? `Also by ${b.author}` : 'Also by the Author'), text: () => 'First book title\n\nSecond book title' }
]
export const matterInfo = (k: MatterKind | undefined): MatterInfo | undefined => (k === 'part' ? PART : k ? MATTER.find((m) => m.kind === k) : undefined)

/**
 * Where a new piece of front or back matter goes: front matter among the
 * front matter at the start, in the usual order; back matter at the end.
 */
export function matterIndex(binder: ChapterEntry[], kind: MatterKind): number {
  const rank = (k: MatterKind | undefined): number => MATTER.findIndex((m) => m.kind === k)
  const info = matterInfo(kind)!
  if (info.side === 'back') {
    let i = binder.length
    while (i > 0 && binder[i - 1].matter && matterInfo(binder[i - 1].matter)!.side === 'back' && rank(binder[i - 1].matter) > rank(kind)) i--
    return i
  }
  let i = 0
  while (i < binder.length && binder[i].matter && matterInfo(binder[i].matter)!.side === 'front' && rank(binder[i].matter) <= rank(kind)) i++
  return i
}

/** A part's page or an intermission's. A part's has only the text under its name; an intermission can have scenes. */
export const isPart = (c: Pick<ChapterEntry, 'matter'> | undefined): boolean => c?.matter === 'part'
/**
 * An intermission: a part's page used as a break in the book. It has scenes of its
 * own, like a chapter, but no number, and it holds no chapters. It ends the part before it, so the chapters after it are
 * in the next part (setBreak starts one), unless samePart keeps them in the old one.
 */
export const isBreak = (c: Pick<ChapterEntry, 'matter' | 'intermission'> | undefined): boolean => isPart(c) && !!c!.intermission
const endsPart = (c: ChapterEntry): boolean => isBreak(c) && !c.samePart
/** A part that holds the chapters after it. */
export const startsPart = (c: Pick<ChapterEntry, 'matter' | 'intermission'> | undefined): boolean => isPart(c) && !c!.intermission
/** The part each chapter belongs to, by chapter id. Chapters before the first part, and everything from the back matter on, are in none. An intermission is in a part only with samePart, and when more of the part's chapters follow; otherwise it stands between the parts. */
export function partsOf(binder: ChapterEntry[]): Map<string, ChapterEntry> {
  const out = new Map<string, ChapterEntry>()
  let part: ChapterEntry | undefined
  let breaks: ChapterEntry[] = []
  for (const c of binder) {
    if (isBreak(c) && !endsPart(c)) {
      breaks.push(c)
      continue
    }
    if (startsPart(c)) part = c
    else if (endsPart(c) || matterInfo(c.matter)?.side === 'back') part = undefined
    else if (part) for (const x of [...breaks, c]) out.set(x.id, part)
    breaks = []
  }
  return out
}
/** Where a part's entry and its chapters end in the binder (the index after its last one). An intermission has none. */
export function partEnd(binder: ChapterEntry[], at: number): number {
  let i = at + 1
  if (isBreak(binder[at])) return i
  while (i < binder.length && !startsPart(binder[i]) && !endsPart(binder[i]) && matterInfo(binder[i].matter)?.side !== 'back') i++
  while (i > at + 1 && isBreak(binder[i - 1])) i--
  return i
}
/**
 * Make a part's page an intermission, or a part again. An intermission ends the
 * part before it, so where chapters follow it straight away they get a new part,
 * made with `fresh`. If a part's page comes just before it, the intermission goes
 * before that part instead, which would have no chapters otherwise. A book with no
 * part before it gets none. Going back takes away the part that follows if it is
 * `blank` (no name or text), since its chapters belong to the part before again.
 */
export function setBreak(
  binder: ChapterEntry[],
  ch: ChapterEntry,
  kind: 'part' | 'break' | 'samePart',
  fresh: () => ChapterEntry,
  blank: (part: ChapterEntry) => boolean
): { added?: ChapterEntry; removed?: ChapterEntry; before?: ChapterEntry } {
  const ended = endsPart(ch)
  delete ch.intermission
  delete ch.samePart
  if (kind !== 'part') ch.intermission = true
  if (kind === 'samePart') ch.samePart = true
  const i = binder.indexOf(ch)
  const next = binder[i + 1]
  if (kind !== 'break') {
    if (!ended || !startsPart(next) || !blank(next)) return {}
    binder.splice(i + 1, 1)
    return { removed: next }
  }
  if (!next || matterInfo(next.matter)?.side === 'back' || isPart(next)) return {}
  if (startsPart(binder[i - 1])) {
    binder.splice(i - 1, 2, ch, binder[i - 1])
    return { before: binder[i] }
  }
  let j = i - 1
  while (j >= 0 && !startsPart(binder[j]) && !endsPart(binder[j]) && matterInfo(binder[j].matter)?.side !== 'back') j--
  if (!startsPart(binder[j])) return {}
  const added = fresh()
  binder.splice(i + 1, 0, added)
  return { added }
}
/**
 * Where the story ends and the back matter starts: where new chapters go. Chapters
 * that already sit after the back matter don't draw new ones there. Only back matter
 * after a chapter counts, since some books put an also-by page at the front.
 */
export function storyEnd(binder: ChapterEntry[]): number {
  const first = binder.findIndex((c) => !c.matter)
  const back = (c: ChapterEntry): boolean => matterInfo(c.matter)?.side === 'back'
  if (first >= 0) {
    const i = binder.findIndex((c, i) => i > first && back(c))
    return i < 0 ? binder.length : i
  }
  let i = binder.length
  while (i > 0 && back(binder[i - 1])) i--
  return i
}
/** Each numbered chapter's number, and each part's, by id. Intermissions have none and change no other number. */
export function numbering(binder: ChapterEntry[], restart = false): Map<string, number> {
  const out = new Map<string, number>()
  let ch = 0
  let part = 0
  for (const c of binder) {
    if (startsPart(c)) {
      out.set(c.id, ++part)
      if (restart) ch = 0
    } else if (c.kind === 'chapter') out.set(c.id, ++ch)
  }
  return out
}
/**
 * A chapter number typed into a title: "Chapter 8", "Chapter Eight: The raid",
 * "CHAPTER IV". `rest` is what is left of the title without it.
 */
export function typedNumber(title: string): { n: number; rest: string } | null {
  const t = title.trim()
  let m = /^chapter\s+(\d{1,3})(?!\d)(?:\s*[:.–—-]\s*|\s+|$)(.*)$/i.exec(t)
  if (m) return +m[1] ? { n: +m[1], rest: m[2].trim() } : null
  // Words and roman numerals need a mark after them: "Chapter I never wrote" is a title.
  m = /^chapter\s+([a-z]+(?:[-\s][a-z]+)?)\s*(?:[:.–—-]\s*(.*))?$/i.exec(t)
  if (!m) return null
  const w = m[1].toLowerCase().replace(/\s/, '-')
  for (let n = 1; n < 100; n++) if (w === numberWords(n) || w === roman(n).toLowerCase()) return { n, rest: (m[2] || '').trim() }
  return null
}
/**
 * A chapter's title to show beside its number: '' where a numbered chapter's title is
 * only a chapter number. That is its own number again, which would print twice, or the
 * one it had before it moved ("Chapter 4" on what is now Chapter 3). The saved title
 * stays, and staleTitle says when it differs. "Chapter 4: The tape" is a title, and
 * stays whole.
 */
export function ownTitle(ch: Pick<ChapterEntry, 'title' | 'kind'>): string {
  const t = ch.title.trim()
  const typed = ch.kind === 'chapter' ? typedNumber(t) : null
  return typed && !typed.rest ? '' : t
}
/** A numbered chapter's title that is only a number other than its own `n`, so the writer can be told it isn't shown; '' otherwise. */
export function staleTitle(ch: Pick<ChapterEntry, 'title' | 'kind'>, n: number | undefined): string {
  return !ownTitle(ch) && ch.title.trim() && typedNumber(ch.title)?.n !== n ? ch.title.trim() : ''
}
/** Clear new chapters' titles that only repeat their number. One with another number is the writer's to sort out, so it is kept. */
export function dropRepeats(binder: ChapterEntry[], restart: boolean, fresh: ChapterEntry[]): void {
  const nums = numbering(binder, restart)
  for (const c of fresh) if (!staleTitle(c, nums.get(c.id))) c.title = ownTitle(c)
}
/** Give a chapter a number, or take it away. A number typed in its title goes, or it would print twice. */
export function setNumbered(ch: ChapterEntry, on: boolean): void {
  if (ch.matter) return
  ch.kind = on ? 'chapter' : 'unnumbered'
  if (on) ch.title = typedNumber(ch.title)?.rest ?? ch.title
}
/**
 * What assistants call each entry of the book, by id: "8" for Chapter 8, "P2"
 * for the second part, "I1" for an intermission, "F1" and "B1" for front and back matter, "U1" for other
 * unnumbered sections. Only chapters use up chapter numbers, and they count
 * straight through even where the printed ones restart in each part, so each
 * is said once. An unnumbered chapter titled "Chapter 8" by hand is 8 too,
 * unless two are titled with the same number: then they are counted in order.
 */
export function chapterRefs(binder: ChapterEntry[]): Map<string, string> {
  const typed = new Map<string, number>()
  for (const c of binder) {
    const t = c.kind === 'unnumbered' && !c.matter ? typedNumber(c.title) : null
    if (t) typed.set(c.id, t.n)
  }
  const used = new Set(typed.values())
  const honour = used.size === typed.size
  if (!honour) used.clear()
  const out = new Map<string, string>()
  const count = { P: 0, I: 0, F: 0, B: 0, U: 0 }
  let n = 0
  for (const c of binder) {
    const side = matterInfo(c.matter)?.side
    if (side) {
      const k = isBreak(c) ? 'I' : side === 'body' ? 'P' : side === 'front' ? 'F' : 'B'
      out.set(c.id, k + ++count[k])
    } else if (honour && typed.has(c.id)) out.set(c.id, String((n = typed.get(c.id)!)))
    else if (c.kind === 'chapter' || typed.has(c.id)) {
      do n++
      while (used.has(n))
      used.add(n)
      out.set(c.id, String(n))
    } else out.set(c.id, 'U' + ++count.U)
  }
  return out
}
const roman = (n: number): string => {
  let out = ''
  for (const [v, s] of [[100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as [number, string][])
    while (n >= v) ((out += s), (n -= v))
  return out
}
/** What goes above a part's name on its page. A part with no name always gets its number, so its page isn't blank. An intermission has no number. */
export function partLabel(n: number | undefined, title: string, style: BookSettings['partLabel']): string {
  if (style === 'none' && title.trim()) return ''
  // A name that is only the word again would print twice.
  if (!n) return /^intermission$/i.test(title.trim()) ? '' : 'Intermission'
  return 'Part ' + (style === 'roman' ? roman(n) : style === 'num' ? n : titleCase(numberWords(n)))
}
/** A part's whole name on one line: "Part Two: The Body". */
export const partName = (n: number | undefined, title: string, style: BookSettings['partLabel']): string => [partLabel(n, title, style), title.trim()].filter(Boolean).join(': ')

/** A user-defined reference list, e.g. Characters, Places, Supernatural terms. */
export interface GlossaryList {
  id: string
  name: string
  /**
   * Shared with the book's series: the list's entries live in the series
   * folder, and every book in the series sees the same ones. Set only in
   * memory; project.json keeps the book's own lists and series.json the shared ones.
   */
  series?: boolean
}

/** One glossary entry, stored as research/<id>.json. */
export interface GlossaryEntry {
  schema: number
  id: string
  list: string
  name: string
  /** Other names the text may use, e.g. a nickname or surname alone. */
  aliases: string[]
  summary: string
  notes: string
  updated: string
}

/** A crime or mystery the book follows: who, what, the evidence and when it surfaces. */
export interface CaseFile {
  schema: number
  id: string
  title: string
  status: 'open' | 'solved' | 'cold'
  summary: string
  victim: string
  when: string
  where: string
  suspects: { id: string; entry: string; name: string; motive: string; alibi: string; status: 'suspect' | 'cleared' | 'culprit' }[]
  evidence: { id: string; item: string; found: string; scene: string; notes: string }[]
  clues: { id: string; text: string; kind: 'clue' | 'red herring'; planted: string; revealed: string }[]
  questions: { id: string; text: string; answered: boolean }[]
  timeline: { id: string; when: string; what: string; scene: string }[]
  notes: string
  updated: string
  /** Shared with the series: stored in the series folder, so later books carry it on. */
  series?: boolean
}

/**
 * One moment on the book's story timeline, stored as research/timeline/<id>.json.
 * Events sit in story time (when it happened), which can differ from reading
 * order (when the reader learns of it), and link to the scenes that show or
 * tell them, the cases they belong to and the glossary entries involved.
 */
export interface TimelineEvent {
  schema: number
  id: string
  title: string
  /** Story date, YYYY-MM-DD, or '' when it isn't pinned to a date. */
  date: string
  /** 24-hour HH:MM, or '' for some time that day. */
  time: string
  /** Free words for when, e.g. "Three nights earlier" or "Before the war"; shown when there is no date. */
  when: string
  /** A strand of the story, e.g. Crime, Investigation, Backstory. */
  track: string
  scenes: string[]
  cases: string[]
  /** Glossary entries: characters, places, things. */
  entries: string[]
  notes: string
  /** Breaks ties between events at the same moment, and orders undated ones. */
  order: number
  updated: string
}

/** Where a book's series is, from project.json. */
export interface SeriesLink {
  /** The series folder, relative to the book's folder, e.g. "../Hawk.series". */
  path: string
  /** This book's place in the series, from 1. */
  number: number
}

/** A storyline that runs across books: set up in one, paid off in a later one. */
export interface PlotThread {
  id: string
  title: string
  status: 'open' | 'resolved'
  /** The book (project id) it began in; '' if not known. */
  book: string
  notes: string
}

export interface SeriesBook {
  id: string
  title: string
  number: number
  /** The book's folder, relative to the series folder. */
  path: string
}

/**
 * series.json, in a series folder:
 *
 *   Hawk.series/
 *     series.json               title, shared lists, books, series plot
 *     research/<id>.json        shared glossary entries
 *     research/cases/<id>.json  shared case files
 *     trash/
 */
export interface SeriesFile {
  schema: number
  app: typeof SERIES_APP_ID
  id: string
  title: string
  glossaries: GlossaryList[]
  books: SeriesBook[]
  /** The plot of the series as a whole: where it starts, where it is headed. */
  arc: string
  threads: PlotThread[]
  created: string
  updated: string
}

/**
 * A copy of a series' plot, kept in project.json when the book leaves the
 * series. It no longer changes when the series does.
 */
export interface LeftSeries {
  title: string
  /** This book's number in the series when it left. */
  number: number
  arc: string
  threads: PlotThread[]
  /** The series' books when this one left, so threads can still say which book they came from. */
  books: { id: string; title: string; number: number }[]
  /** When the book left. */
  left: string
}

/** What the page is told about the open book's series. */
export interface SeriesView {
  id: string
  title: string
  arc: string
  threads: PlotThread[]
  books: SeriesBook[]
  /** The series folder, for showing to the writer. */
  folder: string
  /** Why the series couldn't be read, if it couldn't (its shared lists and cases are then not shown). */
  problem?: string
}

export interface ProjectFile {
  schema: number
  app: typeof APP_ID
  id: string
  title: string
  author: string
  /** Manuscript word goal; 0 for none. */
  target: number
  /** Session and daily goals, the deadline, and the daily word log. */
  goals: Goals
  settings: BookSettings
  view: ViewState
  binder: ChapterEntry[]
  glossaries: GlossaryList[]
  /** Scene labels for planning: name and colour. */
  labels?: SceneLabel[]
  /** The columns of the plot grid, in order. */
  plotlines?: SceneLabel[]
  /** The ebook's cover: a file name in the book's images folder. */
  cover?: string
  /** Words this book's spell check accepts (added with "Add to dictionary"). */
  dictionary: string[]
  /** Track changes: edits to the text are marked, to accept or reject later. */
  track?: boolean
  /** Set when the book is part of a series. */
  series?: SeriesLink
  /** What the series' plot was when this book left it, kept so it isn't lost. */
  leftSeries?: LeftSeries
  created: string
  updated: string
}

/** ProseMirror document JSON. Kept loose here so core does not depend on ProseMirror. */
export interface DocJSON {
  type: string
  content?: DocJSON[]
  attrs?: Record<string, unknown>
  marks?: { type: string; attrs?: Record<string, unknown> }[]
  text?: string
}

/** A margin comment. Its anchor is a "comment" mark with the same id in the scene text. */
export interface SceneComment {
  id: string
  text: string
  /**
   * 'me' for the writer, 'claude' for notes an AI assistant adds through the
   * MCP server (Claude or another app; the value predates the others).
   */
  author: 'me' | 'claude'
  /** Which assistant added it, e.g. "Gemini". Missing means Claude. */
  agent?: string
  created: string
}

/** Where a scene stands: planned but not written, drafted, revised, or done. */
export type SceneStatus = 'outline' | 'draft' | 'revised' | 'final'
export const STATUSES: { id: SceneStatus; label: string }[] = [
  { id: 'outline', label: 'To write' },
  { id: 'draft', label: 'First draft' },
  { id: 'revised', label: 'Revised' },
  { id: 'final', label: 'Final' }
]

/** A coloured tag for scenes, e.g. "Main plot" or "The Hollis case", defined once per book. */
export interface SceneLabel {
  id: string
  name: string
  /** A CSS colour, #rrggbb. */
  color: string
}
export const LABEL_COLORS = ['#3b6fb6', '#3f8f5a', '#b3412e', '#8a5cb8', '#c48a1a', '#2f8f8f', '#b8487a', '#6b6b6b']
export const defaultLabels = (): SceneLabel[] => [
  { id: newId(), name: 'Main plot', color: LABEL_COLORS[0] },
  { id: newId(), name: 'Subplot', color: LABEL_COLORS[1] },
  { id: newId(), name: 'The case', color: LABEL_COLORS[2] },
  { id: newId(), name: 'Backstory', color: LABEL_COLORS[3] }
]

export interface SceneFile {
  schema: number
  id: string
  title: string
  status: SceneStatus
  /** A few lines on what happens: shown on index cards and in the outline, never printed. */
  synopsis?: string
  /** What happens in this scene in each plotline, by plotline id. Never printed. */
  plots?: Record<string, string>
  /** Whose point of view the scene is told from (usually a character's name). */
  pov?: string
  /** A SceneLabel id from project.json. */
  label?: string
  /** Time and place, printed where the scene starts. A chapter's first scene has its in the chapter's own `slug`. */
  slug?: string
  doc: DocJSON
  comments: SceneComment[]
  updated: string
  /**
   * Set only in memory, when the scene's file could not be read. Such a scene is
   * shown as a locked placeholder and is never written back, so the file on
   * disk stays exactly as it was.
   */
  unreadable?: string
}

/** A saved copy of one scene's text, stored as snapshots/<scene>/<id>.json. */
export interface Snapshot {
  schema: number
  id: string
  scene: string
  /** What the writer called it, e.g. "Before cutting the raid". */
  name: string
  created: string
  /** Who took it: the writer, or an AI assistant (automatically, before it edits a scene). */
  by: 'me' | 'claude'
  /** Which assistant took it, e.g. "Gemini". Missing means Claude. */
  agent?: string
  words: number
  doc: DocJSON
}

export type SnapshotInfo = Omit<Snapshot, 'doc'>

export function newSnapshot(scene: SceneFile, name: string, by: Snapshot['by'] = 'me', agent?: string): Snapshot {
  const s: Snapshot = { schema: SCHEMA, id: newId(), scene: scene.id, name, created: now(), by, words: sceneWords(scene), doc: JSON.parse(JSON.stringify(scene.doc)) }
  if (by === 'claude' && agent) s.agent = agent
  return s
}

/** What the Claude desktop app calls itself when it passes a local extension on, e.g. "local-agent-mode-Galleywright". */
const CLAUDE_RELAY = /^local-agent-mode(-\S*)?$/i

/** An assistant's name as stored: short, one line, or nothing. */
export const agentName = (v: unknown): string | undefined => {
  const n = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 40) : ''
  return CLAUDE_RELAY.test(n) ? 'Claude' : n || undefined
}

/** Who to name for a comment or snapshot an assistant made. */
export const agentLabel = (x: { agent?: string }): string => x.agent || 'Claude'

export function migrateSnapshot(raw: unknown, scene: string, id: string): Snapshot {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<Snapshot>
  const doc = s.doc && typeof s.doc === 'object' && s.doc.type === 'doc' ? s.doc : emptyDoc()
  return {
    schema: SCHEMA,
    id,
    scene,
    // Copies made through the Claude desktop app in 0.4.1 or older can say "Before local-agent-mode-Galleywright edited it".
    name: typeof s.name === 'string' ? (s.by === 'claude' ? s.name.replace(/^(Before|Snapshot by) local-agent-mode\S*/, '$1 Claude') : s.name).slice(0, 200) : '',
    created: typeof s.created === 'string' ? s.created : now(),
    by: s.by === 'claude' ? 'claude' : 'me',
    ...(s.by === 'claude' && agentName(s.agent) ? { agent: agentName(s.agent) } : {}),
    words: typeof s.words === 'number' ? s.words : countWords(docText(doc, ' ')),
    doc
  }
}

export interface ProjectData {
  project: ProjectFile
  scenes: Record<string, SceneFile>
  entries: Record<string, GlossaryEntry>
  cases: Record<string, CaseFile>
  /** Story timeline events, by id. */
  events: Record<string, TimelineEvent>
}

export const TRIMS: [string, string, number, number][] = [
  ['4.25x6.87', 'Mass-market paperback', 4.25, 6.87],
  ['5x8', '5 × 8 in', 5, 8],
  ['5.25x8', '5.25 × 8 in', 5.25, 8],
  ['5.5x8.5', '5.5 × 8.5 in (digest)', 5.5, 8.5],
  ['5.83x8.27', 'A5, 5.83 × 8.27 in', 5.83, 8.27],
  ['6x9', '6 × 9 in (US trade)', 6, 9],
  ['7x10', '7 × 10 in', 7, 10],
  ['8.5x11', '8.5 × 11 in (letter)', 8.5, 11],
  ['custom', 'Custom', 0, 0]
]

export const FONTS = [
  'EB Garamond',
  'Crimson Pro',
  'Libre Baskerville',
  'Lora',
  'Cormorant Garamond',
  'Source Serif 4',
  'Literata',
  'Alegreya',
  'Libre Caslon Text'
]

/** Inches of extra picture past the cut edges. KDP and IngramSpark both ask for this much, on every edge but the bound one. */
export const BLEED = 0.125
/**
 * What KDP would turn away, or IngramSpark advises against, in this page
 * setup. From KDP's "Set Trim Size, Bleed, and Margins" and IngramSpark's
 * "Interior File Creation" help pages, as read in December 2026.
 */
export function printerNotes(s: BookSettings, pages: number): string[] {
  const out: string[] = []
  const gutter = pages <= 150 ? 0.375 : pages <= 300 ? 0.5 : pages <= 500 ? 0.625 : pages <= 700 ? 0.75 : 0.875
  if (s.mi < gutter) out.push(`KDP needs an inside margin of at least ${gutter} in for ${pages} pages.`)
  const edge = s.bleed ? 0.375 : 0.25
  if (Math.min(s.mt, s.mb, s.mo) < edge) out.push(`KDP needs top, bottom and outside margins of at least ${edge} in${s.bleed ? ' with bleed' : ''}.`)
  else if (Math.min(s.mt, s.mb, s.mo, s.mi) < 0.5) out.push('IngramSpark recommends margins of at least 0.5 in on every side.')
  if (pages > 828) out.push(`KDP paperbacks go up to 828 pages, fewer for some sizes and papers. This is ${pages}.`)
  return out
}

/**
 * The same book as a large print edition. 16 points is the usual minimum and 18
 * is preferred, with ragged right edges and no hyphens; the stylesheet's
 * `large` class keeps notes, headers and page numbers from being smaller.
 */
export function largePrint(s: BookSettings, size: number, trim: string): BookSettings {
  const t = TRIMS.find((x) => x[0] === trim && x[2])
  return { ...s, size: Math.max(size, s.size), lead: Math.max(1.25, Math.min(1.5, s.lead)), align: 'left', hyph: false, leadin: false, ...(t ? { trim: t[0], w: t[2], h: t[3] } : {}) }
}

export const DEFAULT_SETTINGS: BookSettings = {
  trim: '5.5x8.5',
  w: 5.5,
  h: 8.5,
  mt: 0.75,
  mb: 0.75,
  mi: 0.875,
  mo: 0.625,
  bleed: false,
  font: 'EB Garamond',
  size: 12,
  lead: 1.3,
  align: 'justify',
  indent: 1.5,
  hyph: true,
  widows: true,
  opening: 'modern',
  chLabel: 'words',
  sink: 10,
  recto: false,
  dropcap: 'none',
  leadin: true,
  capsTitle: false,
  orn: '❦',
  headVerso: 'author',
  headRecto: 'chapter',
  headVersoText: '',
  headRectoText: '',
  headStyle: 'sc',
  folio: 'bc',
  openerHead: false,
  openerFolio: true,
  swear: 10,
  notes: 'foot',
  partPage: true,
  partLabel: 'words',
  partRestart: false
}

export const DEFAULT_VIEW: ViewState = { mode: 'both', layout: 'spread', zoom: 0, binder: false, typewriter: false }

export const newId = (): string => ulid()
export const now = (): string => new Date().toISOString()

export const emptyDoc = (): DocJSON => ({ type: 'doc', content: [{ type: 'paragraph' }] })

export function newScene(title = '', doc: DocJSON = emptyDoc()): SceneFile {
  return { schema: SCHEMA, id: newId(), title, status: 'draft', doc, comments: [], updated: now() }
}

export function newChapter(title = '', scenes: SceneFile[] = []): ChapterEntry {
  return { id: newId(), kind: 'chapter', title, slug: '', head: '', scenes: scenes.map((s) => ({ id: s.id })) }
}

/** The time and place printed where a scene starts: under the chapter title for the first, after the scene break for the rest. */
export function timeOf(ch: ChapterEntry, scene: SceneFile | undefined): string {
  return (ch.scenes[0]?.id === scene?.id ? ch.slug || scene?.slug : scene?.slug) || ''
}
/** Set a scene's time and place. Says which files changed. */
export function setTime(ch: ChapterEntry, scene: SceneFile, line: string): { project: boolean; scene: boolean } {
  if (ch.scenes[0]?.id !== scene.id) {
    if (scene.unreadable) return { project: false, scene: false }
    scene.slug = line
    return { project: false, scene: true }
  }
  ch.slug = line
  const had = !!scene.slug
  if (had) scene.slug = ''
  return { project: true, scene: had }
}
/**
 * After scenes were added, moved or removed: each scene keeps its own time and
 * place, wherever it is now. `before` is the binder as it was. Returns the ids
 * of the scenes to save; if there are any, or a chapter's slug changed, so must
 * the project be. When a chapter's first scene is deleted and the next has no
 * time and place, the chapter keeps the line, so nothing typed goes missing.
 */
export function carryTimes(before: ChapterEntry[], data: ProjectData): string[] {
  const binder = data.project.binder
  const changed = new Set<string>()
  const placed = new Set(binder.flatMap((c) => c.scenes.map((s) => s.id)))
  const firstOf = new Map(before.map((c) => [c.id, c.scenes[0]?.id]))
  // The scenes that were first take their lines with them.
  for (const was of before) {
    const id = was.scenes[0]?.id
    const now = binder.find((c) => c.id === was.id)
    const sc = data.scenes[id ?? '']
    if (!id || now?.scenes[0]?.id === id || !placed.has(id) || !sc || sc.unreadable) continue
    const line = now ? now.slug : was.slug
    if (!line) continue
    sc.slug = line
    changed.add(id)
    if (now) now.slug = ''
  }
  // The scenes that are first now give theirs to the chapter.
  for (const c of binder) {
    const id = c.scenes[0]?.id
    const sc = data.scenes[id ?? '']
    if (!sc?.slug || sc.unreadable || firstOf.get(c.id) === id) continue
    // The line of a scene whose file can't be read has nowhere else to go.
    const old = data.scenes[firstOf.get(c.id) ?? '']
    if (c.slug && old?.unreadable) continue
    c.slug = sc.slug
    sc.slug = ''
    changed.add(id)
  }
  return [...changed]
}

export const defaultGlossaries = (): GlossaryList[] => [
  { id: newId(), name: 'Characters' },
  { id: newId(), name: 'Places' },
  { id: newId(), name: 'Terms' }
]

export function newEntry(list: string, name = ''): GlossaryEntry {
  return { schema: SCHEMA, id: newId(), list, name, aliases: [], summary: '', notes: '', updated: now() }
}

export function newProject(title = 'Untitled book', author = ''): ProjectData {
  const scene = newScene()
  const project: ProjectFile = {
    schema: SCHEMA,
    app: APP_ID,
    id: newId(),
    title,
    author,
    target: 90000,
    goals: defaultGoals(),
    settings: { ...DEFAULT_SETTINGS },
    view: { ...DEFAULT_VIEW },
    binder: [newChapter('', [scene])],
    glossaries: defaultGlossaries(),
    labels: defaultLabels(),
    dictionary: [],
    created: now(),
    updated: now()
  }
  return { project, scenes: { [scene.id]: scene }, entries: {}, cases: {}, events: {} }
}

/** IDs are ULIDs: 26 Crockford base-32 characters. The main process only accepts names of this shape. */
export const ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/

/**
 * Chapter, list and comment ids end up in the page's markup, so ids read from a
 * file must be plain: letters, digits, '-' and '_' only.
 */
export const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const safeId = (v: unknown): string => (typeof v === 'string' && SAFE_ID_RE.test(v) ? v : newId())

type Check = { num: [number, number] } | { one: readonly unknown[] } | { bool: true } | { str: number }
const ORNAMENTS = ['❦', '* * *', '⁂', '◆', '']
const HEADS = ['title', 'author', 'chapter', 'custom', 'none']
const SETTING_RULES: Record<keyof BookSettings, Check> = {
  trim: { one: [] }, // filled in below, once TRIMS exists
  w: { num: [3, 12] },
  h: { num: [4, 14] },
  mt: { num: [0.25, 2] },
  mb: { num: [0.25, 2] },
  mi: { num: [0.25, 2] },
  mo: { num: [0.25, 2] },
  font: { one: [] },
  size: { num: [7, 30] },
  bleed: { bool: true },
  lead: { num: [1, 2.5] },
  align: { one: ['justify', 'left'] },
  indent: { num: [0, 4] },
  hyph: { bool: true },
  widows: { bool: true },
  opening: { one: ['modern', 'classic'] },
  chLabel: { one: ['words', 'num', 'bare', 'digit', 'none'] },
  sink: { num: [0, 60] },
  recto: { bool: true },
  dropcap: { one: ['none', '2', '3', '4', 'raised'] },
  leadin: { bool: true },
  capsTitle: { bool: true },
  orn: { one: ORNAMENTS },
  headVerso: { one: HEADS },
  headRecto: { one: HEADS },
  headVersoText: { str: 200 },
  headRectoText: { str: 200 },
  headStyle: { one: ['sc', 'it', 'plain'] },
  folio: { one: ['bc', 'bo', 'to', 'none'] },
  openerHead: { bool: true },
  openerFolio: { bool: true },
  swear: { num: [0, 100] },
  notes: { one: ['foot', 'chapter', 'book'] },
  partPage: { bool: true },
  partLabel: { one: ['words', 'roman', 'num', 'none'] },
  partRestart: { bool: true }
}
SETTING_RULES.trim = { one: TRIMS.map((t) => t[0]) }
SETTING_RULES.font = { one: FONTS }

/** Book settings from a file: each value kept only if it has the right type and range, otherwise the default. */
export function cleanSettings(raw: unknown): BookSettings {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out = { ...DEFAULT_SETTINGS } as Record<string, unknown>
  for (const [k, rule] of Object.entries(SETTING_RULES) as [keyof BookSettings, Check][]) {
    const v = src[k]
    if ('num' in rule) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.min(rule.num[1], Math.max(rule.num[0], v))
    } else if ('bool' in rule) {
      if (typeof v === 'boolean') out[k] = v
    } else if ('str' in rule) {
      if (typeof v === 'string') out[k] = v.slice(0, rule.str)
    } else if (rule.one.includes(v)) out[k] = v
  }
  return out as unknown as BookSettings
}

function cleanView(raw: unknown): ViewState {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    mode: v.mode === 'write' || v.mode === 'pages' || v.mode === 'both' ? v.mode : DEFAULT_VIEW.mode,
    layout: v.layout === 'single' || v.layout === 'spread' ? v.layout : DEFAULT_VIEW.layout,
    zoom: typeof v.zoom === 'number' && Number.isFinite(v.zoom) ? v.zoom : DEFAULT_VIEW.zoom,
    binder: typeof v.binder === 'boolean' ? v.binder : DEFAULT_VIEW.binder,
    typewriter: typeof v.typewriter === 'boolean' ? v.typewriter : DEFAULT_VIEW.typewriter
  }
}

const cleanLabels = (raw: SceneLabel[]): SceneLabel[] =>
  raw
    .filter((l) => l && typeof l.name === 'string')
    .slice(0, 50)
    .map((l) => ({ id: safeId(l.id), name: l.name.slice(0, 60), color: typeof l.color === 'string' && /^#[0-9a-f]{6}$/i.test(l.color) ? l.color : LABEL_COLORS[7] }))

function cleanPlots(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const kept = Object.entries(raw).filter((x): x is [string, string] => SAFE_ID_RE.test(x[0]) && typeof x[1] === 'string' && !!x[1].trim())
  return kept.length ? Object.fromEntries(kept.slice(0, 200).map(([k, v]) => [k, v.slice(0, 5000)])) : undefined
}

/** Fill in anything missing from an older or hand-edited project.json. */
export function migrateProject(raw: unknown): ProjectFile {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProjectFile>
  if (typeof p.schema === 'number' && p.schema > SCHEMA) {
    throw new Error(`This book was saved by a newer version of ${APP_NAME} (format ${p.schema}). Update the app to open it.`)
  }
  const binder = Array.isArray(p.binder) ? p.binder : []
  return {
    schema: SCHEMA,
    app: APP_ID,
    id: typeof p.id === 'string' ? p.id : newId(),
    title: typeof p.title === 'string' ? p.title : 'Untitled book',
    author: typeof p.author === 'string' ? p.author : '',
    target: typeof p.target === 'number' ? p.target : 0,
    goals: cleanGoals(p.goals),
    settings: cleanSettings(p.settings),
    view: cleanView(p.view),
    binder: binder
      .filter((c) => c && typeof c === 'object')
      .map((c) => ({
        id: safeId(c.id),
        kind: c.kind === 'unnumbered' ? 'unnumbered' : 'chapter',
        title: typeof c.title === 'string' ? c.title : '',
        slug: typeof c.slug === 'string' ? c.slug : '',
        head: typeof c.head === 'string' ? c.head : '',
        ...(matterInfo(c.matter) ? { kind: 'unnumbered' as const, matter: c.matter } : {}),
        ...(c.matter === 'part' && c.intermission === true ? { intermission: true as const, ...(c.samePart === true ? { samePart: true as const } : {}) } : {}),
        ...(typeof c.image === 'string' && IMAGE_RE.test(c.image) ? { image: c.image } : {}),
        scenes: Array.isArray(c.scenes) ? c.scenes.filter((s) => s && ID_RE.test(String(s.id))).map((s) => ({ id: s.id })) : []
      })),
    glossaries: cleanLists(p.glossaries) ?? defaultGlossaries(),
    labels: Array.isArray(p.labels)
      ? cleanLabels(p.labels)
      : defaultLabels(),
    ...(Array.isArray(p.plotlines) && p.plotlines.length ? { plotlines: cleanLabels(p.plotlines) } : {}),
    ...(typeof p.cover === 'string' && IMAGE_RE.test(p.cover) ? { cover: p.cover } : {}),
    dictionary: Array.isArray(p.dictionary) ? p.dictionary.filter((w): w is string => typeof w === 'string' && !!w.trim()).slice(0, 20000) : [],
    ...(p.track === true ? { track: true } : {}),
    ...(cleanLink(p.series) ? { series: cleanLink(p.series) } : {}),
    ...(cleanLeft(p.leftSeries) ? { leftSeries: cleanLeft(p.leftSeries) } : {}),
    created: typeof p.created === 'string' ? p.created : now(),
    updated: typeof p.updated === 'string' ? p.updated : now()
  }
}

function cleanLists(raw: unknown): GlossaryList[] | null {
  if (!Array.isArray(raw)) return null
  return raw
    .filter((g) => g && typeof g.name === 'string')
    .map((g) => ({ id: safeId(g.id), name: g.name as string, ...(g.series === true ? { series: true } : {}) }))
}

function cleanLink(raw: unknown): SeriesLink | undefined {
  const l = (raw && typeof raw === 'object' ? raw : {}) as Partial<SeriesLink>
  if (typeof l.path !== 'string' || !l.path.trim()) return undefined
  const n = typeof l.number === 'number' && Number.isFinite(l.number) ? Math.round(l.number) : 1
  return { path: l.path, number: Math.min(999, Math.max(1, n)) }
}

const rowsOf = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((r) => r && typeof r === 'object') : [])
const strOf = (v: unknown): string => (typeof v === 'string' ? v : '')
const numberOf = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(999, Math.max(1, Math.round(v))) : 1)

function cleanThreads(raw: unknown): PlotThread[] {
  return rowsOf(raw).map((t) => ({
    id: safeId(t.id),
    title: strOf(t.title),
    status: t.status === 'resolved' ? 'resolved' : 'open',
    book: strOf(t.book),
    notes: strOf(t.notes)
  }))
}

function cleanLeft(raw: unknown): LeftSeries | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const l = raw as Record<string, unknown>
  return {
    title: strOf(l.title) || 'Untitled series',
    number: numberOf(l.number),
    arc: strOf(l.arc),
    threads: cleanThreads(l.threads),
    books: rowsOf(l.books).map((b) => ({ id: strOf(b.id), title: strOf(b.title), number: numberOf(b.number) })),
    left: strOf(l.left) || now()
  }
}

export function newSeries(title: string): SeriesFile {
  return { schema: SCHEMA, app: SERIES_APP_ID, id: newId(), title, glossaries: [], books: [], arc: '', threads: [], created: now(), updated: now() }
}

export function newThread(title = '', book = ''): PlotThread {
  return { id: newId(), title, status: 'open', book, notes: '' }
}

/** Clean a series.json read from disk. */
export function migrateSeries(raw: unknown): SeriesFile {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (typeof s.schema === 'number' && s.schema > SCHEMA) {
    throw new Error(`This series was saved by a newer version of ${APP_NAME}. Update the app to open it.`)
  }
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((r) => r && typeof r === 'object') : [])
  return {
    schema: SCHEMA,
    app: SERIES_APP_ID,
    id: typeof s.id === 'string' && s.id ? s.id : newId(),
    title: str(s.title) || 'Untitled series',
    glossaries: (cleanLists(s.glossaries) || []).map((g) => ({ id: g.id, name: g.name })),
    books: rows(s.books)
      .filter((b) => typeof b.path === 'string' && b.path)
      .map((b) => ({
        id: str(b.id),
        title: str(b.title),
        number: typeof b.number === 'number' && Number.isFinite(b.number) ? Math.min(999, Math.max(1, Math.round(b.number))) : 1,
        path: b.path as string
      })),
    arc: str(s.arc),
    threads: cleanThreads(s.threads),
    created: str(s.created) || now(),
    updated: str(s.updated) || now()
  }
}

export function migrateScene(raw: unknown, id: string): SceneFile {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<SceneFile>
  if (typeof s.schema === 'number' && s.schema > SCHEMA) {
    throw new Error(`A scene was saved by a newer version of ${APP_NAME}. Update the app to open this book.`)
  }
  const doc = s.doc && typeof s.doc === 'object' && s.doc.type === 'doc' ? s.doc : emptyDoc()
  return {
    schema: SCHEMA,
    id,
    title: typeof s.title === 'string' ? s.title : '',
    status: s.status === 'revised' || s.status === 'final' || s.status === 'outline' ? s.status : 'draft',
    ...(typeof s.synopsis === 'string' && s.synopsis ? { synopsis: s.synopsis.slice(0, 5000) } : {}),
    ...(cleanPlots(s.plots) ? { plots: cleanPlots(s.plots) } : {}),
    ...(typeof s.pov === 'string' && s.pov.trim() ? { pov: s.pov.trim().slice(0, 100) } : {}),
    ...(typeof s.label === 'string' && SAFE_ID_RE.test(s.label) ? { label: s.label } : {}),
    // Kept when empty: a file with no slug at all was written by a version that doesn't know it.
    ...(typeof s.slug === 'string' ? { slug: s.slug } : {}),
    doc,
    comments: Array.isArray(s.comments)
      ? s.comments
          .filter((c) => c && typeof c.id === 'string' && SAFE_ID_RE.test(c.id))
          .map((c) => ({
            id: c.id,
            text: typeof c.text === 'string' ? c.text : '',
            author: c.author === 'claude' ? 'claude' : 'me',
            ...(c.author === 'claude' && agentName(c.agent) ? { agent: agentName(c.agent) } : {}),
            created: typeof c.created === 'string' ? c.created : now()
          }))
      : [],
    updated: typeof s.updated === 'string' ? s.updated : now()
  }
}

export function migrateEntry(raw: unknown, id: string): GlossaryEntry {
  const e = (raw && typeof raw === 'object' ? raw : {}) as Partial<GlossaryEntry>
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  return {
    schema: SCHEMA,
    id,
    list: str(e.list),
    name: str(e.name),
    aliases: Array.isArray(e.aliases) ? e.aliases.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim()) : [],
    summary: str(e.summary),
    notes: str(e.notes),
    updated: str(e.updated) || now()
  }
}

export function newCase(title = 'New case'): CaseFile {
  return {
    schema: SCHEMA,
    id: newId(),
    title,
    status: 'open',
    summary: '',
    victim: '',
    when: '',
    where: '',
    suspects: [],
    evidence: [],
    clues: [],
    questions: [],
    timeline: [],
    notes: '',
    updated: now()
  }
}

/** Clean a case read from disk: unknown fields dropped, missing ones filled. */
export function migrateCase(raw: unknown, id: string): CaseFile {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  const rows = <T>(v: unknown, f: (r: Record<string, unknown>) => T): T[] =>
    Array.isArray(v) ? v.filter((r) => r && typeof r === 'object').map((r) => f(r as Record<string, unknown>)) : []
  const rid = (r: Record<string, unknown>): string => (typeof r.id === 'string' && r.id ? r.id : newId())
  return {
    schema: SCHEMA,
    id,
    title: str(c.title) || 'Untitled case',
    status: c.status === 'solved' || c.status === 'cold' ? c.status : 'open',
    summary: str(c.summary),
    victim: str(c.victim),
    when: str(c.when),
    where: str(c.where),
    suspects: rows(c.suspects, (r) => ({
      id: rid(r),
      entry: str(r.entry),
      name: str(r.name),
      motive: str(r.motive),
      alibi: str(r.alibi),
      status: r.status === 'cleared' || r.status === 'culprit' ? r.status : 'suspect'
    })),
    evidence: rows(c.evidence, (r) => ({ id: rid(r), item: str(r.item), found: str(r.found), scene: str(r.scene), notes: str(r.notes) })),
    clues: rows(c.clues, (r) => ({
      id: rid(r),
      text: str(r.text),
      kind: r.kind === 'red herring' ? 'red herring' : 'clue',
      planted: str(r.planted),
      revealed: str(r.revealed)
    })),
    questions: rows(c.questions, (r) => ({ id: rid(r), text: str(r.text), answered: r.answered === true })),
    timeline: rows(c.timeline, (r) => ({ id: rid(r), when: str(r.when), what: str(r.what), scene: str(r.scene) })),
    notes: str(c.notes),
    updated: str(c.updated) || now(),
    ...(c.series === true ? { series: true } : {})
  }
}

/* ---------- story timeline ---------- */

export const TRACKS = ['Crime', 'Investigation', 'Backstory', 'Supernatural', 'Personal']

export function newEvent(title = '', order = Date.now()): TimelineEvent {
  return { schema: SCHEMA, id: newId(), title, date: '', time: '', when: '', track: '', scenes: [], cases: [], entries: [], notes: '', order, updated: now() }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** A date as YYYY-MM-DD if it is a real calendar date, else ''. */
export function cleanDate(v: unknown): string {
  if (typeof v !== 'string' || !DATE_RE.test(v.trim())) return ''
  const [y, m, d] = v.trim().split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? v.trim() : ''
}
/** A time as HH:MM (24-hour), also from "11:42 pm" or "9am", else ''. */
export function cleanTime(v: unknown): string {
  if (typeof v !== 'string') return ''
  const t = v.trim().toLowerCase().replace(/\./g, '')
  if (TIME_RE.test(t)) return t
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t)
  if (!m) return ''
  let h = +m[1]
  const min = m[2] ? +m[2] : 0
  if (min > 59) return ''
  if (m[3]) {
    if (h < 1 || h > 12) return ''
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0)
  } else if (h > 23 || !m[2]) return ''
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

/** Clean a timeline event read from disk: unknown fields dropped, missing ones filled. */
/** The longest notes a timeline event keeps, in characters. */
export const EVENT_NOTES_MAX = 20000
export function migrateEvent(raw: unknown, id: string): TimelineEvent {
  const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const str = (v: unknown, max = EVENT_NOTES_MAX): string => (typeof v === 'string' ? v.slice(0, max) : '')
  const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && ID_RE.test(x)))] : [])
  return {
    schema: SCHEMA,
    id,
    title: str(e.title, 500),
    date: cleanDate(e.date),
    time: cleanTime(e.time),
    when: str(e.when, 200),
    track: str(e.track, 60).trim(),
    scenes: ids(e.scenes),
    cases: ids(e.cases),
    entries: ids(e.entries),
    notes: str(e.notes),
    order: typeof e.order === 'number' && Number.isFinite(e.order) ? e.order : 0,
    updated: str(e.updated, 40) || now()
  }
}

/**
 * Events in story order: dated ones by date, then time (an event with no time
 * comes first on its day), then `order`; undated ones after them, by `order`.
 */
export function storyOrder(events: TimelineEvent[]): TimelineEvent[] {
  const key = (e: TimelineEvent): string => (e.date ? `0${e.date}${e.time ? 'T' + e.time : ' '}` : '1')
  return [...events].sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    return ka < kb ? -1 : ka > kb ? 1 : a.order - b.order || a.id.localeCompare(b.id)
  })
}

/**
 * Events in reading order: by the first linked scene the reader reaches, then
 * story order. Events in no scene are left out. `flashback` marks an event that
 * happens before one the reader has already been shown (told out of order).
 */
export function readingOrder(events: TimelineEvent[], binder: ChapterEntry[]): { event: TimelineEvent; scene: string; flashback: boolean }[] {
  const pos = new Map<string, number>()
  for (const c of binder) for (const s of c.scenes) pos.set(s.id, pos.size)
  const story = storyOrder(events)
  const rank = new Map(story.map((e, i) => [e.id, i]))
  const rows: { event: TimelineEvent; scene: string; at: number }[] = []
  for (const e of story) {
    const at = e.scenes.map((s) => ({ s, p: pos.get(s) })).filter((x): x is { s: string; p: number } => x.p !== undefined).sort((a, b) => a.p - b.p)[0]
    if (at) rows.push({ event: e, scene: at.s, at: at.p })
  }
  rows.sort((a, b) => a.at - b.at || rank.get(a.event.id)! - rank.get(b.event.id)!)
  // Only a whole day back counts: cutting between strands within one day is normal.
  let latest = ''
  return rows.map((r) => {
    const d = r.event.date
    const flashback = !!d && !!latest && d < latest
    if (d > latest) latest = d
    return { event: r.event, scene: r.scene, flashback }
  })
}

/** Every scene that mentions an entry by name or alias (whole words, case-sensitive). */
export function mentions(entry: GlossaryEntry, data: ProjectData): { chapter: ChapterEntry; scene: string; count: number }[] {
  const names = [entry.name, ...entry.aliases].map((n) => n.trim()).filter((n) => n.length > 1)
  if (!names.length) return []
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'gu')
  const out: { chapter: ChapterEntry; scene: string; count: number }[] = []
  for (const ch of data.project.binder) {
    for (const ref of ch.scenes) {
      const s = data.scenes[ref.id]
      if (!s || s.unreadable) continue
      const count = (docText(s.doc, ' ').match(re) || []).length
      if (count) out.push({ chapter: ch, scene: ref.id, count })
    }
  }
  return out
}

/* ---------- text helpers ---------- */

/** The text's words, one line per paragraph, as they read with tracked changes accepted. */
export function docText(json: DocJSON, sep = '\n'): string {
  const doc = accepted(json).doc
  const out: string[] = []
  const walk = (n: DocJSON): string => {
    if (n.type === 'text') return n.text || ''
    if (n.type === 'hard_break') return ' '
    return (n.content || []).map(walk).join('')
  }
  for (const b of doc.content || []) out.push(walk(b))
  return out.join(sep)
}

export const countWords = (text: string): number => (text.match(/\S+/g) || []).length

/**
 * Each text's word count and first words. The sidebar and footer ask for every
 * scene's after each keystroke, and only the scene typed in has changed: an
 * edit always makes a new document rather than changing the old one.
 */
const facts = new WeakMap<DocJSON, { words: number; start: string }>()
function docFacts(doc: DocJSON): { words: number; start: string } {
  let f = facts.get(doc)
  if (!f) {
    const t = docText(doc, ' ')
    const all = t.match(/\S+/g) || []
    facts.set(doc, (f = { words: all.length, start: all.slice(0, 6).join(' ') }))
  }
  return f
}

export function sceneWords(scene: SceneFile | undefined): number {
  return scene && !scene.unreadable ? docFacts(scene.doc).words : 0
}

export function sceneLabel(scene: SceneFile | undefined, index: number): string {
  if (!scene) return 'Missing scene'
  if (scene.unreadable) return 'Unreadable scene file'
  if (scene.title.trim()) return scene.title.trim()
  const t = docFacts(scene.doc).start
  return t ? t + '…' : `Scene ${index + 1}`
}

function titleCase(s: string): string {
  return s.replace(/(^|-|\s)([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase())
}
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = ',,twenty,thirty,forty,fifty,sixty,seventy,eighty,ninety'.split(',')
export const numberWords = (n: number): string =>
  n < 20 ? ONES[n] : n < 100 ? TENS[(n / 10) | 0] + (n % 10 ? '-' + ONES[n % 10] : '') : String(n)

export function chapterLabel(n: number, style: BookSettings['chLabel']): string {
  switch (style) {
    case 'words':
      return 'Chapter ' + titleCase(numberWords(n))
    case 'num':
      return 'Chapter ' + n
    case 'bare':
      return titleCase(numberWords(n))
    case 'digit':
      return String(n)
    default:
      return ''
  }
}

/**
 * What a numbered chapter with no title of its own is called in print: "Chapter 8",
 * or "Chapter Eight" in a book whose chapter openings spell their numbers.
 * Worked out where it shows and never saved, so it follows the chapter's place.
 */
export const defaultTitle = (n: number, S: Pick<BookSettings, 'opening' | 'chLabel'>): string =>
  chapterLabel(n, S.opening === 'classic' && (S.chLabel === 'words' || S.chLabel === 'bare') ? 'words' : 'num')

/** The label above a classic chapter opening. With no title either, the number shows whatever the setting, or the page would open with nothing. */
export const openingLabel = (n: number, style: BookSettings['chLabel'], title: string): string =>
  chapterLabel(n, style) || (title.trim() ? '' : chapterLabel(n, 'num'))

/**
 * What a chapter's running head says when a page header is set to show the
 * chapter: its own running head if one is set, else its title, else its number
 * (`numbered`, from defaultTitle), else, for an unnumbered section, the book's title.
 */
export function chapterHead(ch: Pick<ChapterEntry, 'title' | 'head'>, bookTitle: string, numbered = ''): string {
  return (ch.head || '').trim() || ch.title.trim() || numbered || bookTitle.trim()
}

/** The text of a page header, given what that side is set to show. */
export function headText(k: HeadSource, chapterHeadText: string, S: Pick<BookSettings, 'headVersoText' | 'headRectoText'>, recto: boolean, title: string, author: string): string {
  switch (k) {
    case 'chapter':
      return chapterHeadText
    case 'title':
      return title
    case 'author':
      return author
    case 'custom':
      return (recto ? S.headRectoText : S.headVersoText) || ''
    default:
      return ''
  }
}

/**
 * Bring `want` up to date with changes made since: a field that is the same in
 * `want` and `was` wasn't part of the step between them, so it takes its value
 * in `now`. Rows are matched by id; `except` names fields to leave as wanted.
 */
export function keepLater<T extends { id: string }>(want: T[], was: T[], now: T[], except: (keyof T)[] = []): T[] {
  return want.map((w) => {
    const o = was.find((x) => x.id === w.id)
    const n = now.find((x) => x.id === w.id)
    if (!o || !n) return w
    const out = { ...w }
    for (const k of new Set([...Object.keys(w), ...Object.keys(o), ...Object.keys(n)]) as Set<keyof T>) {
      if (except.includes(k) || JSON.stringify(w[k]) !== JSON.stringify(o[k])) continue
      if (n[k] === undefined) delete out[k]
      else out[k] = n[k]
    }
    return out
  })
}

/**
 * Fold changes another program (Claude, through the MCP server) made to
 * project.json into this window's copy, when this window has unsaved changes
 * of its own: chapters, scenes and glossary lists that are new on disk are
 * added; nothing of ours is removed or reordered.
 */
export function mergeProject(ours: ProjectFile, theirs: ProjectFile, base?: ProjectFile): ProjectFile {
  const out: ProjectFile = JSON.parse(JSON.stringify(ours))
  // With the file as it was before either changed it: what we didn't touch
  // follows theirs, and what we deleted isn't put back.
  if (base) {
    if (JSON.stringify(ours.binder) === JSON.stringify(base.binder)) out.binder = JSON.parse(JSON.stringify(theirs.binder))
    else out.binder = keepLater(out.binder, base.binder, theirs.binder, ['scenes'])
    out.glossaries = keepLater(out.glossaries, base.glossaries, theirs.glossaries)
    if (out.labels) out.labels = keepLater(out.labels, base.labels ?? [], theirs.labels ?? [])
    if (out.plotlines) out.plotlines = keepLater(out.plotlines, base.plotlines ?? [], theirs.plotlines ?? [])
  }
  const gone = {
    chapters: new Set(base?.binder.map((c) => c.id)),
    scenes: new Set(base?.binder.flatMap((c) => c.scenes.map((s) => s.id))),
    lists: new Set(base?.glossaries.map((g) => g.id)),
    labels: new Set(base?.labels?.map((l) => l.id)),
    plotlines: new Set(base?.plotlines?.map((l) => l.id)),
    words: new Set(base?.dictionary)
  }
  const have = new Set([...out.binder.flatMap((c) => c.scenes.map((s) => s.id)), ...gone.scenes])
  theirs.binder.forEach((tc, ti) => {
    let oc = out.binder.find((c) => c.id === tc.id)
    if (!oc) {
      if (gone.chapters.has(tc.id)) return
      const scenes = tc.scenes.filter((s) => !have.has(s.id))
      if (!scenes.length) return
      oc = { ...JSON.parse(JSON.stringify(tc)), scenes: [] } as ChapterEntry
      // Put a new chapter after the chapter it follows on disk.
      let prev = -1
      for (let i = ti - 1; i >= 0 && prev < 0; i--) prev = out.binder.findIndex((c) => c.id === theirs.binder[i].id)
      out.binder.splice(prev + 1, 0, oc)
    }
    tc.scenes.forEach((ts, si) => {
      if (have.has(ts.id)) return
      const prev = si > 0 ? oc!.scenes.findIndex((s) => s.id === tc.scenes[si - 1].id) : -1
      oc!.scenes.splice(prev + 1, 0, { id: ts.id })
      have.add(ts.id)
    })
  })
  for (const g of theirs.glossaries) if (!gone.lists.has(g.id) && !out.glossaries.some((x) => x.id === g.id)) out.glossaries.push({ ...g })
  for (const l of theirs.labels ?? []) if (!gone.labels.has(l.id) && !(out.labels ??= []).some((x) => x.id === l.id)) out.labels.push({ ...l })
  for (const l of theirs.plotlines ?? []) if (!gone.plotlines.has(l.id) && !(out.plotlines ??= []).some((x) => x.id === l.id)) out.plotlines.push({ ...l })
  for (const w of theirs.dictionary) if (!gone.words.has(w) && !out.dictionary.includes(w)) out.dictionary.push(w)
  return out
}

/** File-name-safe version of a title. */
export const safeName = (t: string): string => {
  const n =
    (t || 'Untitled')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'Untitled'
  // Windows keeps these names for devices, whatever ending they get.
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n) ? '_' + n : n
}

/** Words the spell check should accept for this book: glossary names and aliases, and its own dictionary. */
export function bookWords(data: ProjectData): string[] {
  const out = new Set<string>(data.project.dictionary)
  for (const e of Object.values(data.entries))
    for (const n of [e.name, ...e.aliases]) for (const w of n.split(/[\s\u2013\u2014-]+/u)) {
      const t = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/['\u2019]s$/u, '')
      if (t.length > 1) out.add(t)
    }
  return [...out]
}

/** Words in the book: every scene the binder lists (not scenes left over from an undo). */
export function bookWordCount(data: ProjectData): number {
  let n = 0
  for (const ch of data.project.binder) for (const r of ch.scenes) n += sceneWords(data.scenes[r.id])
  return n
}

/**
 * A stand-in for a scene whose file couldn't be read. It keeps the scene's place
 * in the book; the app shows it locked and never writes it.
 */
export function unreadableScene(id: string, why: string): SceneFile {
  return {
    schema: SCHEMA,
    id,
    title: '',
    status: 'draft',
    doc: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: `This scene’s file couldn’t be read, so ${APP_NAME} has left it exactly as it is on disk and won’t save over it.` }] },
        { type: 'paragraph', content: [{ type: 'text', text: `File: manuscript/${id}.json. Problem: ${why || 'unknown'}.` }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'If a sync service is still downloading it, wait and reopen the book. Otherwise restore the file from a backup or from the trash folder, then reopen the book.' }] }
      ]
    },
    comments: [],
    updated: now(),
    unreadable: why || 'unknown'
  }
}
