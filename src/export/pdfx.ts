// Print-shop finishing for the PDF the browser makes: page boxes for bleed, and
// PDF/X-1a:2001 in black and white. Runs in the main process.
//
// Chromium writes simple PDFs: text in embedded fonts, RGB fills, and pictures.
// For PDF/X-1a everything is turned to gray (no RGB, no ICC colors), anything
// newer than PDF 1.3 is taken out, and checkPdfX then looks the result over. It
// checks what this app can produce; it is no substitute for a real preflight.

import { deflateSync, inflateSync } from 'node:zlib'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFObject } from 'pdf-lib'

const N = (s: string): PDFName => PDFName.of(s)
const luma = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b
const short = (x: number): string => String(+Math.min(1, Math.max(0, x)).toFixed(4))

/** Something this app doesn't know how to make fit for PDF/X. */
export class PdfXError extends Error {}

/** Rewrite a page's drawing commands so that every color is a gray. */
export function grayContent(src: string): string {
  let out = ''
  let i = 0
  /** Numbers waiting for their operator: where each starts in `out`. */
  let args: { at: number; v: number }[] = []
  const space = /[\0\t\n\f\r ]/
  while (i < src.length) {
    const c = src[i]
    if (space.test(c)) {
      out += c
      i++
    } else if (c === '%') {
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++
    } else if (c === '(') {
      const from = i
      let depth = 0
      do {
        if (src[i] === '\\') i++
        else if (src[i] === '(') depth++
        else if (src[i] === ')') depth--
        i++
      } while (depth && i < src.length)
      out += src.slice(from, i)
      args = []
    } else if (c === '<' && src[i + 1] !== '<') {
      const end = src.indexOf('>', i)
      if (end < 0) throw new PdfXError('a page has broken text in it')
      out += src.slice(i, end + 1)
      i = end + 1
      args = []
    } else if ('<>[]{}'.includes(c)) {
      out += c
      i++
      args = []
    } else {
      const from = i++
      while (i < src.length && !space.test(src[i]) && !'()<>[]{}/%'.includes(src[i])) i++
      const tok = src.slice(from, i)
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
        args.push({ at: out.length, v: +tok })
        out += tok
        continue
      }
      const take = (n: number): number[] => {
        const a = args.slice(-n)
        if (a.length < n) throw new PdfXError('a page has a color it can’t read')
        out = out.slice(0, a[0].at)
        return a.map((x) => x.v)
      }
      if (tok === 'rg' || tok === 'RG') {
        const [r, g, b] = take(3)
        out += `${short(luma(r, g, b))} ${tok === 'rg' ? 'g' : 'G'}`
      } else if (tok === 'k' || tok === 'K') {
        const [cy, m, y, k] = take(4)
        out += `${short(1 - Math.min(1, luma(cy, m, y) + k))} ${tok === 'k' ? 'g' : 'G'}`
      } else if (['cs', 'CS', 'sc', 'SC', 'scn', 'SCN', 'sh', 'BI'].includes(tok)) throw new PdfXError('a page has a pattern or gradient in it')
      else out += tok
      args = []
    }
  }
  return out
}

const latin = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1')
function plain(s: PDFRawStream): Uint8Array {
  const f = s.dict.lookup(N('Filter'))
  const filters = f instanceof PDFArray ? f.asArray() : f ? [f] : []
  if (s.dict.lookup(N('DecodeParms'))) throw new PdfXError('a picture is packed in an unknown way')
  return filters.reduce<Uint8Array>((data, x) => {
    if (x !== N('FlateDecode')) throw new PdfXError(`it has data packed as ${String(x)}`)
    return inflateSync(data)
  }, s.contents)
}
const isImage = (o: PDFObject): o is PDFRawStream => o instanceof PDFRawStream && o.dict.lookup(N('Subtype')) === N('Image')
/** Color channels of a picture's color space, 0 if it's one this doesn't know. */
function channels(d: PDFDict): number {
  const cs = d.lookup(N('ColorSpace'))
  if (cs === N('DeviceGray')) return 1
  if (cs === N('DeviceRGB')) return 3
  if (cs instanceof PDFArray && cs.lookup(0) === N('ICCBased')) {
    const n = (cs.lookup(1) as PDFStream).dict.lookup(N('N'))
    return n instanceof PDFNumber ? n.asNumber() : 0
  }
  return 0
}

function grayImage(doc: PDFDocument, ref: PDFRef, im: PDFRawStream): void {
  const num = (k: string): number => (im.dict.lookup(N(k)) as PDFNumber).asNumber()
  const w = num('Width')
  const h = num('Height')
  const n = channels(im.dict)
  if ((n !== 1 && n !== 3) || num('BitsPerComponent') !== 8) throw new PdfXError('a picture has colors in an unknown form')
  const px = plain(im)
  if (px.length < w * h * n) throw new PdfXError('a picture is damaged')
  const mask = im.dict.lookup(N('SMask'))
  const alpha = mask instanceof PDFRawStream ? plain(mask) : null
  if (alpha && alpha.length !== w * h) throw new PdfXError('a picture has see-through parts in an unknown form')
  const gray = new Uint8Array(w * h)
  for (let i = 0, p = 0; i < gray.length; i++, p += n) {
    const v = n === 1 ? px[p] : luma(px[p], px[p + 1], px[p + 2])
    // See-through parts show the paper.
    gray[i] = Math.round(alpha ? (v * alpha[i]) / 255 + 255 - alpha[i] : v)
  }
  const data = deflateSync(gray)
  doc.context.assign(ref, PDFRawStream.of(doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode', Length: data.length }) as PDFDict, data))
}

export interface PrintPdf {
  title: string
  /** Trim size and bleed in inches. */
  width: number
  height: number
  bleed: number
}
/** Say where the paper is cut, for pages printed with bleed: right-hand pages come first. */
function pageBoxes(doc: PDFDocument, o: PrintPdf): void {
  const b = o.bleed * 72
  doc.getPages().forEach((p, i) => {
    const w = o.width * 72
    const h = o.height * 72
    // The browser rounds the page to 1/300 in, measured from its top left corner.
    const y = p.getMediaBox().height - (h + 2 * b)
    p.setMediaBox(0, y, w + b, h + 2 * b)
    p.node.delete(N('CropBox'))
    p.setBleedBox(0, y, w + b, h + 2 * b)
    // The bound edge has no bleed: left on a right-hand page, right on a left-hand one.
    p.setTrimBox(i % 2 ? b : 0, y + b, w, h)
  })
}
export async function withPageBoxes(pdf: Uint8Array, o: PrintPdf): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false })
  pageBoxes(doc, o)
  return doc.save({ useObjectStreams: false })
}

export async function toPdfX(pdf: Uint8Array, o: PrintPdf): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false })
  const cx = doc.context
  pageBoxes(doc, o)
  for (const page of doc.getPages()) {
    const c = page.node.Contents()
    const refs = c instanceof PDFArray ? c.asArray() : [page.node.get(N('Contents'))]
    const parts = refs.map((r) => cx.lookup(r)).filter((s): s is PDFRawStream => s instanceof PDFRawStream)
    // Joined first: a command may run from one piece into the next.
    const data = deflateSync(Buffer.from(grayContent(parts.map((s) => latin(plain(s))).join('\n')), 'latin1'))
    page.node.set(N('Contents'), cx.register(PDFRawStream.of(cx.obj({ Filter: 'FlateDecode', Length: data.length }) as PDFDict, data)))
    for (const r of refs) if (r instanceof PDFRef) cx.delete(r)
    for (const k of ['Tabs', 'Annots', 'Group', 'StructParents']) page.node.delete(N(k))
  }
  const masks: PDFRef[] = []
  for (const [ref, obj] of cx.enumerateIndirectObjects()) {
    if (isImage(obj)) {
      const m = obj.dict.get(N('SMask'))
      if (m instanceof PDFRef) masks.push(m)
    }
    if (obj instanceof PDFRawStream && obj.dict.lookup(N('Subtype')) === N('Form')) {
      const data = deflateSync(Buffer.from(grayContent(latin(plain(obj))), 'latin1'))
      obj.dict.delete(N('Group'))
      obj.dict.set(N('Filter'), N('FlateDecode'))
      obj.dict.set(N('Length'), PDFNumber.of(data.length))
      cx.assign(ref, PDFRawStream.of(obj.dict, data))
    }
  }
  for (const d of allDicts(doc)) solid(d)
  const isMask = new Set(masks.map(String))
  for (const [ref, obj] of cx.enumerateIndirectObjects()) if (isImage(obj) && !isMask.has(String(ref))) grayImage(doc, ref, obj)
  for (const m of masks) cx.delete(m)
  dropUnused(doc)

  for (const k of ['ViewerPreferences', 'Metadata', 'MarkInfo', 'StructTreeRoot', 'Lang', 'Outlines', 'Names', 'AcroForm', 'OpenAction']) doc.catalog.delete(N(k))
  doc.catalog.set(
    N('OutputIntents'),
    cx.obj([{ Type: 'OutputIntent', S: 'GTS_PDFX', OutputConditionIdentifier: PDFString.of('CGATS TR 001'), OutputCondition: PDFString.of('SWOP'), RegistryName: PDFString.of('http://www.color.org'), Info: PDFString.of('CGATS TR 001 (SWOP), black ink only') }])
  )
  doc.setTitle(o.title || 'Untitled')
  doc.setCreator('Galleywright')
  doc.setProducer('Galleywright')
  const now = new Date()
  doc.setCreationDate(now)
  doc.setModificationDate(now)
  const info = cx.lookup(cx.trailerInfo.Info) as PDFDict
  info.set(N('GTS_PDFXVersion'), PDFString.of('PDF/X-1:2001'))
  info.set(N('GTS_PDFXConformance'), PDFString.of('PDF/X-1a:2001'))
  info.set(N('Trapped'), N('False'))
  if (!cx.trailerInfo.ID) {
    const id = PDFHexString.of(Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex'))
    cx.trailerInfo.ID = cx.obj([id, id])
  }
  const out = await doc.save({ useObjectStreams: false, addDefaultPage: false })
  // pdf-lib always says 1.7. Nothing newer than 1.3 is left in the file.
  out.set(Buffer.from('%PDF-1.3'))
  const wrong = await checkPdfX(out)
  if (wrong.length) throw new PdfXError(wrong.join('; '))
  return out
}

/** Every dictionary in the file, those written inside another one too. */
function allDicts(doc: PDFDocument): PDFDict[] {
  const out: PDFDict[] = []
  const look = (o: PDFObject): void => {
    if (o instanceof PDFArray) o.asArray().forEach(look)
    else if (o instanceof PDFDict) (out.push(o), o.values().forEach(look))
    else if (o instanceof PDFStream) look(o.dict)
  }
  for (const [, o] of doc.context.enumerateIndirectObjects()) look(o)
  return out
}

/** Take see-through settings out of a graphics state when they do nothing, and refuse the ones that do. */
function solid(d: PDFDict): void {
  for (const k of ['ca', 'CA']) {
    const v = d.lookup(N(k))
    if (!(v instanceof PDFNumber)) continue
    if (v.asNumber() !== 1) throw new PdfXError('a page has something see-through on it')
    d.delete(N(k))
  }
  const bm = d.lookup(N('BM'))
  if (bm && bm !== N('Normal')) throw new PdfXError('a page has blended colors on it')
  if (bm) d.delete(N('BM'))
  if (d.lookup(N('SMask')) === N('None')) d.delete(N('SMask'))
}

/** Drop what nothing refers to any more, such as the color profiles of pictures now gray. */
function dropUnused(doc: PDFDocument): void {
  const cx = doc.context
  const seen = new Set<string>()
  const walk: (PDFObject | undefined)[] = [cx.trailerInfo.Root, cx.trailerInfo.Info]
  while (walk.length) {
    const o = walk.pop()
    if (o instanceof PDFRef) {
      if (seen.has(String(o))) continue
      seen.add(String(o))
      walk.push(cx.lookup(o))
    } else if (o instanceof PDFArray) walk.push(...o.asArray())
    else if (o instanceof PDFDict) walk.push(...o.values())
    else if (o instanceof PDFStream) walk.push(...o.dict.values())
  }
  for (const [ref] of cx.enumerateIndirectObjects()) if (!seen.has(String(ref))) cx.delete(ref)
}

/** What keeps a PDF from being the PDF/X-1a:2001 this app makes. Empty if nothing was found. */
export async function checkPdfX(pdf: Uint8Array): Promise<string[]> {
  const bad = new Set<string>()
  if (!latin(pdf.subarray(0, 8)).startsWith('%PDF-1.3')) bad.add('it isn’t PDF 1.3')
  const doc = await PDFDocument.load(pdf, { updateMetadata: false })
  const cx = doc.context
  const info = cx.lookup(cx.trailerInfo.Info) as PDFDict | undefined
  const str = (k: string): string => {
    const v = info?.lookup(N(k))
    return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : ''
  }
  if (str('GTS_PDFXVersion') !== 'PDF/X-1:2001' || str('GTS_PDFXConformance') !== 'PDF/X-1a:2001') bad.add('it doesn’t say it is PDF/X-1a')
  for (const k of ['Title', 'Creator', 'Producer', 'CreationDate', 'ModDate']) if (!str(k)) bad.add(`it has no ${k}`)
  if (info?.lookup(N('Trapped')) !== N('False')) bad.add('it doesn’t say whether it is trapped')
  if (!cx.trailerInfo.ID) bad.add('it has no file ID')
  if (cx.trailerInfo.Encrypt) bad.add('it is encrypted')
  const intents = doc.catalog.lookup(N('OutputIntents'))
  if (!(intents instanceof PDFArray) || intents.size() !== 1) bad.add('it has no output intent')
  for (const p of doc.getPages()) {
    const box = (k: string): number[] | null => {
      const a = p.node.lookup(N(k))
      return a instanceof PDFArray ? a.asArray().map((x) => (x as PDFNumber).asNumber()) : null
    }
    const [m, b, t] = [box('MediaBox'), box('BleedBox'), box('TrimBox')]
    const inside = (a: number[], o: number[]): boolean => a[0] >= o[0] - 0.01 && a[1] >= o[1] - 0.01 && a[2] <= o[2] + 0.01 && a[3] <= o[3] + 0.01
    if (!m || !b || !t || !inside(t, b) || !inside(b, m)) bad.add('a page’s trim or bleed box is wrong')
  }
  for (const [, obj] of cx.enumerateIndirectObjects()) {
    const d = obj instanceof PDFDict ? obj : obj instanceof PDFStream ? obj.dict : null
    if (!d) continue
    if (isImage(obj) && d.lookup(N('ColorSpace')) !== N('DeviceGray')) bad.add('a picture isn’t gray')
    const isPage = d.lookup(N('Type')) === N('Page')
    const text = isPage ? (d.lookup(N('Contents')) as PDFObject) : d.lookup(N('Subtype')) === N('Form') ? obj : null
    if (text instanceof PDFRawStream) {
      const src = latin(plain(text))
      try {
        if (grayContent(src) !== src) bad.add('a page has color on it')
      } catch (e) {
        bad.add((e as Error).message)
      }
    } else if (isPage) bad.add('a page can’t be read')
  }
  for (const d of allDicts(doc)) {
    const type = d.lookup(N('Type'))
    if (d.has(N('ca')) || d.has(N('CA')) || d.has(N('BM')) || d.has(N('SMask'))) bad.add('it has something see-through in it')
    if (d.has(N('Group'))) bad.add('it has a transparency group')
    if (type === N('ObjStm') || type === N('XRef')) bad.add('it is packed in a way newer than PDF 1.3')
    if (type === N('FontDescriptor') && !['FontFile', 'FontFile2', 'FontFile3'].some((k) => d.has(N(k)))) bad.add('a font isn’t embedded')
    if (type === N('Font') && d.lookup(N('Subtype')) !== N('Type0') && d.lookup(N('Subtype')) !== N('Type3') && !d.lookup(N('FontDescriptor'))) bad.add('a font isn’t embedded')
    if (d.has(N('ShadingType')) || d.has(N('PatternType'))) bad.add('it has a pattern or gradient')
  }
  if (doc.catalog.has(N('AcroForm'))) bad.add('it has a form')
  return [...bad]
}
