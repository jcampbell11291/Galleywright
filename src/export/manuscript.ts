// Standard manuscript format for submissions to agents and editors, after
// William Shunn's "Proper Manuscript Format" for novels (shunn.net/format):
// a separate title page with contact details, 12 pt Times New Roman or
// Courier, one-inch margins, double spacing, half-inch paragraph indents,
// ragged right, "Surname / Title / page" in the top right corner of every
// text page (numbered from 1), each chapter on a new page a third of the way
// down, "#" for scene breaks, and "END" after the last line.
// It reads the same block list as the preview and the Word export.
import JSZip from 'jszip'
import { orderProps } from './docx'

export interface ManuscriptInfo {
  /** Legal name, for the contact block. */
  name: string
  /** Street, city, state and so on, one line each. */
  address: string
  phone: string
  email: string
  /** Name on the cover, e.g. a pen name. Empty: the book's author. */
  byline: string
  /** Surname for the running head. Empty: the byline's last word. */
  surname: string
  /** One or two words of the title for the running head. Empty: the title. */
  shortTitle: string
  font: 'Times New Roman' | 'Courier New'
  /** Older (Courier) style: underline what should be italic. */
  underline: boolean
}

export const DEFAULT_MS: ManuscriptInfo = {
  name: '',
  address: '',
  phone: '',
  email: '',
  byline: '',
  surname: '',
  shortTitle: '',
  font: 'Times New Roman',
  underline: false
}

/** Word count as shown on the title page: to the nearest 100 below 20,000 words, else the nearest 1,000. */
export function roundCount(n: number): string {
  const r = n < 20000 ? Math.max(100, Math.round(n / 100) * 100) : Math.round(n / 1000) * 1000
  return r.toLocaleString('en-US')
}

const X = (s: string): string =>
  String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

type Fmt = { b?: 1; i?: 1; u?: 1; s?: 1; sup?: 1 }

export interface ManuscriptInput {
  blocks: HTMLElement[]
  title: string
  author: string
  words: number
  info: ManuscriptInfo
  /** Put END after the text: only for the whole book, not a partial manuscript. */
  end?: boolean
}

export async function buildManuscript({ blocks, title, author, words, info, end = true }: ManuscriptInput): Promise<Uint8Array> {
  const byline = info.byline.trim() || author.trim() || info.name.trim()
  const surname = info.surname.trim() || byline.split(/\s+/).pop() || ''
  const short = info.shortTitle.trim() || title.trim()
  const LINE = 480 // double spacing, in 240ths of a line
  const run = (t: string, f: Fmt = {}): string => {
    if (!t) return ''
    const i = f.i && !info.underline
    const u = f.u || (f.i && info.underline)
    return `<w:r><w:rPr>${f.b ? '<w:b/>' : ''}${i ? '<w:i/>' : ''}${f.s ? '<w:strike/>' : ''}${u ? '<w:u w:val="single"/>' : ''}${f.sup ? '<w:vertAlign w:val="superscript"/>' : ''}</w:rPr><w:t xml:space="preserve">${X(t)}</w:t></w:r>`
  }
  const runs = (node: Node, f: Fmt = {}): string =>
    Array.from(node.childNodes)
      .map((n) => {
        if (n.nodeType === 3) return run((n as Text).data.replace(/­/g, ''), f)
        if (n.nodeName === 'BR') return '<w:r><w:br/></w:r>'
        const g: Fmt = { ...f }
        const t = n.nodeName
        if (t === 'B' || t === 'STRONG') g.b = 1
        if (t === 'I' || t === 'EM') g.i = 1
        if (t === 'U') g.u = 1
        if (t === 'S') g.s = 1
        if (t === 'SUP') g.sup = 1
        if ((n as Element).classList?.contains('fnn')) return run((n.textContent || '') + '.', f)
        return runs(n, g)
      })
      .join('')
  const p = (body: string, ppr = ''): string => `<w:p><w:pPr>${ppr}</w:pPr>${body}</w:p>`
  const center = '<w:jc w:val="center"/><w:ind w:firstLine="0"/>'

  // Title page: contact details at the top left, single spaced; title, byline
  // and word count centred about halfway down.
  const contact = [info.name, ...info.address.split(/\r?\n/), info.phone, info.email].map((l) => l.trim()).filter(Boolean)
  const single = '<w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/>'
  const tp: string[] = contact.map((l) => p(run(l), single))
  const gap = Math.max(0, 4.0 * 1440 - contact.length * 276) // about halfway down a letter page
  tp.push(p(run(title.toUpperCase() || 'UNTITLED'), `<w:spacing w:before="${gap}"/>${center}`))
  tp.push(p(run(`A Novel by ${byline}`), center))
  tp.push(p(run(`about ${roundCount(words)} words`), center))

  // The text.
  const body: string[] = []
  let first = true
  for (const b of blocks) {
    const t = b.tagName
    if (t === 'H1') {
      const num = b.dataset.num ? +b.dataset.num : 0
      const name = (b.textContent || '').trim()
      const head: string[] = []
      if (b.dataset.label) head.push(b.dataset.label)
      if (num) head.push(`Chapter ${num}`)
      if (name) head.push(name)
      // The chapter's time and place line is part of the text, so it goes in too.
      const slug = (b.dataset.slug || '').trim()
      if (slug) head.push(slug)
      if (!head.length) continue
      // A new page, the heading about a third of the way down: six blank
      // double-spaced lines (two inches) below the top margin. Blank lines
      // rather than "space before", which Word and LibreOffice drop at the top of a page.
      for (let i = 0; i < 6; i++) body.push(p('', `${i === 0 && !first ? '<w:pageBreakBefore/>' : ''}<w:keepNext/>`))
      body.push(p(run(head[0]), `<w:keepNext/>${center}`))
      for (const h of head.slice(1)) body.push(p(run(h), `<w:keepNext/>${center}`))
      body.push(p('', '<w:keepNext/>'))
      first = false
      continue
    }
    first = false
    if (t === 'HR') {
      if (!b.classList.contains('pb')) body.push(p(run('#'), center))
      continue
    }
    if (t === 'FIGURE') {
      // Agents and editors get a note of where a picture goes, not the picture.
      const cap = (b.querySelector('figcaption')?.textContent || '').trim()
      body.push(p(run(`[Picture${cap ? ': ' + cap : ''}]`), center))
      continue
    }
    if (!(b.textContent || '').trim()) continue
    if (b.classList.contains('slug')) body.push(p(runs(b), '<w:keepNext/><w:ind w:firstLine="0"/>'))
    else if (t === 'H2') body.push(p(runs(b), `<w:keepNext/>${center}`))
    else if (t === 'BLOCKQUOTE') body.push(p(runs(b), '<w:ind w:left="720" w:right="720" w:firstLine="0"/>'))
    else if (b.classList.contains('ul')) body.push(p(run('•') + '<w:r><w:tab/></w:r>' + runs(b), '<w:tabs><w:tab w:val="left" w:pos="1080"/></w:tabs><w:ind w:left="1080" w:hanging="360"/>'))
    else if (b.classList.contains('ol')) body.push(p(run(`${b.dataset.n || 1}.`) + '<w:r><w:tab/></w:r>' + runs(b), '<w:tabs><w:tab w:val="left" w:pos="1080"/></w:tabs><w:ind w:left="1080" w:hanging="360"/>'))
    else if (b.classList.contains('verse')) body.push(p(runs(b), '<w:ind w:left="1440" w:firstLine="0"/>'))
    else if (b.classList.contains('letter')) body.push(p(runs(b), '<w:ind w:left="720" w:right="720"/>'))
    else if (b.classList.contains('msgin')) body.push(p(runs(b), '<w:ind w:left="720" w:right="2880" w:firstLine="0"/>'))
    else if (b.classList.contains('msgout')) body.push(p(runs(b), '<w:ind w:left="2880" w:right="720" w:firstLine="0"/><w:jc w:val="right"/>'))
    else if (b.classList.contains('epi')) body.push(p(runs(b, { i: 1 }), '<w:ind w:left="1440" w:right="720" w:firstLine="0"/>'))
    else if (b.classList.contains('attr')) body.push(p(run('— ') + runs(b), '<w:ind w:left="1440" w:right="720" w:firstLine="0"/>'))
    else if (b.classList.contains('fnote')) body.push(p(runs(b), '<w:ind w:left="720" w:hanging="360"/>'))
    else body.push(p(runs(b), b.classList.contains('al-c') ? center : ''))
  }
  if (end) body.push(p(run('END'), `<w:spacing w:before="${LINE}"/>${center}`))

  const pgMar = '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>'
  const titleSect = `<w:sectPr>${pgMar}</w:sectPr>`
  const textSect = `<w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:type w:val="nextPage"/>${pgMar}<w:pgNumType w:start="1"/></w:sectPr>`
  const lastTp = tp.pop()!
  const doc =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>` +
    tp.join('') +
    lastTp.replace('</w:pPr>', titleSect + '</w:pPr>') +
    body.join('') +
    textSect +
    `</w:body></w:document>`
  const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="right"/><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr>${run(`${surname} / ${short} / `)}<w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:hdr>`
  const font = X(info.font)
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${font}"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:widowControl/><w:spacing w:before="0" w:after="0" w:line="${LINE}" w:lineRule="auto"/><w:ind w:firstLine="720"/><w:jc w:val="left"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`
  const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const z = new JSZip()
  z.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`
  )
  z.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`
  )
  z.file(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${X(title)}</dc:title><dc:creator>${X(byline)}</dc:creator></cp:coreProperties>`
  )
  z.file('word/document.xml', orderProps(doc))
  z.file('word/styles.xml', orderProps(styles))
  z.file('word/settings.xml', settings)
  z.file('word/header1.xml', orderProps(header))
  z.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rIdT" Type="${R}/settings" Target="settings.xml"/><Relationship Id="rIdH1" Type="${R}/header" Target="header1.xml"/></Relationships>`
  )
  return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
