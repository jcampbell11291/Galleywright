// The thesaurus popover (Shift+F7): other words for the one at the cursor, in
// the same form, ready to click. Works offline; the word list loads on first use.
import type { EditorView } from 'prosemirror-view'
import { inflect, matchCase, POS_NAME, readThesaurus, type Meaning, type Form, type Thesaurus } from '../../core/thesaurus'
import { textBlocks } from '../../editor/proof'

export interface ThesaurusHost {
  view(): EditorView | null
  locked(): boolean
  toast(msg: string): void
  esc(s: string): string
}

let loading: Promise<Thesaurus> | null = null
function load(): Promise<Thesaurus> {
  loading ??= fetch('thesaurus.bin')
    .then((r) => {
      if (!r.ok || !r.body) throw new Error('missing')
      return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).text()
    })
    .then(readThesaurus)
  loading.catch(() => (loading = null))
  return loading
}

export function initThesaurus(host: ThesaurusHost) {
  const box = document.querySelector('#thmenu') as HTMLElement
  const esc = host.esc
  /** The word in the text a click replaces; null when only looking a word up. */
  let spot: { from: number; to: number; word: string } | null = null
  /** How that word is bent, for words found by looking up others from it. */
  let bent: Form = ''
  let bentPos = ''
  let turn = 0

  /** The word the cursor is in or touching, or the selected words. */
  function wordHere(v: EditorView): { from: number; to: number; word: string } | null {
    const { from, to } = v.state.selection
    for (const b of textBlocks(v.state.doc)) {
      const at = (i: number): { from: number; to: number } => ({ from: b.pos[i], to: b.pos[i] + 1 })
      if (from !== to) {
        const a = b.pos.findIndex((p) => p >= from)
        if (a < 0 || b.pos[a] >= to) continue
        let z = a
        while (z < b.pos.length && b.pos[z] < to) z++
        const raw = b.text.slice(a, z)
        const s = a + (raw.length - raw.trimStart().length)
        const e = z - (raw.length - raw.trimEnd().length)
        return e > s && e - s < 60 ? { from: at(s).from, to: at(e - 1).to, word: b.text.slice(s, e) } : null
      }
      for (const m of b.text.matchAll(/\p{L}+(?:['’-]\p{L}+)*/gu)) {
        const w = { from: at(m.index).from, to: at(m.index + m[0].length - 1).to, word: m[0] }
        // Possessives: only the name itself is looked up and replaced.
        const pos = /['’]s$/.test(m[0]) ? { ...w, to: at(m.index + m[0].length - 3).to, word: m[0].slice(0, -2) } : w
        if (from >= w.from && from <= w.to) return pos
      }
    }
    return null
  }

  function close(): void {
    turn++
    box.hidden = true
    spot = null
  }

  async function show(word: string): Promise<void> {
    const me = ++turn
    const v = host.view()
    if (!v) return
    const place = (): void => {
      const at = v.coordsAtPos(spot ? spot.from : v.state.selection.from)
      box.style.left = Math.max(8, Math.min(at.left, window.innerWidth - box.offsetWidth - 8)) + 'px'
      const below = at.bottom + 6
      box.style.top = Math.max(8, below + box.offsetHeight > window.innerHeight - 8 ? (at.top - box.offsetHeight - 6 > 8 ? at.top - box.offsetHeight - 6 : window.innerHeight - box.offsetHeight - 8) : below) + 'px'
    }
    if (!loading) {
      box.innerHTML = '<p class="note">Opening the thesaurus…</p>'
      box.hidden = false
      place()
    }
    let th: Thesaurus
    try {
      th = await load()
    } catch {
      close()
      return host.toast('The thesaurus file is missing from this copy of Galleywright. Installing it again should bring it back.')
    }
    if (me !== turn) return
    const typing = box.contains(document.activeElement)
    const found = word ? th.lookup(word) : []
    if (spot && word === spot.word) {
      // Remember the form of the word in the text: other words looked up from here take it too.
      bent = found.find((e) => e.form)?.form ?? ''
      bentPos = found.find((e) => e.form)?.meanings[0].pos ?? ''
    }
    const can = !!spot && !host.locked()
    const list = (m: Meaning, form: Form, words: string[], label: string): string => {
      if (!words.length) return ''
      const f = form || (m.pos === bentPos && word !== spot?.word ? bent : '')
      return (
        `<div class="thr"><span>${label}</span><div>` +
        words.map((w) => `<button data-w="${esc(inflect(w, m.pos, f))}" data-base="${esc(w)}">${esc(inflect(w, m.pos, f))}</button>`).join('') +
        '</div></div>'
      )
    }
    const body = found
      .flatMap((e) =>
        e.meanings.map(
          (m) =>
            `<section><p class="thd"><i>${POS_NAME[m.pos]}</i> ${esc(m.def)}</p>` +
            list(m, e.form, m.same, 'Same') +
            list(m, e.form, m.close, m.pos === 'n' || m.pos === 'v' ? 'More exact' : 'Close') +
            list(m, e.form, m.broader, 'Broader') +
            list(m, e.form, m.opposite, 'Opposite') +
            '</section>'
        )
      )
      .join('')
    box.innerHTML =
      `<div class="thq"><input type="search" id="thq" value="${esc(word)}" placeholder="Look up a word" aria-label="Look up a word"><button id="thx" aria-label="Close">×</button></div>` +
      `<p class="note">${can ? `Click a word to put it in place of “${esc(spot!.word)}”. Ctrl+click looks it up.` : 'Click a word to look it up.'}</p>` +
      `<div class="thb">${body || (word ? `<p class="note">Nothing found for “${esc(word)}”.</p>` : '')}</div>`
    box.hidden = false
    place()
    if (!word || typing) (box.querySelector('#thq') as HTMLInputElement).focus()
  }

  function open(): void {
    const v = host.view()
    if (!v) return
    spot = wordHere(v)
    bent = ''
    void show(spot?.word ?? '')
  }

  function use(word: string): void {
    const v = host.view()
    const s = spot
    if (!v || !s) return
    close()
    // Only if the word is still there: the text may have changed since.
    const there = textBlocks(v.state.doc).some((b) => {
      const i = b.pos.indexOf(s.from)
      return i >= 0 && b.text.slice(i, i + s.word.length) === s.word
    })
    if (!there) return host.toast('That text has changed.')
    v.dispatch(v.state.tr.insertText(matchCase(word, s.word), s.from, s.to).scrollIntoView())
    v.focus()
  }

  box.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).tagName !== 'INPUT') e.preventDefault()
  })
  box.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button')
    if (!b) return
    if (b.id === 'thx') return close()
    if (!spot || e.ctrlKey || e.metaKey || host.locked()) return void show(b.dataset.base!)
    use(b.dataset.w!)
  })
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.target as HTMLElement).id === 'thq') {
      e.preventDefault()
      void show((e.target as HTMLInputElement).value.trim())
    }
  })
  document.addEventListener('mousedown', (e) => {
    if (!box.hidden && !box.contains(e.target as Node)) close()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || box.hidden) return
    const inside = box.contains(document.activeElement)
    close()
    if (inside) host.view()?.focus()
  })
  return { open }
}
