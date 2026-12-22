// Front and back matter: where new pieces go, what survives a save, and how
// the contents page, Word export and ebook treat them.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { MATTER, matterIndex, migrateProject, newChapter, newProject, newScene, type MatterKind, type ProjectData } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { buildDocx, buildText } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { bookBlocks } from '../../src/layout/blocks'

function addMatter(d: ProjectData, kind: MatterKind, text = ''): void {
  const m = MATTER.find((x) => x.kind === kind)!
  const ch = newChapter(m.title({ title: d.project.title, author: d.project.author }))
  ch.kind = 'unnumbered'
  ch.matter = kind
  const sc = newScene('', markupToDoc(text || m.text({ title: d.project.title, author: d.project.author }, 2026) || ' '))
  d.scenes[sc.id] = sc
  ch.scenes.push({ id: sc.id })
  d.project.binder.splice(matterIndex(d.project.binder, kind), 0, ch)
}

function book(): ProjectData {
  const d = newProject('Chain of Custody', 'J. Campbell')
  d.project.binder[0].title = 'The Raid'
  d.scenes[d.project.binder[0].scenes[0].id].doc = markupToDoc('Hawk ran.')
  const s2 = newScene('', markupToDoc('Second chapter.'))
  d.scenes[s2.id] = s2
  d.project.binder.push(newChapter('', [s2]))
  for (const k of ['about', 'toc', 'dedication', 'title', 'copyright', 'acknowledgments'] as MatterKind[]) addMatter(d, k)
  return d
}

describe('front and back matter', () => {
  it('puts each piece in the usual order, whatever order it is added in', () => {
    const d = book()
    expect(d.project.binder.map((c) => c.matter ?? c.title)).toEqual(['title', 'copyright', 'dedication', 'toc', 'The Raid', '', 'acknowledgments', 'about'])
  })

  it('keeps the kind through a save and makes it unnumbered; drops unknown kinds', () => {
    const d = book()
    const raw = JSON.parse(JSON.stringify(d.project))
    raw.binder[1].kind = 'chapter'
    raw.binder[4].matter = 'nonsense'
    const p = migrateProject(raw)
    expect(p.binder[1]).toMatchObject({ kind: 'unnumbered', matter: 'copyright' })
    expect(p.binder[4]).not.toHaveProperty('matter')
  })

  it('lists the chapters after the contents page, numbered as in the book, and nothing before it', () => {
    const d = book()
    const { blocks } = bookBlocks(d)
    const toc = blocks.filter((b) => b.classList.contains('toce')).map((b) => b.querySelector('.tt')!.textContent)
    expect(toc).toEqual(['The Raid', 'Chapter 2', 'Acknowledgments', 'About the Author'])
    const title = blocks.find((b) => b.dataset.matter === 'title')!
    expect(title.textContent).toBe('Chain of Custody')
    expect(title.dataset.author).toBe('J. Campbell')
    // The manuscript leaves matter out.
    expect(bookBlocks(d, document, { noMatter: true }).blocks.some((b) => b.dataset.matter)).toBe(false)
  })

  it('writes a Word contents field and keeps running heads off the plain pages', async () => {
    const d = book()
    const z = await JSZip.loadAsync(await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author }))
    const doc = await z.file('word/document.xml')!.async('string')
    expect(doc).toContain('<w:instrText xml:space="preserve"> TOC \\o "1-1" \\f \\h \\z </w:instrText>')
    expect(doc).toContain('<w:pStyle w:val="BookTitle"/>')
    expect(doc).toContain('<w:pStyle w:val="Copyright"/>')
    expect(doc).toContain('<w:pStyle w:val="Dedication"/>')
    const settings = await z.file('word/settings.xml')!.async('string')
    expect(settings).toMatch(/<w:evenAndOddHeaders\/><w:updateFields w:val="true"\/>/)
    // Each section's headers: the first three sections (title, copyright, dedication) have empty ones.
    const sects = doc.match(/<w:sectPr>.*?<\/w:sectPr>/g)!
    const firstHeader = /r:id="(rIdH\d+)"/.exec(sects[0])![1]
    const rels = await z.file('word/_rels/document.xml.rels')!.async('string')
    const target = new RegExp(`Id="${firstHeader}"[^>]*Target="([^"]+)"`).exec(rels)![1]
    expect(await z.file('word/' + target)!.async('string')).toContain('<w:p/>')
    expect(buildText(bookBlocks(d).blocks)).toMatch(/^# Chain of Custody\n\nJ\. Campbell/)
  })

  it('uses the book’s title page in the ebook and puts its contents page after the front matter', async () => {
    const d = book()
    const z = await JSZip.loadAsync(await buildEpub({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author, id: d.project.id }))
    expect(z.file('OEBPS/text/title.xhtml')).toBeNull()
    const opf = await z.file('OEBPS/content.opf')!.async('string')
    const spine = [...opf.matchAll(/<itemref idref="([^"]+)"/g)].map((m) => m[1])
    expect(spine).toEqual(['ch1', 'ch2', 'ch3', 'nav', 'ch4', 'ch5', 'ch6', 'ch7'])
    const nav = await z.file('OEBPS/nav.xhtml')!.async('string')
    expect(nav).not.toContain('>Copyright page<')
    expect(nav).toContain('>Acknowledgments</a>')
    expect(await z.file('OEBPS/text/ch3.xhtml'.replace('ch3', 'ch003'))!.async('string')).toContain('epub:type="dedication"')
  })
})
