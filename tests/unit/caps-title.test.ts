// Chapter titles, and the time and place, are set as typed unless the book asks for capitals.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { cleanSettings, newProject, type BookSettings } from '../../src/core/model'
import { applyTheme, BUILT_IN } from '../../src/core/themes'
import { markupToDoc } from '../../src/editor/textops'
import { buildDocx } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { bookBlocks } from '../../src/layout/blocks'
import { bookVars } from '../../src/layout/paginate'

function book(settings: Partial<BookSettings>) {
  const d = newProject('Chain of Custody', 'J. Campbell')
  Object.assign(d.project.settings, settings)
  const ch = d.project.binder[0]
  ch.title = 'The Raid'
  ch.slug = 'Foggy Bottom'
  d.scenes[ch.scenes[0].id].doc = markupToDoc('Hawk waited.')
  return { blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author, id: d.project.id }
}
/** The Word paragraph that holds `text`. */
async function wordPara(settings: Partial<BookSettings>, text: string): Promise<string> {
  const z = await JSZip.loadAsync(await buildDocx(book(settings)))
  const xml = await z.file('word/document.xml')!.async('string')
  return xml.split('<w:p>').find((p) => p.includes(`>${text}<`))!
}
async function css(settings: Partial<BookSettings>): Promise<string> {
  const z = await JSZip.loadAsync(await buildEpub(book(settings)))
  return z.file(Object.keys(z.files).find((n) => n.endsWith('.css'))!)!.async('string')
}

describe('titles in capitals', () => {
  it('is off for new books, books saved before there was a choice, and every built-in theme', () => {
    const old = { opening: 'modern', leadin: true }
    expect(cleanSettings(old).capsTitle).toBe(false)
    expect(cleanSettings({ ...old, capsTitle: true }).capsTitle).toBe(true)
    for (const t of BUILT_IN) expect(applyTheme(cleanSettings({ capsTitle: true }), t).capsTitle, t.name).toBe(false)
    expect(bookVars(cleanSettings(old)).classes.tcaps).toBe(false)
    expect(bookVars(cleanSettings({ capsTitle: true })).classes.tcaps).toBe(true)
  })

  it.each(['modern', 'classic'] as const)('follows the choice in Word, %s', async (opening) => {
    expect(await wordPara({ opening }, 'The Raid')).not.toContain('<w:caps/>')
    expect(await wordPara({ opening }, 'Foggy Bottom')).not.toContain('<w:smallCaps/>')
    expect(await wordPara({ opening, capsTitle: true }, 'The Raid')).toContain('<w:caps/>')
    expect(await wordPara({ opening, capsTitle: true }, 'Foggy Bottom')).toContain('<w:smallCaps/>')
  })

  it('follows the choice in EPUB', async () => {
    expect(await css({})).not.toContain('text-transform')
    const caps = await css({ capsTitle: true })
    expect(caps).toMatch(/^h1\.ch \.ct\{.*text-transform:uppercase\}$/m)
    expect(caps).toMatch(/^p\.slug\{font-variant:small-caps/m)
  })
})
