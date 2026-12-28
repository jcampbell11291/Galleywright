// Importers: v1 Book Writer files ({app, v, S, html}), HTML, and plain text or
// Markdown drafts. Runs in the page (needs DOMParser).
import { DOMParser as PMParser } from 'prosemirror-model'
import { schema } from '../editor/schema'
import { docxToHtml } from './docx-import'
import {
  DEFAULT_SETTINGS,
  DEFAULT_VIEW,
  newChapter,
  newProject,
  newScene,
  sceneWords,
  type BookSettings,
  type ChapterEntry,
  type DocJSON,
  type ProjectData,
  type SceneFile
} from './model'

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** Plain text or Markdown to HTML: # for chapters, ## for headings, > for quotes, *** for scene breaks. */
export function fromText(t: string): string {
  t = t.replace(/\r/g, '').replace(/^﻿/, '')
  const parts = /\n\s*\n/.test(t) ? t.split(/\n\s*\n/) : t.split('\n')
  const inl = (x: string): string =>
    esc(x)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<i>$2</i>')
      .replace(/(^|\W)_([^_\n]+)_(?=\W|$)/g, '$1<i>$2</i>')
  return parts
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      let m: RegExpMatchArray | null
      if (/^(\*\s*\*\s*\*|#|⁂|-{3,}|\*{3,}|~)$/.test(s)) return '<hr class="sb">'
      if ((m = s.match(/^##+\s+([\s\S]*)/))) return '<h2>' + inl(m[1]) + '</h2>'
      if ((m = s.match(/^#\s+([\s\S]*)/))) return '<h1>' + inl(m[1]) + '</h1>'
      if ((m = s.match(/^>\s?([\s\S]*)/))) return '<blockquote>' + inl(m[1].replace(/\n>\s?/g, ' ')) + '</blockquote>'
      if (/^chapter\s+[\w-]+\b/i.test(s) && s.length < 70 && !s.includes('\n')) return '<h1>' + inl(s) + '</h1>'
      return '<p>' + inl(s.replace(/\s*\n\s*/g, ' ')) + '</p>'
    })
    .join('')
}

const PART_NUM = '\\d{1,3}|[ivxl]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve'
const PART_HEAD = new RegExp(`^part\\s+(?:${PART_NUM})(?:\\s*[:.–—-]\\s*|\\s+|$)(.*)$`, 'i')
const BREAK_HEAD = /^intermission(?:\s*[:.–—-]\s*(.*))?$/i
/**
 * "Part One" or "PART II: The Body" headings start parts of the book. Only
 * when a chapter follows and there is no more than a quotation under the
 * heading: a story told straight under "Part One" is a chapter like any other.
 * An "Intermission" heading starts an intermission, with whatever scenes are under it.
 */
function markParts(chapters: ChapterEntry[], scenes: SceneFile[]): void {
  chapters.forEach((c, i) => {
    const rest = BREAK_HEAD.exec(c.title)
    const m = rest ?? PART_HEAD.exec(c.title)
    if (!m || i === chapters.length - 1) return
    if (!rest && (c.scenes.length > 1 || sceneWords(scenes.find((s) => s.id === c.scenes[0]?.id)) > 150)) return
    c.matter = 'part'
    c.kind = 'unnumbered'
    if (rest) c.intermission = true
    c.title = (m[1] || '').trim()
  })
}

/** Split HTML into chapters (at h1) and scenes (at hr.sb). Text before the first h1 becomes an untitled, unnumbered section. */
export function htmlToBook(html: string): { chapters: ChapterEntry[]; scenes: SceneFile[] } {
  const d = new DOMParser().parseFromString(html, 'text/html')
  for (const bad of Array.from(d.body.querySelectorAll('script,style,iframe,object,embed,template,svg,math'))) bad.remove()
  const parser = PMParser.fromSchema(schema)
  const chapters: ChapterEntry[] = []
  const scenes: SceneFile[] = []
  let ch: ChapterEntry | null = null
  let box: HTMLElement | null = null
  /** Time and place for the scene that starts next. */
  let time = ''
  const flush = (): void => {
    if (!box || !ch) return
    const empty = !box.textContent?.trim() && !box.querySelector('hr.pb')
    if (!empty || ch.scenes.length === 0) {
      const doc = parser.parse(box).toJSON() as DocJSON
      const s = newScene('', doc)
      if (time) s.slug = time
      time = ''
      scenes.push(s)
      ch.scenes.push({ id: s.id })
    }
    box = null
  }
  const ensure = (): HTMLElement => {
    if (!ch) {
      ch = newChapter('')
      ch.kind = 'unnumbered'
      chapters.push(ch)
    }
    if (!box) box = d.createElement('div')
    return box
  }
  for (const n of Array.from(d.body.childNodes)) {
    if (n.nodeType === 3) {
      if ((n as Text).data.trim()) {
        const p = d.createElement('p')
        p.textContent = (n as Text).data
        ensure().append(p)
      }
      continue
    }
    if (n.nodeType !== 1) continue
    const el = n as HTMLElement
    if (el.tagName === 'H1') {
      flush()
      el.querySelectorAll('br').forEach((b) => b.replaceWith(' '))
      ch = newChapter(el.textContent?.trim() || '')
      chapters.push(ch)
      continue
    }
    if (el.tagName === 'P' && el.classList.contains('slug') && !box) {
      time = el.textContent?.trim() || ''
      ensure()
      continue
    }
    if (el.tagName === 'HR' && !el.classList.contains('pb')) {
      // A scene break: close the current scene and start another.
      if (box || (ch && ch.scenes.length)) {
        ensure()
        flush()
      }
      continue
    }
    ensure().append(el.cloneNode(true))
  }
  flush()
  // Chapters that ended up with no scene still need one to type into.
  for (const c of chapters) {
    if (!c.scenes.length) {
      const s = newScene()
      scenes.push(s)
      c.scenes.push({ id: s.id })
    }
  }
  markParts(chapters, scenes)
  return { chapters: chapters.filter((c) => c.kind === 'chapter' || c.scenes.length), scenes }
}

const V1_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof BookSettings)[]

/** A v1 file ({app:'book-writer', v, S, html}) becomes a full project. */
export function importV1(raw: unknown): ProjectData {
  const j = raw as { app?: string; S?: Record<string, unknown>; html?: string }
  if (!j || j.app !== 'book-writer' || typeof j.html !== 'string') throw new Error('That isn’t a Book Writer file')
  const S = j.S || {}
  const data = newProject(typeof S.title === 'string' ? S.title : 'Untitled book', typeof S.author === 'string' ? S.author : '')
  const p = data.project
  if (typeof S.target === 'number') p.target = S.target
  const settings = { ...DEFAULT_SETTINGS } as Record<string, unknown>
  for (const k of V1_KEYS) if (k in S && typeof S[k] === typeof DEFAULT_SETTINGS[k]) settings[k] = S[k]
  // v1 had no modern opening; its drop cap and label settings belong to the classic one.
  settings.opening = 'modern'
  settings.sink = DEFAULT_SETTINGS.sink
  p.settings = settings as unknown as BookSettings
  p.view = {
    ...DEFAULT_VIEW,
    mode: S.mode === 'write' || S.mode === 'pages' ? S.mode : 'both',
    layout: S.view === 'single' ? 'single' : 'spread',
    binder: S.binder !== false
  }
  const { chapters, scenes } = htmlToBook(j.html)
  if (chapters.length) {
    p.binder = chapters
    data.scenes = Object.fromEntries(scenes.map((s) => [s.id, s]))
  }
  return data
}

/** Any supported file, text or Word: returns either a whole project (v1 file) or chapters to add. */
export async function parseImportFile(file: { name: string; text?: string; data?: Uint8Array }): Promise<ReturnType<typeof parseImport>> {
  if (/\.docx$/i.test(file.name)) {
    if (!file.data) throw new Error('That Word file couldn’t be read')
    return htmlToBook(await docxToHtml(file.data))
  }
  return parseImport(file.name, file.text ?? '')
}

/** Any supported text file: returns either a whole project (v1 file) or chapters to add. */
export function parseImport(name: string, text: string): { project?: ProjectData; chapters?: ChapterEntry[]; scenes?: SceneFile[] } {
  if (/\.json$/i.test(name)) {
    let j: unknown
    try {
      j = JSON.parse(text)
    } catch {
      throw new Error('That file isn’t valid JSON')
    }
    return { project: importV1(j) }
  }
  const html = /\.html?$/i.test(name) ? text : fromText(text)
  return htmlToBook(html)
}
