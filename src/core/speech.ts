// Splits text into sentences to read aloud. No DOM.

export interface Sentence {
  from: number
  to: number
}

// A full stop after these doesn't end a sentence.
const ABBR = /(?:^|[\s(“"'‘])(?:Mr|Mrs|Ms|Mx|Dr|Prof|Rev|Fr|Sr|Jr|St|Mt|Ft|Lt|Sgt|Cpl|Pvt|Cpt|Capt|Col|Gen|Maj|Cmdr|Adm|Det|Insp|Supt|Ofc|Gov|Sen|Rep|Hon|No|vs|etc|e\.g|i\.e|approx|Ave|Blvd|Rd|Jan|Feb|Aug|Sept?|Oct|Nov|Dec|\p{Lu}|(?:\p{Lu}\.)+\p{Lu})\.\s*$/u
/** Speech engines stop or stumble on very long passages, so a long sentence is read in pieces. */
const LONG = 300

export function sentences(text: string, lang = 'en'): Sentence[] {
  const parts: Sentence[] = []
  for (const s of new Intl.Segmenter(lang, { granularity: 'sentence' }).segment(text)) {
    const last = parts[parts.length - 1]
    if (last && ABBR.test(text.slice(last.from, last.to))) last.to = s.index + s.segment.length
    else parts.push({ from: s.index, to: s.index + s.segment.length })
  }
  const out: Sentence[] = []
  for (const p of parts) {
    let from = p.from
    while (p.to - from > LONG) {
      const piece = text.slice(from, from + LONG)
      const at = Math.max(piece.search(/[,;:—–][^,;:—–]*$/), 0) || piece.lastIndexOf(' ')
      const cut = from + (at > 40 ? at + 1 : LONG)
      out.push({ from, to: cut })
      from = cut
    }
    out.push({ from, to: p.to })
  }
  return out
    .map((s) => {
      const t = text.slice(s.from, s.to)
      return { from: s.from + (t.length - t.trimStart().length), to: s.from + t.trimEnd().length }
    })
    .filter((s) => /[\p{L}\p{N}]/u.test(text.slice(s.from, s.to)))
}
