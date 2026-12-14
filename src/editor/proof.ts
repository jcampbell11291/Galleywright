// Spelling and grammar underlines. The checking itself happens in a worker
// (see renderer/src/proof.worker.ts); this file turns its answers into
// ProseMirror decorations and keeps them in step with the text.
import type { Node as PMNode } from 'prosemirror-model'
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

export const issueKey = (l: Pick<Issue, 'kind' | 'message'>, problem: string): string => `${l.kind}|${l.message}|${problem}`

/** Underlines for a document, from cached results per paragraph text. */
export function buildDecorations(doc: PMNode, cache: Map<string, ProofLint[]>, ignored: Set<string>): DecorationSet {
  const decos: Decoration[] = []
  for (const b of textBlocks(doc)) {
    const lints = cache.get(b.text)
    if (!lints) continue
    for (const l of lints) {
      if (l.end <= l.start || l.end > b.pos.length) continue
      const problem = b.text.slice(l.start, l.end)
      if (ignored.has(issueKey(l, problem))) continue
      const from = b.pos[l.start]
      const to = b.pos[l.end - 1] + 1
      const issue: Issue = { ...l, from, to, problem }
      decos.push(Decoration.inline(from, to, { class: l.kind === 'Spelling' ? 'pf sp' : 'pf gr', 'data-pf': '' }, { issue }))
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
    this.cache.clear()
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

  private redraw(): void {
    const v = this.view()
    if (!v || !this.enabled) return
    v.dispatch(v.state.tr.setMeta(proofKey, buildDecorations(v.state.doc, this.cache, this.ignored)).setMeta('addToHistory', false))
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
      const need = [...new Set(textBlocks(doc).map((b) => b.text))].filter((t) => !this.cache.has(t))
      if (need.length) {
        const res = await this.request(need)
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
