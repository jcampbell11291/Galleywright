// Spelling and grammar, checked on this computer by Harper (Apache-2.0,
// github.com/automattic/harper). Runs in a worker so typing never waits on it.
import { LocalLinter, SuggestionKind } from 'harper.js'
import { binaryInlined } from 'harper.js/binaryInlined'
import type { ProofIn, ProofLint, ProofOut } from '../../editor/proof'

const linter = new LocalLinter({ binary: binaryInlined })
// Rules that misfire on fiction: long sentences are a style choice, numbers are
// spelled out, and dialogue running across paragraphs leaves quotes open on purpose.
// AvoidCurses flags every swear word; Galleywright's own check (swearIssues in
// editor/proof.ts) warns only when a scene swears more than the book's limit.
const OFF = ['LongSentences', 'SpelledNumbers', 'UnclosedQuotes', 'AvoidCurses']

const ready = (async (): Promise<void> => {
  await linter.setup()
  const cfg = await linter.getLintConfig()
  for (const k of OFF) if (k in cfg) cfg[k] = false
  await linter.setLintConfig(cfg)
})()

/** Harper counts Unicode characters; JavaScript strings count UTF-16 units. */
function toUtf16(text: string): (i: number) => number {
  if (!/[\uD800-\uDBFF]/.test(text)) return (i) => i
  const map: number[] = []
  let u = 0
  for (const ch of text) {
    map.push(u)
    u += ch.length
  }
  map.push(u)
  return (i) => map[Math.min(i, map.length - 1)]
}

const post = (m: ProofOut): void => (self as unknown as Worker).postMessage(m)

self.onmessage = async (ev: MessageEvent<ProofIn>): Promise<void> => {
  const m = ev.data
  try {
    await ready
    if (m.type === 'words') {
      await linter.clearWords()
      if (m.words.length) await linter.importWords(m.words)
      post({ type: 'ready' })
      return
    }
    const results = []
    for (const it of m.items) {
      const at = toUtf16(it.text)
      const lints = await linter.lint(it.text, { language: 'plaintext' })
      const out: ProofLint[] = lints.map((l) => {
        const sp = l.span()
        return {
          start: at(sp.start),
          end: at(sp.end),
          kind: l.lint_kind(),
          message: l.message(),
          suggestions: l
            .suggestions()
            .slice(0, 5)
            .map((s) => ({ kind: s.kind() === SuggestionKind.Remove ? 'remove' : s.kind() === SuggestionKind.InsertAfter ? 'insert' : 'replace', text: s.get_replacement_text() }) as const)
        }
      })
      results.push({ key: it.key, lints: out })
    }
    post({ type: 'lints', id: m.id, results })
  } catch (e) {
    post({ type: 'error', message: String((e as Error)?.message || e) })
  }
}
