// Read aloud: the computer's own voices read the scene from the cursor, one
// sentence at a time, and go on into the next scene. The sentence and the word
// being read are highlighted. Only voices installed on this computer are
// offered, so the text never leaves it.
import type { Node as PMNode } from 'prosemirror-model'
import { Plugin, PluginKey } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { EditorView } from 'prosemirror-view'
import { sentences } from '../../core/speech'
import { textBlocks } from '../../editor/proof'

interface Range {
  from: number
  to: number
}
interface SpeakState {
  say: Range | null
  word: Range | null
}
const speakKey = new PluginKey<SpeakState>('speak')
/** Shows what is being read, and follows it when the text is edited meanwhile. */
export function speakPlugin(): Plugin<SpeakState> {
  return new Plugin<SpeakState>({
    key: speakKey,
    state: {
      init: () => ({ say: null, word: null }),
      apply(tr, st) {
        const m = tr.getMeta(speakKey) as Partial<SpeakState> | undefined
        const next = m ? { ...st, ...m } : st
        if (!tr.docChanged || m || !next.say) return next
        const map = (r: Range | null): Range | null => r && { from: tr.mapping.map(r.from, 1), to: tr.mapping.map(r.to, -1) }
        return { say: map(next.say), word: map(next.word) }
      }
    },
    props: {
      decorations(state) {
        const st = speakKey.getState(state)
        if (!st?.say) return null
        const d = [Decoration.inline(st.say.from, st.say.to, { class: 'spk' })]
        if (st.word && st.word.to > st.word.from) d.push(Decoration.inline(st.word.from, st.word.to, { class: 'spkw' }))
        return DecorationSet.create(state.doc, d)
      }
    }
  })
}

interface Piece extends Range {
  text: string
  /** Where each character is in the document. */
  pos: number[]
}
/** Every sentence of a scene in order, as it reads: without what tracked changes strike out. */
export function pieces(doc: PMNode): Piece[] {
  return textBlocks(doc).flatMap((b) =>
    sentences(b.text).map((s) => {
      const pos = b.pos.slice(s.from, s.to)
      return { text: b.text.slice(s.from, s.to), pos, from: pos[0], to: pos[pos.length - 1] + 1 }
    })
  )
}

export interface SpeakHost {
  view(): EditorView | null
  scene(): string
  /** Open the next scene there is something to read in; false at the end of the book. */
  nextScene(): boolean
  toast(msg: string): void
  esc(s: string): string
}

const RATES = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]

export function initSpeak(host: SpeakHost) {
  const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T
  const bar = $('#spkbar')
  const synth = (): SpeechSynthesis => window.speechSynthesis
  let prefs: { voice: string; rate: number } = { voice: '', rate: 1 }
  try {
    const p = JSON.parse(localStorage.getItem('galley:speech') || '{}')
    prefs = { voice: String(p.voice || ''), rate: RATES.includes(p.rate) ? p.rate : 1 }
  } catch {
    /* the defaults */
  }
  const keep = (): void => localStorage.setItem('galley:speech', JSON.stringify(prefs))

  let on = false
  let paused = false
  /** The scene being read. If another one is opened by hand, reading stops. */
  let scene = ''
  /** With a selection, read only that far. */
  let until = -1
  /** Counts utterances, so a late event from one already cut off is ignored. */
  let turn = 0
  // Held here because Chromium can otherwise drop an utterance, and its events, before it has finished.
  let now: SpeechSynthesisUtterance | null = null

  const voices = (): SpeechSynthesisVoice[] => {
    const all = synth().getVoices().filter((v) => v.localService)
    const lang = (navigator.language || 'en').slice(0, 2)
    const near = (v: SpeechSynthesisVoice): number => (v.lang.startsWith(navigator.language) ? 0 : v.lang.startsWith(lang) ? 1 : v.lang.startsWith('en') ? 2 : 3)
    return all.sort((a, b) => near(a) - near(b) || a.name.localeCompare(b.name))
  }
  const voice = (): SpeechSynthesisVoice | undefined => voices().find((v) => v.voiceURI === prefs.voice) || voices()[0]

  function syncBar(): void {
    bar.hidden = !on
    $('#bread').classList.toggle('on', on)
    $('#spkplay').textContent = paused ? '▶' : '❚❚'
    $('#spkplay').setAttribute('aria-label', paused ? 'Go on reading' : 'Pause')
    $('#spkplay').title = paused ? 'Go on reading (F8)' : 'Pause (F8)'
    const cur = voice()
    $('#spkvoice').innerHTML = voices()
      .map((v) => `<option value="${host.esc(v.voiceURI)}"${v === cur || v.voiceURI === cur?.voiceURI ? ' selected' : ''}>${host.esc(v.name.replace(/^Microsoft /, '').replace(/ - .*$/, ''))}</option>`)
      .join('')
    $<HTMLSelectElement>('#spkrate').innerHTML = RATES.map((r) => `<option value="${r}"${r === prefs.rate ? ' selected' : ''}>${r}×</option>`).join('')
  }
  function mark(st: Partial<SpeakState>): void {
    const v = host.view()
    if (v && speakKey.getState(v.state)) v.dispatch(v.state.tr.setMeta(speakKey, st).setMeta('addToHistory', false))
  }
  /** Keep the sentence being read in sight, without moving the cursor. */
  function follow(pos: number): void {
    const v = host.view()
    const box = $('.writer')
    if (!v || !box.offsetHeight) return
    const r = v.coordsAtPos(pos)
    const b = box.getBoundingClientRect()
    if (r.top < b.top + 60 || r.bottom > b.bottom - 120) box.scrollTo({ top: box.scrollTop + r.top - b.top - b.height / 3, behavior: 'smooth' })
  }

  function say(p: Piece, partFrom = p.from): void {
    const v = voice()
    if (!v) return stop()
    turn++
    const me = turn
    const skip = Math.max(0, p.pos.findIndex((x) => x >= partFrom))
    const stopAt = until >= 0 && until < p.to ? p.pos.findIndex((x) => x >= until) : p.text.length
    const u = new SpeechSynthesisUtterance(p.text.slice(skip, stopAt))
    now = u
    u.voice = v
    u.lang = v.lang
    u.rate = prefs.rate
    u.onboundary = (e) => {
      if (me !== turn || (e.name && e.name !== 'word')) return
      // Only where the sentence hasn't been edited since it was started.
      const st = host.view() && speakKey.getState(host.view()!.state)
      if (!st?.say || st.say.from !== p.from || st.say.to !== p.to) return
      const at = skip + e.charIndex
      const w = /^[^\s—–]+/.exec(p.text.slice(at))?.[0].replace(/[^\p{L}\p{N}]+$/u, '') || ''
      if (w) mark({ word: { from: p.pos[at], to: p.pos[at + w.length - 1] + 1 } })
    }
    u.onend = () => {
      if (me === turn) next()
    }
    u.onerror = (e) => {
      if (me !== turn) return
      stop()
      host.toast(`The voice stopped (${e.error}). Try another voice.`)
    }
    mark({ say: { from: p.from, to: p.to }, word: null })
    follow(p.from)
    synth().cancel()
    // Stepping while paused reads on from there.
    if (paused) synth().resume()
    paused = false
    synth().speak(u)
    syncPlay()
  }
  const syncPlay = (): void => {
    $('#spkplay').textContent = paused ? '▶' : '❚❚'
  }

  /** Go on after the sentence just read, wherever editing has moved it. */
  function next(): void {
    const v = host.view()
    if (!on || !v) return
    if (host.scene() !== scene) return stop()
    const end = speakKey.getState(v.state)?.say?.to ?? 0
    const p = pieces(v.state.doc).find((x) => x.from >= end)
    if (until >= 0 && (!p || p.from >= until)) return stop()
    if (p) return say(p)
    mark({ say: null, word: null })
    if (!host.nextScene()) {
      stop()
      return host.toast('That was the end of the book.')
    }
    scene = host.scene()
    const first = pieces(host.view()!.state.doc)[0]
    if (first) say(first)
    else next()
  }
  function step(dir: 1 | -1): void {
    const v = host.view()
    if (!on || !v) return
    if (dir > 0) return next()
    const from = speakKey.getState(v.state)?.say?.from ?? 0
    const all = pieces(v.state.doc)
    const p = [...all].reverse().find((x) => x.to <= from) || all[0]
    if (p) say(p)
  }

  function start(): void {
    const v = host.view()
    if (!v) return
    if (!voices().length) {
      // The list loads a moment after the app starts.
      synth().addEventListener('voiceschanged', () => !on && voices().length && start(), { once: true })
      window.setTimeout(() => {
        if (!on) host.toast('No voices found on this computer. In Windows, add one under Settings → Time & language → Speech → Add voices, then restart Galleywright.')
      }, 1500)
      return
    }
    const { from, to } = v.state.selection
    const all = pieces(v.state.doc)
    until = to > from ? to : -1
    // From the selection exactly; from the cursor, the start of its sentence.
    const p = all.find((x) => x.to > from)
    on = true
    paused = false
    scene = host.scene()
    syncBar()
    if (p && (until < 0 || p.from < until)) say(p, until >= 0 ? Math.max(p.from, from) : p.from)
    else if (until >= 0) stop()
    else {
      // The cursor is at the very end: start this scene over, or go on if it is empty.
      if (all.length) say(all[0])
      else next()
    }
  }
  function stop(): void {
    turn++
    now = null
    if (on) synth().cancel()
    on = false
    paused = false
    mark({ say: null, word: null })
    syncBar()
  }
  function toggle(): void {
    if (!on) return start()
    paused = !paused
    if (paused) synth().pause()
    else synth().resume()
    syncBar()
  }

  bar.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).tagName !== 'SELECT') e.preventDefault()
  })
  $('#bread').addEventListener('click', () => (on ? stop() : start()))
  $('#spkplay').addEventListener('click', toggle)
  $('#spkprev').addEventListener('click', () => step(-1))
  $('#spknext').addEventListener('click', () => step(1))
  $('#spkstop').addEventListener('click', stop)
  // A new voice or speed starts the sentence again with it.
  const again = (): void => {
    keep()
    const v = host.view()
    const at = v && speakKey.getState(v.state)?.say?.from
    const p = v && at != null ? pieces(v.state.doc).find((x) => x.from >= at) : undefined
    if (on && p) say(p)
  }
  $('#spkvoice').addEventListener('change', (e) => ((prefs.voice = (e.target as HTMLSelectElement).value), again()))
  $('#spkrate').addEventListener('change', (e) => ((prefs.rate = +(e.target as HTMLSelectElement).value), again()))
  window.addEventListener('beforeunload', () => synth()?.cancel())

  return { toggle, stop, reading: () => on, holding: () => now }
}
