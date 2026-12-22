// Scene text as plain, readable markup, and small edits to a scene found by
// its words. Used by the MCP server, so Claude can read and edit scenes
// without seeing ProseMirror's JSON. No DOM needed.
//
// Markup, one block per paragraph, blocks separated by a blank line:
//   ## Heading            > Block quote          [page break]
//   [epigraph] Text       [source] Attribution
//   [verse] Lines kept     [letter] A letter or document set in
//   [bullet] List item     [numbered] Numbered list item
//   [text in] Message received          [text out] Message sent
//   [center] / [left] / [right] before any of these sets the alignment.
//   [image 01J….png 60%] Caption    a picture at 60% of the text width
//   [image 01J….png page] Caption   a picture on a page of its own
//   [image 01J….png full page]      a picture that fills its page to the edges
// Inline: *italic*, **bold**, <u>underline</u>, ~~strike~~, <sc>small caps</sc>,
// and [^The note's words] for a footnote or endnote (plain text; \] for a bracket).
// A single line break inside a block is a line break in the text.
// A backslash makes the next character literal: \* \< \~ \\ \[ and a leading \# or \>.
import { Fragment, Node as PMNode } from 'prosemirror-model'
import { EditorState } from 'prosemirror-state'
import { IMAGE_RE, type DocJSON } from '../core/model'
import { accepted } from '../core/track'
import { readDoc, schema } from './editor'
import { isStruck, ownMark, trackTransaction } from './track'

type MarkName = 'strong' | 'em' | 'underline' | 'strike' | 'smallcaps'
const ALIGN_TAG: Record<string, string> = { c: 'center', l: 'left', r: 'right' }
const STYLE_TAG: Record<string, string> = { verse: 'verse', letter: 'letter', ul: 'bullet', ol: 'numbered', msgin: 'text in', msgout: 'text out' }
const TAG_STYLE: Record<string, string> = Object.fromEntries(Object.entries(STYLE_TAG).map(([k, v]) => [v, k]))
const TAG_ALIGN: Record<string, string> = { center: 'c', left: 'l', right: 'r' }

const escText = (t: string): string =>
  t
    .replace(/[\\*~]/g, (c) => '\\' + c)
    .replace(/<(?=\/?(u|sc)>)/g, '\\<')
    .replace(/\[(?=\^)/g, '\\[')
const escNote = (t: string): string => t.replace(/\s*\n\s*/g, ' ').replace(/[\\\]]/g, (c) => '\\' + c)

const MARK_NAMES: readonly MarkName[] = ['strong', 'em', 'underline', 'strike', 'smallcaps']

// null = line break; a note is a footnote or endnote, written as [^…]
type Seg = { text: string; marks: Set<MarkName>; note?: true } | null

/**
 * A block's inline content as runs of text, with spaces at the edge of a
 * mark moved outside it: an italic "fire " before plain "at" becomes italic
 * "fire" and a plain space. A space keeps a mark only when the text on both
 * sides of it has that mark too, so "*fire *at" is written "*fire* at", which
 * Markdown tools read the same way Galleywright does. Line breaks count as an
 * edge. Spaces are never given a mark they did not have.
 */
function inlineSegments(block: PMNode): Seg[] {
  const atoms: Seg[] = []
  block.forEach((n) => {
    if (n.isText) {
      const marks = new Set(n.marks.map((m) => m.type.name).filter((x): x is MarkName => MARK_NAMES.includes(x as MarkName)))
      for (const part of (n.text || '').match(/\s+|\S+/g) || []) atoms.push({ text: part, marks: new Set(marks) })
    } else if (n.type === schema.nodes.hard_break) atoms.push(null)
    else if (n.type === schema.nodes.note) {
      // Notes are skipped when deciding a space's marks, so an italic phrase
      // with a note in it stays one italic phrase.
      atoms.push({ text: String(n.attrs.text ?? ''), marks: new Set(), note: true })
    }
  })
  const isSpace = (a: Seg): boolean => !!a && !a.note && !/\S/.test(a.text)
  const near = (i: number, step: 1 | -1): Set<MarkName> => {
    for (let j = i + step; j >= 0 && j < atoms.length; j += step) {
      const a = atoms[j]
      if (!a) return new Set()
      if (!isSpace(a) && !a.note) return a.marks
    }
    return new Set()
  }
  atoms.forEach((a, i) => {
    if (!a || !isSpace(a)) return
    const before = near(i, -1)
    const after = near(i, 1)
    for (const m of [...a.marks]) if (!before.has(m) || !after.has(m)) a.marks.delete(m)
  })
  return atoms
}

function inlineToMarkup(block: PMNode): string {
  let out = ''
  let open = new Set<MarkName>()
  const TOK: Record<MarkName, [string, string]> = {
    strong: ['**', '**'],
    em: ['*', '*'],
    strike: ['~~', '~~'],
    underline: ['<u>', '</u>'],
    smallcaps: ['<sc>', '</sc>']
  }
  const setMarks = (want: Set<MarkName>): void => {
    for (const m of [...open].reverse()) if (!want.has(m)) out += TOK[m][1]
    for (const m of want) if (!open.has(m)) out += TOK[m][0]
    open = want
  }
  for (const seg of inlineSegments(block)) {
    if (seg?.note) {
      // Notes keep whatever marks are open, as they did before, so a note
      // inside an italic phrase doesn't split it in two.
      out += `[^${escNote(seg.text)}]`
    } else if (seg) {
      setMarks(seg.marks)
      out += escText(seg.text)
    } else {
      setMarks(new Set())
      out += '\n'
    }
  }
  setMarks(new Set())
  return out
}

/** A scene's document as markup text. */
export function docToMarkup(json: DocJSON): string {
  // As it reads with tracked changes accepted.
  const doc = readDoc(accepted(json).doc).doc
  const blocks: string[] = []
  doc.forEach((b) => {
    if (b.type === schema.nodes.page_break) return void blocks.push('[page break]')
    if (b.type === schema.nodes.image) {
      const cap = String(b.attrs.caption || '').replace(/\s*\n\s*/g, ' ')
      return void blocks.push(`[image ${b.attrs.src} ${b.attrs.page ? (b.attrs.fill ? 'full page' : 'page') : `${b.attrs.size}%`}]${cap ? ' ' + cap : ''}`)
    }
    let pre = b.attrs.align ? `[${ALIGN_TAG[b.attrs.align]}] ` : ''
    if (b.type === schema.nodes.heading) pre += '## '
    else if (b.type === schema.nodes.blockquote) pre += '> '
    else if (b.attrs.style === 'epi') pre += '[epigraph] '
    else if (b.attrs.style === 'attr') pre += '[source] '
    else if (STYLE_TAG[b.attrs.style]) pre += `[${STYLE_TAG[b.attrs.style]}] `
    let body = inlineToMarkup(b)
    // Text that would read as markup at the start of a block.
    if (!pre && /^(##\s|>|\[)/.test(body)) body = '\\' + body
    blocks.push(pre + body)
  })
  return blocks.join('\n\n')
}

/** Inline markup to ProseMirror inline nodes (text and line breaks). */
export function parseInline(src: string): PMNode[] {
  const out: PMNode[] = []
  const on = new Set<MarkName>()
  let buf = ''
  const flush = (): void => {
    if (!buf) return
    out.push(schema.text(buf, [...on].map((n) => schema.marks[n].create())))
    buf = ''
  }
  const toggle = (m: MarkName, state?: boolean): void => {
    flush()
    const want = state ?? !on.has(m)
    if (want) on.add(m)
    else on.delete(m)
  }
  for (let i = 0; i < src.length; ) {
    const c = src[i]
    if (c === '\\' && i + 1 < src.length) {
      buf += src[i + 1]
      i += 2
      continue
    }
    if (src.startsWith('[^', i)) {
      // A note: its words run to the next unescaped ].
      let j = i + 2
      let t = ''
      for (; j < src.length && src[j] !== ']'; j++) {
        if (src[j] === '\\' && j + 1 < src.length) j++
        t += src[j]
      }
      if (j < src.length) {
        flush()
        out.push(schema.nodes.note.create({ text: t.replace(/\s*\n\s*/g, ' ').trim() }))
        i = j + 1
        continue
      }
    }
    if (src.startsWith('**', i)) (toggle('strong'), (i += 2))
    else if (c === '*') (toggle('em'), (i += 1))
    else if (src.startsWith('~~', i)) (toggle('strike'), (i += 2))
    else if (src.startsWith('<u>', i)) (toggle('underline', true), (i += 3))
    else if (src.startsWith('</u>', i)) (toggle('underline', false), (i += 4))
    else if (src.startsWith('<sc>', i)) (toggle('smallcaps', true), (i += 4))
    else if (src.startsWith('</sc>', i)) (toggle('smallcaps', false), (i += 5))
    else if (c === '\n') {
      flush()
      out.push(schema.nodes.hard_break.create())
      i++
    } else {
      buf += c
      i++
    }
  }
  flush()
  return out
}
/** True if the text uses any inline markup or escapes. */
const hasMarkup = (s: string): boolean => /[*\\~\n]|<\/?(u|sc)>|\[\^/.test(s)

/** Strip inline markup, leaving the words as they appear on the page. */
export const plainOf = (s: string): string => parseInline(s).map((n) => (n.isText ? n.text : '\n')).join('')

/** Markup text to a scene document (JSON). */
export function markupToDoc(text: string): DocJSON {
  const parts = text
    .replace(/\r/g, '')
    .split(/\n[ \t]*\n/)
    .map((p) => p.replace(/^\n+|\n+$/g, ''))
    .filter((p) => p.trim())
  const blocks: PMNode[] = []
  for (let p of parts) {
    if (/^\[page break\]$/i.test(p.trim())) {
      blocks.push(schema.nodes.page_break.create())
      continue
    }
    const im = /^\[image\s+(\S+)(?:\s+(\d{1,3})%)?(\s+(?:full\s+)?page)?\]\s*([\s\S]*)$/i.exec(p.trim())
    if (im && IMAGE_RE.test(im[1])) {
      const size = Math.min(100, Math.max(10, im[2] ? +im[2] : 100))
      blocks.push(schema.nodes.image.create({ src: im[1], size, page: !!im[3], fill: /full/i.test(im[3] || ''), caption: im[4].replace(/\s*\n\s*/g, ' ').trim() }))
      continue
    }
    let align = ''
    const am = /^\[(center|left|right)\]\s?/i.exec(p)
    if (am) {
      align = TAG_ALIGN[am[1].toLowerCase()]
      p = p.slice(am[0].length)
    }
    let m: RegExpExecArray | null
    if ((m = /^##+\s+/.exec(p))) blocks.push(schema.nodes.heading.create({ align }, parseInline(p.slice(m[0].length))))
    else if ((m = /^>\s?/.exec(p))) blocks.push(schema.nodes.blockquote.create({ align }, parseInline(p.slice(m[0].length).replace(/\n>\s?/g, '\n'))))
    else if ((m = /^\[epigraph\]\s?/i.exec(p))) blocks.push(schema.nodes.paragraph.create({ style: 'epi', align }, parseInline(p.slice(m[0].length))))
    else if ((m = /^\[source\]\s?/i.exec(p))) blocks.push(schema.nodes.paragraph.create({ style: 'attr', align }, parseInline(p.slice(m[0].length))))
    else if ((m = /^\[(verse|letter|bullet|numbered|text in|text out)\]\s?/i.exec(p))) blocks.push(schema.nodes.paragraph.create({ style: TAG_STYLE[m[1].toLowerCase()], align }, parseInline(p.slice(m[0].length))))
    else blocks.push(schema.nodes.paragraph.create({ align }, parseInline(p)))
  }
  if (!blocks.length) blocks.push(schema.nodes.paragraph.create())
  return schema.node('doc', null, blocks).toJSON() as DocJSON
}

/* ---------- finding text ---------- */

/** Curly quotes and dashes as plain ones, character for character, so offsets still line up. */
const loose = (s: string): string => s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑‒–—]/g, '-').replace(/ /g, ' ')

export interface Hit {
  from: number
  to: number
}

/** Every place the words appear in the document, inside one block each. Line breaks count as "\n". */
export function findAll(doc: PMNode, words: string): Hit[] {
  const needle = plainOf(words)
  if (!needle) return []
  const scan = (norm: (s: string) => string): Hit[] => {
    const hits: Hit[] = []
    const n = norm(needle)
    doc.descendants((node, pos) => {
      if (!node.isTextblock) return true
      let text = ''
      const at: number[] = []
      node.forEach((ch, off) => {
        const p = pos + 1 + off
        if (isStruck(ch)) return
        if (ch.isText) for (let i = 0; i < ch.text!.length; i++) (text += ch.text![i], at.push(p + i))
        else (text += '\n', at.push(p))
      })
      at.push(pos + 1 + node.content.size)
      const hay = norm(text)
      for (let i = hay.indexOf(n); i >= 0; i = hay.indexOf(n, i + Math.max(1, n.length))) hits.push({ from: at[i], to: at[i + n.length - 1] + 1 })
      return false
    })
    return hits
  }
  const exact = scan((s) => s)
  return exact.length ? exact : scan(loose)
}

/** What the words are looked for in, for messages: a scene, or a plan's document. */
export interface TextPlace {
  name: string
  read: string
  rewrite: string
}
const IN_SCENE: TextPlace = { name: 'scene', read: 'read_scene', rewrite: 'write_scene with the whole scene' }

function locate(doc: PMNode, words: string, all: boolean, place = IN_SCENE): Hit[] {
  const hits = findAll(doc, words)
  if (!hits.length) throw new Error(`Couldn’t find “${plainOf(words).slice(0, 80)}” in the ${place.name}. Quote the text exactly as ${place.read} shows it, within one paragraph.`)
  if (hits.length > 1 && !all) throw new Error(`“${plainOf(words).slice(0, 80)}” appears ${hits.length} times in the ${place.name}. Quote more of the sentence so it is unique, or set all to true.`)
  return hits
}

/** Replace words in a scene, as tracked changes by `by` if given. Returns the new document and how many places changed. */
export function replaceText(json: DocJSON, find: string, replace: string, all = false, by: string | null = null, place = IN_SCENE): { doc: DocJSON; count: number } {
  if (/\n[ \t]*\n/.test(replace)) throw new Error(`The replacement has a blank line in it. To change paragraphs, use ${place.rewrite}.`)
  let state = EditorState.create({ schema, doc: readDoc(json).doc })
  const hits = locate(state.doc, find, all, place)
  const tr = state.tr
  for (const h of [...hits].reverse()) {
    if (!hasMarkup(replace)) {
      // Plain words keep the formatting of the text they replace.
      const marks = state.doc.resolve(h.from).marksAcross(state.doc.resolve(h.to)) || state.doc.resolve(h.from + 1).marks()
      tr.replaceWith(h.from, h.to, replace ? schema.text(replace, marks.filter(ownMark)) : Fragment.empty)
    } else tr.replaceWith(h.from, h.to, Fragment.from(parseInline(replace)))
  }
  state = state.apply(trackTransaction(state, tr, by))
  return { doc: state.doc.toJSON() as DocJSON, count: hits.length }
}

/** Anchor a margin comment on the quoted words. */
export function markComment(json: DocJSON, quote: string, id: string): DocJSON {
  const doc = readDoc(json).doc
  const [h] = locate(doc, quote, true)
  const state = EditorState.create({ schema, doc })
  return state.apply(state.tr.addMark(h.from, h.to, schema.marks.comment.create({ id }))).doc.toJSON() as DocJSON
}

/**
 * Put margin comments back on their words after a scene is rewritten. A comment
 * whose words appear more than once stays on the same one, counted from the
 * start. Returns the new text and the ids of the comments that found a place.
 */
export function moveComments(from: DocJSON, to: DocJSON): { doc: DocJSON; kept: Set<string> } {
  const old = readDoc(from).doc
  const kept = new Set<string>()
  let state = EditorState.create({ schema, doc: readDoc(to).doc })
  for (const [id, quote] of commentQuotes(from)) {
    const words = escText(quote)
    const hits = findAll(state.doc, words)
    if (!hits.length) continue
    let nth = 0
    for (const h of findAll(old, words)) {
      if (old.rangeHasMark(h.from, h.to, schema.marks.comment.create({ id }))) break
      nth++
    }
    const h = hits[Math.min(nth, hits.length - 1)]
    state = state.apply(state.tr.addMark(h.from, h.to, schema.marks.comment.create({ id })))
    kept.add(id)
  }
  return { doc: state.doc.toJSON() as DocJSON, kept }
}

/** The words each comment is anchored on, by comment id. */
export function commentQuotes(json: DocJSON): Map<string, string> {
  const out = new Map<string, string>()
  readDoc(json).doc.descendants((node) => {
    if (!node.isText) return true
    if (isStruck(node)) return false
    for (const m of node.marks) if (m.type === schema.marks.comment) out.set(m.attrs.id, (out.get(m.attrs.id) || '') + node.text)
    return false
  })
  return out
}
