// Read aloud: how text is cut into sentences, and where each is in the scene.
import { Node as PMNode } from 'prosemirror-model'
import { describe, expect, it } from 'vitest'
import { sentences } from '../../src/core/speech'
import { schema } from '../../src/editor/editor'
import { markupToDoc } from '../../src/editor/textops'
import { pieces } from '../../src/renderer/src/speak'

const cut = (t: string): string[] => sentences(t).map((s) => t.slice(s.from, s.to))

describe('sentences to read', () => {
  it('end at full stops, but not after titles, ranks and initials', () => {
    expect(cut('Dr. Hawk met Sgt. Nowak on E St. at noon. “Late,” J. R. Cole said.  “Again?”')).toEqual(['Dr. Hawk met Sgt. Nowak on E St. at noon.', '“Late,” J. R. Cole said.', '“Again?”'])
    expect(cut('He ran! Why? Nobody knew…')).toEqual(['He ran!', 'Why?', 'Nobody knew…'])
  })
  it('are cut up when very long, and lines with nothing to say are skipped', () => {
    const long = Array.from({ length: 60 }, (_x, i) => `clause number ${i}`).join(', ') + '.'
    const parts = cut(long)
    expect(parts.length).toBeGreaterThan(2)
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(300)
    expect(parts.join(' ')).toBe(long)
    expect(cut('* * *')).toEqual([])
    expect(cut('')).toEqual([])
  })
  it('know their place in the scene', () => {
    const doc = PMNode.fromJSON(schema, markupToDoc('One *two*. Three.\n\n## Four'))
    const p = pieces(doc)
    expect(p.map((x) => x.text)).toEqual(['One two.', 'Three.', 'Four'])
    for (const x of p) expect(doc.textBetween(x.from, x.to)).toBe(x.text)
  })
})
