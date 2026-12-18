// Word import: chapters, scenes, marks, tracked changes and a round trip through our own Word export.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { docxBodyToHtml, docxToHtml } from '../../src/core/docx-import'
import { htmlToBook, parseImportFile } from '../../src/core/import'
import { docText, newChapter, newProject, newScene } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { buildDocx } from '../../src/export/docx'
import { bookBlocks } from '../../src/layout/blocks'

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const doc = (body: string): string => `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`
const p = (text: string, ppr = '', rpr = ''): string => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
const styles = `<?xml version="1.0" encoding="UTF-8"?><w:styles ${NS}>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
<w:style w:type="paragraph" w:styleId="MyChapter"><w:name w:val="My Chapter"/><w:basedOn w:val="Heading1"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
<w:style w:type="character" w:styleId="Emphasis"><w:name w:val="Emphasis"/></w:style>
</w:styles>`

async function docxFile(body: string): Promise<Uint8Array> {
  const z = new JSZip()
  z.file('[Content_Types].xml', '<Types/>')
  z.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  z.file('word/document.xml', doc(body))
  z.file('word/styles.xml', styles)
  return z.generateAsync({ type: 'uint8array' })
}

describe('Word import', () => {
  it('splits chapters at Heading 1 (and styles based on it) and scenes at break lines', async () => {
    const body =
      p('Chain of Custody', '<w:pStyle w:val="Title"/>') +
      p('The Raid', '<w:pStyle w:val="Heading1"/>') +
      p('Hawk ran.') +
      '<w:p/>' +
      p('* * *', '<w:jc w:val="center"/>') +
      p('After the break.') +
      p('Union Station', '<w:pStyle w:val="MyChapter"/>') +
      p('A subhead', '<w:pStyle w:val="Heading2"/>') +
      p('A quotation.', '<w:pStyle w:val="Quote"/>')
    const r = await parseImportFile({ name: 'draft.docx', data: await docxFile(body) })
    expect(r.chapters!.map((c) => c.title)).toEqual(['The Raid', 'Union Station'])
    expect(r.chapters![0].scenes).toHaveLength(2)
    const scenes = Object.fromEntries(r.scenes!.map((s) => [s.id, s]))
    expect(docText(scenes[r.chapters![0].scenes[0].id].doc)).toBe('Hawk ran.')
    const second = scenes[r.chapters![1].scenes[0].id].doc
    expect(second.content!.map((n) => n.type)).toEqual(['heading', 'blockquote'])
    // The quotation is italic through its paragraph style.
    expect(second.content![1].content![0].marks).toEqual([{ type: 'em' }])
  })

  it('keeps bold, italic, underline, strike, small caps, line breaks and alignment; drops deletions, keeps insertions', () => {
    const body =
      '<w:p><w:pPr><w:jc w:val="right"/></w:pPr>' +
      '<w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>' +
      '<w:r><w:rPr><w:rStyle w:val="Emphasis"/></w:rPr><w:t>em</w:t></w:r>' +
      '<w:r><w:rPr><w:b w:val="0"/><w:u w:val="single"/></w:rPr><w:t>U</w:t></w:r>' +
      '<w:r><w:rPr><w:strike/></w:rPr><w:t>S</w:t></w:r>' +
      '<w:r><w:rPr><w:smallCaps/></w:rPr><w:t>fbi</w:t></w:r>' +
      '<w:r><w:br/><w:t>next</w:t></w:r>' +
      '<w:del><w:r><w:delText>gone</w:delText></w:r></w:del>' +
      '<w:ins><w:r><w:t> added &amp; kept</w:t></w:r></w:ins>' +
      '</w:p>'
    expect(docxBodyToHtml(doc(body), styles)).toBe('<p class="al-r"><b>Bold</b> <i>em</i><u>U</u><s>S</s><span class="sc">fbi</span><br>next added &amp; kept</p>')
  })

  it('finds "Chapter" lines when there are no headings, and turns page breaks into page breaks', () => {
    const html = docxBodyToHtml(doc(p('CHAPTER ONE') + p('Text.') + '<w:p><w:r><w:t>Before</w:t></w:r><w:r><w:br w:type="page"/><w:t>After</w:t></w:r></w:p>' + p('Chapter 2') + p('More.')))
    expect(html).toBe('<h1>CHAPTER ONE</h1><p>Text.</p><p>Before</p><hr class="pb"><p>After</p><h1>Chapter 2</h1><p>More.</p>')
    expect(htmlToBook(html).chapters.map((c) => c.title)).toEqual(['CHAPTER ONE', 'Chapter 2'])
  })

  it('reads back its own Word export: chapter titles, numbered-only chapters, epigraphs and scenes', async () => {
    const d = newProject('Chain of Custody', 'J. Campbell')
    for (const opening of ['modern', 'classic'] as const) {
      d.project.settings.opening = opening
      d.project.binder[0].title = 'The Raid'
      d.scenes[d.project.binder[0].scenes[0].id].doc = markupToDoc('[epigraph] Every contact leaves a trace.\n\n[source] Locard\n\nHawk ran.')
      const s2 = newScene('', markupToDoc('After the break.'))
      d.scenes[s2.id] = s2
      d.project.binder[0].scenes = [d.project.binder[0].scenes[0], { id: s2.id }]
      const s3 = newScene('', markupToDoc('Chapter two.'))
      d.scenes[s3.id] = s3
      d.project.binder = [d.project.binder[0], newChapter('', [s3])]
      const bytes = await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author })
      const r = htmlToBook(await docxToHtml(bytes))
      expect(r.chapters.map((c) => c.title), opening).toEqual(['The Raid', ''])
      expect(r.chapters[0].scenes).toHaveLength(2)
      const first = r.scenes.find((s) => s.id === r.chapters[0].scenes[0].id)!.doc
      expect(first.content!.map((n) => n.attrs?.style ?? n.type), opening).toEqual(['epi', 'attr', 'p'])
      expect(docText(first).split('\n')[1]).toBe('Locard')
    }
  })

  it('says plainly when the file is not a .docx', async () => {
    await expect(docxToHtml(new TextEncoder().encode('not a zip'))).rejects.toThrow(/isn’t a Word \(\.docx\) file/)
  })
})

describe('a Word file made by another program', () => {
  it('reads python-docx’s default template: title skipped, headings, quote, list text, page break; table left out', async () => {
    const { readFileSync } = await import('node:fs')
    const path = (await import('node:path')).default
    const html = await docxToHtml(readFileSync(path.join(import.meta.dirname, '../fixtures/word-draft.docx')))
    expect(html).toBe(
      '<h1>Chapter One: Arrival</h1><p>It was a <i>dark</i> and <b>stormy</b> night.</p><hr class="sb"><p>Next scene starts here.</p><blockquote><i>A quote here.</i></blockquote><p class="ul">Item one</p><h1>Chapter Two</h1><p>Text before break.</p><hr class="pb"><p>After.</p>'
    )
  })
})
