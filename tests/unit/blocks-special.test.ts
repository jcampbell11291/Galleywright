// Verse, letters, lists and text messages: markup, numbering, Enter, and every export.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { EditorState, TextSelection } from 'prosemirror-state'
import { docxToHtml } from '../../src/core/docx-import'
import { htmlToBook } from '../../src/core/import'
import { newProject } from '../../src/core/model'
import { blockKind, plugins, schema, setBlock } from '../../src/editor/editor'
import { docToMarkup, markupToDoc } from '../../src/editor/textops'
import { buildDocx, buildText } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { buildManuscript, DEFAULT_MS } from '../../src/export/manuscript'
import { bookBlocks } from '../../src/layout/blocks'

const MD = [
  'Nowak read the note.',
  '[letter] Dear Detective,',
  '[letter] I know what you did.',
  '[verse] Roses are red\nViolets are blue',
  '[bullet] Badge',
  '[bullet] Gun',
  '[numbered] Secure the scene',
  '[numbered] Call it in',
  'She waited.',
  '[numbered] Start again',
  '[text in] Where are you?',
  '[text out] **On my way**'
].join('\n\n')

function book() {
  const d = newProject('Chain of Custody', 'J. Campbell')
  d.scenes[d.project.binder[0].scenes[0].id].doc = markupToDoc(MD)
  return d
}

describe('special blocks', () => {
  it('round-trip through the markup', () => {
    const doc = markupToDoc(MD)
    expect(doc.content!.map((n) => n.attrs?.style)).toEqual(['p', 'letter', 'letter', 'verse', 'ul', 'ul', 'ol', 'ol', 'p', 'ol', 'msgin', 'msgout'])
    expect(docToMarkup(doc)).toBe(MD)
  })

  it('number list items in runs, starting again after other text', () => {
    const ns = bookBlocks(book()).blocks.filter((b) => b.classList.contains('ol')).map((b) => b.dataset.n)
    expect(ns).toEqual(['1', '2', '1'])
  })

  it('continue the style on Enter, and go back to body text on Enter in an empty item', () => {
    let st = EditorState.create({ schema, doc: schema.node('doc', null, [schema.node('paragraph', { style: 'ul' }, [schema.text('Badge')])]), plugins: plugins() })
    st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, 6)))
    const enter = (s: EditorState): EditorState => {
      let out = s
      const view = { state: s, dispatch: (tr: never) => (out = s.apply(tr)) }
      for (const p of s.plugins) if (p.props.handleKeyDown?.call(p, view as never, new KeyboardEvent('keydown', { key: 'Enter' }))) break
      return out
    }
    st = enter(st)
    expect(st.doc.childCount).toBe(2)
    expect(st.doc.child(1).attrs.style).toBe('ul')
    st = enter(st)
    expect(st.doc.childCount).toBe(2)
    expect(st.doc.child(1).attrs.style).toBe('p')
    // The toolbar's style list sets and reads them.
    setBlock('msgout')(st, (tr) => (st = st.apply(tr)))
    expect(blockKind(st)).toBe('msgout')
  })

  it('export to Word with their own styles and the list markers typed in, and read back', async () => {
    const d = book()
    const bytes = await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author })
    const doc = await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')
    for (const st of ['Letter', 'Verse', 'ListBullet', 'ListNumber', 'TextReceived', 'TextSent']) expect(doc, st).toContain(`<w:pStyle w:val="${st}"/>`)
    expect(doc).toContain('<w:t xml:space="preserve">2.</w:t></w:r><w:r><w:tab/></w:r>')
    const back = htmlToBook(await docxToHtml(bytes))
    const styles = back.scenes[0].doc.content!.map((n) => n.attrs?.style)
    expect(styles).toEqual(['p', 'letter', 'letter', 'verse', 'ul', 'ul', 'ol', 'ol', 'p', 'ol', 'msgin', 'msgout'])
    expect(docToMarkup(back.scenes[0].doc)).toContain('[numbered] Call it in')
  })

  it('export to the ebook, plain text and the manuscript', async () => {
    const d = book()
    const z = await JSZip.loadAsync(await buildEpub({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: 'T', author: '', id: 'x' }))
    const ch = await z.file('OEBPS/text/ch001.xhtml')!.async('string')
    expect(ch).toContain('<p class="ol"><span class="n">2.</span> Call it in</p>')
    expect(ch).toContain('<p class="verse">Roses are red<br/>Violets are blue</p>')
    expect(ch).toContain('<p class="msgout"><b>On my way</b></p>')
    const txt = buildText(bookBlocks(d).blocks)
    expect(txt).toContain('• Badge')
    expect(txt).toContain('1. Start again')
    expect(txt).toContain('← Where are you?')
    const ms = await JSZip.loadAsync(await buildManuscript({ blocks: bookBlocks(d).blocks, title: 'T', author: 'A', words: 10, info: DEFAULT_MS, end: true }))
    expect(await ms.file('word/document.xml')!.async('string')).toContain('<w:t xml:space="preserve">2.</w:t></w:r><w:r><w:tab/></w:r>')
  })
})
