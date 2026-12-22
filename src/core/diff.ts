// Compare two versions of a scene: which paragraphs changed, and within a
// changed paragraph which words. Myers' O(ND) algorithm, so similar texts
// (the usual case for a snapshot) compare quickly however long they are.

export type Op<T> = { op: '=' | '+' | '-'; items: T[] }

/** Texts with more differences than this are shown as replaced whole: a finer comparison would be unreadable, and its cost grows with the square of this. */
const MAX_EDITS = 3000

export function diff<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean = (x, y) => x === y): Op<T>[] {
  // What the two start and end with in common needs no search.
  let s = 0
  while (s < a.length && s < b.length && eq(a[s], b[s])) s++
  let e = 0
  while (e < a.length - s && e < b.length - s && eq(a[a.length - 1 - e], b[b.length - 1 - e])) e++
  const mid = search(a.slice(s, a.length - e), b.slice(s, b.length - e), eq)
  const out: Op<T>[] = []
  const add = (o: Op<T>): void => {
    if (!o.items.length) return
    const last = out[out.length - 1]
    if (last?.op === o.op) last.items = last.items.concat(o.items)
    else out.push(o)
  }
  add({ op: '=', items: a.slice(0, s) })
  mid.forEach(add)
  add({ op: '=', items: a.slice(a.length - e) })
  return out
}

function search<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): Op<T>[] {
  if (!a.length || !b.length) return [{ op: '-', items: a }, { op: '+', items: b }]
  const n = a.length
  const m = b.length
  const max = Math.min(n + m, MAX_EDITS)
  const off = max + 1
  const v = new Int32Array(2 * max + 3)
  // Before each step, only the diagonals the steps so far have reached: trace[d][k + d + 1].
  const trace: Int32Array[] = []
  let done = false
  for (let d = 0; d <= max && !done; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && eq(a[x], b[y])) (x++, y++)
      v[off + k] = x
      if (x >= n && y >= m) {
        done = true
        break
      }
    }
  }
  if (!done) return [{ op: '-', items: a }, { op: '+', items: b }]
  // Walk back through the saved frontiers to recover the edit script.
  const rev: { op: '=' | '+' | '-'; item: T }[] = []
  let x = n
  let y = m
  for (let d = trace.length - 1; d > 0; d--) {
    const vv = trace[d]
    const k = x - y
    const down = k === -d || (k !== d && vv[d + k] < vv[d + k + 2])
    const pk = down ? k + 1 : k - 1
    const px = vv[d + pk + 1]
    const py = px - pk
    while (x > px && y > py) rev.push({ op: '=', item: a[--x] }), y--
    if (down) rev.push({ op: '+', item: b[--y] })
    else rev.push({ op: '-', item: a[--x] })
  }
  while (x > 0 && y > 0) rev.push({ op: '=', item: a[--x] }), y--
  const out: Op<T>[] = []
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i]
    const last = out[out.length - 1]
    if (last && last.op === r.op) last.items.push(r.item)
    else out.push({ op: r.op, items: [r.item] })
  }
  return out
}

/** Words and the spaces between them, so joining the tokens gives the text back. */
export const tokens = (s: string): string[] => s.match(/\s+|[^\s]+/g) || []

export type ParaDiff =
  | { kind: 'same'; text: string }
  | { kind: 'added'; text: string }
  | { kind: 'removed'; text: string }
  | { kind: 'changed'; parts: Op<string>[] }

/**
 * Paragraph-by-paragraph comparison of an old and a new text. Where paragraphs
 * were replaced one for one, the words that changed inside them are marked.
 */
export function compareParas(oldParas: string[], newParas: string[]): ParaDiff[] {
  const out: ParaDiff[] = []
  const ops = diff(oldParas, newParas)
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i]
    if (o.op === '=') {
      for (const t of o.items) out.push({ kind: 'same', text: t })
      continue
    }
    // A removal followed by an addition: pair the paragraphs up and diff their words.
    const next = ops[i + 1]
    if (o.op === '-' && next?.op === '+') {
      const rm = o.items
      const ad = next.items
      const pairs = Math.min(rm.length, ad.length)
      for (let j = 0; j < pairs; j++) out.push({ kind: 'changed', parts: diff(tokens(rm[j]), tokens(ad[j])) })
      for (let j = pairs; j < rm.length; j++) out.push({ kind: 'removed', text: rm[j] })
      for (let j = pairs; j < ad.length; j++) out.push({ kind: 'added', text: ad[j] })
      i++
      continue
    }
    for (const t of o.items) out.push({ kind: o.op === '+' ? 'added' : 'removed', text: t })
  }
  return out
}

/** Counts for a summary line: words added and removed. */
export function diffStats(d: ParaDiff[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  const words = (s: string): number => (s.match(/\S+/g) || []).length
  for (const p of d) {
    if (p.kind === 'added') added += words(p.text)
    else if (p.kind === 'removed') removed += words(p.text)
    else if (p.kind === 'changed')
      for (const part of p.parts) {
        if (part.op === '+') added += words(part.items.join(''))
        if (part.op === '-') removed += words(part.items.join(''))
      }
  }
  return { added, removed }
}
