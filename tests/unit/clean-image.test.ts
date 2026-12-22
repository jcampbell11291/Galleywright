// Hidden details in pictures (where a photo was taken, whose camera) stay out of exports.
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { newProject } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { buildDocx } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { bookBlocks } from '../../src/layout/blocks'
import { cleanImage } from '../../src/layout/clean-image'
import { clearImages, getImage, imageSize, setImage } from '../../src/layout/images'
import { detailedBytes, picBytes } from '../fixtures/pics'

const KINDS = ['png', 'jpg', 'gif', 'webp'] as const
const text = (b: Uint8Array): string => Buffer.from(b).toString('latin1')
const SECRET = /SECRET|Jane/
/** The Exif entry for which way up a picture goes (big-endian, as the app writes it): 6 is a quarter turn. */
const TURNED = '\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06'

afterEach(() => clearImages())

describe('hidden details in pictures', () => {
  it.each(KINDS)('are dropped from a %s, and the picture is kept', (k) => {
    const file = detailedBytes(k)
    expect(text(file)).toMatch(SECRET)
    const out = cleanImage(file)
    expect(text(out)).not.toMatch(SECRET)
    expect(imageSize(out)).toEqual({ w: 24, h: 16 })
    if (k !== 'gif') expect(text(out)).toContain(TURNED)
    // Nothing more to drop the second time.
    expect(cleanImage(out)).toEqual(out)
  })

  it('keep the colour profile, and drop a second picture stored after the first', () => {
    const jpg = detailedBytes('jpg')
    expect(text(cleanImage(jpg))).toContain('ICC_PROFILE')
    expect(text(cleanImage(detailedBytes('png')))).toContain('iCCP')
    expect(text(cleanImage(detailedBytes('webp')))).toContain('ICCP')
    expect(cleanImage(new Uint8Array([...jpg, ...jpg]))).toEqual(cleanImage(jpg))
  })

  it('leave a plain picture, and one that is cut short, as they are', () => {
    for (const k of KINDS) expect(cleanImage(picBytes(k)), k).toEqual(picBytes(k))
    const cut = detailedBytes('jpg').subarray(0, 60)
    expect(cleanImage(cut)).toBe(cut)
  })

  it('stay out of the page preview, the Word file and the ebook', async () => {
    const name = (k: string): string => `01JABCDEFGHJKMNPQRSTVWXYZ0.${k}`
    for (const k of KINDS) {
      setImage(name(k), detailedBytes(k))
      expect(atob(getImage(name(k))!.url.split(',')[1]), k).not.toMatch(SECRET)
    }
    const d = newProject('B', 'A')
    d.scenes[d.project.binder[0].scenes[0].id].doc = markupToDoc(KINDS.map((k) => `[image ${name(k)} 50%]`).join('\n\n'))
    const o = { blocks: bookBlocks(d).blocks, settings: d.project.settings, title: 'B', author: 'A' }
    for (const bytes of [await buildDocx(o), await buildEpub({ ...o, id: 'x', cover: name('jpg') })]) {
      const z = await JSZip.loadAsync(bytes)
      const pics = Object.keys(z.files).filter((n) => /\.(png|jpg|gif|webp)$/.test(n))
      expect(pics.length).toBeGreaterThanOrEqual(KINDS.length)
      for (const n of pics) expect(await z.file(n)!.async('binarystring'), n).not.toMatch(SECRET)
    }
  })
})
