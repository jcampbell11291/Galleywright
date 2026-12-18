// Spaces at the edges of bold, italic, underline, strike and small caps:
// written outside the markers, and left out when a mark is switched off.
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state'
import { describe, expect, it } from 'vitest'
import type { DocJSON } from '../../src/core/model'
import { readDoc, schema, toggle } from '../../src/editor/editor'
import { docToMarkup, markupToDoc } from '../../src/editor/textops'

type Run = [string, ...string[]]
const para = (...runs: Run[]): DocJSON => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: runs.map(([text, ...marks]) =>
        text === '\n' ? { type: 'hard_break' } : { type: 'text', text, marks: marks.length ? marks.map((type) => ({ type })) : undefined }
      )
    }
  ]
})

const MARKS: [string, string, string][] = [
  ['em', '*', '*'],
  ['strong', '**', '**'],
  ['strike', '~~', '~~'],
  ['underline', '<u>', '</u>'],
  ['smallcaps', '<sc>', '</sc>']
]

describe('boundary spaces in markup', () => {
  it('moves a trailing space out of an italic run (the reported cases)', () => {
    expect(docToMarkup(para(['What the hell? ', 'em'], ['I knew I locked it up last night.']))).toBe(
      '*What the hell?* I knew I locked it up last night.'
    )
    expect(docToMarkup(para(['fire ', 'em'], ['at him']))).toBe('*fire* at him')
    expect(docToMarkup(para(['Not now. ', 'em'], ['Méndez didn’t notice.']))).toBe('*Not now.* Méndez didn’t notice.')
  })

  for (const [mark, open, close] of MARKS) {
    it(`does the same for ${mark}, at both ends`, () => {
      expect(docToMarkup(para(['a'], [' b c ', mark], ['d']))).toBe(`a ${open}b c${close} d`)
      expect(docToMarkup(para(['  b  ', mark]))).toBe(`  ${open}b${close}  `)
    })
  }

  it('keeps a marked space between two marked words', () => {
    expect(docToMarkup(para(['one', 'em'], [' ', 'em'], ['two', 'em']))).toBe('*one two*')
    expect(docToMarkup(para(['one two', 'underline']))).toBe('<u>one two</u>')
  })

  it('never adds a mark to a space that had none', () => {
    expect(docToMarkup(para(['one', 'em'], [' '], ['two', 'em']))).toBe('*one* *two*')
  })

  it('treats a line break as an edge', () => {
    expect(docToMarkup(para(['end ', 'em'], ['\n'], [' start', 'em']))).toBe('*end* \n *start*')
  })

  it('a run of only spaces loses the mark', () => {
    expect(docToMarkup(para(['a'], ['   ', 'strong'], ['b']))).toBe('a   b')
  })

  it('handles nested marks', () => {
    // The space is bold on both sides, so it stays bold; italic ends at the word.
    expect(docToMarkup(para(['both ', 'strong', 'em'], ['bold', 'strong']))).toBe('***both* bold**')
    expect(docToMarkup(para(['both ', 'strong', 'em'], ['plain']))).toBe('***both*** plain')
  })

  it('reads back to the same words with the space unmarked', () => {
    const md = docToMarkup(para(['What the hell? ', 'em'], ['I knew']))
    const p = readDoc(markupToDoc(md)).doc.child(0)
    expect(p.textContent).toBe('What the hell? I knew')
    expect(p.child(0).text).toBe('What the hell?')
    expect(p.child(0).marks.map((m) => m.type.name)).toEqual(['em'])
    expect(p.child(1).marks).toEqual([])
  })
})

describe('turning a mark on and off in the editor', () => {
  const run = (state: EditorState, cmd: ReturnType<typeof toggle>): EditorState => {
    let next = state
    cmd(state, (tr: Transaction) => (next = state.apply(tr)))
    return next
  }
  const stateAt = (json: DocJSON, from: number, to = from): EditorState => {
    const s = EditorState.create({ schema, doc: readDoc(json).doc })
    return s.apply(s.tr.setSelection(TextSelection.create(s.doc, from, to)))
  }

  for (const [mark] of MARKS) {
    it(`leaves out spaces at the ends of a selection (${mark})`, () => {
      // " Not now. " selected, positions 1..11 in "x Not now. y"
      const s = run(stateAt(para(['x Not now. y']), 2, 12), toggle(mark as 'em'))
      expect(docToMarkup(s.doc.toJSON() as DocJSON)).toBe(docToMarkup(para(['x '], ['Not now.', mark], [' y'])))
      const p = s.doc.child(0)
      expect(p.child(1).text).toBe('Not now.')
    })

    it(`switching ${mark} off after a typed space unmarks that space`, () => {
      // Typed with the mark on: "Not now. " — cursor at the end.
      let s = stateAt(para(['Not now. ', mark]), 10)
      s = run(s, toggle(mark as 'em'))
      const p = s.doc.child(0)
      expect(p.child(0).text).toBe('Not now.')
      expect(p.child(1).text).toBe(' ')
      expect(p.child(1).marks).toEqual([])
      // And what is typed next is plain.
      s = s.apply(s.tr.insertText('M'))
      expect(s.doc.child(0).lastChild!.marks).toEqual([])
      expect(s.doc.child(0).textContent).toBe('Not now. M')
    })
  }

  it('switching a mark off after a word behaves as before', () => {
    let s = run(stateAt(para(['Not now', 'em']), 8), toggle('em'))
    expect(s.doc.child(0).child(0).marks.map((m) => m.type.name)).toEqual(['em'])
    s = s.apply(s.tr.insertText('!'))
    expect(s.doc.child(0).lastChild!.text).toBe('!')
    expect(s.doc.child(0).lastChild!.marks).toEqual([])
  })

  it('switching a mark on after a space does not touch the space', () => {
    const s = run(stateAt(para(['Not now. ']), 10), toggle('em'))
    expect(s.doc.child(0).child(0).marks).toEqual([])
    expect(s.storedMarks?.map((m) => m.type.name)).toEqual(['em'])
  })
})
