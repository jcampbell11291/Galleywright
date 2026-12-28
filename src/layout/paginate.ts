// Page layout, ported from the v1 page. It measures real text in a hidden
// "stage" element to decide where each page ends, so it must run in a browser
// (the app window), and the same pages are sent to the PDF exporter as HTML.
import { hyphenateSync } from 'hyphen/en-us'
import { BLEED, openingLabel, headText, matterInfo, type BookSettings, type MatterKind } from '../core/model'
import { getImage, ratio } from './images'

export interface Page {
  el: HTMLElement
  body: HTMLElement
  flow: HTMLElement
  /** Footnotes at the bottom of the page. */
  fns: HTMLElement
  n: number
  chap: string
  opener: boolean
  blank: boolean
  /** Front or back matter this page belongs to, if any. */
  matter?: MatterKind
}

export interface PaginateInput {
  blocks: HTMLElement[]
  settings: BookSettings
  title: string
  author: string
  stage: HTMLElement
}

/** Copy the characters [a, b) of an element, keeping its inline markup. */
export function slice(node: Node, a: number, b: number): Node {
  if (node.nodeType === 3) return document.createTextNode((node as Text).data.slice(Math.max(0, a), Math.max(0, b)))
  const c = node.cloneNode(false)
  let off = 0
  for (const ch of Array.from(node.childNodes)) {
    const len = (ch.textContent || '').length
    if (ch.nodeName === 'BR') {
      if (off >= a && off < b) c.appendChild(ch.cloneNode())
      continue
    }
    if (off + len > a && off < b) c.appendChild(slice(ch, a - off, b - off))
    off += len
  }
  return c
}

const hyCache = new Map<string, string>()
/** Insert soft hyphens. Done in JavaScript, not CSS, so the preview and the PDF break words the same way on every computer. */
export function hyphenate(el: HTMLElement): void {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) texts.push(walker.currentNode as Text)
  for (const t of texts) {
    t.data = t.data.replace(/[A-Za-zÀ-ɏ’']{6,}/g, (w) => {
      let h = hyCache.get(w)
      if (h === undefined) {
        h = hyphenateSync(w, { minWordLength: 6 }) as string
        if (hyCache.size > 50000) hyCache.clear()
        hyCache.set(w, h)
      }
      return h
    })
  }
}

export function paginate({ blocks, settings: S, title, author, stage }: PaginateInput): Page[] {
  const LH = (S.size * S.lead * 96) / 72
  stage.innerHTML = ''
  const pages: Page[] = []
  let pg!: Page
  let chap = ''
  // In a box set, the book these pages are from: running heads name it, not the set.
  let book = { title, author }
  const bookOf = new Map<Page, { title: string; author: string }>()
  let noind = true
  let drop = false
  let matter: MatterKind | undefined
  /** The page each chapter starts on, for the table of contents. */
  const starts: Record<string, number> = {}
  const markMatter = (): void => {
    pg.matter = matter
    if (matter) pg.el.classList.add('matter', 'm-' + matter)
  }

  function newPage(): void {
    const el = document.createElement('div')
    el.className = 'page'
    el.innerHTML = '<div class="hd"></div><div class="body"><div class="flow"></div><div class="fns"></div></div><div class="ft"></div>'
    const n = pages.length + 1
    el.classList.add(n % 2 ? 'recto' : 'verso')
    el.dataset.n = String(n)
    stage.append(el)
    const body = el.children[1] as HTMLElement
    pg = { el, body, flow: body.firstChild as HTMLElement, fns: body.lastChild as HTMLElement, n, chap, opener: false, blank: false }
    bookOf.set(pg, book)
    pages.push(pg)
    markMatter()
  }
  const H = (): number => pg.body.getBoundingClientRect().height + 0.5
  const fits = (): boolean => pg.flow.getBoundingClientRect().height + (pg.fns.firstChild ? pg.fns.getBoundingClientRect().height : 0) <= H()
  const foot = S.notes === 'foot'
  /** Put the notes that `el` refers to at the foot of the page; returns them so they can be taken back. */
  const addNotes = (el: Element): HTMLElement[] => {
    if (!foot) return []
    const out: HTMLElement[] = []
    for (const fn of Array.from(el.querySelectorAll<HTMLElement>('sup.fn[data-k]'))) {
      const p = document.createElement('p')
      p.className = 'fn'
      p.dataset.k = fn.dataset.k
      const num = document.createElement('span')
      num.className = 'fnn'
      num.textContent = fn.dataset.n || ''
      p.append(num, document.createTextNode(' ' + (fn.dataset.t || '')))
      pg.fns.append(p)
      out.push(p)
    }
    return out
  }
  const dropNotes = (ns: HTMLElement[]): void => ns.forEach((n) => n.remove())
  const lines = (el: HTMLElement): number => {
    pg.flow.append(el)
    const v = Math.round(el.getBoundingClientRect().height / LH)
    el.remove()
    return v
  }

  function splitFit(el: HTMLElement): [HTMLElement, HTMLElement] | null {
    const txt = el.textContent || ''
    const L = txt.length
    const cand: number[] = []
    const re = /[\s­]+/g
    let m: RegExpExecArray | null
    while ((m = re.exec(txt))) {
      const e = m.index + m[0].length
      if (m.index > 0 && e < L) cand.push(e)
    }
    if (!cand.length) return null
    const head = (n: number): HTMLElement => {
      const h = slice(el, 0, n) as HTMLElement
      h.classList.add('split')
      // Split inside a word: show the hyphen that the soft hyphen stood for.
      if (txt[n - 1] === '­') {
        const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT)
        let last: Text | null = null
        while (w.nextNode()) last = w.currentNode as Text
        if (last) last.data = last.data.replace(/­$/, '-')
      }
      return h
    }
    const tail = (n: number): HTMLElement => {
      const t = slice(el, n, L) as HTMLElement
      t.classList.remove('dc', 'rc', 'split', 'first')
      t.classList.add('cont')
      return t
    }
    const ok = (n: number): boolean => {
      const h = head(n)
      pg.flow.append(h)
      const ns = addNotes(h)
      const f = fits()
      h.remove()
      dropNotes(ns)
      return f
    }
    const best = (test: (n: number) => boolean): number => {
      let lo = -1
      let hi = cand.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (test(cand[mid])) lo = mid
        else hi = mid - 1
      }
      return lo
    }
    let i = best(ok)
    if (i < 0) return null
    if (S.widows) {
      const total = lines(el.cloneNode(true) as HTMLElement)
      const hl = lines(head(cand[i]))
      if (hl < 2) return null
      if (total - hl < 2) {
        if (hl - 1 < 2) return null
        const want = Math.min(hl - 1, total - 2)
        i = best((n) => ok(n) && lines(head(n)) <= want)
        if (i < 0) return null
      }
    }
    return [head(cand[i]), tail(cand[i])]
  }

  function place(el: HTMLElement, split: boolean): void {
    pg.flow.append(el)
    const ns = addNotes(el)
    if (fits()) return
    el.remove()
    dropNotes(ns)
    if (split && (el.textContent || '').trim()) {
      const r = splitFit(el)
      if (r) {
        pg.flow.append(r[0])
        addNotes(r[0])
        newPage()
        place(r[1], true)
        return
      }
    }
    if (!pg.flow.childElementCount) {
      pg.flow.append(el)
      addNotes(el)
      return
    }
    // Keep headings, ornaments and epigraphs with the text that follows them.
    const carry: Element[] = []
    while (pg.flow.childElementCount > 1 && pg.flow.lastElementChild!.classList.contains('kwn')) {
      const k = pg.flow.lastElementChild!
      k.remove()
      carry.unshift(k)
    }
    // Their notes move with them.
    const keys = new Set(carry.flatMap((c) => Array.from(c.querySelectorAll<HTMLElement>('sup.fn[data-k]')).map((f) => f.dataset.k)))
    const moved = Array.from(pg.fns.children).filter((n) => keys.has((n as HTMLElement).dataset.k))
    newPage()
    carry.forEach((c) => pg.flow.append(c))
    moved.forEach((n) => pg.fns.append(n))
    place(el, split)
  }

  function opener(h: HTMLElement, i: number): HTMLElement | null {
    const num = h.dataset.num ? +h.dataset.num : 0
    const t = (h.textContent || '').trim()
    const slug = (h.dataset.slug || '').trim()
    const pic = h.dataset.image ? getImage(h.dataset.image) : undefined
    if (!num && !t && !pic) return null
    const o = document.createElement('div')
    o.dataset.i = String(i)
    if (pic) {
      // A chapter heading picture sits above the number and title.
      const d = document.createElement('div')
      d.className = 'chimg'
      const img = document.createElement('img')
      img.src = pic.url
      img.alt = ''
      img.style.aspectRatio = `1 / ${ratio(pic.name).toFixed(4)}`
      d.append(img)
      o.append(d)
    }
    const div = (cls: string, text: string): void => {
      const d = document.createElement('div')
      d.className = cls
      d.textContent = text
      o.append(d)
    }
    if (S.opening === 'modern') {
      o.className = 'opener modern'
      if (num) {
        div('num', String(num))
        div('rule', '')
      }
      if (t) div('ct', t)
      if (slug) div('slug', slug)
    } else {
      o.className = 'opener classic'
      const lab = num ? openingLabel(num, S.chLabel, t) : ''
      if (lab) div('cn', lab)
      if (t) div('ct', t)
      if (slug) div('slug', slug)
    }
    return o
  }

  newPage()
  blocks.forEach((b, i) => {
    const tag = b.tagName
    if (tag === 'H1') {
      chap = b.dataset.head ?? (b.textContent || '').trim()
      const m = matterInfo(b.dataset.matter as MatterKind)
      matter = undefined
      if (b.dataset.book !== undefined) book = { title: b.dataset.book, author: b.dataset.byline ?? author }
      if (pg.flow.childElementCount) newPage()
      // A title page, or a part's page, is always a right-hand page.
      if ((S.recto || m?.kind === 'title' || m?.kind === 'part') && pg.n % 2 === 0) {
        pg.blank = true
        newPage()
      }
      pg.el.classList.remove('matter', ...Array.from(pg.el.classList).filter((c) => c.startsWith('m-')))
      matter = m?.kind
      markMatter()
      pg.chap = chap
      bookOf.set(pg, book)
      if (b.dataset.ch) starts[b.dataset.ch] = pg.n
      if (m?.kind === 'title') {
        const t = document.createElement('div')
        t.className = 'titlepage'
        t.dataset.i = String(i)
        const tt = document.createElement('div')
        tt.className = 'tt'
        tt.textContent = (b.textContent || '').trim()
        const ta = document.createElement('div')
        ta.className = 'ta'
        ta.textContent = (b.dataset.author || '').trim()
        t.append(tt, ta)
        pg.flow.append(t)
      }
      if (m?.kind === 'part') {
        const t = document.createElement('div')
        t.className = 'partpage'
        t.dataset.i = String(i)
        for (const [cls, text] of [['pn', b.dataset.label], ['pt', b.textContent]] as const) {
          if (!(text || '').trim()) continue
          const d = document.createElement('div')
          d.className = cls
          d.textContent = text!.trim()
          t.append(d)
        }
        const slug = b.dataset.intermission && (b.dataset.slug || '').trim()
        if (slug) {
          const p = document.createElement('p')
          p.className = 'slug classic'
          p.textContent = slug
          t.append(p)
        }
        pg.flow.append(t)
        // An intermission's scenes start under its name; the pages they run on to are like a chapter's.
        if (b.dataset.intermission) matter = undefined
      }
      if (m?.plain) {
        noind = true
        drop = false
        return
      }
      const o = opener(b, i)
      if (o) {
        pg.opener = true
        pg.flow.append(o)
      }
      drop = true
      noind = true
      return
    }
    if (tag === 'HR') {
      if (b.classList.contains('pb')) {
        if (pg.flow.childElementCount) newPage()
        noind = true
        return
      }
      const o = document.createElement('div')
      o.className = 'orn kwn'
      o.dataset.i = String(i)
      o.textContent = S.orn || ' '
      place(o, false)
      noind = true
      return
    }
    if (tag === 'H2') {
      const h = document.createElement('h2')
      h.className = 'kwn ' + b.className
      h.dataset.i = String(i)
      h.append(...Array.from(b.childNodes).map((x) => x.cloneNode(true)))
      place(h, false)
      noind = true
      return
    }
    if (tag === 'FIGURE') {
      const el = b.cloneNode(true) as HTMLElement
      el.dataset.i = String(i)
      if (el.classList.contains('page')) {
        // A full-page picture gets a page to itself, and the text goes on after it.
        if (pg.flow.childElementCount) newPage()
        pg.el.classList.add('imgpage')
        if (el.classList.contains('fill')) pg.el.classList.add('fillpage')
        pg.flow.append(el)
        newPage()
      } else place(el, false)
      noind = true
      return
    }
    if (b.classList.contains('toce')) {
      const el = b.cloneNode(true) as HTMLElement
      el.dataset.i = String(i)
      place(el, false)
      noind = true
      return
    }
    const el = b.cloneNode(true) as HTMLElement
    el.dataset.i = String(i)
    if (el.classList.contains('slug')) {
      // A scene's time and place, kept with the text it opens.
      el.classList.add('kwn', S.opening)
      place(el, false)
      noind = true
      return
    }
    const special = ['verse', 'letter', 'ul', 'ol', 'msgin', 'msgout'].find((c) => el.classList.contains(c))
    if (special) {
      // Verse keeps its lines as typed and a message stays whole, so neither is hyphenated.
      if (S.hyph && special !== 'verse' && special !== 'msgin' && special !== 'msgout') hyphenate(el)
      place(el, special !== 'msgin' && special !== 'msgout')
      noind = true
      drop = false
      return
    }
    if (S.hyph) hyphenate(el)
    if (el.classList.contains('fnote')) {
      // An endnote: set small, with a hanging number.
      place(el, true)
      noind = true
      drop = false
      return
    }
    if (tag === 'BLOCKQUOTE') {
      place(el, true)
      noind = true
      return
    }
    if (el.classList.contains('epi') || el.classList.contains('attr')) {
      el.classList.add('kwn')
      place(el, true)
      noind = true
      return
    }
    if (!(b.textContent || '').trim()) {
      place(el, false)
      noind = true
      return
    }
    if (noind) el.classList.add('noind')
    if (drop) {
      el.classList.add('first')
      if (S.opening === 'classic' && S.dropcap !== 'none') el.classList.add(S.dropcap === 'raised' ? 'rc' : 'dc')
    }
    drop = false
    noind = false
    place(el, true)
  })
  while (pages.length > 1 && !pages[pages.length - 1].flow.childElementCount) pages.pop()!.el.remove()
  for (const p of pages) for (const t of Array.from(p.flow.querySelectorAll<HTMLElement>('p.toce'))) {
    const n = starts[t.dataset.ch || '']
    t.querySelector('.tp')!.textContent = n ? String(n) : ''
  }

  // Running heads and page numbers.
  for (const p of pages) {
    const recto = p.n % 2 === 1
    const hd = p.el.firstChild as HTMLElement
    const ft = p.el.lastChild as HTMLElement
    if (p.blank || !p.flow.childElementCount) {
      p.blank = true
      continue
    }
    // Nothing prints over a picture that fills the page.
    if (p.el.classList.contains('fillpage')) continue
    // Title, copyright, dedication and epigraph pages carry no running head or page number.
    if (matterInfo(p.matter)?.plain) continue
    const k = recto ? S.headRecto : S.headVerso
    const txt = headText(k, p.chap, S, recto, bookOf.get(p)!.title, bookOf.get(p)!.author)
    const showHead = !p.opener || S.openerHead
    const showFo = !p.opener || S.openerFolio
    let pos = S.folio
    if (p.opener && pos === 'to' && showFo) pos = 'bc'
    if (showHead && txt) {
      const s = document.createElement('span')
      s.className = 'rh h' + S.headStyle
      s.textContent = txt
      hd.append(s)
    }
    if (showFo && pos !== 'none') {
      const f = document.createElement('span')
      f.className = 'fo ' + (pos === 'bc' ? 'mid' : 'out')
      f.textContent = String(p.n)
      ;(pos === 'to' ? hd : ft).append(f)
    }
  }
  return pages
}

/** CSS custom properties and root classes that the book stylesheet reads. */
export function bookVars(S: BookSettings): { style: Record<string, string>; classes: Record<string, boolean> } {
  return {
    style: {
      '--w': String(S.w),
      '--h': String(S.h),
      '--bleed': S.bleed ? String(BLEED) : '0',
      '--mt': String(S.mt),
      '--mb': String(S.mb),
      '--mi': String(S.mi),
      '--mo': String(S.mo),
      '--font': `"${S.font}"`,
      '--fs': S.size + 'pt',
      '--lh': (S.size * S.lead).toFixed(3) + 'pt',
      '--ind': S.indent + 'em',
      '--align': S.align,
      '--sink': String(S.sink / 100),
      '--orn': JSON.stringify(S.orn || ' '),
      '--dcn': String(S.dropcap === 'raised' ? 3 : +S.dropcap || 3)
    },
    classes: { just: S.align === 'justify', lead: !!S.leadin, tcaps: !!S.capsTitle }
  }
}
