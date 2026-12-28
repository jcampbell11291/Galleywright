// Word export: hand-built WordprocessingML, one section per chapter, ported
// from the v1 page. Reads the same block list as the page preview.
import JSZip from 'jszip'
import { defaultTitle, openingLabel, headText, matterInfo, type BookSettings, type MatterKind } from '../core/model'
import { getImage, ratio } from '../layout/images'

type Fmt = { b?: 1; i?: 1; u?: 1; s?: 1; sc?: 1; caps?: 1; sz?: number; spacing?: number; sup?: 1; fn?: string }
type Run = [string, Fmt]

const X = (s: string): string => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
// Characters that XML 1.0 forbids would make Word refuse the file.
const XT = (s: string): string => X(s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, ''))

// Word expects the children of w:pPr and w:rPr in the order its schema lists
// them (ECMA-376 Part 1, CT_PPr and CT_RPr); out of order, it can refuse the file
// as "unreadable content". Building strings in many places, it is simplest to
// put them in order once, at the end.
const P_ORDER = 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange'.split(' ')
const R_ORDER = 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath'.split(' ')

/** The top-level child elements of an XML fragment, as strings. */
function children(xml: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < xml.length) {
    const m = /^<w:([A-Za-z]+)\b[^>]*?(\/?)>/.exec(xml.slice(i))
    if (!m) throw new Error('Unexpected Word XML: ' + xml.slice(i, i + 40))
    if (m[2]) {
      out.push(m[0])
      i += m[0].length
      continue
    }
    // Find the matching close tag, allowing the same element to nest.
    const open = new RegExp(`<w:${m[1]}\\b[^>]*?(/?)>|</w:${m[1]}>`, 'g')
    open.lastIndex = i + m[0].length
    let depth = 1
    let end = -1
    for (let t = open.exec(xml); t; t = open.exec(xml)) {
      if (t[0].startsWith('</')) depth--
      else if (!t[1]) depth++
      if (!depth) {
        end = t.index + t[0].length
        break
      }
    }
    if (end < 0) throw new Error('Unclosed Word XML element w:' + m[1])
    out.push(xml.slice(i, end))
    i = end
  }
  return out
}

const nameOf = (el: string): string => /^<w:([A-Za-z]+)/.exec(el)![1]

/** Put the children of every w:pPr and w:rPr in schema order. */
export function orderProps(xml: string): string {
  return xml.replace(/<w:(pPr|rPr)>([\s\S]*?)<\/w:\1>/g, (all, tag: string, inner: string) => {
    if (inner.includes(`<w:${tag}>`)) return all
    const order = tag === 'pPr' ? P_ORDER : R_ORDER
    const rank = (el: string): number => {
      const k = order.indexOf(nameOf(el))
      return k < 0 ? order.length : k
    }
    const kids = children(inner)
      .map((el, i) => ({ el, i, r: rank(el) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
    return `<w:${tag}>${kids.map((k) => k.el).join('')}</w:${tag}>`
  })
}

const SPECIAL = ['verse', 'letter', 'ul', 'ol', 'msgin', 'msgout'] as const
const SPECIAL_STYLE: Record<(typeof SPECIAL)[number], string> = { verse: 'Verse', letter: 'Letter', ul: 'ListBullet', ol: 'ListNumber', msgin: 'TextReceived', msgout: 'TextSent' }

export interface DocxInput {
  blocks: HTMLElement[]
  settings: BookSettings
  title: string
  author: string
}

export async function buildDocx({ blocks, settings: S, title, author }: DocxInput): Promise<Uint8Array> {
  const tw = (inch: number): number => Math.round(inch * 1440)
  const hp = (pt: number): number => Math.round(pt * 2)
  const line = Math.round(S.size * S.lead * 20)
  const em = Math.round(S.size * 20)
  const run = (t: string, f: Fmt = {}): string =>
    t
      ? `<w:r><w:rPr>${f.b ? '<w:b/>' : ''}${f.i ? '<w:i/>' : ''}${f.u ? '<w:u w:val="single"/>' : ''}${f.s ? '<w:strike/>' : ''}${f.caps ? '<w:caps/>' : ''}${f.sc ? '<w:smallCaps/>' : ''}${f.spacing ? `<w:spacing w:val="${f.spacing}"/>` : ''}${f.sz ? `<w:sz w:val="${f.sz}"/><w:szCs w:val="${f.sz}"/>` : ''}${f.sup ? '<w:vertAlign w:val="superscript"/>' : ''}</w:rPr><w:t xml:space="preserve">${XT(t)}</w:t></w:r>`
      : ''
  function runs(node: Node, f: Fmt = {}, out: Run[] = []): Run[] {
    for (const n of Array.from(node.childNodes)) {
      if (n.nodeType === 3) {
        out.push([(n as Text).data.replace(/­/g, ''), { ...f }])
        continue
      }
      if (n.nodeName === 'BR') {
        out.push(['\n', f])
        continue
      }
      const g: Fmt = { ...f }
      const t = n.nodeName
      if (t === 'SUP' && (n as Element).classList.contains('fn')) {
        // A note: a real Word footnote, or the endnote's number in superscript.
        const text = ((n as HTMLElement).dataset.t || '').trim()
        if (S.notes === 'foot' && text) out.push(['', { fn: text }])
        else out.push([n.textContent || '', { ...f, sup: 1 }])
        continue
      }
      if (t === 'B' || t === 'STRONG') g.b = 1
      if (t === 'I' || t === 'EM') g.i = 1
      if (t === 'U') g.u = 1
      if (t === 'S') g.s = 1
      if ((n as Element).classList?.contains('sc')) g.sc = 1
      runs(n, g, out)
    }
    return out
  }
  // Pictures: each file once in word/media, placed inline in its own centered paragraph.
  const media = new Map<string, { id: string; file: string; mime: string; data: Uint8Array }>()
  let pics = 0
  const textW = S.w - S.mi - S.mo
  const textH = S.h - S.mt - S.mb
  function picture(name: string, widthIn: number, maxHIn: number): string {
    const info = getImage(name)
    if (!info) return ''
    let m = media.get(name)
    if (!m) {
      m = { id: 'rIdM' + (media.size + 1), file: `image${media.size + 1}.${name.split('.').pop()}`, mime: info.mime, data: info.data }
      media.set(name, m)
    }
    let w = widthIn
    let h = w * ratio(name)
    if (h > maxHIn) {
      w *= maxHIn / h
      h = maxHIn
    }
    const emu = (inch: number): number => Math.round(inch * 914400)
    const n = ++pics
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${emu(w)}" cy="${emu(h)}"/><wp:docPr id="${n}" name="Picture ${n}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="${X(name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${m.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  }
  // Footnotes, numbered by Word (restarting each section, so each chapter).
  const footnotes: string[] = []
  const footnoteRef = (text: string): string => {
    footnotes.push(text)
    return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${footnotes.length}"/></w:r>`
  }
  const runsXML = (rs: Run[]): string => rs.map(([t, f]) => (f.fn ? footnoteRef(f.fn) : t === '\n' ? '<w:r><w:br/></w:r>' : run(t, f))).join('')
  const para = (style: string, body: string, extra = ''): string => `<w:p><w:pPr><w:pStyle w:val="${style}"/>${extra}</w:pPr>${body}</w:p>`
  const hdrs: Record<string, { name: string; kind: string; xml: string }> = {}
  let hid = 0
  const part = (kind: string, xml: string): string => {
    const id = 'rIdH' + ++hid
    const name = kind + hid + '.xml'
    hdrs[id] = { name, kind, xml }
    return id
  }
  const tabs = `<w:tabs><w:tab w:val="center" w:pos="${tw((S.w - S.mi - S.mo) / 2)}"/><w:tab w:val="right" w:pos="${tw(S.w - S.mi - S.mo)}"/></w:tabs>`
  const fld = '<w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple>'
  const hstyle: Fmt = S.headStyle === 'sc' ? { sc: 1 } : S.headStyle === 'it' ? { i: 1 } : {}
  const hfXML = (kind: string, inner: string): string =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${kind} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${inner}</w:${kind}>`
  // In a box set, the book a section is from: its headers name it, not the set.
  let book = { title, author }
  function headerFor(odd: boolean, chap: string): string {
    const t = headText(odd ? S.headRecto : S.headVerso, chap, S, odd, book.title, book.author)
    const r = run(t, { ...hstyle, sz: hp(S.size * 0.82) })
    if (S.folio === 'to')
      return `<w:p><w:pPr><w:pStyle w:val="HeaderBW"/>${tabs}</w:pPr>${odd ? `<w:r><w:tab/></w:r>${r}<w:r><w:tab/></w:r>${fld}` : `${fld}<w:r><w:tab/></w:r>${r}`}</w:p>`
    return `<w:p><w:pPr><w:pStyle w:val="HeaderBW"/><w:jc w:val="center"/></w:pPr>${r}</w:p>`
  }
  function footerFor(odd: boolean, first: boolean): string {
    if (S.folio === 'none' || (first && !S.openerFolio)) return '<w:p/>'
    if (S.folio === 'to') return first ? `<w:p><w:pPr><w:pStyle w:val="HeaderBW"/><w:jc w:val="center"/></w:pPr>${fld}</w:p>` : '<w:p/>'
    const jc = S.folio === 'bc' ? 'center' : odd ? 'right' : 'left'
    return `<w:p><w:pPr><w:pStyle w:val="HeaderBW"/><w:jc w:val="${jc}"/></w:pPr>${fld}</w:p>`
  }
  function sectPr(chap: string, first: boolean, plain: boolean | 'first' = false, recto = false): string {
    // Title, copyright, dedication and epigraph pages have no running head or page number, nor has an intermission's first page.
    const hdr = (xml: () => string): string => (plain === true ? '<w:p/>' : xml())
    const hdr1 = (xml: () => string): string => (plain ? '<w:p/>' : xml())
    const ho = part('header', hfXML('hdr', hdr(() => headerFor(true, chap))))
    const he = part('header', hfXML('hdr', hdr(() => headerFor(false, chap))))
    const hf = part('header', hfXML('hdr', hdr1(() => (S.openerHead ? headerFor(true, chap) : '<w:p/>'))))
    const fo = part('footer', hfXML('ftr', hdr(() => footerFor(true, false))))
    const fe = part('footer', hfXML('ftr', hdr(() => footerFor(false, false))))
    const ff = part('footer', hfXML('ftr', hdr1(() => footerFor(true, true))))
    return `<w:sectPr><w:headerReference w:type="default" r:id="${ho}"/><w:headerReference w:type="even" r:id="${he}"/><w:headerReference w:type="first" r:id="${hf}"/><w:footerReference w:type="default" r:id="${fo}"/><w:footerReference w:type="even" r:id="${fe}"/><w:footerReference w:type="first" r:id="${ff}"/><w:type w:val="${first || !(S.recto || recto) ? 'nextPage' : 'oddPage'}"/><w:pgSz w:w="${tw(S.w)}" w:h="${tw(S.h)}"/><w:pgMar w:top="${tw(S.mt)}" w:right="${tw(S.mo)}" w:bottom="${tw(S.mb)}" w:left="${tw(S.mi)}" w:header="${tw(S.mt * 0.42)}" w:footer="${tw(S.mb * 0.42)}" w:gutter="0"/><w:titlePg/></w:sectPr>`
  }

  type Sec = { chap: string; paras: string[]; plain?: boolean | 'first'; recto?: boolean; book?: { title: string; author: string } }
  const secs: Sec[] = []
  let cur: Sec = { chap: '', paras: [] }
  secs.push(cur)
  let noind = true
  let drop = false
  let matter: MatterKind | undefined
  let hasToc = false
  // Contents lines: a Word TOC field whose cached result lists the chapters
  // (Word fills in page numbers when it updates the field).
  let toc: string[] = []
  const flushToc = (): void => {
    if (!toc.length) return
    const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\f \\h \\z </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
    toc.forEach((t, i) => cur.paras.push(para('TOC1', (i === 0 ? begin : '') + run(t) + (i === toc.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : ''))))
    toc = []
  }
  // An untitled chapter is "Chapter 8" in Word's contents and navigation pane. Where its page says
  // only "8", a hidden entry carries the name instead, if the book has a contents page to list it.
  const inToc = blocks.some((b) => b.classList.contains('toce'))
  const untitled = (num: number, shown: string): { ppr: string; tc: string } =>
    inToc && shown !== defaultTitle(num, S)
      ? { ppr: '', tc: `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TC "${defaultTitle(num, S)}" \\l 1 </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>` }
      : { ppr: '<w:outlineLvl w:val="0"/>', tc: '' }
  const sinkTw = Math.round((S.h - S.mt - S.mb) * 72 * (S.sink / 100) * 20)
  for (const b of blocks) {
    const t = b.tagName
    if (b.classList.contains('toce')) {
      toc.push((b.querySelector('.tt')?.textContent || '').trim())
      continue
    }
    flushToc()
    if (b.classList.contains('fnote')) {
      // An endnote: its number, a tab, then the words.
      const c = b.cloneNode(true) as HTMLElement
      const n = c.querySelector('.fnn')?.textContent || ''
      c.querySelector('.fnn')?.remove()
      const rs = runs(c)
      if (rs[0]) rs[0] = [rs[0][0].replace(/^\s+/, ''), rs[0][1]]
      cur.paras.push(para('EndnoteText', run(n + '.') + '<w:r><w:tab/></w:r>' + runsXML(rs)))
      noind = true
      continue
    }
    if (t === 'H1') {
      if (cur.paras.length) {
        cur = { chap: '', paras: [] }
        secs.push(cur)
      }
      const m = matterInfo(b.dataset.matter as MatterKind)
      matter = m?.kind
      if (b.dataset.book !== undefined) cur.book = { title: b.dataset.book, author: b.dataset.byline ?? author }
      cur.plain = b.dataset.intermission ? 'first' : !!m?.plain
      cur.recto = m?.kind === 'title' || m?.kind === 'part'
      if (m?.kind === 'toc') hasToc = true
      if (m?.kind === 'title') {
        cur.chap = ''
        cur.paras.push(para('BookTitle', run((b.textContent || '').trim()), `<w:spacing w:before="${sinkTw * 2}"/>`))
        if ((b.dataset.author || '').trim()) cur.paras.push(para('BookAuthor', run((b.dataset.author || '').trim(), S.capsTitle ? { sc: 1 } : {})))
      }
      if (m?.kind === 'part') {
        // One heading, so Word's contents and navigation pane list the part by its whole name.
        const label = (b.dataset.label || '').trim()
        const name = (b.textContent || '').trim()
        cur.paras.push(para('PartTitle', run(label, { sc: 1 }) + (label && name ? '<w:r><w:br/></w:r>' : '') + run(name, { sz: hp(S.size * 1.9) }), `<w:spacing w:before="${Math.round((S.h - S.mt - S.mb) * 0.3 * 1440)}" w:after="${line * 2}"/>`))
      }
      const at = b.dataset.intermission && (b.dataset.slug || '').trim()
      if (at) cur.paras.push(para('ChapterSlug', run(at, S.capsTitle ? { sc: 1 } : {}), `<w:spacing w:after="${line * 2}"/><w:jc w:val="center"/>`))
      if (m?.plain) {
        cur.chap = b.dataset.intermission ? (b.dataset.head ?? '') : ''
        drop = false
        noind = true
        continue
      }
      if (b.dataset.image) {
        const pic = picture(b.dataset.image, textW, textH * 0.3)
        if (pic) cur.paras.push(para('Picture', pic, `<w:spacing w:before="${sinkTw}" w:after="${line}"/>`))
      }
      const titleText = (b.textContent || '').trim()
      const num = b.dataset.num ? +b.dataset.num : 0
      const slug = (b.dataset.slug || '').trim()
      cur.chap = b.dataset.head ?? titleText
      if (num || titleText) {
        if (S.opening === 'modern') {
          let first = true
          const before = (): string => {
            const v = first ? `<w:spacing w:before="${sinkTw}"/>` : ''
            first = false
            return v
          }
          if (num) {
            const u = titleText ? { ppr: '', tc: '' } : untitled(num, String(num))
            cur.paras.push(para('ChapterNumber', u.tc + run(String(num)), before() + u.ppr))
            cur.paras.push(para('ChapterRule', ''))
          }
          if (titleText) cur.paras.push(para('ChapterTitleModern', run(titleText, S.capsTitle ? { caps: 1, spacing: Math.round(S.size * 1.2 * 0.24 * 20) } : {}), before() + (matter === 'toc' ? '<w:outlineLvl w:val="9"/>' : '')))
          if (slug) cur.paras.push(para('ChapterSlug', run(slug, S.capsTitle ? { sc: 1 } : {}), before()))
        } else {
          const lab = num ? openingLabel(num, S.chLabel, titleText) : ''
          const u = titleText ? { ppr: '', tc: '' } : untitled(num, lab)
          cur.paras.push(para('ChapterLabel', u.tc + (lab ? run(lab, { sc: 1 }) : ''), `<w:spacing w:before="${sinkTw}" w:after="${Math.round(line * 0.6)}"/>${u.ppr}`))
          if (titleText) cur.paras.push(para('ChapterTitle', run(titleText, S.capsTitle ? { caps: 1, spacing: Math.round(S.size * 1.75 * 0.14 * 20) } : {}), matter === 'toc' ? '<w:outlineLvl w:val="9"/>' : ''))
          if (slug) cur.paras.push(para('ChapterSlug', run(slug, S.capsTitle ? { sc: 1 } : {}), '<w:jc w:val="center"/>'))
        }
        // Space between the opening and the text, as on screen.
        cur.paras.push(para('OpenerGap', ''))
      }
      drop = true
      noind = true
      continue
    }
    if (t === 'HR') {
      if (b.classList.contains('pb')) cur.paras.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
      else cur.paras.push(para('SceneBreak', run(S.orn || ' ')))
      noind = true
      continue
    }
    if (t === 'FIGURE') {
      const page = b.dataset.page === '1'
      const size = Math.min(100, Math.max(10, +(b.dataset.size || 100) || 100))
      const cap = (b.querySelector('figcaption')?.textContent || '').trim()
      const capH = cap ? (S.size * S.lead * 2) / 72 : 0
      const pic = picture(b.dataset.img || '', textW * (page ? 1 : size / 100), textH - capH - (page ? 0 : (S.size * S.lead) / 72))
      if (pic) {
        cur.paras.push(para('Picture', pic, page && cur.paras.length ? '<w:pageBreakBefore/>' : ''))
        if (cap) cur.paras.push(para('Caption', run(cap)))
        if (page) cur.paras.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
      }
      noind = true
      continue
    }
    if (b.classList.contains('slug')) {
      cur.paras.push(para('SceneSlug', run((b.textContent || '').trim(), S.capsTitle ? { sc: 1 } : {}), S.opening === 'classic' ? '<w:jc w:val="center"/>' : ''))
      noind = true
      continue
    }
    const al = b.classList.contains('al-c') ? 'center' : b.classList.contains('al-r') ? 'right' : b.classList.contains('al-l') ? 'left' : ''
    const jc = al ? `<w:jc w:val="${al}"/><w:ind w:firstLine="0"/>` : ''
    if (t === 'H2') {
      cur.paras.push(para('SectionHeading', runsXML(runs(b)), jc))
      noind = true
      continue
    }
    if (t === 'BLOCKQUOTE') {
      cur.paras.push(para('BlockQuote', runsXML(runs(b)), jc))
      noind = true
      continue
    }
    const special = SPECIAL.find((c) => b.classList.contains(c))
    if (special) {
      const pre = special === 'ul' ? run('•') + '<w:r><w:tab/></w:r>' : special === 'ol' ? run((b.dataset.n || '1') + '.') + '<w:r><w:tab/></w:r>' : ''
      cur.paras.push(para(SPECIAL_STYLE[special], pre + runsXML(runs(b)), special === 'ul' || special === 'ol' || special.startsWith('msg') ? '' : jc))
      noind = true
      drop = false
      continue
    }
    if (b.classList.contains('epi')) {
      cur.paras.push(para('Epigraph', runsXML(runs(b)), jc))
      noind = true
      continue
    }
    if (b.classList.contains('attr')) {
      cur.paras.push(para('EpigraphSource', run('— ') + runsXML(runs(b)), jc))
      noind = true
      continue
    }
    if (matter === 'title' || matter === 'copyright' || matter === 'dedication') {
      const style = matter === 'title' ? 'MatterCenter' : matter === 'copyright' ? 'Copyright' : 'Dedication'
      const first = matter === 'dedication' && !cur.paras.length ? `<w:spacing w:before="${sinkTw * 2}"/>` : ''
      cur.paras.push(para(style, runsXML(runs(b)), first + jc))
      continue
    }
    let rs = runs(b)
    if (!(b.textContent || '').trim()) {
      cur.paras.push(para('BodyText', ''))
      noind = true
      continue
    }
    let pre = ''
    if (drop && S.opening === 'classic' && S.dropcap !== 'none') {
      const ft = rs.findIndex(([x]) => x.trim())
      const [x, f] = rs[ft]
      const k = x.search(/\S/)
      const m = (x.slice(k).match(/^[“"'‘(]*./u) || [x.charAt(k)])[0]
      rs = [...rs.slice(0, ft), [x.slice(0, k), f], [x.slice(k + m.length), f], ...rs.slice(ft + 1)]
      if (S.dropcap === 'raised') pre = run(m, { ...f, sz: hp(S.size * 2.6) })
      else {
        const n = +S.dropcap
        cur.paras.push(
          `<w:p><w:pPr><w:pStyle w:val="BodyFirst"/><w:framePr w:dropCap="drop" w:lines="${n}" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/><w:spacing w:line="${line * n}" w:lineRule="exact"/></w:pPr>${run(m, { sz: hp(S.size * S.lead * n * 0.92) })}</w:p>`
        )
      }
    }
    if (drop && S.leadin) {
      // Word has no "first line" style, so the first six words stand in for it.
      let left = 6
      rs = rs.flatMap(([x, f]): Run[] => {
        if (left <= 0 || x === '\n' || f.fn) return [[x, f]]
        let out = ''
        let rest = ''
        for (const p of x.split(/(\s+)/)) {
          if (left > 0) {
            out += p
            if (p.trim()) left--
          } else rest += p
        }
        return [
          [out, { ...f, sc: 1 }],
          [rest, f]
        ]
      })
    }
    cur.paras.push(para(noind ? 'BodyFirst' : 'BodyText', pre + runsXML(rs), jc))
    drop = false
    noind = false
  }

  flushToc()
  const body = secs
    .map((s, i) => {
      const last = i === secs.length - 1
      book = s.book ?? { title, author }
      // Footnote numbering restarts each section (chapter) from the document setting, not here:
      // LibreOffice misnumbers footnotes when a section sets its own restart.
      const sp = sectPr(s.chap, i === 0, s.plain, s.recto)
      if (last) return s.paras.join('') + sp
      const ps = s.paras.length ? s.paras : ['<w:p/>']
      const lp = ps[ps.length - 1]
      const withSect = lp.startsWith('<w:p><w:pPr>') ? lp.replace('</w:pPr>', sp + '</w:pPr>') : `<w:p><w:pPr>${sp}</w:pPr></w:p>`
      return lp.startsWith('<w:p><w:pPr>') ? ps.slice(0, -1).join('') + withSect : ps.join('') + withSect
    })
    .join('')
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`
  const ind = Math.round(S.indent * em)
  const st = (id: string, name: string, ppr: string, rpr = '', based = 'Normal', next = ''): string =>
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="${based}"/>${next ? `<w:next w:val="${next}"/>` : ''}<w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`
  const exact = (pt: number): string => `<w:spacing w:line="${Math.round(pt * 20)}" w:lineRule="exact"/>`
  const font = X(S.font)
  const styles =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${font}"/><w:sz w:val="${hp(S.size)}"/><w:szCs w:val="${hp(S.size)}"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="exact"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr>${S.widows ? '<w:widowControl/>' : '<w:widowControl w:val="0"/>'}<w:jc w:val="${S.align === 'justify' ? 'both' : 'left'}"/></w:pPr></w:style>` +
    st('BodyText', 'Body Text', `<w:ind w:firstLine="${ind}"/>`, '', 'Normal', 'BodyText') +
    st('BodyFirst', 'Body Text First', '<w:ind w:firstLine="0"/>', '', 'Normal', 'BodyText') +
    st('ChapterLabel', 'Chapter Label', '<w:keepNext/><w:jc w:val="center"/>', '<w:spacing w:val="40"/>', 'Normal', 'ChapterTitle') +
    st('ChapterTitle', 'Chapter Title', `<w:keepNext/><w:jc w:val="center"/>${exact(S.size * 1.75 * 1.15)}<w:outlineLvl w:val="0"/>`, `<w:sz w:val="${hp(S.size * 1.75)}"/>`, 'Normal', 'BodyFirst') +
    st('ChapterNumber', 'Chapter Number', `<w:keepNext/><w:jc w:val="left"/>${exact(S.size * 7.5)}`, `<w:sz w:val="${hp(S.size * 7.5)}"/><w:szCs w:val="${hp(S.size * 7.5)}"/>`, 'Normal', 'ChapterTitleModern') +
    st('ChapterRule', 'Chapter Rule', `<w:keepNext/><w:spacing w:before="${Math.round(S.size * 1.33 * 20)}" w:line="20" w:lineRule="exact"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:pBdr><w:ind w:right="${tw(S.w - S.mi - S.mo) - Math.round(S.size * 3.2 * 20)}"/>`, '<w:sz w:val="2"/>', 'Normal', 'ChapterTitleModern') +
    st('ChapterTitleModern', 'Chapter Title (modern)', `<w:keepNext/><w:jc w:val="left"/><w:spacing w:before="${Math.round(S.size * 1.2 * 20)}" w:line="${Math.round(S.size * 1.2 * 1.3 * 20)}" w:lineRule="exact"/><w:outlineLvl w:val="0"/>`, `<w:sz w:val="${hp(S.size * 1.2)}"/>`, 'Normal', 'ChapterSlug') +
    st('ChapterSlug', 'Chapter Time and Place', `<w:keepNext/><w:jc w:val="left"/><w:spacing w:before="${Math.round(S.size * 0.8 * 20)}"/>`, `${S.capsTitle ? '<w:spacing w:val="20"/>' : ''}<w:sz w:val="${hp(S.size * 0.87)}"/>`, 'Normal', 'BodyFirst') +
    st('SceneSlug', 'Scene Time and Place', `<w:keepNext/><w:jc w:val="left"/><w:ind w:firstLine="0"/><w:spacing w:after="${Math.round(line * 0.5)}"/>`, `${S.capsTitle ? '<w:spacing w:val="20"/>' : ''}<w:sz w:val="${hp(S.size * 0.87)}"/>`, 'Normal', 'BodyFirst') +
    st('OpenerGap', 'Chapter Opening Space', `<w:keepNext/><w:spacing w:line="${line * 2}" w:lineRule="exact"/>`, '', 'Normal', 'BodyFirst') +
    st('SectionHeading', 'Section Heading', `<w:keepNext/><w:jc w:val="center"/><w:spacing w:before="${line}" w:after="${Math.round(line / 2)}"/><w:outlineLvl w:val="1"/>`, `<w:i/><w:sz w:val="${hp(S.size * 1.1)}"/>`, 'Normal', 'BodyFirst') +
    st('BlockQuote', 'Block Quote', `<w:ind w:left="${Math.round(1.6 * em)}" w:right="${Math.round(1.6 * em)}"/><w:spacing w:before="${Math.round(line / 2)}" w:after="${Math.round(line / 2)}"/>`, `<w:sz w:val="${hp(S.size * 0.94)}"/>`, 'Normal', 'BodyFirst') +
    st('Epigraph', 'Epigraph', `<w:keepNext/><w:ind w:left="${S.opening === 'modern' ? 0 : Math.round(2.2 * em)}" w:right="${Math.round(2.2 * em)}"/><w:jc w:val="left"/>`, '<w:i/>', 'Normal', 'EpigraphSource') +
    st('EpigraphSource', 'Epigraph Source', `<w:ind w:left="${Math.round(2.2 * em)}" w:right="${Math.round(2.2 * em)}"/><w:jc w:val="right"/><w:spacing w:after="${line}"/>`, S.capsTitle ? '<w:smallCaps/>' : '', 'Normal', 'BodyFirst') +
    st('SceneBreak', 'Scene Break', `<w:jc w:val="center"/><w:spacing w:before="${Math.round(line / 2)}" w:after="${Math.round(line / 2)}"/>`, '', 'Normal', 'BodyFirst') +
    st('BookTitle', 'Book Title', '<w:jc w:val="center"/><w:ind w:firstLine="0"/>' + exact(S.size * 2.2 * 1.2), `<w:sz w:val="${hp(S.size * 2.2)}"/><w:szCs w:val="${hp(S.size * 2.2)}"/>`, 'Normal', 'BookAuthor') +
    st('PartTitle', 'Part Title', `<w:keepNext/><w:jc w:val="center"/><w:ind w:firstLine="0"/><w:spacing w:line="${Math.round(S.size * 1.9 * 1.25 * 20)}" w:lineRule="exact"/><w:outlineLvl w:val="0"/>`, `<w:sz w:val="${hp(S.size * 1.1)}"/>`, 'Normal', 'BodyFirst') +
    st('BookAuthor', 'Book Author', `<w:jc w:val="center"/><w:ind w:firstLine="0"/><w:spacing w:before="${line}" w:after="${line * 3}"/>`, `${S.capsTitle ? '<w:spacing w:val="30"/>' : ''}<w:sz w:val="${hp(S.size * 1.1)}"/>`, 'Normal', 'MatterCenter') +
    st('MatterCenter', 'Title Page Text', '<w:jc w:val="center"/><w:ind w:firstLine="0"/>', '', 'Normal', 'MatterCenter') +
    st('Copyright', 'Copyright Page', `<w:jc w:val="left"/><w:ind w:firstLine="0"/><w:spacing w:after="${Math.round(S.size * 0.8 * 20)}" w:line="${Math.round(S.size * 0.8 * 1.45 * 20)}" w:lineRule="exact"/>`, `<w:sz w:val="${hp(S.size * 0.8)}"/><w:szCs w:val="${hp(S.size * 0.8)}"/>`, 'Normal', 'Copyright') +
    st('Dedication', 'Dedication', '<w:jc w:val="center"/><w:ind w:firstLine="0"/>', '<w:i/>', 'Normal', 'Dedication') +
    st('TOC1', 'toc 1', `<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${tw(S.w - S.mi - S.mo)}"/></w:tabs><w:ind w:firstLine="0"/><w:jc w:val="left"/><w:spacing w:after="${Math.round(line / 4)}"/>`, '', 'Normal', 'BodyText') +
    st('Picture', 'Picture', `<w:keepNext/><w:jc w:val="center"/><w:ind w:firstLine="0"/><w:spacing w:before="${Math.round(line / 2)}" w:after="${Math.round(line / 4)}" w:line="240" w:lineRule="auto"/>`, '', 'Normal', 'BodyFirst') +
    st('Caption', 'Caption', `<w:jc w:val="center"/><w:ind w:firstLine="0"/><w:spacing w:after="${Math.round(line / 2)}"/>`, `<w:i/><w:sz w:val="${hp(S.size * 0.85)}"/>`, 'Normal', 'BodyFirst') +
    st('Verse', 'Verse', `<w:ind w:left="${Math.round(2 * em)}" w:firstLine="0"/><w:jc w:val="left"/><w:spacing w:after="${Math.round(line / 2)}"/>`, '', 'Normal', 'Verse') +
    st('Letter', 'Letter', `<w:ind w:left="${Math.round(1.6 * em)}" w:right="${Math.round(1.6 * em)}" w:firstLine="${ind}"/><w:jc w:val="left"/>`, '', 'Normal', 'Letter') +
    st('ListBullet', 'List Bullet', `<w:tabs><w:tab w:val="left" w:pos="${Math.round(1.8 * em)}"/></w:tabs><w:ind w:left="${Math.round(1.8 * em)}" w:hanging="${Math.round(1.2 * em)}"/><w:jc w:val="left"/>`, '', 'Normal', 'ListBullet') +
    st('ListNumber', 'List Number', `<w:tabs><w:tab w:val="left" w:pos="${Math.round(1.8 * em)}"/></w:tabs><w:ind w:left="${Math.round(1.8 * em)}" w:hanging="${Math.round(1.8 * em)}"/><w:jc w:val="left"/>`, '', 'Normal', 'ListNumber') +
    st('TextReceived', 'Text Message (received)', `<w:pBdr><w:top w:val="single" w:sz="6" w:space="3" w:color="auto"/><w:left w:val="single" w:sz="6" w:space="6" w:color="auto"/><w:bottom w:val="single" w:sz="6" w:space="3" w:color="auto"/><w:right w:val="single" w:sz="6" w:space="6" w:color="auto"/></w:pBdr><w:spacing w:before="${Math.round(line / 2)}" w:after="${Math.round(line / 2)}" w:line="${Math.round(S.size * 0.8 * 1.35 * 20)}" w:lineRule="exact"/><w:ind w:left="120" w:right="${tw((S.w - S.mi - S.mo) * 0.3)}" w:firstLine="0"/><w:jc w:val="left"/>`, `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="${hp(S.size * 0.8)}"/><w:szCs w:val="${hp(S.size * 0.8)}"/>`, 'Normal', 'TextReceived') +
    st('TextSent', 'Text Message (sent)', `<w:pBdr><w:top w:val="single" w:sz="6" w:space="3" w:color="D9D9D9"/><w:left w:val="single" w:sz="6" w:space="6" w:color="D9D9D9"/><w:bottom w:val="single" w:sz="6" w:space="3" w:color="D9D9D9"/><w:right w:val="single" w:sz="6" w:space="6" w:color="D9D9D9"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="ECECEC"/><w:spacing w:before="${Math.round(line / 2)}" w:after="${Math.round(line / 2)}" w:line="${Math.round(S.size * 0.8 * 1.35 * 20)}" w:lineRule="exact"/><w:ind w:left="${tw((S.w - S.mi - S.mo) * 0.3)}" w:right="120" w:firstLine="0"/><w:jc w:val="left"/>`, `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="${hp(S.size * 0.8)}"/><w:szCs w:val="${hp(S.size * 0.8)}"/>`, 'Normal', 'TextSent') +
    st('FootnoteText', 'footnote text', `<w:ind w:firstLine="0"/><w:jc w:val="${S.align === 'justify' ? 'both' : 'left'}"/><w:spacing w:after="40" w:line="${Math.round(S.size * 0.8 * 1.3 * 20)}" w:lineRule="exact"/>`, `<w:sz w:val="${hp(S.size * 0.8)}"/><w:szCs w:val="${hp(S.size * 0.8)}"/>`, 'Normal', 'FootnoteText') +
    `<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>` +
    st('EndnoteText', 'Endnote', `<w:tabs><w:tab w:val="left" w:pos="${Math.round(1.4 * em * 0.88)}"/></w:tabs><w:ind w:left="${Math.round(1.4 * em * 0.88)}" w:hanging="${Math.round(1.4 * em * 0.88)}"/><w:jc w:val="left"/><w:spacing w:after="${Math.round(line / 4)}" w:line="${Math.round(S.size * 0.88 * 1.35 * 20)}" w:lineRule="exact"/>`, `<w:sz w:val="${hp(S.size * 0.88)}"/><w:szCs w:val="${hp(S.size * 0.88)}"/>`, 'Normal', 'EndnoteText') +
    st('HeaderBW', 'Running Head', '<w:jc w:val="center"/>', `<w:sz w:val="${hp(S.size * 0.82)}"/>`) +
    `</w:styles>`
  const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:mirrorMargins/><w:defaultTabStop w:val="720"/>${S.hyph ? '<w:autoHyphenation/>' : ''}<w:evenAndOddHeaders/>${hasToc ? '<w:updateFields w:val="true"/>' : ''}${footnotes.length ? '<w:footnotePr><w:numFmt w:val="decimal"/><w:numStart w:val="1"/><w:numRestart w:val="eachSect"/><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>' : ''}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdT" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>${Object.entries(hdrs)
    .map(([id, h]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${h.kind}" Target="${h.name}"/>`)
    .join('')}${[...media.values()].map((m) => `<Relationship Id="${m.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.file}"/>`).join('')}${footnotes.length ? '<Relationship Id="rIdF" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>' : ''}</Relationships>`
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...new Map([...media.values()].map((m) => [m.file.split('.').pop()!, m.mime])).entries()].map(([ext, mime]) => `<Default Extension="${ext}" ContentType="${mime}"/>`).join('')}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${footnotes.length ? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' : ''}${Object.values(
    hdrs
  )
    .map((h) => `<Override PartName="/word/${h.name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${h.kind}+xml"/>`)
    .join('')}</Types>`
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${XT(title)}</dc:title><dc:creator>${XT(author)}</dc:creator></cp:coreProperties>`
  const z = new JSZip()
  const put = (name: string, xml: string): void => void z.file(name, xml, { createFolders: false })
  put('[Content_Types].xml', ct)
  put(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`
  )
  put('docProps/core.xml', core)
  put('word/document.xml', orderProps(doc))
  put('word/styles.xml', orderProps(styles))
  put('word/settings.xml', settings)
  put('word/_rels/document.xml.rels', rels)
  for (const h of Object.values(hdrs)) put('word/' + h.name, orderProps(h.xml))
  if (footnotes.length) {
    const sep = (type: string, id: number, el: string): string => `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${el}/></w:r></w:p></w:footnote>`
    put(
      'word/footnotes.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${sep('separator', -1, 'separator')}${sep('continuationSeparator', 0, 'continuationSeparator')}${footnotes
        .map((t, i) => `<w:footnote w:id="${i + 1}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>${run(' ' + t)}</w:p></w:footnote>`)
        .join('')}</w:footnotes>`
    )
  }
  for (const m of media.values()) z.file('word/media/' + m.file, m.data, { createFolders: false, binary: true })
  return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

/** Plain text with Markdown-style chapter marks, as v1 exported. */
export function buildText(blocks: HTMLElement[]): string {
  return blocks
    .map((b) => {
      if (b.querySelector('sup.fn, .fnn')) {
        // Note marks and endnote numbers as [1].
        b = b.cloneNode(true) as HTMLElement
        for (const s of Array.from(b.querySelectorAll('sup.fn, .fnn'))) s.textContent = `[${s.textContent}]`
      }
      const t = (b.textContent || '').replace(/­/g, '')
      if (b.tagName === 'HR') return b.classList.contains('pb') ? '' : '* * *'
      if (b.tagName === 'H1') {
        if (b.dataset.matter === 'part') return '# ' + [b.dataset.label, t.trim()].filter(Boolean).join(': ') + (b.dataset.intermission && b.dataset.slug ? '\n\n' + b.dataset.slug : '')
        if (b.dataset.matter === 'title') return ['# ' + t, (b.dataset.author || '').trim()].filter(Boolean).join('\n\n')
        const head = [b.dataset.num ? `Chapter ${b.dataset.num}` : '', t].filter(Boolean).join(': ')
        if (!head) return b.dataset.slug || ''
        return '# ' + head + (b.dataset.slug ? '\n\n' + b.dataset.slug : '')
      }
      if (b.tagName === 'H2') return '## ' + t
      if (b.tagName === 'BLOCKQUOTE') return '> ' + t
      if (b.classList.contains('ul')) return '• ' + t
      if (b.classList.contains('ol')) return `${b.dataset.n || 1}. ` + t
      if (b.classList.contains('msgin')) return '← ' + t
      if (b.classList.contains('msgout')) return '→ ' + t
      if (b.tagName === 'FIGURE') {
        const cap = (b.querySelector('figcaption')?.textContent || '').trim()
        return `[Picture${cap ? ': ' + cap : ''}]`
      }
      if (b.classList.contains('toce')) return (b.querySelector('.tt')?.textContent || '').trim()
      return t
    })
    .filter((x, i, a) => x || (i > 0 && a[i - 1]))
    .join('\n\n')
}
