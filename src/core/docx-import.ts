// Word (.docx) import: reads the document's paragraphs and runs and turns
// them into the same simple HTML the other importers make, which htmlToBook
// then splits into chapters (at Heading 1 or Title paragraphs, or lines like
// "Chapter 12") and scenes (at lines such as "* * *" or "#"). Runs in the page
// (needs DOMParser).
//
// Kept: paragraphs, Heading 2 and below as section headings, quotations,
// bold, italic, underline, strikethrough, small caps, line breaks, page
// breaks and left/center/right alignment. Tracked deletions are left out and
// tracked insertions kept. Images, tables, comments and fields' codes are
// skipped.
import JSZip from 'jszip'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** A line that marks a scene break in most manuscripts. */
export const SCENE_BREAK = /^\s*(\*\s*\*\s*\*|\*|#|#\s*#\s*#|⁂|~|-{3,}|\*{3,}|•\s*•\s*•|◆|❦)\s*$/

const kids = (el: Element, name: string): Element[] => Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).localName === name && (n as Element).namespaceURI === W)
const kid = (el: Element | null | undefined, name: string): Element | null => (el ? (kids(el, name)[0] ?? null) : null)
/** A w: attribute. (Some DOMs answer getAttributeNS with '' for a missing attribute, so both ways are tried.) */
const attr = (el: Element, name: string): string | null => el.getAttributeNS(W, name) || el.getAttribute('w:' + name) || null
const val = (el: Element | null): string | null => (el ? attr(el, 'val') : null)
/** Every w: element of a name under a node. */
/** Parse a part. The XML declaration is dropped first: it says nothing the parser needs, and some parsers reject single-quoted ones. */
const parse = (xml: string): Document => new DOMParser().parseFromString(xml.replace(/^\uFEFF?\s*<\?xml[^?]*\?>/, ''), 'application/xml')
const all = (d: Document | Element, name: string): Element[] => {
  const ns = Array.from(d.getElementsByTagNameNS(W, name))
  return ns.length ? ns : Array.from(d.getElementsByTagName('w:' + name))
}
/** An on/off property such as w:b: present and not switched off. */
const on = (el: Element | null): boolean => !!el && !/^(0|false|off|none)$/i.test(val(el) ?? 'true')

interface Style {
  name: string
  based: string | null
  b?: boolean
  i?: boolean
}

function readStyles(xml: string | null): Map<string, Style> {
  const out = new Map<string, Style>()
  if (!xml) return out
  const d = parse(xml)
  for (const s of all(d, 'style')) {
    const id = attr(s, 'styleId')
    if (!id) continue
    const rpr = kid(s, 'rPr')
    out.set(id, {
      name: (val(kid(s, 'name')) || id).toLowerCase(),
      based: val(kid(s, 'basedOn')),
      ...(kid(rpr, 'b') ? { b: on(kid(rpr, 'b')) } : {}),
      ...(kid(rpr, 'i') ? { i: on(kid(rpr, 'i')) } : {})
    })
  }
  return out
}

/** The names of a style and the styles it is based on, nearest first. */
function lineage(styles: Map<string, Style>, id: string | null): Style[] {
  const out: Style[] = []
  for (let k = id, n = 0; k && n < 20; n++) {
    const s = styles.get(k)
    if (!s) break
    out.push(s)
    k = s.based
  }
  return out
}

type Block = 'h1' | 'num' | 'h2' | 'blockquote' | 'epi' | 'attr' | 'verse' | 'letter' | 'ul' | 'ol' | 'msgin' | 'msgout' | 'p' | 'slug' | 'skip'
function blockOf(styles: Map<string, Style>, id: string | null): Block {
  for (const s of lineage(styles, id)) {
    // The book's own title and subtitle, usually at the top of a draft (the book
    // already has them), a table of contents, and the spacing and rules of a
    // Galleywright export's chapter openings.
    if (/^(title|subtitle|book (title|author)|toc( heading| \d)?|chapter (rule|time and place)|chapter opening space|running head)$/.test(s.name)) return 'skip'
    if (s.name === 'scene time and place') return 'slug'
    if (/^chapter (number|label)$/.test(s.name)) return 'num'
    if (/^(heading 1|chapter( title( \(modern\))?| heading)?)$/.test(s.name)) return 'h1'
    if (/^(heading [2-9]|section heading)$/.test(s.name)) return 'h2'
    if (s.name === 'epigraph') return 'epi'
    if (/^(list number|list numbered)( \d)?$/.test(s.name)) return 'ol'
    if (/^(list bullet|list paragraph|list)( \d)?$/.test(s.name)) return 'ul'
    if (/^(verse|poem|poetry)$/.test(s.name)) return 'verse'
    if (s.name === 'letter') return 'letter'
    if (s.name === 'text message (received)') return 'msgin'
    if (s.name === 'text message (sent)') return 'msgout'
    if (s.name === 'epigraph source') return 'attr'
    if (/quote|block ?text/.test(s.name)) return 'blockquote'
  }
  return 'p'
}

const NUM = '<h1 data-untitled="1"></h1>'

/** The document body as simple HTML: h1, h2, blockquote, p, hr.sb and hr.pb, with b, i, u, s, span.sc and br inside. */
/** The words of each footnote or endnote in a notes part (footnotes.xml or endnotes.xml), by id. */
export function readNotes(xml: string | null, kind: 'footnote' | 'endnote'): Map<string, string> {
  const out = new Map<string, string>()
  if (!xml) return out
  const d = parse(xml)
  for (const n of all(d, kind)) {
    const id = attr(n, 'id')
    const type = attr(n, 'type')
    if (!id || (type && type !== 'normal')) continue
    const paras = all(n, 'p').map((p) =>
      all(p, 't')
        .map((t) => t.textContent || '')
        .join('')
    )
    const text = paras.join(' ').replace(/\s+/g, ' ').trim()
    if (text) out.set(id, text)
  }
  return out
}

export function docxBodyToHtml(documentXml: string, stylesXml: string | null = null, notes: { foot?: Map<string, string>; end?: Map<string, string> } = {}): string {
  const styles = readStyles(stylesXml)
  const d = parse(documentXml)
  if (d.getElementsByTagName('parsererror').length) throw new Error('That Word file’s text couldn’t be read')
  const body = all(d, 'body')[0]
  if (!body) throw new Error('That Word file has no text')
  const out: string[] = []
  let sawHeading1 = false

  function runHtml(r: Element, pStyle: Style[]): { html: string; pageBreak: boolean } {
    const rpr = kid(r, 'rPr')
    const rs = lineage(styles, val(kid(rpr, 'rStyle')))
    const pick = (k: 'b' | 'i'): boolean => {
      const own = kid(rpr, k)
      if (own) return on(own)
      for (const s of [...rs, ...pStyle]) if (s[k] !== undefined) return !!s[k]
      return rs.some((s) => (k === 'b' ? s.name === 'strong' : s.name === 'emphasis'))
    }
    const b = pick('b')
    const i = pick('i')
    const u = !!kid(rpr, 'u') && val(kid(rpr, 'u')) !== 'none'
    const st = on(kid(rpr, 'strike')) || on(kid(rpr, 'dstrike'))
    const sc = on(kid(rpr, 'smallCaps'))
    let text = ''
    let pageBreak = false
    for (const c of Array.from(r.childNodes)) {
      if (c.nodeType !== 1) continue
      const e = c as Element
      if (e.namespaceURI !== W) continue
      switch (e.localName) {
        case 't':
          // All caps (w:caps) is how the text is shown, not what it says: keep the letters as typed.
          text += esc(e.textContent || '')
          break
        case 'tab':
          text += ' '
          break
        case 'br':
        case 'cr':
          if (val(e) === 'page' || attr(e, 'type') === 'page') pageBreak = true
          else text += '<br>'
          break
        case 'footnoteReference':
        case 'endnoteReference': {
          // Word's footnotes and endnotes become notes; Book setup decides where they print.
          const t = (e.localName === 'footnoteReference' ? notes.foot : notes.end)?.get(attr(e, 'id') || '')
          if (t) text += `<sup class="fn" data-t="${esc(t)}"></sup>`
          break
        }
        case 'noBreakHyphen':
          text += '\u2011'
          break
        case 'softHyphen':
          break
        case 'sym': {
          const ch = attr(e, 'char')
          if (ch && /^[0-9a-f]{4}$/i.test(ch) && parseInt(ch, 16) < 0xf000) text += esc(String.fromCharCode(parseInt(ch, 16)))
          break
        }
      }
    }
    let html = text
    if (html) {
      if (sc) html = `<span class="sc">${html}</span>`
      if (st) html = `<s>${html}</s>`
      if (u) html = `<u>${html}</u>`
      if (i) html = `<i>${html}</i>`
      if (b) html = `<b>${html}</b>`
    }
    return { html, pageBreak }
  }

  /** Runs inside a paragraph, including those inside hyperlinks, tracked insertions and smart tags. */
  function inline(el: Element, pStyle: Style[], acc: { html: string; breaks: number[] }): void {
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType !== 1) continue
      const e = c as Element
      if (e.namespaceURI !== W) continue
      const n = e.localName
      if (n === 'r') {
        const r = runHtml(e, pStyle)
        if (r.pageBreak) acc.breaks.push(acc.html.length)
        acc.html += r.html
      } else if (n === 'hyperlink' || n === 'ins' || n === 'smartTag' || n === 'sdt' || n === 'sdtContent' || n === 'fldSimple' || n === 'customXml' || n === 'moveTo') inline(e, pStyle, acc)
      // w:del, w:moveFrom, w:proofErr, bookmarks and comments carry no text to keep.
    }
  }

  function para(p: Element): void {
    const ppr = kid(p, 'pPr')
    const sid = val(kid(ppr, 'pStyle'))
    const pStyle = lineage(styles, sid)
    let block = blockOf(styles, sid)
    if (block === 'skip') return
    const outline = val(kid(ppr, 'outlineLvl'))
    if (block === 'p' && outline === '0') block = 'h1'
    // A paragraph Word numbers or bullets through its numbering settings.
    if (block === 'p' && kid(ppr, 'numPr')) block = 'ul'
    const jc = val(kid(ppr, 'jc'))
    const al = jc === 'center' ? 'al-c' : jc === 'right' || jc === 'end' ? 'al-r' : ''
    if (on(kid(ppr, 'pageBreakBefore')) && out.length) out.push('<hr class="pb">')
    const acc = { html: '', breaks: [] as number[] }
    inline(p, pStyle, acc)
    // A page break inside a paragraph splits it: text before, the break, text after.
    const pieces: string[] = []
    let from = 0
    for (const at of acc.breaks) {
      pieces.push(acc.html.slice(from, at))
      from = at
    }
    pieces.push(acc.html.slice(from))
    pieces.forEach((html, k) => {
      if (k > 0 && out.length) out.push('<hr class="pb">')
      const plain = html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')
      // `plain` is still HTML: its &, < and > are already escaped.
      // Empty paragraphs are spacing in a draft, not text: the book's layout does the spacing.
      if (!plain.replace(/<br>/g, '').trim()) return
      if (block !== 'h1' && SCENE_BREAK.test(plain)) return void out.push('<hr class="sb">')
      if (block === 'num') {
        // A chapter number or label on its own line: a chapter, titled by the line after it if that is a chapter title.
        sawHeading1 = true
        return void out.push(NUM)
      }
      if (block === 'h1') {
        sawHeading1 = true
        if (out[out.length - 1] === NUM) out.pop()
        return void out.push(`<h1>${plain.trim()}</h1>`)
      }
      if (block === 'slug') return void out.push(`<p class="slug">${plain.trim()}</p>`)
      const cls = al ? ` class="${al}"` : ''
      if (block === 'ul' || block === 'ol' || block === 'verse' || block === 'letter' || block === 'msgin' || block === 'msgout') {
        // Our own Word export types the bullet or number before a tab; the list style puts it back.
        const body = block === 'ul' || block === 'ol' ? html.replace(/^(?:<[^>]+>)*\s*(?:•|\d+\.)\s+/, (m) => m.replace(/\s*(?:•|\d+\.)\s+$/, '')) : html
        return void out.push(`<p class="${block}${al && !/^(ul|ol|msg)/.test(block) ? ' ' + al : ''}">${body}</p>`)
      }
      if (block === 'epi' || block === 'attr') return void out.push(`<p class="${block}${al ? ' ' + al : ''}">${block === 'attr' ? html.replace(/^\s*[—–-]\s*/, '') : html}</p>`)
      out.push(`<${block}${cls}>${html}</${block}>`)
    })
  }

  const walk = (el: Element): void => {
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType !== 1) continue
      const e = c as Element
      if (e.namespaceURI !== W) continue
      if (e.localName === 'p') para(e)
      else if (e.localName === 'sdt' || e.localName === 'sdtContent' || e.localName === 'ins' || e.localName === 'customXml') walk(e)
      // Tables and section properties are skipped.
    }
  }
  walk(body)

  let html = out.join('')
  // No Heading 1 anywhere: fall back to lines like "Chapter Twelve" or "CHAPTER 3".
  if (!sawHeading1) html = html.replace(/<p(?: class="al-[lcr]")?>((?:<[^>]+>)*)(chapter\s+[\w-]+)((?:<\/[^>]+>)*)<\/p>/gi, (_m, _a, t: string) => `<h1>${t}</h1>`)
  return html
}

/** A .docx file's text as simple HTML for htmlToBook. */
export async function docxToHtml(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  let z: JSZip
  try {
    z = await JSZip.loadAsync(bytes)
  } catch {
    throw new Error('That isn’t a Word (.docx) file. Older .doc files need saving as .docx in Word first.')
  }
  // The main part is usually word/document.xml; the package's relationships say for sure.
  let main = 'word/document.xml'
  const rels = await z.file('_rels/.rels')?.async('string')
  const m = rels && /Target="\/?([^"]+)"[^>]*Type="[^"]*\/officeDocument"|Type="[^"]*\/officeDocument"[^>]*Target="\/?([^"]+)"/.exec(rels)
  if (m) main = m[1] || m[2]
  const doc = await z.file(main)?.async('string')
  if (!doc) throw new Error('That Word file has no document text')
  const dir = main.replace(/[^/]+$/, '')
  const styles = (await z.file(dir + 'styles.xml')?.async('string')) ?? null
  const foot = readNotes((await z.file(dir + 'footnotes.xml')?.async('string')) ?? null, 'footnote')
  const end = readNotes((await z.file(dir + 'endnotes.xml')?.async('string')) ?? null, 'endnote')
  return docxBodyToHtml(doc, styles, { foot, end })
}
