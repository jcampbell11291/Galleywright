// What an AI assistant (Claude Desktop, Gemini CLI, LM Studio…) can do with a
// Galleywright book through the MCP server. Each call reads the files fresh,
// so it sees whatever the app last saved, and every scene the assistant
// changes gets a snapshot first, so the writer can compare and restore.
// Nothing here deletes anything for good: planning items go to the book's
// trash folder, and can be put back from it.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { BOOK_PLAN, newPlan, planWords, type PlanDoc } from '../core/planning'
import { CASE_ROWS, listTrash, readPlans, trashCase, trashCaseRow, trashEntry, trashEvent, trashPlanCopy, writePlan, type CaseRows, type TrashItem } from '../main/store'
import {
  EVENT_NOTES_MAX,
  dropRepeats,
  ownTitle,
  staleTitle,
  storyEnd,
  isBreak,
  isPart,
  chapterRefs,
  partsOf,
  setBreak,
  startsPart,
  setNumbered,
  typedNumber,
  matterInfo,
  carryTimes,
  setTime,
  timeOf,
  matterIndex,
  numbering,
  partEnd,
  partName,
  MATTER,
  LABEL_COLORS,
  newThread,
  type DocJSON,
  type MatterKind,
  type PlotThread,
  ID_RE,
  agentLabel,
  agentName,
  chapterLabel,
  docText,
  mentions,
  migrateCase,
  migrateEntry,
  migrateEvent,
  cleanDate,
  cleanTime,
  newCase,
  newEvent,
  storyOrder,
  newChapter,
  newEntry,
  newId,
  newScene,
  newSnapshot,
  now,
  sceneLabel,
  sceneWords,
  STATUSES,
  type CaseFile,
  type ChapterEntry,
  type GlossaryEntry,
  type ProjectData,
  type SceneFile,
  type SeriesView,
  type TimelineEvent
} from '../core/model'
import { changesIn, hasChanges } from '../core/track'
import { readDoc } from '../editor/editor'
import { rewriteTracked } from '../editor/track'
import { commentQuotes, docToMarkup, markComment, markupToDoc, moveComments, replaceText } from '../editor/textops'
import { writeSeriesInfo, isProjectFolder, trustFolder, useTrustFile, listSnapshots, readProjectFolder, readScene, writeCase, writeEntry, writeEvent, writeProject, writeScene, writeSnapshot } from '../main/store'
import { dailyTarget, dayKey, goalLine, history, pace, streak } from '../core/goals'

/* ---------- finding the book ---------- */

/** The folder where the app keeps its recent-books list (Electron's userData for "Galleywright"). */
export function appDataDir(): string {
  if (process.env.GALLEY_USERDATA) return process.env.GALLEY_USERDATA
  const home = os.homedir()
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  return path.join(base, 'Galleywright')
}

/* ---------- which assistant is calling ---------- */

let agent = 'Claude'

/** The assistant's name, shown on its comments and snapshots in the app. */
export const agentNow = (): string => agent

/**
 * Name the assistant from what its app reports when it connects (MCP
 * clientInfo), unless GALLEY_AI_NAME names it. Unknown apps get their own
 * reported name, tidied, or "AI assistant".
 */
export function setAgentFromClient(clientName?: string, clientTitle?: string): string {
  const forced = agentName(process.env.GALLEY_AI_NAME)
  if (forced) return (agent = forced)
  const n = (clientName || '').toLowerCase()
  const known: [RegExp, string][] = [
    [/claude|^local-agent-mode/, 'Claude'],
    [/gemini/, 'Gemini'],
    [/lm[\s-]?studio|lmstudio/, 'LM Studio'],
    [/chatgpt|openai|codex/, 'ChatGPT'],
    [/copilot|visual studio code|vscode/, 'Copilot'],
    [/cursor/, 'Cursor'],
    [/jan\b/, 'Jan'],
    [/msty/, 'Msty'],
    [/anythingllm/, 'AnythingLLM'],
    [/ollama/, 'Ollama'],
    [/goose/, 'Goose']
  ]
  for (const [re, label] of known) if (re.test(n)) return (agent = label)
  return (agent = agentName(clientTitle) || agentName(clientName) || 'AI assistant')
}

/** A folder the person chose for this server (Claude Desktop's extension settings, --book, or GALLEY_BOOK), if any. */
const configured = (): string => {
  const v = (process.env.GALLEY_BOOK || '').trim()
  return v && !v.startsWith('${') ? v : ''
}

export interface BookRef {
  path: string
  title: string
  opened: string
}

/** Books the assistant may open: the configured folder, and the app's recent books that still exist. */
export async function listBooks(): Promise<BookRef[]> {
  const out: BookRef[] = []
  // Series on network shares are followed only where the writer chose a folder (see trustFolder in store.ts).
  useTrustFile(path.join(appDataDir(), 'trusted-network-folders.json'))
  const conf = configured()
  if (conf) {
    await trustFolder(conf)
    // A folder that holds books (not a book itself) offers each book in it.
    if (await isProjectFolder(conf)) out.push({ path: conf, title: await titleOf(conf), opened: '' })
    else
      for (const n of await fs.readdir(conf).catch(() => [] as string[])) {
        const p = path.join(conf, n)
        if (n.endsWith('.galley') && (await isProjectFolder(p))) out.push({ path: p, title: await titleOf(p), opened: '' })
      }
  }
  try {
    const list = JSON.parse(await fs.readFile(path.join(appDataDir(), 'recent.json'), 'utf8'))
    if (Array.isArray(list))
      for (const r of list)
        if (r && typeof r.path === 'string' && !out.some((b) => b.path === r.path) && (await isProjectFolder(r.path)))
          out.push({ path: r.path, title: typeof r.title === 'string' ? r.title : path.basename(r.path), opened: String(r.opened || '') })
  } catch {
    /* the app hasn't opened a book on this computer yet */
  }
  return out
}

async function titleOf(dir: string): Promise<string> {
  try {
    const j = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'))
    return typeof j.title === 'string' ? j.title : path.basename(dir)
  } catch {
    return path.basename(dir)
  }
}

/** The book a tool call means: by title or path, or the most recently opened one. */
export async function resolveBook(book?: string): Promise<string> {
  const books = await listBooks()
  if (!books.length)
    throw new Error('No Galleywright book found. Open your book in Galleywright once (so it appears in its recent books), or set the book folder in your AI app’s settings for Galleywright (see “Connect other AI apps” in Galleywright).')
  if (!book?.trim()) return books[0].path
  const q = book.trim().toLowerCase()
  const hit = books.find((b) => b.path.toLowerCase() === q) || books.find((b) => b.title.toLowerCase() === q) || books.find((b) => b.title.toLowerCase().includes(q))
  if (!hit) throw new Error(`No book called “${book}”. Books available: ${books.map((b) => b.title).join(', ')}.`)
  return hit.path
}

/* ---------- reading ---------- */

interface Loaded extends ProjectData {
  dir: string
  series: SeriesView | null
}

async function load(book?: string): Promise<Loaded> {
  const dir = await resolveBook(book)
  const o = await readProjectFolder(dir)
  return { dir, project: o.project, scenes: o.scenes, entries: o.entries, cases: o.cases, events: o.events || {}, series: o.series ?? null }
}

/** Reference for a scene, like "3.2" (Chapter 3, scene 2) or "F1.1" (see chapterRefs). */
const refOf = (b: ChapterEntry[], sid: string): string => {
  const ch = b.find((c) => c.scenes.some((x) => x.id === sid))
  return ch ? `${chRef(b, ch)}.${ch.scenes.findIndex((x) => x.id === sid) + 1}` : sid
}
const chRef = (b: ChapterEntry[], ch: ChapterEntry): string => chapterRefs(b).get(ch.id) ?? ch.id

function chapterName(d: ProjectData, ch: ChapterEntry): string {
  const { binder, settings } = d.project
  const nums = numbering(binder, settings.partRestart)
  const n = nums.get(ch.id) ?? 0
  const title = ownTitle(ch)
  if (isPart(ch)) return partName(n, title, 'num')
  if (ch.kind !== 'chapter' && !ch.matter && typedNumber(title)) return title
  // Where numbers restart in each part, "Chapter 1" alone could be any of them.
  const part = ch.kind === 'chapter' && settings.partRestart ? partsOf(binder).get(ch.id) : undefined
  const label = ch.kind === 'chapter' ? `${part ? `Part ${nums.get(part.id)}, ` : ''}${chapterLabel(n, 'num')}` : matterInfo(ch.matter)?.label ?? 'Unnumbered section'
  return title && title.toLowerCase() !== label.toLowerCase() ? `${label}: ${title}` : label
}

/** Where a scene is, in words, so that a wrong target shows: "Chapter 8, scene 4 (A new death) [8.4]". */
function sceneName(d: ProjectData, scene: SceneFile): string {
  const b = d.project.binder
  const ch = b.find((c) => c.scenes.some((x) => x.id === scene.id))
  if (!ch) return `scene ${scene.id}`
  return `${chapterName(d, ch)}, scene ${ch.scenes.findIndex((x) => x.id === scene.id) + 1}${scene.title.trim() ? ` (${scene.title.trim()})` : ''} [${refOf(b, scene.id)}]`
}

/** In a book whose chapter numbers were typed as titles, the app counts only the chapters it numbers, so one of those may print another number. */
function printsAs(d: ProjectData, ch: ChapterEntry): string {
  const { binder, settings } = d.project
  const n = numbering(binder, settings.partRestart).get(ch.id)
  const byHand = binder.some((c) => c.kind === 'unnumbered' && !c.matter && typedNumber(c.title))
  return byHand && String(n) !== chRef(binder, ch) ? ` It prints as Chapter ${n} until the other chapters are numbered too.` : ''
}

/** Says so when a chapter's title is only another chapter's number, which isn't shown. */
function staleNote(d: ProjectData, ch: ChapterEntry): string {
  const n = numbering(d.project.binder, d.project.settings.partRestart).get(ch.id)
  const t = staleTitle(ch, n)
  return t ? ` Its title “${t}” is only a number, and not its own, so it is saved but shows as Chapter ${n}.` : ''
}

const REFS = 'chapters go by number (8), parts are P1, P2…, intermissions I1…, front matter F1…, back matter B1…, other unnumbered sections U1…'

function findChapter(d: ProjectData, ref: string): ChapterEntry {
  const r = String(ref).trim()
  const refs = chapterRefs(d.project.binder)
  const ch = d.project.binder.find((c) => c.id === r || refs.get(c.id) === r.toUpperCase())
  if (!ch) throw new Error(`No chapter “${ref}”. Use its reference in get_outline (${REFS}) or its id.`)
  return ch
}

function findScene(d: ProjectData, ref: string): { ch: ChapterEntry; scene: SceneFile; index: number } {
  const r = String(ref).trim()
  let ch: ChapterEntry | undefined
  let index = -1
  const m = /^([PIFBU]?\d+)\.(\d+)$/i.exec(r)
  if (m) {
    const refs = chapterRefs(d.project.binder)
    ch = d.project.binder.find((c) => refs.get(c.id) === m[1].toUpperCase())
    index = +m[2] - 1
    if (!ch?.scenes[index]) ch = undefined
  } else if (ID_RE.test(r)) {
    ch = d.project.binder.find((c) => c.scenes.some((s) => s.id === r))
    index = ch ? ch.scenes.findIndex((s) => s.id === r) : -1
  }
  if (!ch) throw new Error(`No scene “${ref}”. Use a reference from get_outline, such as 2.1 (Chapter 2, scene 1), or a scene id.`)
  const scene = d.scenes[ch.scenes[index].id]
  if (!scene) throw new Error(`Scene ${ref}’s file couldn’t be read, so it is left alone.`)
  return { ch, scene, index }
}

/** Where in the binder something goes that is put after a chapter, or first (0). `moving` is taken out of the binder first. */
function placeAfter(d: ProjectData, after: number | string, moving?: ChapterEntry): number {
  const rest = d.project.binder.filter((c) => c !== moving)
  if (String(after).trim() !== '0') {
    const to = findChapter(d, String(after))
    if (to === moving) throw new Error('That is the chapter being moved. Give the one it should follow.')
    return rest.indexOf(to) + 1
  }
  const side = matterInfo(moving?.matter)?.side
  if (side === 'front' || side === 'back') return 0
  // A part goes before everything but the front matter; a chapter goes before the first chapter, inside its part.
  const i = rest.findIndex((c) => (side ? matterInfo(c.matter)?.side !== 'front' : !c.matter))
  return i < 0 ? storyEnd(rest) : i
}

export async function outline(book?: string): Promise<string> {
  const d = await load(book)
  const p = d.project
  const lines = [`# ${p.title}${p.author ? ` by ${p.author}` : ''}`, `Folder: ${d.dir}`, '']
  const plans = await readPlans(d.dir)
  const bp = plans[BOOK_PLAN]
  if (bp?.summary.trim() || planWords(bp)) lines.push(`Book plan: ${bp!.summary.trim() || '(no summary)'}${planWords(bp) ? ` · planning document ${planWords(bp)} words (read_plan book)` : ''}`, '')
  let total = 0
  const refs = chapterRefs(p.binder)
  p.binder.forEach((ch) => {
    const at = refs.get(ch.id)!
    const words = ch.scenes.reduce((a, s) => a + sceneWords(d.scenes[s.id]), 0)
    total += words
    lines.push(`## ${at}. ${chapterName(d, ch)}${((t) => (t ? ` (${t})` : ''))(timeOf(ch, d.scenes[ch.scenes[0]?.id]))} · ${words.toLocaleString('en-US')} words · id ${ch.id}`)
    const pl = plans[ch.id]
    if (pl?.summary.trim() || planWords(pl)) lines.push(`  Plan: ${pl!.summary.trim().replace(/\s*\n\s*/g, ' ') || '(no summary)'}${planWords(pl) ? ` · planning document ${planWords(pl)} words (read_plan ${at})` : ''}`)
    ch.scenes.forEach((ref, si) => {
      const s = d.scenes[ref.id]
      // A part's page usually says nothing under its name.
      if (startsPart(ch) && s && !sceneWords(s) && !s.comments.length) return
      const c = s?.comments.length ? ` · ${s.comments.length} comment${s.comments.length === 1 ? '' : 's'}` : ''
      const lab = s?.label ? p.labels?.find((l) => l.id === s.label)?.name : ''
      const plan = [s && si > 0 && timeOf(ch, s) ? `time and place: ${timeOf(ch, s)}` : '', s?.pov ? `POV ${s.pov}` : '', lab ? `label ${lab}` : ''].filter(Boolean).join(' · ')
      lines.push(`- [${at}.${si + 1}] ${s ? sceneLabel(s, si) : 'Unreadable scene'} · ${sceneWords(s).toLocaleString('en-US')} words · ${s?.status || ''}${plan ? ' · ' + plan : ''}${c} · id ${ref.id}`)
      if (s?.synopsis) lines.push(`  Synopsis: ${s.synopsis.replace(/\s*\n\s*/g, ' ')}`)
    })
  })
  const byHand = p.binder.filter((c) => c.kind === 'unnumbered' && !c.matter && typedNumber(c.title))
  if (byHand.length)
    lines.push('', `${byHand.length === 1 ? 'One chapter has its number' : `${byHand.length} chapters have their numbers`} typed in the title instead of counted by the app. References follow the typed numbers. If the writer wants the app to number them, update_chapter with numbered: true does it and takes the typed number out of the title.`)
  if (p.labels?.length) lines.push('', `Scene labels: ${p.labels.map((l) => l.name).join(', ')}.`)
  lines.push('', `Total: ${total.toLocaleString('en-US')} words${p.target ? ` of a ${p.target.toLocaleString('en-US')}-word goal` : ''}.`)
  const goal = goalLine(p.goals, p.target, total)
  if (goal) lines.push(goal)
  const lists = p.glossaries.map((g) => `${g.name} (${Object.values(d.entries).filter((e) => e.list === g.id).length}${g.series ? ', shared with the series' : ''})`)
  lines.push(`Glossary lists: ${lists.join(', ') || 'none'}.`)
  const cases = Object.values(d.cases)
  lines.push(`Case files: ${cases.length ? cases.map((c) => `${c.title} [${c.status}]${c.series ? ' (series)' : ''} id ${c.id}`).join('; ') : 'none'}.`)
  const evs = Object.values(d.events).length
  lines.push(`Story timeline: ${evs ? `${evs} event${evs === 1 ? '' : 's'} (list_timeline shows them)` : 'empty'}.`)
  if (d.series) lines.push(d.series.problem ? `Series: ${d.series.problem}` : `Series: book ${p.series?.number ?? '?'} of “${d.series.title}”. read_series shows its plot and other books.`)
  return lines.join('\n')
}

export async function readSeriesTool(book?: string): Promise<string> {
  const d = await load(book)
  const s = d.series
  if (!s) {
    const l = d.project.leftSeries
    if (!l) return `“${d.project.title}” isn’t part of a series.`
    const from = (id: string): string => l.books.find((b) => b.id === id)?.title || ''
    const L = [`“${d.project.title}” isn’t part of a series any more. It was book ${l.number} of “${l.title}” until ${l.left.slice(0, 10)}; this is the series plot it kept from then, which no longer changes with the series.`]
    L.push('', '## Series plot', l.arc || '(none)')
    L.push('', '## Plot threads', ...(l.threads.length ? l.threads.map((t) => `- [${t.status}] ${t.title}${from(t.book) ? ` (from ${from(t.book)})` : ''}${t.notes ? `: ${t.notes}` : ''}`) : ['(none)']))
    return L.join('\n')
  }
  if (s.problem) return s.problem
  const titleOf = (id: string): string => s.books.find((b) => b.id === id)?.title || ''
  const L = [`# ${s.title} (series)`, '', '## Books', ...s.books.map((b) => `${b.number}. ${b.title}${b.id === d.project.id ? ' (this book)' : ''}`)]
  L.push('', '## Series plot', s.arc || '(none yet)')
  L.push('', '## Plot threads', ...(s.threads.length ? s.threads.map((t) => `- [${t.status}] ${t.title}${titleOf(t.book) ? ` (from ${titleOf(t.book)})` : ''}${t.notes ? `: ${t.notes}` : ''} · id ${t.id}`) : ['(none)']))
  const shared = d.project.glossaries.filter((g) => g.series).map((g) => g.name)
  L.push('', `Shared lists: ${shared.join(', ') || 'none'}. Shared cases: ${Object.values(d.cases).filter((c) => c.series).map((c) => c.title).join(', ') || 'none'}.`)
  L.push('Entries in shared lists and shared cases are the same in every book of the series: a change here shows in all of them.')
  return L.join('\n')
}

function sceneText(d: ProjectData, ch: ChapterEntry, scene: SceneFile, index: number): string {
  const quotes = commentQuotes(scene.doc)
  const head = `[${refOf(d.project.binder, scene.id)}] ${chapterName(d, ch)}, scene ${index + 1} of ${ch.scenes.length}${scene.title ? `: ${scene.title}` : ''} · ${sceneWords(scene)} words · ${scene.status}${timeOf(ch, scene) ? ` · time and place: ${timeOf(ch, scene)}` : ''} · id ${scene.id}`
  const n = changesIn(scene.doc).length
  const out = [head, ...(n ? [`(${n} tracked change${n === 1 ? '' : 's'} waiting for the writer; the text below reads as if accepted.)`] : []), '', docToMarkup(scene.doc)]
  if (scene.comments.length) {
    out.push('', '--- Margin comments ---')
    for (const c of scene.comments) {
      const q = quotes.get(c.id)
      out.push(`- (${c.author === 'claude' ? agentLabel(c) : 'Author'}) on “${q ? q.slice(0, 120) : '(text deleted)'}”: ${c.text || '(empty)'}`)
    }
  }
  return out.join('\n')
}

export async function readSceneTool(scene: string, book?: string): Promise<string> {
  const d = await load(book)
  const { ch, scene: s, index } = findScene(d, scene)
  return sceneText(d, ch, s, index)
}

export async function readChapter(chapter: string, book?: string): Promise<string> {
  const d = await load(book)
  const ch = findChapter(d, chapter)
  return ch.scenes
    .map((ref, i) => (d.scenes[ref.id] ? sceneText(d, ch, d.scenes[ref.id], i) : `[scene ${i + 1}: file couldn’t be read]`))
    .join('\n\n* * *\n\n')
}

/** How long a search pattern from an assistant may run. */
const SEARCH_MS = 2000

/**
 * Where a pattern matches in each paragraph, as [start, end] pairs. Some
 * patterns, like (a+)+$, take longer than anyone would wait on some text, and
 * nothing in the same thread can stop one, so they run under a time limit.
 */
function matchAll(paras: string[], source: string): [number, number][][] {
  try {
    // JSON in and out: nothing from this program is handed to the other context.
    const code = `JSON.stringify(JSON.parse(paras).map((p) => [...p.matchAll(new RegExp(source, 'giu'))].map((m) => [m.index, m.index + m[0].length])))`
    return JSON.parse(vm.runInNewContext(code, { paras: JSON.stringify(paras), source }, { timeout: SEARCH_MS }) as string)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new Error('That pattern took too long to search with. Use a simpler one, or plain words.')
    throw e
  }
}

export async function search(query: string, opts: { regex?: boolean; book?: string } = {}): Promise<string> {
  const d = await load(opts.book)
  const source = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  try {
    new RegExp(source, 'giu')
  } catch (e) {
    throw new Error('Bad regular expression: ' + (e as Error).message)
  }
  const paras: { id: string; text: string }[] = []
  for (const ch of d.project.binder)
    for (const ref of ch.scenes) if (d.scenes[ref.id]) for (const text of docText(d.scenes[ref.id].doc).split('\n')) paras.push({ id: ref.id, text })
  const hits: string[] = []
  let total = 0
  matchAll(
    paras.map((p) => p.text),
    source
  ).forEach((found, i) => {
    const { id, text } = paras[i]
    total += found.length
    for (const [from, to] of found) {
      if (hits.length >= 60) break
      const a = Math.max(0, from - 70)
      const b = Math.min(text.length, to + 70)
      hits.push(`[${refOf(d.project.binder, id)}] ${a ? '…' : ''}${text.slice(a, b)}${b < text.length ? '…' : ''}`)
    }
  })
  if (!total) return `No matches for “${query}”.`
  return `${total} match${total === 1 ? '' : 'es'}${total > hits.length ? ` (first ${hits.length} shown)` : ''}:\n` + hits.join('\n')
}

/* ---------- changing scenes ---------- */

/**
 * Keep a copy of the scene before the assistant changes it. One copy covers a
 * run of edits: a new one is taken if that assistant's last copy is over 30
 * minutes old, or if the text isn't as the assistant left it, so what the
 * writer typed in between is always in a copy. Says whether it took one.
 */
/** Each scene's text as this server last wrote it, by book folder and scene. */
const lastWrote = new Map<string, string>()
const wroteKey = (dir: string, id: string): string => `${dir}\n${id}`

async function guard(dir: string, scene: SceneFile, why: string): Promise<boolean> {
  const list = await listSnapshots(dir, scene.id)
  const last = list[0]
  const ours = lastWrote.get(wroteKey(dir, scene.id)) === docToMarkup(scene.doc)
  if (ours && last && last.by === 'claude' && (last.agent || 'Claude') === agent && Date.now() - Date.parse(last.created) < 30 * 60 * 1000) return false
  await writeSnapshot(dir, newSnapshot(scene, `Before ${agent} ${why}`, 'claude', agent))
  return true
}

const kept = (took: boolean): string =>
  took
    ? "A snapshot of the earlier text is in the scene's Snapshots."
    : "No new snapshot: the scene's latest one is from earlier in this run of edits. Use take_snapshot to keep a version in between."


async function saveScene(dir: string, s: SceneFile): Promise<void> {
  s.updated = now()
  await writeScene(dir, s)
}

const TRACKED = ' The writer is tracking changes, so this is marked in the text for them to accept or reject.'
/** Who an assistant's edits are tracked as: with tracking on, or when the scene already has changes waiting. */
const trackedAs = (d: ProjectData, scene: SceneFile): string | null => (d.project.track || hasChanges(scene.doc) ? agent : null)

export async function replaceInScene(a: { scene: string; find: string; replace: string; all?: boolean; book?: string }): Promise<string> {
  const d = await load(a.book)
  const { scene } = findScene(d, a.scene)
  const tracking = trackedAs(d, scene)
  const r = replaceText(scene.doc, a.find, a.replace, !!a.all, tracking)
  const took = await guard(d.dir, scene, 'edited it')
  scene.doc = r.doc
  await saveScene(d.dir, scene)
  lastWrote.set(wroteKey(d.dir, scene.id), docToMarkup(scene.doc))
  return `Changed ${r.count} place${r.count === 1 ? '' : 's'} in ${sceneName(d, scene)}. ${kept(took)}${tracking ? TRACKED : ''}`
}

export async function writeSceneTool(a: { scene: string; text: string; title?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const { scene } = findScene(d, a.scene)
  const took = await guard(d.dir, scene, 'rewrote it')
  // Markup has no comments in it: put each back on its words, if they are still there.
  // Tracked changes keep the words they are on, so there they stay put.
  const tracking = trackedAs(d, scene)
  const moved = tracking
    ? { doc: rewriteTracked(readDoc(scene.doc).doc, readDoc(markupToDoc(a.text)).doc, tracking).toJSON() as DocJSON, kept: new Set(scene.comments.map((c) => c.id)) }
    : moveComments(scene.doc, markupToDoc(a.text))
  scene.doc = moved.doc
  if (typeof a.title === 'string') scene.title = a.title
  // The app keeps a comment whose words were deleted, marked so; the writer's own are never dropped here either.
  const loose = scene.comments.filter((c) => !moved.kept.has(c.id) && c.author !== 'claude')
  scene.comments = scene.comments.filter((c) => moved.kept.has(c.id) || c.author !== 'claude')
  await saveScene(d.dir, scene)
  lastWrote.set(wroteKey(d.dir, scene.id), docToMarkup(scene.doc))
  const lost = loose.length ? ` The words these margin comments by the writer were on are gone; the comments are kept: ${loose.map((c) => c.text || '(empty)').join('; ')}.` : ''
  return `Rewrote ${sceneName(d, scene)}, now ${sceneWords(scene)} words. ${kept(took)}${tracking ? TRACKED : ''}${lost}`
}

/** Planning details of a scene: synopsis, point of view, status and label, and its time and place line. The text is not touched. */
export async function updateSceneInfo(a: { scene: string; slug?: string; synopsis?: string; pov?: string; status?: string; label?: string; plots?: Record<string, string>; book?: string }): Promise<string> {
  const d = await load(a.book)
  const { ch, scene } = findScene(d, a.scene)
  if (typeof a.synopsis === 'string') scene.synopsis = a.synopsis.trim()
  if (typeof a.pov === 'string') scene.pov = a.pov.trim()
  if (a.plots) {
    const plots = { ...scene.plots }
    for (const [name, what] of Object.entries(a.plots)) {
      const p = d.project.plotlines?.find((x) => x.id === name || x.name.toLowerCase() === name.trim().toLowerCase())
      if (!p) throw new Error(`No plotline “${name}”. Plotlines in this book: ${(d.project.plotlines ?? []).map((x) => x.name).join(', ') || 'none'}. Add one with create_plotline.`)
      if (what.trim()) plots[p.id] = what.trim()
      else delete plots[p.id]
    }
    if (Object.keys(plots).length) scene.plots = plots
    else delete scene.plots
  }
  if (typeof a.status === 'string') {
    const st = STATUSES.find((x) => x.id === a.status || x.label.toLowerCase() === a.status!.toLowerCase())
    if (!st) throw new Error(`Status must be one of: ${STATUSES.map((x) => x.id).join(', ')}.`)
    scene.status = st.id
  }
  if (typeof a.label === 'string') {
    if (!a.label.trim()) delete scene.label
    else {
      const l = d.project.labels?.find((x) => x.name.toLowerCase() === a.label!.trim().toLowerCase() || x.id === a.label)
      if (!l) throw new Error(`No label “${a.label}”. Labels in this book: ${(d.project.labels ?? []).map((x) => x.name).join(', ') || 'none'}. The writer adds labels in the Plan view.`)
      scene.label = l.id
    }
  }
  const did = typeof a.slug === 'string' ? setTime(ch, scene, a.slug.trim()) : { project: false }
  await saveScene(d.dir, scene)
  if (did.project) {
    d.project.updated = now()
    await writeProject(d.dir, d.project)
  }
  return `Updated the planning details of ${sceneName(d, scene)}.`
}

const NOT_IN_PART = 'That is a part’s page, which takes no scenes. Use one of the chapters after it.'

/** The binder as it is, to give to carried once scenes have moved. */
const binderNow = (d: ProjectData): ChapterEntry[] => JSON.parse(JSON.stringify(d.project.binder)) as ChapterEntry[]
/** Save the scenes whose time and place went with them, before the project. */
async function carried(d: ProjectData & { dir: string }, before: ChapterEntry[]): Promise<void> {
  for (const id of carryTimes(before, d)) await saveScene(d.dir, d.scenes[id])
}

export async function createScene(a: { chapter: string; slug?: string; text?: string; title?: string; after?: number; book?: string }): Promise<string> {
  const d = await load(a.book)
  const ch = findChapter(d, a.chapter)
  if (startsPart(ch)) throw new Error(NOT_IN_PART)
  const s = newScene(a.title || '', a.text ? markupToDoc(a.text) : undefined)
  // A scene added with no text is planned, not written.
  if (!a.text?.trim()) s.status = 'outline'
  if (a.slug?.trim()) s.slug = a.slug.trim()
  await writeScene(d.dir, s)
  const at = typeof a.after === 'number' ? Math.max(0, Math.min(ch.scenes.length, a.after)) : ch.scenes.length
  const before = binderNow(d)
  d.scenes[s.id] = s
  ch.scenes.splice(at, 0, { id: s.id })
  await carried(d, before)
  d.project.updated = now()
  await writeProject(d.dir, d.project)
  return `Added ${sceneName(d, s)} (id ${s.id}).`
}

export async function createChapter(a: { title?: string; slug?: string; text?: string; summary?: string; after?: number | string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const at = a.after === undefined ? storyEnd(d.project.binder) : placeAfter(d, a.after)
  const s = newScene('', a.text ? markupToDoc(a.text) : undefined)
  if (!a.text?.trim()) s.status = 'outline'
  await writeScene(d.dir, s)
  const ch = newChapter(a.title || '', [s])
  ch.slug = a.slug || ''
  d.project.binder.splice(at, 0, ch)
  dropRepeats(d.project.binder, d.project.settings.partRestart, [ch])
  d.project.updated = now()
  if (a.summary?.trim()) await writePlan(d.dir, { ...newPlan(ch.id), summary: a.summary.trim() })
  await writeProject(d.dir, d.project)
  const ref = chRef(d.project.binder, ch)
  return `Added ${chapterName(d, ch)} [${ref}] (id ${ch.id}), with scene ${ref}.1.${staleNote(d, ch)}${printsAs(d, ch)}${d.project.binder.slice(at + 1).some((c) => !c.matter) ? ' Chapter numbers after it may have changed; run get_outline again.' : ''}`
}

export async function addComment(a: { scene: string; quote: string; comment: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const { scene } = findScene(d, a.scene)
  if (!a.comment.trim()) throw new Error('The comment is empty.')
  const id = newId()
  scene.doc = markComment(scene.doc, a.quote, id)
  scene.comments.push({ id, text: a.comment.trim(), author: 'claude', agent, created: now() })
  await saveScene(d.dir, scene)
  return `Added a margin comment in ${sceneName(d, scene)}.`
}

export async function snapshot(a: { scene: string; name?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const { scene } = findScene(d, a.scene)
  const snap = newSnapshot(scene, a.name || `Snapshot by ${agent}`, 'claude', agent)
  await writeSnapshot(d.dir, snap)
  return `Saved a snapshot of ${sceneName(d, scene)}.`
}

export async function snapshots(a: { scene: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const { scene } = findScene(d, a.scene)
  const list = await listSnapshots(d.dir, scene.id)
  if (!list.length) return 'This scene has no snapshots.'
  return list.map((s) => `- ${s.created} · ${s.name || 'Untitled'} · ${s.words} words · by ${s.by === 'claude' ? agentLabel(s) : 'the author'}`).join('\n')
}

/* ---------- glossary ---------- */

function listOf(d: ProjectData, name?: string): string | undefined {
  if (!name) return undefined
  const q = name.trim().toLowerCase()
  const g = d.project.glossaries.find((x) => x.id === name || x.name.toLowerCase() === q)
  if (!g) throw new Error(`No glossary list “${name}”. Lists: ${d.project.glossaries.map((x) => x.name).join(', ')}.`)
  return g.id
}

function findEntry(d: ProjectData, ref: string): GlossaryEntry {
  const q = ref.trim().toLowerCase()
  const e =
    d.entries[ref.trim()] ||
    Object.values(d.entries).find((x) => x.name.toLowerCase() === q) ||
    Object.values(d.entries).find((x) => x.aliases.some((a) => a.toLowerCase() === q))
  if (!e) throw new Error(`No glossary entry “${ref}”.`)
  return e
}

export async function glossary(a: { list?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const only = listOf(d, a.list)
  const out: string[] = []
  for (const g of d.project.glossaries) {
    if (only && g.id !== only) continue
    const es = Object.values(d.entries)
      .filter((e) => e.list === g.id)
      .sort((x, y) => x.name.localeCompare(y.name))
    out.push(`## ${g.name} (${es.length})`)
    for (const e of es) out.push(`- ${e.name}${e.aliases.length ? ` (also: ${e.aliases.join(', ')})` : ''}${e.summary ? ` — ${e.summary}` : ''} · id ${e.id}`)
  }
  return out.join('\n') || 'The glossary is empty.'
}

export async function readEntry(a: { entry: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const e = findEntry(d, a.entry)
  const list = d.project.glossaries.find((g) => g.id === e.list)?.name || ''
  const where = mentions(e, d).map((m) => `${refOf(d.project.binder, m.scene)} (${m.count}×)`)
  return [
    `# ${e.name} · ${list} · id ${e.id}`,
    `Aliases: ${e.aliases.join(', ') || 'none'}`,
    `Summary: ${e.summary || '(none)'}`,
    `Notes:\n${e.notes || '(none)'}`,
    `Appears in: ${where.join(', ') || 'not mentioned yet'}`
  ].join('\n')
}

export async function createEntry(a: { list?: string; name: string; aliases?: string[]; summary?: string; notes?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  if (!a.name.trim()) throw new Error('The entry needs a name.')
  const list = listOf(d, a.list) || d.project.glossaries[0]?.id
  if (!list) throw new Error('The book has no glossary lists yet. Add one in Galleywright first.')
  const dup = Object.values(d.entries).find((e) => e.name.toLowerCase() === a.name.trim().toLowerCase())
  if (dup) throw new Error(`“${dup.name}” is already in the glossary (id ${dup.id}). Use update_glossary_entry to change it.`)
  const e = newEntry(list, a.name.trim())
  e.aliases = (a.aliases || []).map((x) => x.trim()).filter(Boolean)
  e.summary = a.summary || ''
  e.notes = a.notes || ''
  await writeEntry(d.dir, migrateEntry(e, e.id))
  return `Added “${e.name}” to ${d.project.glossaries.find((g) => g.id === list)!.name} (id ${e.id}).`
}

export async function updateEntry(a: { entry: string; name?: string; aliases?: string[]; summary?: string; notes?: string; append_notes?: string; list?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const e = findEntry(d, a.entry)
  if (typeof a.name === 'string' && a.name.trim()) e.name = a.name.trim()
  if (Array.isArray(a.aliases)) e.aliases = a.aliases.map((x) => x.trim()).filter(Boolean)
  if (typeof a.summary === 'string') e.summary = a.summary
  if (typeof a.notes === 'string') e.notes = a.notes
  if (a.append_notes) e.notes = (e.notes ? e.notes.replace(/\s+$/, '') + '\n\n' : '') + a.append_notes
  if (a.list) e.list = listOf(d, a.list)!
  e.updated = now()
  await writeEntry(d.dir, e)
  return `Updated “${e.name}”.`
}

/* ---------- case files ---------- */

function findCase(d: ProjectData, ref: string): CaseFile {
  const q = ref.trim().toLowerCase()
  const c = d.cases[ref.trim()] || Object.values(d.cases).find((x) => x.title.toLowerCase() === q) || Object.values(d.cases).find((x) => x.title.toLowerCase().includes(q))
  if (!c) throw new Error(`No case “${ref}”. Cases: ${Object.values(d.cases).map((x) => x.title).join(', ') || 'none'}.`)
  return c
}

export async function readCase(a: { case: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const c = findCase(d, a.case)
  const sc = (id: string): string => (id ? refOf(d.project.binder, id) : '')
  const some = (...parts: [string, string][]): string => parts.filter(([, v]) => v.trim()).map(([k, v]) => k + v).join('; ')
  const L: string[] = [`# ${c.title} [${c.status}] · id ${c.id}`]
  for (const [k, v] of [['Summary', c.summary], ['Victim', c.victim], ['When', c.when], ['Where', c.where]]) if (v.trim()) L.push(`${k}: ${v}`)
  // Only what is filled in: an empty field printed as "found: ;" reads like a mistake.
  const section = (title: string, rows: { id: string }[], line: (i: number) => string): void => {
    L.push('', `## ${title}`, ...(rows.length ? rows.map((r, i) => `- ${line(i) || '(empty)'} · row ${r.id}`) : ['(none)']))
  }
  section('Suspects', c.suspects, (i) => {
    const s = c.suspects[i]
    return `${s.name || '(no name)'} [${s.status}] ${some(['motive: ', s.motive], ['alibi: ', s.alibi])}`.trim()
  })
  section('Evidence', c.evidence, (i) => {
    const e = c.evidence[i]
    return some(['', e.item], ['found: ', e.found], ['scene ', sc(e.scene)], ['', e.notes])
  })
  section('Clues', c.clues, (i) => {
    const x = c.clues[i]
    return `(${x.kind}) ${some(['', x.text], ['planted ', sc(x.planted)], ['revealed ', sc(x.revealed)])}`.trim()
  })
  section('Open questions', c.questions, (i) => `[${c.questions[i].answered ? 'x' : ' '}] ${c.questions[i].text || '(empty)'}`)
  section('Timeline', c.timeline, (i) => {
    const t = c.timeline[i]
    return some([t.when.trim() ? `${t.when}: ` : '', t.what || '(empty)'], ['scene ', sc(t.scene)])
  })
  L.push('', '## Notes', c.notes.trim() || '(none)')
  return L.join('\n')
}

/** What a row of each kind holds: text, except where a list says which words it takes. */
const ROW_FIELDS: Record<CaseRows, Record<string, 'text' | 'yes or no' | string[]>> = {
  suspects: { name: 'text', motive: 'text', alibi: 'text', status: ['suspect', 'cleared', 'culprit'], entry: 'text' },
  evidence: { item: 'text', found: 'text', scene: 'text', notes: 'text' },
  clues: { text: 'text', kind: ['clue', 'red herring'], planted: 'text', revealed: 'text' },
  questions: { text: 'text', answered: 'yes or no' },
  timeline: { when: 'text', what: 'text', scene: 'text' }
}
/** Refuse a row field that would be dropped or changed on saving, rather than say it was saved. */
function checkRow(rows: CaseRows, row: Record<string, unknown>): void {
  const fields = ROW_FIELDS[rows]
  for (const [k, v] of Object.entries(row)) {
    if (!Object.hasOwn(fields, k)) throw new Error(`Unknown field “${k}” in a row of ${rows}. Nothing was changed. The fields there are: ${Object.keys(fields).filter((x) => x !== 'entry').join(', ')}.`)
    const f = fields[k]
    if (Array.isArray(f) ? !f.includes(v as string) : typeof v !== (f === 'text' ? 'string' : 'boolean'))
      throw new Error(`“${k}” in a row of ${rows} must be ${Array.isArray(f) ? `one of: ${f.join(', ')}` : f === 'text' ? 'text' : 'true or false'}. Nothing was changed.`)
  }
}

/** Scene references in case rows are stored as scene ids. */
function sceneIds(d: ProjectData, row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row }
  for (const k of ['scene', 'planted', 'revealed'])
    if (typeof out[k] === 'string' && out[k]) out[k] = findScene(d, out[k] as string).scene.id
  return out
}

export interface CaseChanges {
  case?: string
  title?: string
  status?: 'open' | 'solved' | 'cold'
  summary?: string
  victim?: string
  when?: string
  where?: string
  notes?: string
  add?: Partial<Record<CaseRows, Record<string, unknown>[]>>
  append_notes?: string
  update?: { row: string; fields: Record<string, unknown> }[]
  remove?: string[]
  book?: string
}

/** Notes with a paragraph added at the end. */
const withParagraph = (notes: string, add: string): string => (notes.trim() ? notes.replace(/\s+$/, '') + '\n\n' : '') + add.trim()

function applyCase(d: ProjectData, c: CaseFile, a: CaseChanges): CaseFile {
  const raw = JSON.parse(JSON.stringify(c)) as Record<string, unknown>
  for (const k of ['title', 'status', 'summary', 'victim', 'when', 'where', 'notes'] as const) if (typeof a[k] === 'string') raw[k] = a[k]
  for (const k of CASE_ROWS) for (const r of a.add?.[k] || []) {
    checkRow(k, r)
    ;(raw[k] as unknown[]).push({ ...sceneIds(d, r), id: newId() })
  }
  for (const u of a.update || []) {
    const k = CASE_ROWS.find((k) => (raw[k] as { id: string }[]).some((r) => r.id === u.row))
    if (!k) throw new Error(`No row ${u.row} in this case.`)
    checkRow(k, u.fields)
    const rows = raw[k] as Record<string, unknown>[]
    const i = rows.findIndex((r) => r.id === u.row)
    rows[i] = { ...rows[i], ...sceneIds(d, u.fields), id: u.row }
  }
  if (a.append_notes?.trim()) raw.notes = withParagraph(raw.notes as string, a.append_notes)
  const out = migrateCase(raw, c.id)
  out.updated = now()
  return out
}

const ROW_NAMES: Record<CaseRows, string> = { suspects: 'suspect', evidence: 'evidence', clues: 'clue', questions: 'question', timeline: 'case timeline row' }
const ROW_LISTS: Record<CaseRows, string> = { suspects: 'suspects', evidence: 'evidence list', clues: 'clues', questions: 'open questions', timeline: 'case timeline' }
const rowText = (r: object): string => {
  const x = r as Record<string, unknown>
  return String(x.name || x.item || x.text || x.what || 'empty')
}

export async function createCase(a: CaseChanges): Promise<string> {
  const d = await load(a.book)
  const c = applyCase(d, newCase(a.title || 'New case'), a)
  await writeCase(d.dir, c)
  return `Opened case “${c.title}” (id ${c.id}).`
}

export async function updateCase(a: CaseChanges): Promise<string> {
  const d = await load(a.book)
  if (!a.case) throw new Error('Say which case.')
  const c = applyCase(d, findCase(d, a.case), a)
  const gone: { rows: CaseRows; row: { id: string } }[] = []
  for (const id of new Set(a.remove)) {
    const rows = CASE_ROWS.find((k) => c[k].some((r) => r.id === id))
    if (!rows) throw new Error(`No row ${id} in this case. Row ids are in read_case.`)
    gone.push({ rows, row: c[rows].find((r) => r.id === id)! })
  }
  for (const { rows, row } of gone) {
    await trashCaseRow(d.dir, c, rows, row)
    const list = c[rows] as { id: string }[]
    list.splice(list.findIndex((r) => r.id === row.id), 1)
  }
  await writeCase(d.dir, c)
  const said = gone.map((g) => `${ROW_NAMES[g.rows]} “${rowText(g.row)}” (row ${g.row.id})`).join('; ')
  return `Updated case “${c.title}”.${said ? ` Moved to the trash: ${said}. restore_from_trash puts a row back.` : ''}`
}

/* ---------- story timeline ---------- */

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const weekday = (date: string): string => WEEKDAYS[new Date(date + 'T12:00:00Z').getUTCDay()]

function eventLine(d: ProjectData, e: TimelineEvent): string {
  const when = e.date ? `${e.date} (${weekday(e.date)})${e.time ? ' ' + e.time : ''}` : e.when || 'undated'
  const scenes = e.scenes.filter((s) => d.scenes[s]).map((s) => refOf(d.project.binder, s))
  const cases = e.cases.map((c) => d.cases[c]?.title).filter(Boolean)
  const people = e.entries.map((x) => d.entries[x]?.name).filter(Boolean)
  return [
    `- ${when}${e.date && e.when ? ` [${e.when}]` : ''} · ${e.title || 'Untitled event'}${e.track ? ` [${e.track}]` : ''}`,
    scenes.length ? `scenes ${scenes.join(', ')}` : '',
    cases.length ? `cases: ${cases.join(', ')}` : '',
    people.length ? `with: ${people.join(', ')}` : '',
    `id ${e.id}`
  ]
    .filter(Boolean)
    .join(' · ') + (e.notes ? `\n  ${e.notes.trim().replace(/\s*\n\s*/g, '\n  ')}` : '')
}

export async function listTimeline(a: { case?: string; entry?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  let list = storyOrder(Object.values(d.events))
  if (a.case) {
    const c = findCase(d, a.case)
    list = list.filter((e) => e.cases.includes(c.id))
  }
  if (a.entry) {
    const g = findEntry(d, a.entry)
    list = list.filter((e) => e.entries.includes(g.id))
  }
  if (!list.length) return Object.keys(d.events).length ? 'No timeline events match.' : 'The story timeline is empty.'
  const dated = list.filter((e) => e.date)
  const loose = list.filter((e) => !e.date)
  const out: string[] = []
  if (dated.length) out.push('Story timeline, in story order (dates are the story’s, not when the reader sees them):', ...dated.map((e) => eventLine(d, e)))
  if (loose.length)
    out.push(`${dated.length ? '\n' : ''}Events without a date. They are not placed among the dated ones, so go by their own words for when they happen:`, ...loose.map((e) => eventLine(d, e)))
  return out.join('\n')
}

function findEvent(d: ProjectData, ref: string): TimelineEvent {
  const q = ref.trim().toLowerCase()
  const e = d.events[ref.trim()] || Object.values(d.events).find((x) => x.title.toLowerCase() === q)
  if (!e) throw new Error(`No timeline event “${ref}”. Use an id from list_timeline.`)
  return e
}

export interface EventChanges {
  event?: string
  title?: string
  date?: string
  time?: string
  when?: string
  track?: string
  scenes?: string[]
  cases?: string[]
  entries?: string[]
  notes?: string
  append_notes?: string
  book?: string
}

function applyEvent(d: ProjectData, e: TimelineEvent, a: EventChanges): TimelineEvent {
  const raw: Record<string, unknown> = { ...e }
  for (const k of ['title', 'when', 'track', 'notes'] as const) if (typeof a[k] === 'string') raw[k] = a[k]
  if (typeof a.date === 'string') {
    if (a.date.trim() && !cleanDate(a.date)) throw new Error(`“${a.date}” isn’t a date. Use YYYY-MM-DD, or put loose words in “when”.`)
    raw.date = a.date.trim()
  }
  if (typeof a.time === 'string') {
    if (a.time.trim() && !cleanTime(a.time)) throw new Error(`“${a.time}” isn’t a time. Use HH:MM (24-hour) or e.g. 11:42 pm.`)
    raw.time = cleanTime(a.time)
  }
  if (a.append_notes) raw.notes = (e.notes ? e.notes.replace(/\s+$/, '') + '\n\n' : '') + a.append_notes
  if (String(raw.notes ?? '').length > EVENT_NOTES_MAX) throw new Error(`An event’s notes can be ${EVENT_NOTES_MAX.toLocaleString('en-US')} characters long; these would be ${String(raw.notes).length.toLocaleString('en-US')}. Nothing was changed.`)
  if (Array.isArray(a.scenes)) raw.scenes = a.scenes.map((r) => findScene(d, r).scene.id)
  if (Array.isArray(a.cases)) raw.cases = a.cases.map((r) => findCase(d, r).id)
  if (Array.isArray(a.entries)) raw.entries = a.entries.map((r) => findEntry(d, r).id)
  // A replaced list says nothing of links to things in the trash, which nobody sees: keep them, so putting the thing back links it again.
  for (const [k, has] of [['scenes', d.scenes], ['cases', d.cases], ['entries', d.entries]] as const)
    if (Array.isArray(a[k])) raw[k] = [...(raw[k] as string[]), ...e[k].filter((id) => !has[id])]
  const out = migrateEvent(raw, e.id)
  out.updated = now()
  return out
}

export async function createEvent(a: EventChanges): Promise<string> {
  const d = await load(a.book)
  if (!a.title?.trim()) throw new Error('The event needs a title: what happens.')
  const e = applyEvent(d, newEvent(a.title.trim()), a)
  await writeEvent(d.dir, e)
  return `Added to the story timeline: ${eventLine(d, e)}`
}

export async function updateEvent(a: EventChanges): Promise<string> {
  const d = await load(a.book)
  if (!a.event) throw new Error('Say which event (its id from list_timeline).')
  const e = applyEvent(d, findEvent(d, a.event), a)
  await writeEvent(d.dir, e)
  return `Updated: ${eventLine(d, e)}`
}

/** For tests: the scene id at a reference. */
export async function sceneIdAt(ref: string, book?: string): Promise<string> {
  const d = await load(book)
  return findScene(d, ref).scene.id
}

export { readScene }

/* ---------- plans ---------- */

/** "book" for the book's plan, otherwise a chapter by reference or id. */
function planTarget(d: ProjectData, ref: string): { id: string; name: string } {
  if (/^\s*(book|whole book|the book)\s*$/i.test(ref)) return { id: BOOK_PLAN, name: 'the whole book' }
  const ch = findChapter(d, ref)
  return { id: ch.id, name: chapterName(d, ch) }
}

export async function readPlanTool(a: { chapter: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const t = planTarget(d, a.chapter)
  const p = (await readPlans(d.dir))[t.id]
  if (!p || (!p.summary.trim() && !planWords(p))) return `No plan for ${t.name} yet.`
  return [`Plan for ${t.name}`, '', `Summary: ${p.summary.trim() || '(none)'}`, '', '--- Planning document ---', docToMarkup(p.doc) || '(empty)'].join('\n')
}

/**
 * Write a chapter's plan, or the book's: its summary, and its planning document
 * replaced or added to. A document that gets replaced is copied to trash/ first.
 */
export async function writePlanTool(a: { chapter: string; summary?: string; text?: string; append?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const t = planTarget(d, a.chapter)
  const p: PlanDoc = (await readPlans(d.dir))[t.id] ?? newPlan(t.id)
  if (typeof a.summary !== 'string' && typeof a.text !== 'string' && typeof a.append !== 'string') throw new Error('Give a summary, text (to replace the planning document) or append (to add to it).')
  const was: PlanDoc = { ...p }
  const done: string[] = []
  if (typeof a.summary === 'string') {
    p.summary = a.summary.trim()
    done.push('summary')
  }
  if (typeof a.text === 'string') {
    if (planWords(p)) {
      // The summary may be changing in this call too; the copy has the plan as it was.
      await trashPlanCopy(d.dir, was)
      done.push('planning document (the old one is in the book’s trash folder)')
    } else done.push('planning document')
    p.doc = markupToDoc(a.text)
  }
  if (typeof a.append === 'string' && a.append.trim()) {
    const add = markupToDoc(a.append).content || []
    const keep = planWords(p) ? p.doc.content || [] : []
    p.doc = { type: 'doc', content: [...keep, ...add] }
    done.push('addition to the planning document')
  }
  p.updated = now()
  await writePlan(d.dir, p)
  return `Saved the ${done.join(' and ')} for ${t.name}.`
}

/** Each plan's document as this server last edited it, by book folder and chapter. */
const lastPlan = new Map<string, string>()

/**
 * Change words in a planning document. The plan as it was goes to trash/ before
 * the first of a run of edits, and again if the writer changed it in between.
 */
export async function replaceInPlan(a: { chapter: string; find: string; replace: string; all?: boolean; book?: string }): Promise<string> {
  const d = await load(a.book)
  const t = planTarget(d, a.chapter)
  const p = (await readPlans(d.dir))[t.id]
  if (!p || !planWords(p)) throw new Error(`The planning document for ${t.name} is empty. Write it with write_plan.`)
  const r = replaceText(p.doc, a.find, a.replace, !!a.all, null, { name: 'planning document', read: 'read_plan', rewrite: 'write_plan with the whole document' })
  const key = wroteKey(d.dir, t.id)
  const took = lastPlan.get(key) !== docToMarkup(p.doc)
  if (took) await trashPlanCopy(d.dir, p)
  // A line whose words were all taken out goes, rather than leaving a gap.
  const before = p.doc.content || []
  const full = (n?: DocJSON): boolean => !!n?.content?.length
  const left = (r.doc.content || []).filter((n, i) => full(n) || !full(before[i]))
  p.doc = left.length ? { ...r.doc, content: left } : newPlan(t.id).doc
  p.updated = now()
  await writePlan(d.dir, p)
  lastPlan.set(key, docToMarkup(p.doc))
  return `Changed ${r.count} place${r.count === 1 ? '' : 's'} in the planning document for ${t.name}.${took ? ' The earlier version is in the trash (list_trash).' : ''}`
}

/* ---------- the trash ---------- */

const shared = (yes?: boolean): string => (yes ? ' It was shared with the series, so it is gone from every book in the series.' : '')

/** Move a timeline event, glossary entry or case file to the trash folder. Links to it stay in the files, unseen, and work again once it is back. */
export async function moveToTrash(a: { kind: 'event' | 'entry' | 'case'; item: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const back = ' restore_from_trash puts it back, with its links.'
  // Deleting takes the exact thing: no aliases or parts of a title.
  const exact = <T extends { id: string }>(all: Record<string, T>, name: (x: T) => string, what: string, where: string): T => {
    const q = a.item.trim()
    const hits = all[q] ? [all[q]] : Object.values(all).filter((x) => name(x).trim().toLowerCase() === q.toLowerCase())
    if (!hits.length) throw new Error(`No ${what} “${a.item}”. Give its id or its full name, from ${where}.`)
    if (hits.length > 1) throw new Error(`There are ${hits.length} of those. Give the id of the one to move: ${hits.map((x) => x.id).join(', ')}.`)
    return hits[0]
  }
  if (a.kind === 'event') {
    const e = exact(d.events, (x) => x.title, 'timeline event', 'list_timeline')
    await trashEvent(d.dir, e.id)
    return `Moved the timeline event “${e.title || 'Untitled event'}” (id ${e.id}) to the trash.${back}`
  }
  if (a.kind === 'case') {
    const c = exact(d.cases, (x) => x.title, 'case', 'get_outline')
    await trashCase(d.dir, c.id)
    return `Moved the case “${c.title}” (id ${c.id}) to the trash.${shared(c.series)}${back}`
  }
  const e = exact(d.entries, (x) => x.name, 'glossary entry', 'list_glossary')
  await trashEntry(d.dir, e.id)
  return `Moved the glossary entry “${e.name}” (id ${e.id}) to the trash.${shared(d.project.glossaries.find((g) => g.id === e.list)?.series)}${back}`
}

const TRASH_KINDS: Record<TrashItem['kind'], string> = { event: 'timeline event', entry: 'glossary entry', case: 'case', row: 'case row', plan: 'earlier plan' }

function trashName(d: ProjectData, t: TrashItem): string {
  if (t.kind === 'entry') return t.value.name
  if (t.kind === 'row') return `${rowText(t.value)}`
  if (t.kind !== 'plan') return t.value.title
  const ch = d.project.binder.find((c) => c.id === t.value.id)
  return ch ? chapterName(d, ch) : 'the whole book'
}

/** What can be put back: not what is in the book already (Ctrl+Z in the app leaves a copy in the trash), nor plans of deleted chapters. */
async function restorable(d: Loaded): Promise<TrashItem[]> {
  // One item can be there more than once: deleted twice, or left behind when a case or list was shared with the series. Only the newest is current.
  const seen = new Set<string>()
  return (await listTrash(d.dir)).filter((t) => {
    if (t.kind !== 'plan') {
      const key = `${t.kind} ${t.kind === 'row' ? t.caseId : ''} ${t.value.id}`
      if (seen.has(key)) return false
      seen.add(key)
    }
    if (t.kind === 'entry') return !d.entries[t.value.id]
    if (t.kind === 'case') return !d.cases[t.value.id]
    if (t.kind === 'event') return !d.events[t.value.id]
    if (t.kind === 'row') return !d.cases[t.caseId]?.[t.rows].some((r) => r.id === t.value.id)
    return t.value.id === BOOK_PLAN || d.project.binder.some((c) => c.id === t.value.id)
  })
}

export async function trashList(a: { book?: string }): Promise<string> {
  const d = await load(a.book)
  const list = await restorable(d)
  if (!list.length) return 'No planning items in the trash.'
  return [
    'In the trash, newest first (restore_from_trash takes the ref):',
    ...list.map((t) => {
      const more =
        t.kind === 'plan' ? ` · ${planWords(t.value)} words` : t.kind === 'row' ? ` · ${ROW_NAMES[t.rows]} of ${d.cases[t.caseId] ? `“${d.cases[t.caseId].title}”` : 'a case that is in the trash too'}` : ''
      return `- ${TRASH_KINDS[t.kind]} “${trashName(d, t) || 'Untitled'}”${more}${t.series ? ' · series' : ''} · ${t.at.slice(0, 16).replace('T', ' ')} UTC · ref ${t.ref}`
    })
  ].join('\n')
}

export async function restoreFromTrash(a: { item: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const q = a.item.trim()
  const all = await restorable(d)
  let hits = all.filter((t) => t.ref === q)
  // By id: the newest copy, if it was deleted more than once.
  if (!hits.length) hits = all.filter((t) => t.kind !== 'plan' && t.value.id === q).slice(0, 1)
  if (!hits.length) hits = all.filter((t) => t.kind !== 'plan' && trashName(d, t).trim().toLowerCase() === q.toLowerCase())
  if (!hits.length) throw new Error(`Nothing in the trash matches “${a.item}”. list_trash shows what can be put back.`)
  if (hits.length > 1) throw new Error(`${hits.length} things in the trash are called that. Give the ref of one: ${hits.map((t) => t.ref).join(', ')}.`)
  const t = hits[0]
  const name = trashName(d, t) || 'Untitled'
  let note = ''
  if (t.kind === 'event') await writeEvent(d.dir, t.value)
  else if (t.kind === 'case') await writeCase(d.dir, t.value)
  else if (t.kind === 'entry') {
    const twin = Object.values(d.entries).find((e) => e.name.trim().toLowerCase() === t.value.name.trim().toLowerCase())
    if (twin) note += ` There is another entry with that name (id ${twin.id}).`
    if (!d.project.glossaries.some((g) => g.id === t.value.list)) {
      const g = d.project.glossaries[0]
      if (!g) throw new Error('The book has no glossary lists. Add one in Galleywright first.')
      t.value.list = g.id
      note += ` Its list is gone, so it is now in ${g.name}.`
    }
    await writeEntry(d.dir, t.value)
  } else if (t.kind === 'row') {
    const c = d.cases[t.caseId]
    if (!c) throw new Error('That row’s case is in the trash too. Put the case back first.')
    ;(c[t.rows] as unknown[]).push(t.value)
    c.updated = now()
    await writeCase(d.dir, c)
    note += ` Added at the end of the ${ROW_LISTS[t.rows]} of “${c.title}”.`
  } else {
    const cur = (await readPlans(d.dir))[t.value.id]
    if (cur && (cur.summary.trim() || planWords(cur))) {
      await trashPlanCopy(d.dir, cur)
      note += ' The plan it replaced is in the trash.'
    }
    await writePlan(d.dir, { ...t.value, updated: now() })
  }
  // Only once it is safely back.
  await fs.rm(t.file, { force: true })
  return `Put back the ${TRASH_KINDS[t.kind]} “${name}”.${note}`
}

/* ---------- chapters, front and back matter, order ---------- */

/** Change a chapter's title, time-and-place line, running head, whether it is numbered, or whether a part is an intermission. Fields left out stay. */
export async function updateChapter(a: { chapter: string; title?: string; slug?: string; head?: string; numbered?: boolean; intermission?: boolean; same_part?: boolean; book?: string }): Promise<string> {
  const d = await load(a.book)
  const ch = findChapter(d, a.chapter)
  const done: string[] = []
  if (typeof a.title === 'string') {
    ch.title = a.title.trim()
    done.push('title')
  }
  if (typeof a.slug === 'string') {
    const first = d.scenes[ch.scenes[0]?.id]
    if (!first) ch.slug = a.slug.trim()
    else if (setTime(ch, first, a.slug.trim()).scene) await saveScene(d.dir, first)
    done.push('time and place line')
  }
  if (typeof a.head === 'string') {
    ch.head = a.head.trim()
    done.push('running head')
  }
  if (typeof a.numbered === 'boolean') {
    if (ch.matter) throw new Error(`${chapterName(d, ch)} is ${isBreak(ch) ? 'an intermission, which has no number' : isPart(ch) ? 'a part, which has its own number' : 'front or back matter, which has no chapter number'}.`)
    setNumbered(ch, a.numbered)
    done.push('numbering')
  }
  let moved = ''
  if (typeof a.intermission === 'boolean' || typeof a.same_part === 'boolean') {
    if (!isPart(ch)) throw new Error(`${chapterName(d, ch)} is not a part, so it can’t be an intermission. Add one with add_part.`)
    const on = a.intermission ?? isBreak(ch)
    if (!on && a.same_part) throw new Error('same_part is only for an intermission. Give intermission: true too.')
    if (!on && isBreak(ch) && ch.scenes.length > 1) throw new Error('A part’s page can’t hold scenes. Move all but one of these to a chapter first.')
    moved = await placeBreak(d, ch, !on ? 'part' : (a.same_part ?? ch.samePart) ? 'samePart' : 'break')
    done.push('kind (part or intermission)')
  }
  dropRepeats(d.project.binder, d.project.settings.partRestart, [ch])
  if (!done.length) throw new Error('Give a title, slug, head, numbered, intermission or same_part to change.')
  d.project.updated = now()
  await writeProject(d.dir, d.project)
  const ref = chRef(d.project.binder, ch)
  const early = a.numbered ? printsAs(d, ch) : ''
  return `Changed the ${done.join(', ')} of ${early ? `chapter ${ref}` : `${chapterName(d, ch)} [${ref}]`}.${staleNote(d, ch)}${early}${moved}`
}

export const MATTER_KINDS = MATTER.map((m) => m.kind) as [MatterKind, ...MatterKind[]]

/**
 * Add a title page, dedication, acknowledgments and so on where books
 * usually have them, as the app's "Front or back matter" menu does. The book
 * gets only one title page, contents page and copyright page.
 */
export async function addMatter(a: { kind: string; text?: string; title?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const mi = matterInfo(a.kind as MatterKind)
  if (!mi) throw new Error(`Kind must be one of: ${MATTER_KINDS.join(', ')}.`)
  const has = d.project.binder.findIndex((c) => c.matter === mi.kind)
  if (has >= 0 && (mi.kind === 'title' || mi.kind === 'toc' || mi.kind === 'copyright')) throw new Error(`The book already has a ${mi.label.toLowerCase()} (${chRef(d.project.binder, d.project.binder[has])}).`)
  if ((mi.kind === 'title' || mi.kind === 'toc') && a.text?.trim()) throw new Error(`The ${mi.label.toLowerCase()} is made from the book itself, so it takes no text.`)
  const info = { title: d.project.title, author: d.project.author }
  const text = a.text?.trim() ? a.text : mi.text(info, new Date().getFullYear())
  const s = newScene('', text ? markupToDoc(text) : undefined)
  await writeScene(d.dir, s)
  const ch = newChapter(typeof a.title === 'string' ? a.title.trim() : mi.title(info), [s])
  ch.kind = 'unnumbered'
  ch.matter = mi.kind
  const at = matterIndex(d.project.binder, mi.kind)
  d.project.binder.splice(at, 0, ch)
  d.project.updated = now()
  await writeProject(d.dir, d.project)
  const ref = chRef(d.project.binder, ch)
  return `Added the ${mi.label.toLowerCase()} as ${ref} (scene ${ref}.1, id ${s.id})${a.text?.trim() || !text ? '' : ', with starter text to replace'}. Chapter numbers are unchanged; other ${ref[0]} references may have moved.`
}

/** Make a part an intermission, or a part again (see setBreak), and say what else that changed. Never removes a part. */
async function placeBreak(d: ProjectData & { dir: string }, ch: ChapterEntry, kind: 'part' | 'break' | 'samePart'): Promise<string> {
  const b = d.project.binder
  const s = newScene('')
  const did = setBreak(
    b,
    ch,
    kind,
    () => {
      const p = newChapter('', [s])
      p.kind = 'unnumbered'
      p.matter = 'part'
      return p
    },
    () => false
  )
  if (did.added) {
    await writeScene(d.dir, s)
    return ` The chapters after it are in a new part, ${chapterName(d, did.added)} [${chRef(b, did.added)}], which has no name yet.`
  }
  if (did.before) return ` It stands just before ${chapterName(d, did.before)} [${chRef(b, did.before)}], which keeps its chapters.`
  return ''
}

/** Start a part ("Part Two: The Body") before a chapter, or after the last one. The chapters after it, up to the next part, belong to it. Or an intermission, which ends the part before it. */
export async function addPart(a: { before?: string; title?: string; text?: string; intermission?: boolean; same_part?: boolean; book?: string }): Promise<string> {
  if (a.same_part && !a.intermission) throw new Error('same_part is only for an intermission. Give intermission: true too.')
  const d = await load(a.book)
  const b = d.project.binder
  const at = a.before?.trim() ? b.indexOf(findChapter(d, a.before)) : storyEnd(b)
  const s = newScene('', a.text?.trim() ? markupToDoc(a.text) : undefined)
  await writeScene(d.dir, s)
  const ch = newChapter(a.title?.trim() || '', [s])
  ch.kind = 'unnumbered'
  ch.matter = 'part'
  b.splice(at, 0, ch)
  const moved = a.intermission ? await placeBreak(d, ch, a.same_part ? 'samePart' : 'break') : ''
  d.project.updated = now()
  await writeProject(d.dir, d.project)
  if (a.intermission) return `Added ${chapterName(d, ch)} as ${chRef(b, ch)}. It has no number.${moved} Chapter and scene references are unchanged; other parts and intermissions after it may have moved up by one.`
  const n = b.slice(at + 1, partEnd(b, at)).filter((c) => !isPart(c)).length
  return `Added ${chapterName(d, ch)} as ${chRef(b, ch)}, with ${n ? `${n} chapter${n === 1 ? '' : 's'}` : 'no chapters yet'} in it.${n ? '' : at === storyEnd(b) - 1 ? ' Chapters added at the end of the book go into it.' : ''} Chapter and scene references are unchanged; parts after it move up by one.`
}

/** Move a chapter (or front or back matter) to another place in the book. */
export async function moveChapter(a: { chapter: string; after: number | string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const ch = findChapter(d, a.chapter)
  const b = d.project.binder
  const was = chapterName(d, ch)
  const at = placeAfter(d, a.after, ch)
  b.splice(b.indexOf(ch), 1)
  b.splice(at, 0, ch)
  d.project.updated = now()
  await writeProject(d.dir, d.project)
  const before = b[at - 1]
  return `Moved ${was} ${before ? `after ${chapterName(d, before)}` : 'to the start of the book'}. It is now ${chapterName(d, ch)} [${chRef(b, ch)}]. ${ch.matter ? 'Chapter and scene references are unchanged.' : 'Run get_outline again: chapter numbers and scene references may have changed.'}`
}

/** Move a scene within its chapter or into another chapter. A chapter left with no scenes stays, empty. */
export async function moveScene(a: { scene: string; chapter?: string; after?: number; book?: string }): Promise<string> {
  const d = await load(a.book)
  const { ch, scene, index } = findScene(d, a.scene)
  const to = a.chapter ? findChapter(d, a.chapter) : ch
  if (to !== ch && startsPart(to)) throw new Error(NOT_IN_PART)
  if (startsPart(ch)) throw new Error('That is the text on a part’s page. It stays with the part.')
  const before = binderNow(d)
  ch.scenes.splice(index, 1)
  const at = typeof a.after === 'number' ? Math.max(0, Math.min(to.scenes.length, Math.trunc(a.after))) : to.scenes.length
  to.scenes.splice(at, 0, { id: scene.id })
  await carried(d, before)
  d.project.updated = now()
  await writeProject(d.dir, d.project)
  const left = ch !== to && !ch.scenes.length ? ` ${chapterName(d, ch)} now has no scenes; the writer can remove it in the app.` : ''
  return `Moved the scene: it is now ${sceneName(d, scene)}.${left} Other scene references may have changed; run get_outline again.`
}

/* ---------- planning labels ---------- */

export async function createLabel(a: { name: string; color?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const name = a.name.trim()
  if (!name) throw new Error('The label needs a name.')
  const labels = (d.project.labels ??= [])
  const dup = labels.find((l) => l.name.toLowerCase() === name.toLowerCase())
  if (dup) return `The book already has the label “${dup.name}”.`
  if (a.color && !/^#[0-9a-f]{6}$/i.test(a.color)) throw new Error('Colour must be #rrggbb, e.g. #3b6fb6.')
  const color = a.color?.toLowerCase() || LABEL_COLORS[labels.length % LABEL_COLORS.length]
  labels.push({ id: newId(), name, color })
  d.project.updated = now()
  await writeProject(d.dir, d.project)
  return `Added the label “${name}” (${color}). Use update_scene_info to put it on scenes.`
}

/* ---------- the plot grid ---------- */

export async function plotGrid(a: { book?: string }): Promise<string> {
  const d = await load(a.book)
  const cols = d.project.plotlines ?? []
  if (!cols.length) return 'This book’s plot grid has no plotlines yet. Add one with create_plotline.'
  const lines = [`# Plot grid of ${d.project.title}`, `Plotlines: ${cols.map((p) => p.name).join(', ')}.`, '']
  const refs = chapterRefs(d.project.binder)
  const parts = partsOf(d.project.binder)
  let under = false
  d.project.binder.forEach((ch) => {
    // Only a mark over its scenes, not a part.
    if (isBreak(ch)) lines.push(`- (${chapterName(d, ch)})`)
    if (startsPart(ch)) {
      under = true
      return void lines.push(`## ${chapterName(d, ch)}`)
    }
    // The back matter ends a part, so a chapter after it is in none.
    if (under && !ch.matter && !parts.has(ch.id)) {
      under = false
      lines.push('## Not in a part')
    }
    ch.scenes.forEach((r, si) => {
      const s = d.scenes[r.id]
      if (!s) return
      const has = cols.filter((p) => s.plots?.[p.id])
      if (!has.length && ch.matter) return
      lines.push(`- [${refs.get(ch.id)}.${si + 1}] ${sceneLabel(s, si)}${has.length ? '' : ': nothing noted'}`, ...has.map((p) => `  - ${p.name}: ${s.plots![p.id].replace(/\s*\n\s*/g, ' ')}`))
    })
  })
  return lines.join('\n')
}
export async function createPlotline(a: { name: string; color?: string; book?: string }): Promise<string> {
  const d = await load(a.book)
  const name = a.name.trim().slice(0, 60)
  if (!name) throw new Error('The plotline needs a name.')
  const cols = (d.project.plotlines ??= [])
  const dup = cols.find((l) => l.name.toLowerCase() === name.toLowerCase())
  if (dup) return `The plot grid already has “${dup.name}”.`
  if (cols.length >= 50) throw new Error('A plot grid can have up to 50 plotlines.')
  if (a.color && !/^#[0-9a-f]{6}$/i.test(a.color)) throw new Error('Colour must be #rrggbb, e.g. #3b6fb6.')
  cols.push({ id: newId(), name, color: a.color?.toLowerCase() || LABEL_COLORS[cols.length % LABEL_COLORS.length] })
  d.project.updated = now()
  await writeProject(d.dir, d.project)
  return `Added the plotline “${name}”. Fill it in with update_scene_info’s plots.`
}

/* ---------- writing goals ---------- */

export async function goalsTool(a: { days?: number; book?: string }): Promise<string> {
  const d = await load(a.book)
  const p = d.project
  const g = p.goals
  const total = Object.values(d.scenes).reduce((n, s) => n + sceneWords(s), 0)
  const n = (v: number): string => v.toLocaleString('en-US')
  const today = dayKey()
  const L = [`Writing goals for “${p.title}” (today is ${today})`, '']
  L.push(`Manuscript: ${n(total)} words${p.target ? ` of ${n(p.target)} (${Math.min(100, Math.round((total / p.target) * 100))}%)` : ', no word goal set'}.`)
  L.push(`Daily goal: ${g.daily ? n(g.daily) + ' words' : 'none'}. Session goal: ${g.session ? n(g.session) + ' words' : 'none'}. Deadline: ${g.deadline || 'none'}.`)
  const pc = pace(g, p.target, total, today)
  if (pc) L.push(pc.daysLeft > 0 ? `Pace: ${n(pc.remaining)} words to go in ${pc.daysLeft} day${pc.daysLeft === 1 ? '' : 's'}, ${n(pc.perDay)} a day.` : `The deadline has passed with ${n(pc.remaining)} words to go.`)
  const goal = dailyTarget(g, p.target, total, today)
  const st = streak(g, today, goal)
  L.push(`Streak: ${st} day${st === 1 ? '' : 's'} ${goal ? `meeting the ${n(goal)}-word daily goal` : 'writing'}.`)
  const days = Math.max(1, Math.min(60, Math.trunc(a.days ?? 14)))
  L.push('', `The writer's own words a day (not counting text added by assistants or imports), last ${days} days:`)
  for (const h of history(g, today, days)) L.push(`- ${h.day}: ${n(h.words)}${goal && h.words >= goal ? ' ✓' : ''}`)
  L.push('', 'The writer sets goals in the app (Goals panel). The app saves today’s count about once a minute, so the latest typing may not show yet.')
  return L.join('\n')
}

/* ---------- series plot ---------- */

export async function updateSeriesTool(a: {
  arc?: string
  append_arc?: string
  add_threads?: {
    title: string
    status?: 'open' | 'resolved'
    notes?: string
  }[]
  update_threads?: {
    thread: string
    title?: string
    status?: 'open' | 'resolved'
    notes?: string
    append_notes?: string
  }[]
  book?: string
}): Promise<string> {
  const d = await load(a.book)
  const s = d.series
  if (!s) throw new Error(d.project.leftSeries ? `“${d.project.title}” has left its series; the plot it kept is read-only.` : `“${d.project.title}” isn’t part of a series.`)
  if (s.problem) throw new Error(s.problem)
  let arc = s.arc
  const threads: PlotThread[] = s.threads.map((t) => ({ ...t }))
  const done: string[] = []
  if (typeof a.arc === 'string') {
    arc = a.arc.trim()
    done.push('series plot')
  }
  if (a.append_arc?.trim()) {
    arc = arc.trim() ? `${arc.trim()}\n\n${a.append_arc.trim()}` : a.append_arc.trim()
    done.push('addition to the series plot')
  }
  for (const u of a.update_threads ?? []) {
    const q = u.thread.trim().toLowerCase()
    const t = threads.find((x) => x.id === u.thread.trim()) || threads.find((x) => x.title.toLowerCase() === q)
    if (!t) throw new Error(`No plot thread “${u.thread}”. Use an id or title from read_series.`)
    if (typeof u.title === 'string' && u.title.trim()) t.title = u.title.trim()
    if (u.status) t.status = u.status
    if (typeof u.notes === 'string') t.notes = u.notes.trim()
    if (u.append_notes?.trim()) t.notes = t.notes.trim() ? `${t.notes.trim()}\n\n${u.append_notes.trim()}` : u.append_notes.trim()
    done.push(`thread “${t.title}”`)
  }
  for (const n of a.add_threads ?? []) {
    if (!n.title?.trim()) throw new Error('A new plot thread needs a title.')
    const t = newThread(n.title.trim(), d.project.id)
    if (n.status) t.status = n.status
    t.notes = n.notes?.trim() || ''
    threads.push(t)
    done.push(`new thread “${t.title}” (id ${t.id})`)
  }
  if (!done.length) throw new Error('Nothing to change: give arc, append_arc, add_threads or update_threads.')
  await writeSeriesInfo(d.dir, { title: s.title, arc, threads })
  return `Saved in the series “${s.title}”, shared with all its books: ${done.join(', ')}.`
}
