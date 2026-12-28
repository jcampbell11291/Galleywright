// EPUB 3 export: one XHTML file per chapter, a title page, a table of contents
// (nav.xhtml, plus toc.ncx for older readers), and a small stylesheet. Reads
// the same block list as the page preview and the Word export.
//
// Ebook readers reflow text and let the reader pick a font and size, so the
// book's trim, margins and running heads don't apply here. The chosen
// typeface is named in the stylesheet but not embedded.
import JSZip from 'jszip'
import { openingLabel, matterInfo, type BookSettings, type MatterKind } from '../core/model'
import { getImage } from '../layout/images'

export interface EpubInput {
  blocks: HTMLElement[]
  settings: BookSettings
  title: string
  author: string
  /** A stable id for the book (the project id), so readers see a new export as the same book. */
  id: string
  /** BCP 47 language tag. */
  lang?: string
  /** When the export was made; defaults to now. */
  modified?: Date
  /** The cover picture's name in the book's images folder. */
  cover?: string
}

// Characters that XML 1.0 forbids would make a reader refuse the file; soft
// hyphens are left to the reader's own hyphenation.
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\u00AD]/g, '')
export const xml = (s: string): string => clean(String(s)).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The inline content of a block as XHTML: only the marks the editor makes, so nothing unexpected reaches the file. */
export function inlineXhtml(node: Node): string {
  let out = ''
  for (const n of Array.from(node.childNodes)) {
    if (n.nodeType === 3) {
      out += xml((n as Text).data)
      continue
    }
    if (n.nodeType !== 1) continue
    const el = n as HTMLElement
    const inner = (): string => inlineXhtml(el)
    switch (el.nodeName) {
      case 'BR':
        out += '<br/>'
        break
      case 'B':
      case 'STRONG':
        out += `<b>${inner()}</b>`
        break
      case 'I':
      case 'EM':
        out += `<i>${inner()}</i>`
        break
      case 'U':
        out += `<span class="u">${inner()}</span>`
        break
      case 'S':
      case 'DEL':
      case 'STRIKE':
        out += `<s>${inner()}</s>`
        break
      case 'SUP':
        // A note mark links to the note at the end of the chapter; readers show it as a pop-up.
        if (el.classList.contains('fn') && el.dataset.k) out += `<sup><a epub:type="noteref" href="#fn${xml(el.dataset.k)}" id="fr${xml(el.dataset.k)}">${xml(el.dataset.n || '')}</a></sup>`
        break
      default:
        out += el.classList.contains('sc') ? `<span class="sc">${inner()}</span>` : inner()
    }
  }
  return out
}

interface Chapter {
  /** Shown in the table of contents. */
  toc: string
  body: string[]
  /** EPUB structural semantics for the section, e.g. "chapter" or "dedication". */
  type: string
  /** Front matter: before the story starts. */
  front?: boolean
  /** Left out of the table of contents. */
  unlisted?: boolean
  /** An intermission, whose scenes are set like a chapter's. */
  intermission?: boolean
  /** Front or back matter kind, for styling. */
  matter?: MatterKind
  /** 1 for a chapter listed under its part. */
  level: number
  /** The chapter's notes, as XHTML asides. */
  notes?: string[]
}

const EPUB_TYPE: Partial<Record<MatterKind, string>> = {
  part: 'part',
  title: 'titlepage',
  copyright: 'copyright-page',
  dedication: 'dedication',
  epigraph: 'epigraph',
  foreword: 'foreword',
  prologue: 'prologue',
  epilogue: 'epilogue',
  afterword: 'afterword',
  acknowledgments: 'acknowledgments'
}

const alignClass = (b: HTMLElement): string => (['al-l', 'al-c', 'al-r'].find((c) => b.classList.contains(c)) ?? '')
const cls = (...c: string[]): string => {
  const v = c.filter(Boolean).join(' ')
  return v ? ` class="${v}"` : ''
}

const imgTag = (name: string, alt: string): string => `<img src="../images/${xml(name)}" alt="${xml(alt)}"/>`

/** Split the book's blocks into chapters of XHTML. Pictures used are added to `used`. */
export function epubChapters(blocks: HTMLElement[], S: BookSettings, used: Set<string> = new Set()): Chapter[] {
  const chapters: Chapter[] = []
  let ch: Chapter | null = null
  let first = true
  let opening = false
  let skip = false
  const need = (): Chapter => {
    if (!ch) {
      ch = { toc: '', body: [], type: 'chapter', level: 0 }
      chapters.push(ch)
    }
    return ch
  }
  for (const b of blocks) {
    const t = b.tagName
    if (b.classList.contains('toce')) continue
    // Notes always go with their chapter in an ebook (see below), never in a section of their own.
    if (b.classList.contains('fnote') || b.classList.contains('notesh')) continue
    if (t === 'H1' && b.dataset.notes) {
      skip = true
      ch = null
      continue
    }
    if (t === 'H1') {
      const num = b.dataset.num ? +b.dataset.num : 0
      const title = (b.textContent || '').trim()
      const slug = (b.dataset.slug || '').trim()
      const label = num ? (S.opening === 'modern' ? String(num) : openingLabel(num, S.chLabel, title) || String(num)) : ''
      const m = matterInfo(b.dataset.matter as MatterKind)
      // The ebook's own contents page (nav.xhtml) stands in for a contents page in the book.
      skip = m?.kind === 'toc'
      first = true
      opening = !m?.plain
      if (skip) {
        ch = null
        continue
      }
      ch = {
        toc: m?.kind === 'part' ? [b.dataset.label, title].filter(Boolean).join(': ') : m?.kind === 'title' ? 'Title page' : m?.plain ? m.label : [num ? `Chapter ${num}` : '', title].filter(Boolean).join(': ') || b.dataset.head || '',
        body: [],
        type: b.dataset.intermission ? 'division' : (m && EPUB_TYPE[m.kind]) || 'chapter',
        front: m?.side === 'front',
        unlisted: !!m && !m.listed,
        matter: m?.kind,
        intermission: !!b.dataset.intermission,
        level: +(b.dataset.level || 0)
      }
      chapters.push(ch)
      if (m?.kind === 'title') {
        ch.body.push(`<section class="titlepage"><h1>${xml(title)}</h1>${(b.dataset.author || '').trim() ? `<p class="author">${xml((b.dataset.author || '').trim())}</p>` : ''}</section>`)
        continue
      }
      if (m?.kind === 'part') {
        const l = b.dataset.label
        ch.body.push(`<h1 class="part">${l ? `<span class="pn">${xml(l)}</span>` : ''}${l && title ? '<br/>' : ''}${xml(title)}</h1>`)
        const at = b.dataset.intermission && (b.dataset.slug || '').trim()
        if (at) ch.body.push(`<p class="slug">${xml(at)}</p>`)
        continue
      }
      if (m?.plain) continue
      const pic = b.dataset.image
      if (pic && getImage(pic)) {
        used.add(pic)
        ch.body.push(`<div class="chimg">${imgTag(pic, '')}</div>`)
      }
      if (label || title) {
        ch.body.push(
          `<h1${cls('ch', S.opening)}>${label ? `<span class="cn">${xml(label)}</span>` : ''}${label && title ? '<br/>' : ''}${title ? `<span class="ct">${xml(title)}</span>` : ''}</h1>`
        )
        if (slug) ch.body.push(`<p class="slug">${xml(slug)}</p>`)
      }
      continue
    }
    if (skip) continue
    const c = need()
    for (const fn of Array.from(b.querySelectorAll<HTMLElement>('sup.fn[data-k]'))) {
      const k = xml(fn.dataset.k || '')
      ;(c.notes ??= []).push(`<aside epub:type="footnote" id="fn${k}"><p><a href="#fr${k}">${xml(fn.dataset.n || '')}.</a> ${xml(fn.dataset.t || '')}</p></aside>`)
    }
    if (t === 'HR') {
      if (b.classList.contains('pb')) c.body.push('<div class="pb"></div>')
      else c.body.push(`<p class="orn" role="separator">${xml(S.orn || '*')}</p>`)
      first = true
      continue
    }
    if (t === 'FIGURE') {
      const name = b.dataset.img || ''
      if (!getImage(name)) continue
      used.add(name)
      const cap = (b.querySelector('figcaption')?.textContent || '').trim()
      const page = b.dataset.page === '1'
      const size = Math.min(100, Math.max(10, +(b.dataset.size || 100) || 100))
      c.body.push(`<figure class="img${page ? ' page' : ''}"${page || size === 100 ? '' : ` style="width:${size}%"`}>${imgTag(name, cap)}${cap ? `<figcaption>${xml(cap)}</figcaption>` : ''}</figure>`)
      first = true
      continue
    }
    if (b.classList.contains('slug')) {
      c.body.push(`<p class="slug scene">${xml((b.textContent || '').trim())}</p>`)
      first = true
      continue
    }
    const al = alignClass(b)
    if (t === 'H2') {
      c.body.push(`<h2${cls(al)}>${inlineXhtml(b)}</h2>`)
      first = true
      continue
    }
    if (t === 'BLOCKQUOTE') {
      c.body.push(`<blockquote><p${cls(al)}>${inlineXhtml(b)}</p></blockquote>`)
      first = true
      continue
    }
    const special = ['verse', 'letter', 'ul', 'ol', 'msgin', 'msgout'].find((k) => b.classList.contains(k))
    if (special) {
      const n = special === 'ol' ? `<span class="n">${xml(b.dataset.n || '1')}.</span> ` : special === 'ul' ? '<span class="n">•</span> ' : ''
      c.body.push(`<p${cls(special, special.startsWith('msg') || special === 'ul' || special === 'ol' ? '' : al)}>${n}${inlineXhtml(b)}</p>`)
      first = true
      continue
    }
    if (b.classList.contains('epi')) {
      c.body.push(`<p${cls('epi', al)}>${inlineXhtml(b)}</p>`)
      first = true
      continue
    }
    if (b.classList.contains('attr')) {
      c.body.push(`<p${cls('attr', al)}>— ${inlineXhtml(b)}</p>`)
      first = true
      continue
    }
    if (!(b.textContent || '').trim()) {
      c.body.push('<p class="blank">\u00A0</p>')
      first = true
      continue
    }
    const extra = opening ? [S.opening === 'classic' && S.dropcap !== 'none' ? 'dc' : '', S.leadin ? 'lead' : ''] : []
    c.body.push(`<p${cls(first ? 'first' : '', ...extra, al)}>${inlineXhtml(b)}</p>`)
    first = false
    opening = false
  }
  return chapters.filter((x) => x.toc || x.body.length)
}

const page = (title: string, lang: string, body: string, type = ''): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}"><head><meta charset="UTF-8"/><title>${xml(title)}</title><link rel="stylesheet" type="text/css" href="../styles/book.css"/></head><body${type ? ` epub:type="${type}"` : ''}>${body}</body></html>`

export function epubCss(S: BookSettings): string {
  const font = S.font.replace(/["\\]/g, '')
  return `@charset "UTF-8";
body{font-family:"${font}",Georgia,serif;line-height:${S.lead.toFixed(2)};margin:0 1em}
p{margin:0;text-indent:${S.indent}em;text-align:${S.align === 'justify' ? 'justify' : 'left'};orphans:2;widows:2}
p.first,p.blank,p.slug,p.orn,p.epi,p.attr{text-indent:0}
p.verse{text-indent:0;text-align:left;margin:0.65em 0 0.65em 2em}
p.letter{text-align:left;margin:0 1.6em}
p.ul,p.ol{text-indent:-1.3em;margin:0 0 0 1.8em;text-align:left}
p.ul .n,p.ol .n{display:inline-block;width:1.1em;text-align:right;margin-right:0.2em}
p.msgin,p.msgout{text-indent:0;text-align:left;font-family:sans-serif;font-size:0.85em;line-height:1.35;border:1px solid;border-radius:0.9em;padding:0.3em 0.75em;margin:0.4em 25% 0.4em 0}
p.msgout{margin:0.4em 0 0.4em 25%;background:#ececec;border-color:#ececec}
h1.ch{font-weight:normal;margin:3em 0 0.5em;page-break-before:always;break-before:page;line-height:1.2}
h1.ch.classic{text-align:center}
h1.ch.classic .cn{font-size:0.6em;font-variant:small-caps;letter-spacing:0.14em}
h1.ch.classic .ct{font-size:1em}
h1.ch.modern{text-align:left}
h1.ch.modern .cn{font-size:2.2em;line-height:1}
h1.ch.modern .ct{font-size:0.6em}
p.slug{font-size:0.87em;margin-bottom:2em}${S.capsTitle ? '\nh1.ch .ct{letter-spacing:0.2em;text-transform:uppercase}\np.slug,section.titlepage p{font-variant:small-caps;letter-spacing:0.1em}\np.attr{font-variant:small-caps}' : ''}
h1.ch.classic + p.slug{text-align:center}
p.slug.scene{margin-bottom:0.65em;text-align:${S.opening === 'classic' ? 'center' : 'left'};page-break-after:avoid;break-after:avoid}
h1.ch + p,h1.ch + p.slug + p{margin-top:2em}
h2{font-size:1.1em;font-weight:normal;font-style:italic;text-align:center;margin:1.3em 0 0.65em}
blockquote{margin:0.65em 1.6em}
blockquote p{text-indent:0}
p.epi{font-style:italic;margin:0 2em}
p.attr{text-align:right;margin:0 2em 1.3em}
p.orn{text-align:center;margin:0.65em 0}
div.pb{page-break-after:always;break-after:page}
p.dc::first-letter{float:left;font-size:3.2em;line-height:0.85;margin:0.05em 0.08em 0 0}
p.lead::first-line{font-variant:small-caps;letter-spacing:0.05em}
.sc{font-variant:small-caps;letter-spacing:0.03em}
.u{text-decoration:underline}
.al-l{text-align:left;text-indent:0}
.al-c{text-align:center;text-indent:0}
.al-r{text-align:right;text-indent:0}
section.m-part{text-align:center;margin-top:30%}
section.m-part p{text-indent:0}
section.m-break{margin-top:30%}
section.m-break h1.part,section.m-break h1.part + p.slug{text-align:center}
h1.part{font-weight:normal;font-size:1.8em;line-height:1.3;margin:0 0 1.5em}
h1.part .pn{font-size:0.6em;font-variant:small-caps;letter-spacing:0.14em}
section.titlepage{text-align:center;margin-top:30%}
section.titlepage p.author{text-indent:0;text-align:center}
section.m-title p{text-indent:0;text-align:center}
section.m-copyright p{text-indent:0;text-align:left;font-size:0.8em;margin-bottom:0.9em}
section.m-dedication,section.m-epigraph{margin-top:25%}
section.m-dedication p{text-indent:0;text-align:center;font-style:italic}
section.titlepage h1{font-weight:normal;font-size:2em;margin:0 0 1em}
section.titlepage p{text-indent:0;text-align:center}
figure.img{margin:1em auto;text-align:center;page-break-inside:avoid;break-inside:avoid}
figure.img img{max-width:100%;max-height:90vh}
figure.img.page{page-break-before:always;break-before:page;page-break-after:always;break-after:page}
figure.img figcaption{font-size:0.85em;font-style:italic;text-indent:0}
div.chimg{text-align:center;margin:2em 0 0;page-break-before:always;break-before:page}
div.chimg img{max-width:100%;max-height:30vh}
div.chimg + h1.ch{margin-top:1em;page-break-before:avoid;break-before:avoid}
section.cover{text-align:center;margin:0;padding:0}
section.cover img{max-width:100%;max-height:100vh}
sup{font-size:0.7em;line-height:0;vertical-align:super}
sup a{text-decoration:none}
section.notes{margin-top:2em;font-size:0.88em;page-break-before:always;break-before:page}
section.notes h2{font-style:normal;font-variant:small-caps;letter-spacing:0.04em}
section.notes p{text-indent:0;margin:0 0 0.4em;text-align:left}
nav ol{list-style:none;padding-left:0}
nav li{margin:0.4em 0}
nav ol ol{padding-left:1.4em}
nav a{text-decoration:none}
`
}

/**
 * The contents as nested lists: a chapter with a level goes under the last
 * entry above that level. A chapter whose part isn't in this export stays at the top.
 */
function nest<T extends { level: number }>(list: T[], item: (x: T, i: number, inner: string) => string): string {
  const build = (from: number, to: number, base: number): string => {
    let out = ''
    for (let i = from; i < to; ) {
      let j = i + 1
      while (j < to && list[j].level > base && list[j].level > list[i].level) j++
      out += item(list[i], i, j > i + 1 ? build(i + 1, j, base + 1) : '')
      i = j
    }
    return out
  }
  return build(0, list.length, 0)
}

export async function buildEpub({ blocks, settings: S, title, author, id, lang = 'en', modified = new Date(), cover }: EpubInput): Promise<Uint8Array> {
  const L = xml(lang)
  const T = title.trim() || 'Untitled book'
  const used = new Set<string>()
  const chapters = epubChapters(blocks, S, used)
  const coverPic = cover ? getImage(cover) : undefined
  if (coverPic) used.add(coverPic.name)
  const pics = [...used].map((n) => getImage(n)!).filter(Boolean)
  const files = chapters.map((c, i) => ({ ...c, href: `text/ch${String(i + 1).padStart(3, '0')}.xhtml`, id: `ch${i + 1}` }))
  // A title page in the book replaces the one made here.
  const ownTitle = !files.some((f) => f.matter === 'title')
  const listed = files.filter((f) => !f.unlisted)
  const body = files.find((f) => !(f.front && f.unlisted) && f.matter !== 'foreword')
  const tocName = (c: { toc: string }, i: number): string => c.toc || (i === 0 ? 'Opening' : `Section ${i + 1}`)
  const stamp = modified.toISOString().replace(/\.\d+Z$/, 'Z')
  const uid = `urn:galleywright:${id}`

  const z = new JSZip()
  const put = (name: string, text: string): void => void z.file(name, text, { createFolders: false })
  // The mimetype file must come first and be stored uncompressed (EPUB OCF 3.3, section 4.2.2).
  z.file('mimetype', 'application/epub+zip', { compression: 'STORE', createFolders: false })
  put(
    'META-INF/container.xml',
    '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  )
  put('OEBPS/styles/book.css', epubCss(S))
  for (const p of pics) z.file('OEBPS/images/' + p.name, p.data, { createFolders: false, binary: true })
  if (coverPic) put('OEBPS/text/cover.xhtml', page('Cover', L, `<section class="cover" epub:type="cover">${imgTag(coverPic.name, T)}</section>`))
  if (ownTitle) put(
    'OEBPS/text/title.xhtml',
    page(T, L, `<section class="titlepage" epub:type="titlepage"><h1>${xml(T)}</h1>${author.trim() ? `<p>${xml(author.trim())}</p>` : ''}</section>`)
  )
  for (const f of files) put('OEBPS/' + f.href, page(tocName(f, 0), L, `<section epub:type="${f.type}"${f.matter ? ` class="m-${f.intermission ? 'break' : f.matter}"` : ''}>${f.body.join('')}${f.notes?.length ? `<section class="notes" epub:type="footnotes"><h2>Notes</h2>${f.notes.join('')}</section>` : ''}</section>`))
  const titleHref = ownTitle ? 'text/title.xhtml' : files.find((f) => f.matter === 'title')!.href
  put(
    'OEBPS/nav.xhtml',
    page(
      'Contents',
      L,
      `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${nest(listed, (f, i, inner) => `<li><a href="${f.href}">${xml(tocName(f, i))}</a>${inner && `<ol>${inner}</ol>`}</li>`)}</ol></nav>` +
        `<nav epub:type="landmarks" hidden=""><ol>${coverPic ? '<li><a epub:type="cover" href="text/cover.xhtml">Cover</a></li>' : ''}<li><a epub:type="titlepage" href="${titleHref}">Title page</a></li><li><a epub:type="toc" href="nav.xhtml#toc">Contents</a></li>${body ? `<li><a epub:type="bodymatter" href="${body.href}">Start</a></li>` : ''}</ol></nav>`
    ).replace('href="../styles/book.css"', 'href="styles/book.css"')
  )
  put(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${xml(uid)}"/><meta name="dtb:depth" content="${Math.max(0, ...listed.map((f) => f.level)) + 1}"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head><docTitle><text>${xml(T)}</text></docTitle><navMap><navPoint id="np0" playOrder="1"><navLabel><text>Title page</text></navLabel><content src="${titleHref}"/></navPoint>${nest(listed, (f, i, inner) => `<navPoint id="np${i + 1}" playOrder="${i + 2}"><navLabel><text>${xml(tocName(f, i))}</text></navLabel><content src="${f.href}"/>${inner}</navPoint>`)}</navMap></ncx>`
  )
  // The contents page goes after the front matter, where a printed book has it.
  const spine = files.map((f) => f.id)
  // Only the front matter before the first part, or the first book of a box set, counts.
  const inner = files.findIndex((f) => f.matter === 'part')
  const lastFront = files.reduce((k, f, i) => (f.front && f.unlisted && (inner < 0 || i < inner) ? i + 1 : k), 0)
  spine.splice(lastFront, 0, 'nav')
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${L}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">${xml(uid)}</dc:identifier>
<dc:title>${xml(T)}</dc:title>
${author.trim() ? `<dc:creator>${xml(author.trim())}</dc:creator>\n` : ''}<dc:language>${L}</dc:language>
<meta property="dcterms:modified">${stamp}</meta>
<meta name="generator" content="Galleywright"/>
${coverPic ? '<meta name="cover" content="img-cover"/>\n' : ''}
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="css" href="styles/book.css" media-type="text/css"/>
${coverPic ? '<item id="cover" href="text/cover.xhtml" media-type="application/xhtml+xml"/>\n' : ''}${pics.map((p, i) => `<item id="${p === coverPic ? 'img-cover' : `img${i + 1}`}" href="images/${xml(p.name)}" media-type="${p.mime}"${p === coverPic ? ' properties="cover-image"' : ''}/>`).join('\n')}
${ownTitle ? '<item id="title" href="text/title.xhtml" media-type="application/xhtml+xml"/>\n' : ''}${files.map((f) => `<item id="${f.id}" href="${f.href}" media-type="application/xhtml+xml"/>`).join('\n')}
</manifest>
<spine toc="ncx">
${[...(coverPic ? ['cover'] : []), ...(ownTitle ? ['title'] : []), ...spine].map((r) => `<itemref idref="${r}"/>`).join('\n')}
</spine>
</package>`
  put('OEBPS/content.opf', opf)
  return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: 'application/epub+zip' })
}
