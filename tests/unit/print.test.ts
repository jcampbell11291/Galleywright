import { deflateSync, inflateSync } from 'node:zlib'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { cleanSettings, largePrint, printerNotes } from '../../src/core/model'
import { checkPdfX, grayContent, PdfXError, toPdfX, withPageBoxes } from '../../src/export/pdfx'
import { docToMarkup, markupToDoc } from '../../src/editor/textops'

const O = { title: 'Book', width: 6, height: 9, bleed: 0.125 }
const N = (s: string): PDFName => PDFName.of(s)

/** A two-page PDF of the sort the browser makes, with one picture that has see-through parts. */
async function sample(content = '1 0 0 rg 0 0 10 10 re f /G3 gs /X1 Do', gs: Record<string, unknown> = { ca: 1, BM: 'Normal' }): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const cx = doc.context
  const zip = (d: Record<string, unknown>, b: Uint8Array): PDFRawStream => {
    const z = deflateSync(b)
    return PDFRawStream.of(cx.obj({ ...d, Filter: 'FlateDecode', Length: z.length } as never) as unknown as PDFDict, z)
  }
  const image = { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 1, BitsPerComponent: 8 }
  const mask = cx.register(zip({ ...image, ColorSpace: 'DeviceGray' }, Uint8Array.of(255, 0)))
  const pic = cx.register(zip({ ...image, ColorSpace: 'DeviceRGB', SMask: mask }, Uint8Array.of(255, 0, 0, 0, 0, 0)))
  for (let i = 0; i < 2; i++) {
    const p = doc.addPage([6.125 * 72, 9.25 * 72])
    p.node.set(N('Resources'), cx.obj({ ExtGState: { G3: gs }, XObject: { X1: pic } } as never))
    p.node.set(N('Contents'), cx.register(zip({}, Buffer.from(content))))
  }
  return doc.save({ useObjectStreams: false })
}

describe('gray content', () => {
  it('turns colors gray and leaves the rest as it was', () => {
    expect(grayContent('0 0 0 rg 1 1 1 RG 5 5 m')).toBe('0 g 1 G 5 5 m')
    expect(grayContent('q\n1 0 0 rg\n/F4 12 Tf <00ff> Tj')).toBe('q\n0.299 g\n/F4 12 Tf <00ff> Tj')
    expect(grayContent('0 0 0 1 k')).toBe('0 g')
    expect(grayContent('[(a) -5 (b)] TJ .5 .5 .5 rg')).toBe('[(a) -5 (b)] TJ 0.5 g')
  })
  it('doesn’t take words in the text for commands', () => {
    const s = '(1 0 0 rg \\) \\( (x)) Tj /rg gs'
    expect(grayContent(s)).toBe(s)
  })
  it('refuses what it can’t turn gray', () => {
    expect(() => grayContent('/P1 scn')).toThrow(PdfXError)
    expect(() => grayContent('/Sh0 sh')).toThrow(PdfXError)
    expect(() => grayContent('1 rg')).toThrow(PdfXError)
  })
})

describe('PDF/X-1a', () => {
  it('has gray pictures over white, page boxes, and passes its own check', async () => {
    const out = await toPdfX(await sample(), O)
    expect(Buffer.from(out.subarray(0, 8)).toString()).toBe('%PDF-1.3')
    expect(await checkPdfX(out)).toEqual([])
    const doc = await PDFDocument.load(out, { updateMetadata: false })
    const images = doc.context.enumerateIndirectObjects().map(([, o]) => o).filter((o): o is PDFRawStream => o instanceof PDFRawStream && o.dict.lookup(N('Subtype')) === N('Image'))
    expect(images).toHaveLength(1)
    expect([...inflateSync(images[0].contents)]).toEqual([76, 255])
    const boxes = doc.getPages().map((p) => p.getTrimBox())
    expect(boxes).toEqual([{ x: 0, y: 9, width: 432, height: 648 }, { x: 9, y: 9, width: 432, height: 648 }])
    expect(out.length).toBeLessThan(4000)
  })
  it('refuses see-through things', async () => {
    await expect(toPdfX(await sample(undefined, { ca: 0.5 }), O)).rejects.toThrow('see-through')
    await expect(toPdfX(await sample(undefined, { ca: 1, BM: 'Multiply' }), O)).rejects.toThrow('blended')
  })
  it('refuses a font that isn’t in the file', async () => {
    const doc = await PDFDocument.load(await sample())
    doc.getPage(0).drawText('Hi', { font: await doc.embedFont(StandardFonts.Helvetica) })
    await expect(toPdfX(await doc.save({ useObjectStreams: false }), O)).rejects.toThrow('embedded')
  })
  it('finds fault with an ordinary PDF', async () => {
    const wrong = await checkPdfX(await sample())
    for (const w of ['it isn’t PDF 1.3', 'it has no output intent', 'a picture isn’t gray', 'a page has color on it']) expect(wrong).toContain(w)
  })
  it('gives an ordinary PDF its boxes and nothing else', async () => {
    const doc = await PDFDocument.load(await withPageBoxes(await sample(), O))
    expect(doc.getPage(1).getTrimBox().x).toBe(9)
    expect((doc.getPage(0).node.lookup(N('BleedBox')) as PDFArray).asArray().map((x) => (x as PDFNumber).asNumber())).toEqual([0, 0, 441, 666])
  })
})

describe('page setup for printers', () => {
  it('knows the margins KDP asks for', () => {
    const s = cleanSettings({ mi: 0.5, mt: 0.5, mb: 0.5, mo: 0.5 })
    expect(printerNotes(s, 300)).toEqual([])
    expect(printerNotes(s, 301)[0]).toContain('0.625 in for 301 pages')
    expect(printerNotes({ ...s, mo: 0.3 }, 100)[0]).toContain('IngramSpark')
    expect(printerNotes({ ...s, mo: 0.3, bleed: true }, 100)[0]).toContain('0.375 in with bleed')
  })
  it('makes large print without shrinking anything', () => {
    const s = cleanSettings({ size: 12, trim: '5x8', w: 5, h: 8 })
    expect(largePrint(s, 16, '7x10')).toMatchObject({ size: 16, w: 7, h: 10, align: 'left', hyph: false })
    expect(largePrint(s, 16, '')).toMatchObject({ w: 5, h: 8 })
    expect(largePrint({ ...s, size: 20 }, 16, '').size).toBe(20)
  })
  it('keeps a full-page picture through assistant edits', () => {
    const md = '[image 01JABCDEFGHJKMNPQRSTVWXYZ0.png full page] Map'
    expect(docToMarkup(markupToDoc(md))).toBe(md)
  })
})
