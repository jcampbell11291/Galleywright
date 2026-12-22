// Spelling and grammar underlines. The checking itself happens in a worker
// (see renderer/src/proof.worker.ts); this file turns its answers into
// ProseMirror decorations and keeps them in step with the text.
import type { Node as PMNode } from 'prosemirror-model'
import { isStruck } from './track'
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state'
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view'

export interface ProofLint {
  /** Offsets in the paragraph's text (UTF-16). */
  start: number
  end: number
  kind: string
  message: string
  suggestions: { kind: 'replace' | 'remove' | 'insert'; text: string }[]
}
export type ProofIn = { type: 'words'; words: string[] } | { type: 'lint'; id: number; items: { key: string; text: string }[] }
export type ProofOut = { type: 'ready' } | { type: 'lints'; id: number; results: { key: string; lints: ProofLint[] }[] } | { type: 'error'; message: string }

export interface Issue extends ProofLint {
  from: number
  to: number
  /** The flagged words, as they were when checked. */
  problem: string
}

export const proofKey = new PluginKey<DecorationSet>('proof')

export function proofPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: proofKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const next = tr.getMeta(proofKey) as DecorationSet | undefined
        if (next) return next
        if (!tr.docChanged) return set
        // Drop underlines inside text that was just edited; the next check redraws them.
        let mapped = set.map(tr.mapping, tr.doc)
        tr.mapping.maps.forEach((m, i) => {
          m.forEach((_a, _b, from, to) => {
            const after = tr.mapping.slice(i + 1)
            const f = after.map(from, -1)
            const t = after.map(to, 1)
            mapped = mapped.remove(mapped.find(Math.max(0, f - 1), Math.min(tr.doc.content.size, t + 1)))
          })
        })
        return mapped
      }
    },
    props: {
      decorations: (state) => proofKey.getState(state)
    }
  })
}

/** Each paragraph's plain text, with the document position of every character. */
export function textBlocks(doc: PMNode): { text: string; pos: number[] }[] {
  const out: { text: string; pos: number[] }[] = []
  doc.descendants((node, p) => {
    if (!node.isTextblock) return true
    let text = ''
    const pos: number[] = []
    node.forEach((child, off) => {
      if (isStruck(child)) return
      const start = p + 1 + off
      if (child.isText) {
        const t = child.text || ''
        text += t
        for (let i = 0; i < t.length; i++) pos.push(start + i)
      } else {
        text += ' '
        pos.push(start)
      }
    })
    if (text.trim()) out.push({ text, pos })
    return false
  })
  return out
}

/* ---------- swearing ---------- */

// Words counted as swearing. Words that are often innocent in crime fiction
// ("bloody", "prick", "Dick") are left out; "ass" and "hell" are in, as they are
// in swearing studies. Everyday speech runs about 5 swear words per 1,000
// (Timothy Jay's estimate of 0.5%), so the default limit of 10 is twice that.
const SWEAR_RE =
  /(?<![\p{L}\p{N}_'’])(?:(?:mother)?fuck\p{L}*|(?:bull|horse|dip)?shit\p{L}*|ass(?:es|holes?|hats?)?|(?:jack|dumb|bad|smart)ass(?:es)?|bitch\p{L}*|bastards?|(?:god-?)?damn\p{L}*|dammit|cunts?|piss(?:ed|es|ing|er|y)?|crap(?:py)?|hell|dickheads?|wank\p{L}*|bollocks|twats?)(?![\p{L}\p{N}_])/giu
const WORD_RE = /\p{L}[\p{L}\p{N}'’-]*/gu
/** Fewer than this many in a scene never counts as heavy, however short the scene. */
export const SWEAR_MIN = 5

export interface SwearCount {
  swears: number
  words: number
}
export function countSwearing(doc: PMNode): SwearCount {
  let swears = 0
  let words = 0
  for (const b of textBlocks(doc)) {
    words += b.text.match(WORD_RE)?.length ?? 0
    swears += b.text.match(SWEAR_RE)?.length ?? 0
  }
  return { swears, words }
}
/** True if the scene swears more than `limit` times per 1,000 words (and at least SWEAR_MIN times). */
export const heavySwearing = (c: SwearCount, limit: number): boolean => limit > 0 && c.swears >= SWEAR_MIN && (c.swears * 1000) / Math.max(1, c.words) > limit

/**
 * Swear words to flag, by paragraph text, but only when the scene as a whole is
 * over the limit. Empty when it isn't.
 */
export function swearIssues(doc: PMNode, limit: number): Map<string, ProofLint[]> {
  const out = new Map<string, ProofLint[]>()
  if (!heavySwearing(countSwearing(doc), limit)) return out
  const message = `Heavy swearing in this scene: more than ${limit} per 1,000 words, the limit set in Book setup. Everyday speech is about 5.`
  for (const b of textBlocks(doc)) {
    if (out.has(b.text)) continue
    const lints = [...b.text.matchAll(SWEAR_RE)].map((m): ProofLint => ({ start: m.index!, end: m.index! + m[0].length, kind: 'Swearing', message, suggestions: [] }))
    if (lints.length) out.set(b.text, lints)
  }
  return out
}

export const issueKey = (l: Pick<Issue, 'kind' | 'message'>, problem: string): string => `${l.kind}|${l.message}|${problem}`

/** Underlines for a document, from cached results per paragraph text. */
export function buildDecorations(doc: PMNode, cache: Map<string, ProofLint[]>, ignored: Set<string>, swearLimit = 0): DecorationSet {
  const decos: Decoration[] = []
  const swears = swearIssues(doc, swearLimit)
  for (const b of textBlocks(doc)) {
    const lints = [...(cache.get(b.text) ?? []), ...(swears.get(b.text) ?? [])]
    if (!lints.length) continue
    for (const l of lints) {
      if (l.end <= l.start || l.end > b.pos.length) continue
      const problem = b.text.slice(l.start, l.end)
      if (ignored.has(issueKey(l, problem))) continue
      const from = b.pos[l.start]
      const to = b.pos[l.end - 1] + 1
      const issue: Issue = { ...l, from, to, problem }
      decos.push(Decoration.inline(from, to, { class: l.kind === 'Spelling' ? 'pf sp' : l.kind === 'Swearing' ? 'pf sw' : 'pf gr', 'data-pf': '' }, { issue }))
    }
  }
  return DecorationSet.create(doc, decos)
}

export function issueAt(state: EditorState, pos: number): Issue | null {
  const set = proofKey.getState(state)
  const hit = set?.find(pos, pos, (spec) => !!spec.issue)
  if (!hit?.length) return null
  const d = hit[0]
  return { ...(d.spec.issue as Issue), from: d.from, to: d.to }
}

/**
 * Runs checks after a pause in typing. Results are cached by paragraph text,
 * so only edited paragraphs go back to the worker.
 */
export class Proofer {
  enabled = true
  /** Swearing limit per 1,000 words for the open book (0 = off). */
  swearLimit: () => number = () => 0
  private cache = new Map<string, ProofLint[]>()
  private ignored = new Set<string>()
  private pending = new Map<number, (r: { key: string; lints: ProofLint[] }[]) => void>()
  private seq = 0
  private timer = 0
  private running = false
  onError: (msg: string) => void = () => {}

  constructor(
    private worker: { postMessage(m: ProofIn): void; onmessage: ((ev: MessageEvent<ProofOut>) => void) | null },
    private view: () => EditorView | null
  ) {
    worker.onmessage = (ev): void => {
      const m = ev.data
      if (m.type === 'lints') {
        this.pending.get(m.id)?.(m.results)
        this.pending.delete(m.id)
      } else if (m.type === 'error') {
        this.onError(m.message)
        for (const r of this.pending.values()) r([])
        this.pending.clear()
      } else if (m.type === 'ready') this.schedule(10)
    }
  }

  /** Words the checker should accept: glossary names and the book's own dictionary. */
  setWords(words: string[]): void {
    // A new cache, so results still on their way from before these words can't land in it (see run).
    this.cache = new Map()
    this.worker.postMessage({ type: 'words', words: [...new Set(words.filter(Boolean))] })
  }

  ignore(issue: Issue): void {
    this.ignored.add(issueKey(issue, issue.problem))
    this.redraw()
  }

  setEnabled(on: boolean): void {
    this.enabled = on
    if (on) this.schedule(10)
    else this.clear()
  }

  clear(): void {
    const v = this.view()
    if (v) v.dispatch(v.state.tr.setMeta(proofKey, DecorationSet.empty).setMeta('addToHistory', false))
  }

  schedule(ms = 700): void {
    clearTimeout(this.timer)
    if (this.enabled) this.timer = window.setTimeout(() => void this.run(), ms)
  }

  redraw(): void {
    const v = this.view()
    if (!v || !this.enabled) return
    v.dispatch(v.state.tr.setMeta(proofKey, buildDecorations(v.state.doc, this.cache, this.ignored, this.swearLimit())).setMeta('addToHistory', false))
  }

  private request(texts: string[]): Promise<{ key: string; lints: ProofLint[] }[]> {
    const id = ++this.seq
    return new Promise((resolve) => {
      this.pending.set(id, resolve)
      this.worker.postMessage({ type: 'lint', id, items: texts.map((t) => ({ key: t, text: t })) })
    })
  }

  async run(): Promise<void> {
    const v = this.view()
    if (!v || !this.enabled) return
    if (this.running) return this.schedule(300)
    this.running = true
    try {
      const doc = v.state.doc
      const cache = this.cache
      const need = [...new Set(textBlocks(doc).map((b) => b.text))].filter((t) => !this.cache.has(t))
      if (need.length) {
        const res = await this.request(need)
        if (this.cache !== cache) return this.schedule(10)
        for (const r of res) this.cache.set(r.key, r.lints)
        if (this.cache.size > 5000) this.cache = new Map([...this.cache].slice(-2500))
      }
      if (this.view() !== v || v.state.doc !== doc) return this.schedule(300)
      this.redraw()
    } finally {
      this.running = false
    }
  }
}
