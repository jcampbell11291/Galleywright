// Pictures: reading sizes, storing files, the scene markup, and the Word and ebook exports.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { beforeEach, describe, expect, it } from 'vitest'
import { IMAGE_RE, migrateProject, newProject, sniffImage } from '../../src/core/model'
import { readDoc } from '../../src/editor/editor'
import { docToMarkup, markupToDoc } from '../../src/editor/textops'
import { buildDocx, buildText } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { bookBlocks } from '../../src/layout/blocks'
import { clearImages, imageSize, setImage } from '../../src/layout/images'
import { addImage, createProjectFolder, listImages } from '../../src/main/store'
import { picBytes } from '../fixtures/pics'

const NAME = '01JABCDEFGHJKMNPQRSTVWXYZ0.png'

describe('picture files', () => {
  it('reads the size of PNG, JPEG, GIF and WebP pictures from their headers', () => {
    for (const k of ['png', 'jpg', 'gif', 'webp'] as const) {
      expect(sniffImage(picBytes(k)), k).toBe(k)
      expect(imageSize(picBytes(k)), k).toEqual({ w: 30, h: 20 })
    }
    expect(sniffImage(new TextEncoder().encode('<svg/>'))).toBeNull()
  })

  it('copies a picture into images/ under a new name, and lists only real pictures', async () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'galley-img-')), 'B.galley')
    await createProjectFolder(dir, newProject('B'))
    const name = await addImage(dir, picBytes('jpg'))
    expect(name).toMatch(IMAGE_RE)
    expect(name.endsWith('.jpg')).toBe(true)
    writeFileSync(path.join(dir, 'images', 'notes.txt'), 'x')
    writeFileSync(path.join(dir, 'images', '01JABCDEFGHJKMNPQRSTVWXYZ1.png'), 'not a png')
    expect((await listImages(dir)).map((i) => i.name)).toEqual([name])
    await expect(addImage(dir, new TextEncoder().encode('hello'))).rejects.toThrow(/isn’t a picture/)
  })

  it('keeps chapter pictures and the cover through a save, and drops unsafe names', () => {
    const d = newProject('B')
    const raw = JSON.parse(JSON.stringify(d.project))
    raw.cover = NAME
    raw.binder[0].image = NAME
    expect(migrateProject(raw)).toMatchObject({ cover: NAME, binder: [{ image: NAME }] })
    raw.cover = '../../secret.png'
    raw.binder[0].image = 'x.png'
    const p = migrateProject(raw)
    expect(p).not.toHaveProperty('cover')
    expect(p.binder[0]).not.toHaveProperty('image')
  })
})

describe('pictures in the text', () => {
  beforeEach(() => {
    clearImages()
    setImage(NAME, picBytes('png'))
  })

  it('round-trips through the markup the AI assistant sees', () => {
    const md = `Before.\n\n[image ${NAME} 50%] The Mall at night\n\n[image ${NAME} page]\n\nAfter.`
    const doc = markupToDoc(md)
    expect(doc.content!.map((n) => n.type)).toEqual(['paragraph', 'image', 'image', 'paragraph'])
    expect(doc.content![1].attrs).toMatchObject({ src: NAME, size: 50, page: false, caption: 'The Mall at night' })
    expect(doc.content![2].attrs).toMatchObject({ page: true })
    expect(docToMarkup(doc)).toBe(md)
    // A scene that needs repair (an unknown block) keeps its pictures' details.
    const odd = { type: 'doc', content: [{ type: 'mystery', content: [{ type: 'text', text: 'x' }] }, { type: 'image', attrs: { src: NAME, size: 50, page: false, caption: 'c' } }] }
    expect(readDoc(odd).doc.child(1).attrs).toMatchObject({ src: NAME, size: 50, caption: 'c' })
    // A name that isn't one of the book's pictures stays as text.
    expect(markupToDoc('[image ../../x.png 50%]').content![0].type).toBe('paragraph')
  })

  function book() {
    const d = newProject('Chain of Custody', 'J. Campbell')
    d.project.binder[0].title = 'The Raid'
    d.project.binder[0].image = NAME
    d.scenes[d.project.binder[0].scenes[0].id].doc = markupToDoc(`Hawk ran.\n\n[image ${NAME} 50%] Map of the Mall\n\n[image ${NAME} page]\n\nAfter.`)
    return d
  }

  it('lays the picture out at its share of the width with the right shape', () => {
    const fig = bookBlocks(book()).blocks.find((b) => b.tagName === 'FIGURE')!
    expect(fig.style.width).toBe('50%')
    expect(fig.querySelector('img')!.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
    expect(fig.querySelector('img')!.getAttribute('style')).toMatch(/aspect-ratio: ?1 \/ 0.6667/)
    expect(fig.querySelector('figcaption')!.textContent).toBe('Map of the Mall')
    expect(buildText(bookBlocks(book()).blocks)).toContain('[Picture: Map of the Mall]')
  })

  it('puts the pictures in the Word file once, sized and shaped', async () => {
    const d = book()
    const bytes = await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author })
    if (process.env.DOCX_OUT) writeFileSync(process.env.DOCX_OUT, bytes)
    const z = await JSZip.loadAsync(bytes)
    expect(Object.keys(z.files).filter((n) => n.startsWith('word/media/'))).toEqual(['word/media/image1.png'])
    const doc = await z.file('word/document.xml')!.async('string')
    const extents = [...doc.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map((m) => [+m[1], +m[2]])
    expect(extents).toHaveLength(3) // chapter picture, half-width picture, full-page picture
    // Half of the 4-inch text width, at 30 × 20's shape.
    expect(extents[1]).toEqual([Math.round(2 * 914400), Math.round((2 * 2) / 3 * 914400)])
    expect(doc).toContain('<w:pStyle w:val="Caption"/>')
    expect(await z.file('[Content_Types].xml')!.async('string')).toContain('<Default Extension="png" ContentType="image/png"/>')
    expect(await z.file('word/_rels/document.xml.rels')!.async('string')).toContain('Target="media/image1.png"')
  })

  it('adds the pictures and a cover to the ebook', async () => {
    const d = book()
    const bytes = await buildEpub({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author, id: d.project.id, cover: NAME })
    if (process.env.EPUB_OUT) writeFileSync(process.env.EPUB_OUT, bytes)
    const z = await JSZip.loadAsync(bytes)
    expect(z.file(`OEBPS/images/${NAME}`)).not.toBeNull()
    const opf = await z.file('OEBPS/content.opf')!.async('string')
    expect(opf).toContain(`<item id="img-cover" href="images/${NAME}" media-type="image/png" properties="cover-image"/>`)
    expect(opf).toMatch(/<spine toc="ncx">\s*<itemref idref="cover"\/>/)
    const ch = await z.file('OEBPS/text/ch001.xhtml')!.async('string')
    expect(ch).toContain(`<figure class="img" style="width:50%"><img src="../images/${NAME}" alt="Map of the Mall"/><figcaption>Map of the Mall</figcaption></figure>`)
    expect(ch).toContain('<div class="chimg">')
  })

  it('leaves out a picture whose file is missing, in every export', async () => {
    clearImages()
    const d = book()
    const z = await JSZip.loadAsync(await buildEpub({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: 'T', author: '', id: 'x' }))
    expect(await z.file('OEBPS/text/ch001.xhtml')!.async('string')).not.toContain('<figure')
    const w = await JSZip.loadAsync(await buildDocx({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: 'T', author: '' }))
    expect(await w.file('word/document.xml')!.async('string')).not.toContain('<w:drawing>')
  })
})
