// Parts: which chapters belong to one, numbering, and how a part prints and exports.
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { fromText, htmlToBook } from '../../src/core/import'
import { migrateProject, newChapter, newProject, newScene, numbering, partEnd, partLabel, partName, partsOf, setBreak, type ChapterEntry, type MatterKind, type ProjectData } from '../../src/core/model'
import { markupToDoc } from '../../src/editor/textops'
import { buildDocx, buildText } from '../../src/export/docx'
import { buildEpub } from '../../src/export/epub'
import { buildManuscript, DEFAULT_MS } from '../../src/export/manuscript'
import { bookBlocks } from '../../src/layout/blocks'

function add(d: ProjectData, title: string, matter?: MatterKind, text = 'Words.'): ChapterEntry {
  const s = newScene('', markupToDoc(text))
  d.scenes[s.id] = s
  const ch = newChapter(title, [s])
  if (matter) Object.assign(ch, { matter, kind: 'unnumbered' })
  d.project.binder.push(ch)
  return ch
}
/** Contents, Prologue, Part One: The Body (Raid, Briefing), Part Two (Autopsy), Acknowledgments. */
function book(): ProjectData {
  const d = newProject('Chain of Custody', 'J. Campbell')
  d.project.binder = []
  add(d, 'Contents', 'toc', ' ')
  add(d, 'Prologue', 'prologue')
  add(d, 'The Body', 'part', '[epigraph]\nThe dead talk.')
  add(d, 'Raid')
  add(d, 'Briefing')
  add(d, '', 'part', ' ')
  add(d, 'Autopsy')
  add(d, 'Acknowledgments', 'acknowledgments')
  return d
}
const opts = (d: ProjectData) => ({ blocks: bookBlocks(d).blocks, settings: d.project.settings, title: d.project.title, author: d.project.author, id: d.project.id })
const toc = (d: ProjectData) => bookBlocks(d).blocks.filter((b) => b.classList.contains('toce')).map((b) => [b.className.replace('toce', '').trim(), b.querySelector('.tt')!.textContent])

describe('parts', () => {
  it('hold the chapters after them, up to the next part or the back matter', () => {
    const b = book().project.binder
    const parts = partsOf(b)
    expect(b.map((c) => parts.get(c.id)?.title ?? null)).toEqual([null, null, null, 'The Body', 'The Body', null, '', null])
    expect(partEnd(b, 2)).toBe(5)
    expect(partEnd(b, 5)).toBe(7)
  })

  it('number chapters straight through, or afresh in each part', () => {
    const b = book().project.binder
    expect(b.map((c) => numbering(b).get(c.id) ?? 0)).toEqual([0, 0, 1, 1, 2, 2, 3, 0])
    expect(b.map((c) => numbering(b, true).get(c.id) ?? 0)).toEqual([0, 0, 1, 1, 2, 2, 1, 0])
  })

  it('are named by number and title', () => {
    expect(partName(2, 'The Body', 'words')).toBe('Part Two: The Body')
    expect(partName(14, 'The Body', 'roman')).toBe('Part XIV: The Body')
    expect(partName(3, '', 'num')).toBe('Part 3')
    expect(partName(3, 'The Body', 'none')).toBe('The Body')
    // Nothing else would show, so the number does.
    expect(partLabel(3, ' ', 'none')).toBe('Part Three')
  })

  it('survive a save; settings from before parts get the defaults', () => {
    const raw = JSON.parse(JSON.stringify(book().project))
    delete raw.settings.partPage
    raw.settings.partLabel = 'gothic'
    const p = migrateProject(raw)
    expect(p.binder[2]).toMatchObject({ matter: 'part', kind: 'unnumbered', title: 'The Body' })
    expect(p.settings).toMatchObject({ partPage: true, partLabel: 'words', partRestart: false })
  })

  it('are listed in the contents with their chapters under them', () => {
    const d = book()
    expect(toc(d)).toEqual([['', 'Prologue'], ['part', 'Part One: The Body'], ['sub', 'Raid'], ['sub', 'Briefing'], ['part', 'Part Two'], ['sub', 'Autopsy'], ['', 'Acknowledgments']])
  })

  it('leave no trace in print when their pages are off, but chapter numbers can still restart', () => {
    const d = book()
    d.project.settings.partPage = false
    d.project.settings.partRestart = true
    expect(toc(d).map((x) => x[0]).join('')).toBe('')
    const { blocks } = bookBlocks(d)
    expect(blocks.some((b) => b.dataset.matter === 'part')).toBe(false)
    expect(blocks.map((b) => b.textContent).join()).not.toContain('The dead talk')
    expect(blocks.filter((b) => b.tagName === 'H1' && b.dataset.num).map((b) => b.dataset.num)).toEqual(['1', '2', '1'])
  })

  it('change nothing in a book without them', () => {
    const d = book()
    d.project.binder = d.project.binder.filter((c) => c.matter !== 'part')
    const html = bookBlocks(d).blocks.map((b) => b.outerHTML).join('\n')
    expect(html).not.toMatch(/data-level|class="toce (part|sub)"/)
  })

  it('keep their number in an export of one part', () => {
    const d = book()
    const b = d.project.binder
    const { blocks } = bookBlocks(d, document, { chapters: b.slice(5, 7).map((c) => c.id) })
    expect(buildText(blocks)).toMatch(/^# Part Two\n/)
    expect(blocks.find((x) => x.dataset.num)!.dataset.num).toBe('3')
  })

  it('are pages in Word and headings in the manuscript', async () => {
    const d = book()
    const z = await JSZip.loadAsync(await buildDocx(opts(d)))
    const doc = await z.file('word/document.xml')!.async('string')
    expect(doc.match(/<w:pStyle w:val="PartTitle"\/>/g)).toHaveLength(2)
    expect(await z.file('word/styles.xml')!.async('string')).toMatch(/w:styleId="PartTitle".*?<w:outlineLvl w:val="0"\/>/)
    // On the part's page, before that section ends.
    expect(doc).toMatch(/The Body<\/w:t>(?:(?!<w:pStyle w:val="(?:Chapter|Part)).)*The dead talk\./)
    const ms = await JSZip.loadAsync(await buildManuscript({ ...opts(d), blocks: bookBlocks(d, document, { noMatter: true }).blocks, words: 10, info: DEFAULT_MS }))
    const text = (await ms.file('word/document.xml')!.async('string')).replace(/<[^>]+>/g, ' ')
    expect(text).toMatch(/Part One\s+The Body/)
    expect(text).not.toContain('Contents')
  })

  it('nest their chapters in the ebook’s contents', async () => {
    const d = book()
    const z = await JSZip.loadAsync(await buildEpub(opts(d)))
    const nav = await z.file('OEBPS/nav.xhtml')!.async('string')
    const list = nav.slice(nav.indexOf('<ol>'), nav.indexOf('</nav>')).replace(/ href="[^"]*"/g, '').replace(/<\/?a>/g, '')
    expect(list).toContain('<li>Part One: The Body<ol><li>Chapter 1: Raid</li><li>Chapter 2: Briefing</li></ol></li><li>Part Two<ol><li>Chapter 3: Autopsy</li></ol></li><li>Acknowledgments</li>')
    const ncx = await z.file('OEBPS/toc.ncx')!.async('string')
    expect(ncx).toContain('name="dtb:depth" content="2"')
    expect(new DOMParser().parseFromString(ncx, 'text/xml').querySelectorAll('navPoint > navPoint')).toHaveLength(3)
    const files = Object.keys(z.files).filter((f) => /text\/ch\d+/.test(f))
    const pages = await Promise.all(files.map((f) => z.file(f)!.async('string')))
    expect(pages.filter((p) => p.includes('epub:type="part"'))).toHaveLength(2)
  })

  it('can be an intermission that leaves the chapters after it in the part before', () => {
    const d = book()
    const b = d.project.binder
    const brk = add(d, '', 'part', ' ')
    Object.assign(brk, { intermission: true, samePart: true })
    b.splice(4, 0, b.pop()!) // between Raid and Briefing
    expect(b.map((c) => numbering(b, true).get(c.id) ?? 0)).toEqual([0, 0, 1, 1, 0, 2, 2, 1, 0])
    expect(b.map((c) => partsOf(b).get(c.id)?.title ?? null)).toEqual([null, null, null, 'The Body', 'The Body', 'The Body', null, '', null])
    expect(partEnd(b, 2)).toBe(6)
    expect(partEnd(b, 4)).toBe(5)
    expect(toc(d).slice(1, 6)).toEqual([['part', 'Part One: The Body'], ['sub', 'Raid'], ['sub', 'Intermission'], ['sub', 'Briefing'], ['part', 'Part Two']])
    expect(migrateProject(JSON.parse(JSON.stringify(d.project))).binder.map((c) => c.intermission ?? false)).toEqual(b.map((c) => c === brk))
    expect(migrateProject(JSON.parse(JSON.stringify(d.project))).binder[4].samePart).toBe(true)
    // It prints even when the parts themselves don't.
    d.project.settings.partPage = false
    expect(bookBlocks(d).blocks.filter((x) => x.dataset.matter === 'part').map((x) => x.dataset.label)).toEqual(['Intermission'])
  })

  it('end at an intermission, and a new one starts after it', () => {
    const d = book()
    const b = d.project.binder
    const brk = add(d, '', 'part', ' ')
    b.splice(4, 0, b.pop()!) // between Raid and Briefing
    const fresh = (): ChapterEntry => Object.assign(newChapter('', []), { matter: 'part', kind: 'unnumbered' })
    const names = (): string[] => b.map((c) => (c.matter === 'part' ? `[${partName(numbering(b).get(c.id), c.title, 'num')}]` : c.title)).slice(2, -1)
    const was = names()
    const did = setBreak(b, brk, 'break', fresh, () => true)
    expect(names()).toEqual(['[Part 1: The Body]', 'Raid', '[Intermission]', '[Part 2]', 'Briefing', '[Part 3]', 'Autopsy'])
    expect(partsOf(b).get(b[6].id)).toBe(did.added)
    expect(partsOf(b).has(brk.id)).toBe(false)
    expect(partEnd(b, 2)).toBe(4)
    // Changing it back takes the new part away, but never one with a name or text.
    expect(setBreak(b, brk, 'part', fresh, () => true).removed).toBe(did.added)
    expect(names()).toEqual(was)
    setBreak(b, brk, 'break', fresh, () => true)
    expect(setBreak(b, brk, 'samePart', fresh, () => false)).toEqual({})
    expect(b).toHaveLength(10)
  })

  it('get an intermission before them, not between their page and first chapter', () => {
    const d = book()
    const b = d.project.binder
    const brk = add(d, '', 'part', ' ')
    b.splice(6, 0, b.pop()!) // just after Part Two's page
    const did = setBreak(b, brk, 'break', () => { throw new Error('no new part') }, () => true)
    expect(b.indexOf(brk)).toBe(5)
    expect(did.before).toBe(b[6])
    expect(partsOf(b).get(b[7].id)).toBe(b[6])
  })

  it('are not started by an intermission in a book without them, or at the end', () => {
    const d = book()
    d.project.binder = d.project.binder.filter((c) => c.matter !== 'part')
    const b = d.project.binder
    const brk = add(d, '', 'part', ' ')
    b.splice(3, 0, b.pop()!)
    const no = (): never => { throw new Error('no new part') }
    expect(setBreak(b, brk, 'break', no, () => true)).toEqual({})
    b.splice(b.length - 1, 0, ...b.splice(3, 1)) // before the acknowledgments
    expect(setBreak(b, brk, 'break', no, () => true)).toEqual({})
    expect(partsOf(b).size).toBe(0)
  })

  it('stand apart from an intermission between them', async () => {
    const d = book()
    const b = d.project.binder
    const brk = add(d, 'Ten Years Later', 'part', ' ')
    brk.intermission = true
    b.splice(5, 0, b.pop()!) // after Briefing, before Part Two
    expect(partsOf(b).has(brk.id)).toBe(false)
    expect(partEnd(b, 2)).toBe(5)
    const z = await JSZip.loadAsync(await buildEpub(opts(d)))
    const nav = (await z.file('OEBPS/nav.xhtml')!.async('string')).replace(/ href="[^"]*"/g, '').replace(/<\/?a>/g, '')
    expect(nav).toContain('</ol></li><li>Intermission: Ten Years Later</li><li>Part Two<ol>')
    const text = buildText(bookBlocks(d).blocks)
    expect(text).toContain('# Intermission: Ten Years Later')
    const back = htmlToBook(fromText(text)).chapters.find((c) => c.intermission)
    expect(back).toMatchObject({ matter: 'part', title: 'Ten Years Later' })
  })

  it('can’t have scenes, but an intermission can, in every export', async () => {
    const d = book()
    const b = d.project.binder
    const brk = add(d, 'Snow', 'part', 'The first scene.')
    brk.intermission = true
    brk.slug = 'Anacostia · Dawn'
    const two = newScene('', markupToDoc('The second scene.'))
    two.slug = 'Capitol Hill · Noon'
    d.scenes[two.id] = two
    brk.scenes.push({ id: two.id })
    b.splice(5, 0, b.pop()!)
    const { blocks } = bookBlocks(d)
    const text = buildText(blocks)
    expect(text).toMatch(/# Intermission: Snow\n\nAnacostia · Dawn\n\nThe first scene\.\n\n\* \* \*\n\nCapitol Hill · Noon\n\nThe second scene\.\n\n# Part Two/)
    // The text comes back as the same intermission, scenes and all.
    const back = htmlToBook(fromText(text)).chapters.find((c) => c.intermission)
    expect([back?.title, back?.scenes.length]).toEqual(['Snow', 2])
    const z = await JSZip.loadAsync(await buildEpub(opts(d)))
    const pages = await Promise.all(Object.keys(z.files).filter((f) => /text\/ch\d+/.test(f)).map((f) => z.file(f)!.async('string')))
    const page = pages.find((p) => p.includes('m-break'))!
    expect(page).toMatch(/<p class="slug">Anacostia · Dawn<\/p>[^]*The first scene[^]*Capitol Hill · Noon[^]*The second scene/)
    const plain = async (u: Uint8Array): Promise<string> => (await (await JSZip.loadAsync(u)).file('word/document.xml')!.async('string')).replace(/<[^>]+>/g, ' ')
    const ms = await buildManuscript({ ...opts(d), blocks: bookBlocks(d, document, { noMatter: true }).blocks, words: 10, info: DEFAULT_MS })
    for (const u of [await buildDocx(opts(d)), ms]) expect(await plain(u)).toMatch(/Intermission\s+Snow\s+Anacostia · Dawn\s+The first scene\.[^]*Capitol Hill · Noon\s+The second scene/)
  })

  it('name an intermission once', () => {
    expect(partName(undefined, '', 'words')).toBe('Intermission')
    expect(partName(undefined, ' INTERMISSION', 'words')).toBe('INTERMISSION')
    expect(partName(undefined, 'Snow', 'none')).toBe('Snow')
  })

  it('are read from an imported draft when a chapter follows the heading', () => {
    const r = htmlToBook(fromText('# Part One: The Body\n\n# Raid\n\nHawk ran.\n\n# PART II\n\nA quote.\n\n# Autopsy\n\nCold.\n\n# Part of the Problem\n\nNo.\n\n# Part Three\n\nThe end.'))
    expect(r.chapters.map((c) => [c.matter ?? '', c.title])).toEqual([['part', 'The Body'], ['', 'Raid'], ['part', ''], ['', 'Autopsy'], ['', 'Part of the Problem'], ['', 'Part Three']])
  })
})
