// The Box set panel: choose books, put them in order, and export them as one.

import { newId, type ProjectData } from '../../core/model'
import { boxBlocks, unreadableIn } from '../../layout/boxset'
import { getImage, removeImages, setImage } from '../../layout/images'
import type { GalleyApi } from '../../shared/api'

interface Box {
  title: string
  author: string
  number: boolean
  keepAll: boolean
  cover?: string
  /** Names the set to ebook readers, so a new export replaces the last. */
  id: string
  books: { path: string; title: string }[]
}
export interface BoxHost {
  api: GalleyApi
  data(): ProjectData | null
  path(): string
  inSeries(): string | null
  /** Save what's being typed, so the files hold it. */
  save(): Promise<unknown>
  pickImage(): Promise<string | null>
  export(kind: 'pdf' | 'docx' | 'epub', o: { title: string; author: string; id: string; cover?: string; blocks: () => HTMLElement[] }): Promise<void>
  toast(t: string): void
  esc(s: string): string
}

export function initBoxSet(host: BoxHost): { render(): void } {
  const root = document.querySelector<HTMLElement>('#boxp')!
  const body = document.querySelector<HTMLElement>('#boxbody')!
  const esc = host.esc
  let box: Box | null = null
  let of = ''
  let busy = false
  const key = (): string => 'galley:box:' + of

  function load(): Box {
    const p = host.data()!.project
    if (box && of === p.id) return box
    of = p.id
    let was: Partial<Box> = {}
    try {
      was = JSON.parse(localStorage.getItem(key()) || '{}') as Partial<Box>
    } catch {
      // start again
    }
    const books = Array.isArray(was.books) ? was.books.filter((b) => b && typeof b.path === 'string' && typeof b.title === 'string') : []
    const s = host.inSeries()
    box = {
      title: typeof was.title === 'string' ? was.title : s ? `${s}: The Complete Series` : '',
      author: typeof was.author === 'string' ? was.author : p.author,
      number: was.number !== false,
      keepAll: was.keepAll === true,
      ...(typeof was.cover === 'string' ? { cover: was.cover } : {}),
      id: typeof was.id === 'string' ? was.id : newId(),
      books: books.length ? books : [{ path: host.path(), title: p.title }]
    }
    return box
  }
  const keep = (): void => localStorage.setItem(key(), JSON.stringify(box))

  function render(): void {
    if (!host.data() || !root.classList.contains('open')) return
    const b = load()
    for (const x of b.books) if (x.path === host.path()) x.title = host.data()!.project.title
    const cover = b.cover && getImage(b.cover)
    body.innerHTML =
      `<p class="note">Put several books into one file. Each keeps its own text and chapter numbers; the set gets one title page, one contents page and this book’s look. Nothing in the books changes.</p>` +
      `<label class="f v"><span>Title of the set</span><input type="text" id="bxtitle" value="${esc(b.title)}" placeholder="e.g. The Hawk Files: Books 1–3"></label>` +
      `<label class="f v"><span>Author</span><input type="text" id="bxauthor" value="${esc(b.author)}"></label>` +
      `<h3>Books</h3><ol class="bxl">${b.books
        .map(
          (x, i) =>
            `<li data-b="${i}"><span class="bxt" title="${esc(x.path)}">${esc(x.title || 'Untitled book')}</span><button data-bx="up" aria-label="Move ${esc(x.title)} up"${i ? '' : ' disabled'}>↑</button><button data-bx="down" aria-label="Move ${esc(x.title)} down"${i < b.books.length - 1 ? '' : ' disabled'}>↓</button><button data-bx="del" aria-label="Take ${esc(x.title)} out">×</button></li>`
        )
        .join('')}</ol>` +
      `<div class="badd"><button data-bx="add">Add a book…</button>${host.inSeries() ? '<button data-bx="series">Add the series’ books</button>' : ''}</div>` +
      `<label class="f c"><input type="checkbox" id="bxnum"${b.number ? ' checked' : ''}><span>Number the books: Book One, Book Two…</span></label>` +
      `<label class="f c"><input type="checkbox" id="bxall"${b.keepAll ? ' checked' : ''}><span>Keep every book’s copyright, about-the-author and also-by pages</span></label>` +
      (b.keepAll ? '' : '<p class="note">The set uses the first copyright page it finds and the last about-the-author and also-by pages. Check that the copyright page is right for the whole set.</p>') +
      `<h3>Export</h3><div class="badd"><button data-bx="epub" class="pri">Ebook (.epub)</button><button data-bx="pdf">PDF</button><button data-bx="docx">Word (.docx)</button></div>` +
      `<p class="note">The PDF follows the PDF choices in the File panel.</p>` +
      `<div class="badd"><button data-bx="cover">${b.cover ? 'Change ebook cover…' : 'Ebook cover…'}</button>${b.cover ? '<button data-bx="nocover">Remove cover</button>' : ''}</div>` +
      `<p class="note">${cover ? `Cover: ${cover.w} × ${cover.h} pixels.` : b.cover ? 'The cover picture’s file is missing.' : 'The set has no cover picture yet.'}</p>`
  }

  function add(list: { path: string; title: string }[]): number {
    const b = load()
    const fresh = list.filter((x) => !b.books.some((y) => y.path === x.path))
    b.books.push(...fresh)
    keep()
    render()
    return fresh.length
  }

  async function make(kind: 'pdf' | 'docx' | 'epub'): Promise<void> {
    const b = load()
    if (busy) return
    if (!b.title.trim()) {
      host.toast('Give the set a title first.')
      return document.querySelector<HTMLInputElement>('#bxtitle')?.focus()
    }
    if (b.books.length < 2) return host.toast('Add at least two books to make a set.')
    busy = true
    const added: string[] = []
    try {
      const here = host.path()
      await host.save()
      const read = await host.api.readBooks(b.books.map((x) => x.path).filter((p) => p !== here))
      const live = host.data()
      if (!live || host.path() !== here) return
      const books = b.books.map((x): ProjectData => (x.path === here ? live : read.find((r) => r.path === x.path)!))
      // A set with a scene missing would look finished, so it isn't made at all.
      const bad = books.find((d) => unreadableIn(d))
      if (bad) return host.toast(`“${bad.project.title}” has ${unreadableIn(bad)} scene(s) that can’t be read, so the set wasn’t made. Open that book to see which.`)
      for (const r of read)
        for (const im of r.images)
          if (!getImage(im.name)) {
            setImage(im.name, im.data)
            added.push(im.name)
          }
      const notes = live.project.settings.notes
      await host.export(kind, {
        title: b.title.trim(),
        author: b.author.trim(),
        id: b.id,
        ...(b.cover ? { cover: b.cover } : {}),
        blocks: () => boxBlocks(books, { title: b.title.trim(), author: b.author.trim(), number: b.number, keepAll: b.keepAll, notes })
      })
    } catch (e) {
      host.toast(`Couldn’t make the set: ${(e as Error).message}`)
    } finally {
      removeImages(added)
      busy = false
    }
  }

  body.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement
    const b = load()
    if (el.id === 'bxtitle') b.title = el.value
    else if (el.id === 'bxauthor') b.author = el.value
    else if (el.id === 'bxnum') b.number = el.checked
    else if (el.id === 'bxall') b.keepAll = el.checked
    keep()
    if (el.id === 'bxall') render()
  })
  body.addEventListener('click', async (e) => {
    const t = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-bx]')
    if (!t) return
    const b = load()
    const i = +(t.closest<HTMLElement>('[data-b]')?.dataset.b ?? -1)
    const act = t.dataset.bx
    try {
      if (act === 'up' || act === 'down') {
        const [x] = b.books.splice(i, 1)
        b.books.splice(i + (act === 'up' ? -1 : 1), 0, x)
      } else if (act === 'del') b.books.splice(i, 1)
      else if (act === 'add') {
        const x = await host.api.pickBook()
        if (x && !add([x])) host.toast('That book is in the set already.')
        return
      } else if (act === 'series') {
        const { books, missing } = await host.api.seriesBooks()
        const n = add(books)
        host.toast((n ? `${n} book${n === 1 ? '' : 's'} added.` : 'The series’ books are in the set already.') + (missing.length ? ` Couldn’t find ${missing.map((m) => `“${m}”`).join(', ')}.` : ''))
        return
      } else if (act === 'cover') {
        const c = await host.pickImage()
        if (!c) return
        b.cover = c
      } else if (act === 'nocover') delete b.cover
      else return void make(act as 'pdf')
      keep()
      render()
    } catch (err) {
      host.toast((err as Error).message)
    }
  })
  return { render }
}
