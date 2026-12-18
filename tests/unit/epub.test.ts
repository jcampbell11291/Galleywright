// EPUB export: package structure, the table of contents, and what the chapters hold.
import { writeFileSync } from 'node:fs'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { newChapter, newProject, newScene } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { buildEpub, epubChapters, inlineXhtml } from '../../src/export/epub'
import { bookBlocks } from '../../src/layout/blocks'

function sample() {
  const d = newProject('Chain of Custody', 'J. Campbell')
  const ch1 = d.project.binder[0]
  ch1.title = 'The Raid'
  ch1.slug = 'Foggy Bottom · 11:42 p.m.'
  d.scenes[ch1.scenes[0].id].doc = markupToDoc('[epigraph] Every contact leaves a trace.\n\n[source] Edmond Locard\n\nHawk *ran* & <sc>fbi</sc> waited.\n\nSecond paragraph.')
  const s2 = newScene('', markupToDoc('After the break.\n\n## A heading\n\n> A quote.'))
  d.scenes[s2.id] = s2
  ch1.scenes.push({ id: s2.id })
  const s3 = newScene('', markupToDoc('Chapter two text.'))
  d.scenes[s3.id] = s3
  d.project.binder.push(newChapter('', [s3]))
  return d
}

describe('EPUB export', () => {
  it('writes a valid package: mimetype first and stored, then container, OPF, nav and chapters', async () => {
    const d = sample()
    const bytes = await buildEpub({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author, id: d.project.id, modified: new Date('2026-12-18T10:00:00Z') })
    if (process.env.EPUB_OUT) writeFileSync(process.env.EPUB_OUT, bytes)
    // Local file header: signature, then the name of the first entry at byte 30, uncompressed (method 0 at byte 8).
    const head = Buffer.from(bytes.slice(0, 60))
    expect(head.readUInt32LE(0)).toBe(0x04034b50)
    expect(head.readUInt16LE(8)).toBe(0)
    expect(head.toString('latin1', 30, 38)).toBe('mimetype')
    expect(head.toString('latin1', 38, 58)).toBe('application/epub+zip')
    const z = await JSZip.loadAsync(bytes)
    expect(Object.keys(z.files)).toEqual(expect.arrayContaining(['META-INF/container.xml', 'OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/text/title.xhtml', 'OEBPS/text/ch001.xhtml', 'OEBPS/text/ch002.xhtml']))
    const opf = await z.file('OEBPS/content.opf')!.async('string')
    expect(opf).toContain(`<dc:identifier id="uid">urn:galleywright:${d.project.id}</dc:identifier>`)
    expect(opf).toContain('<meta property="dcterms:modified">2026-12-18T10:00:00Z</meta>')
    expect(opf).toContain('<dc:creator>J. Campbell</dc:creator>')
    const nav = await z.file('OEBPS/nav.xhtml')!.async('string')
    expect(nav).toContain('>Chapter 1: The Raid</a>')
    expect(nav).toContain('>Chapter 2</a>')
    const ch1 = await z.file('OEBPS/text/ch001.xhtml')!.async('string')
    expect(ch1).toContain('Hawk <i>ran</i> &amp; <span class="sc">fbi</span> waited.')
    expect(ch1).toContain('<p class="attr">— Edmond Locard</p>')
    expect(ch1).toContain('<p class="orn" role="separator">❦</p>')
    expect(ch1).toContain('<h2>A heading</h2>')
    expect(ch1).toContain('<p class="slug">Foggy Bottom · 11:42 p.m.</p>')
    // Every page parses as XML.
    for (const name of Object.keys(z.files).filter((n) => /\.(xhtml|opf|ncx|xml)$/.test(n))) {
      const text = await z.file(name)!.async('string')
      const doc = new DOMParser().parseFromString(text.replace(/<link [^>]*\/>/g, ''), 'application/xml')
      expect(doc.querySelector('parsererror'), name).toBeNull()
    }
  })

  it('marks the opening paragraph and the first after a break', () => {
    const d = sample()
    d.project.settings.opening = 'classic'
    d.project.settings.dropcap = '3'
    const [c1] = epubChapters(bookBlocks(d).blocks, d.project.settings)
    expect(c1.body[0]).toContain('<span class="cn">Chapter One</span>')
    expect(c1.body.find((x) => x.includes('Hawk'))).toMatch(/^<p class="first dc lead">/)
    expect(c1.body.find((x) => x.includes('Second'))).toMatch(/^<p>/)
    expect(c1.body.find((x) => x.includes('After the break'))).toMatch(/^<p class="first">/)
  })

  it('keeps only known inline markup and strips characters XML forbids', () => {
    const el = document.createElement('p')
    el.innerHTML = 'a<b>b</b><span onclick="x">c</span><u>d</u><br>e\u0007f\u00ADg'
    expect(inlineXhtml(el)).toBe('a<b>b</b>c<span class="u">d</span><br/>efg')
  })
})
