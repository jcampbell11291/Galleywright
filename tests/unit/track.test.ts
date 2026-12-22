// Track changes: whatever the edit, accepting gives the edited text and
// rejecting gives the text from before.
import { baseKeymap } from 'prosemirror-commands'
import { Fragment, Node as PMNode, Slice } from 'prosemirror-model'
import { AllSelection, EditorState, NodeSelection, TextSelection, type Command, type Transaction } from 'prosemirror-state'
import { describe, expect, it } from 'vitest'
import { countWords, docText, newProject, type DocJSON } from '../../src/core/model'
import { changesIn, hasChanges, resolveDoc } from '../../src/core/track'
import { insertPageBreak, readDoc, schema, setBlock } from '../../src/editor/editor'
import { replaceAllIn, searchDoc } from '../../src/editor/find'
import { commentQuotes, docToMarkup, findAll, markComment, markupToDoc, replaceText } from '../../src/editor/textops'
import { plainSlice, rewriteTracked, trackTransaction } from '../../src/editor/track'
import { bookBlocks } from '../../src/layout/blocks'

const P = (json: DocJSON): PMNode => PMNode.fromJSON(schema, json)
const norm = (d: PMNode): string => docToMarkup(d.toJSON() as DocJSON)
const open = (m: string): EditorState => EditorState.create({ schema, doc: P(markupToDoc(m)) })
const accept = (s: EditorState): string => norm(P(resolveDoc(s.doc.toJSON() as DocJSON, true).doc))
const reject = (s: EditorState): string => norm(P(resolveDoc(s.doc.toJSON() as DocJSON, false).doc))
/** Apply an edit, tracked. */
const edit = (s: EditorState, fn: (tr: Transaction) => unknown, by = 'me'): EditorState => {
  const tr = s.tr
  fn(tr)
  return s.apply(trackTransaction(s, tr, by))
}
const run = (s: EditorState, cmd: Command, by: string | null = 'me'): EditorState => {
  let out = s
  cmd(s, (tr) => (out = s.apply(trackTransaction(s, tr, by))))
  return out
}
const sel = (s: EditorState, from: number, to = from): EditorState => s.apply(s.tr.setSelection(TextSelection.create(s.doc, from, to)))
const type = (s: EditorState, text: string): EditorState => [...text].reduce((st, c) => edit(st, (tr) => tr.insertText(c)), s)
const kinds = (s: EditorState): string[] => changesIn(s.doc.toJSON() as DocJSON).map((c) => `${c.kind}:${c.text}`)

describe('tracked edits', () => {
  it('marks typing as one insertion', () => {
    const s = type(sel(open('Hawk ran.'), 5), ' never')
    expect(kinds(s)).toEqual(['ins: never'])
    expect(accept(s)).toBe('Hawk never ran.')
    expect(reject(s)).toBe('Hawk ran.')
    expect(s.selection.from).toBe(11)
  })

  it('keeps a new note selected while its words are typed', () => {
    const note = (s: EditorState, text: string, from: number, to = from): EditorState =>
      edit(s, (tr) => {
        tr.replaceWith(from, to, schema.nodes.note.create({ text }))
        tr.setSelection(NodeSelection.create(tr.doc, from))
      })
    // Once with a change earlier in the paragraph, which moves everything after it.
    for (const start of [sel(open('Hawk ran.'), 5), sel(type(sel(open('Hawk ran.'), 1), 'So '), 8)]) {
      const at = start.selection.from
      let s = note(start, '', at)
      for (const text of ['A', 'A n']) {
        expect(s.selection).toBeInstanceOf(NodeSelection)
        expect(s.selection.from).toBe(at)
        const tr = s.tr.setNodeMarkup(at, null, { text })
        tr.setSelection(NodeSelection.create(tr.doc, at))
        s = s.apply(trackTransaction(s, tr, 'me'))
      }
      expect((s.selection as NodeSelection).node.attrs.text).toBe('A n')
    }
  })

  it('keeps deleted words, and really deletes words just added', () => {
    let s = sel(open('Hawk ran home.'), 9)
    // Backspace over "ran", one letter at a time: the caret moves left past each struck letter.
    for (let i = 0; i < 3; i++) s = edit(s, (tr) => tr.delete(s.selection.from - 1, s.selection.from))
    expect(kinds(s)).toEqual(['del:ran'])
    expect(s.selection.from).toBe(6)
    s = type(s, 'walks')
    expect(kinds(s)).toEqual(['ins:walks', 'del:ran'])
    s = edit(s, (tr) => tr.delete(s.selection.from - 1, s.selection.from))
    expect(accept(s)).toBe('Hawk walk home.')
    expect(reject(s)).toBe('Hawk ran home.')
    // Delete (forwards) puts the caret after the struck letter.
    s = sel(open('abc'), 1)
    s = edit(s, (tr) => tr.delete(1, 2))
    expect(s.selection.from).toBe(2)
    s = edit(s, (tr) => tr.delete(2, 3))
    expect(accept(s)).toBe('c')
  })

  it('types over a selection: old words struck, new ones after them', () => {
    let s = sel(open('Hawk ran home.'), 6, 9)
    s = edit(s, (tr) => tr.insertText('w'))
    s = type(s, 'alked')
    expect(kinds(s)).toEqual(['del:ran', 'ins:walked'])
    expect(accept(s)).toBe('Hawk walked home.')
  })

  it('tracks new and removed paragraph breaks', () => {
    let s = run(sel(open('One two.'), 4), baseKeymap.Enter)
    expect(kinds(s)).toEqual(['ins:\n'])
    expect(accept(s)).toBe('One\n\n\\ two.'.replace('\\', ''))
    expect(reject(s)).toBe('One two.')
    // Backspace takes a break just added straight out again.
    s = run(s, baseKeymap.Backspace)
    expect(hasChanges(s.doc.toJSON() as DocJSON)).toBe(false)
    expect(s.doc.childCount).toBe(1)
    s = run(sel(open('One\n\n## Two'), 6), baseKeymap.Backspace)
    expect(kinds(s)).toEqual(['del:\n'])
    expect(accept(s)).toBe('OneTwo')
    expect(reject(s)).toBe('One\n\n## Two')
    expect(s.selection.from).toBe(4)
  })

  it('handles page breaks, select-all and pasted paragraphs', () => {
    let s = run(sel(open('One\n\nTwo'), 4), (st, d) => insertPageBreak(st, d))
    expect(accept(s)).toContain('[page break]')
    expect(reject(s)).toBe('One\n\nTwo')
    s = open('One\n\n[page break]\n\nTwo')
    s = edit(s.apply(s.tr.setSelection(new AllSelection(s.doc))), (tr) => tr.deleteSelection())
    expect(accept(s)).toBe('')
    expect(reject(s)).toBe('One\n\n[page break]\n\nTwo')
    s = edit(sel(open('One two.'), 5), (tr) => tr.replaceSelection(new Slice(P(markupToDoc('A\n\n> B\n\nC')).content, 1, 1)))
    expect(accept(s)).toBe('One A\n\n> B\n\nCtwo.')
    expect(reject(s)).toBe('One two.')
  })

  it('keeps a tracked break when the paragraph’s style changes, and leaves note and picture edits alone', () => {
    let s = run(sel(open('One two.'), 4), baseKeymap.Enter)
    s = run(s, setBlock('h2'))
    expect(accept(s)).toBe('One\n\n##  two.')
    expect(reject(s)).toBe('One two.')
    s = open('A[^x] b')
    s = edit(s, (tr) => tr.setNodeMarkup(2, undefined, { text: 'y' }))
    expect(kinds(s)).toEqual([])
    expect(accept(s)).toBe('A[^y] b')
  })

  it('never lets new words be struck out, with tracking off', () => {
    let s = edit(open('Hawk ran home.'), (tr) => tr.delete(6, 9))
    const tr = s.tr.insertText('x', 7)
    s = s.apply(trackTransaction(s, tr, null))
    expect(accept(s)).toBe('Hawk x home.')
  })

  it('accepts or rejects one change at a time', () => {
    let s = edit(open('Hawk ran home.'), (tr) => tr.insertText('walked', 6, 9))
    s = edit(s, (tr) => tr.insertText('Then ', 1))
    const json = s.doc.toJSON() as DocJSON
    const [first, second] = changesIn(json)
    expect(first.text).toBe('Then ')
    const one = resolveDoc(json, true, (a, b) => a >= first.from && b <= first.to).doc
    expect(changesIn(one).map((c) => c.text)).toEqual(['ran', 'walked'])
    expect(second.kind).toBe('del')
    expect(docText(resolveDoc(one, false).doc)).toBe('Then Hawk ran home.')
  })

  it('holds for any run of random edits', () => {
    let seed = 7
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 400; round++) {
      const src = ['One *two* three.', '## Head', '[page break]', '> Quote here', 'Last one[^n].', '[bullet] Item'].filter(() => rnd(3)).join('\n\n') || 'Only.'
      let live = open(src)
      // The same edits without tracking, on the text as it reads.
      let plain = live
      const log: string[] = [src]
      for (let k = 0; k < 6; k++) {
        const map = readable(live.doc)
        const n = map.length
        if (n < 2) break
        let a = rnd(n)
        let b = rnd(5) ? Math.min(n - 1, a + rnd(9)) : rnd(n)
        if (a > b) [a, b] = [b, a]
        const what = rnd(5)
        const text = ['x', 'yes no', ''][rnd(3)]
        const by = rnd(2) ? 'me' : 'Claude'
        log.push(`${what} ${a}-${b} ${JSON.stringify(text)} ${by}`)
        const act = (s: EditorState, from: number, to: number, t: (s: EditorState, tr: Transaction) => Transaction): EditorState | null => {
          let tr: Transaction
          try {
            const st = sel(s, from, to)
            tr = st.tr
            if (what === 0) tr.split(from)
            else if (what === 1) tr.replaceSelection(new Slice(Fragment.from([schema.node('paragraph', null, schema.text('P')), schema.node('paragraph', null, schema.text('Q'))]), 1, 1))
            else if (text) tr.insertText(text)
            else tr.deleteSelection()
            return st.apply(t(st, tr))
          } catch {
            return null
          }
        }
        const p2 = act(plain, readable(plain.doc)[a], readable(plain.doc)[b], (_s, tr) => tr)
        if (!p2 || readable(plain.doc).length !== n) break
        const l2 = act(live, map[a], map[b], (s, tr) => trackTransaction(s, tr, by))!
        expect(l2, log.join('\n')).toBeTruthy()
        l2.doc.check()
        plain = p2
        live = l2
        expect(reject(live), 'reject\n' + log.join('\n')).toBe(norm(P(markupToDoc(src))))
        // A paragraph emptied and joined takes the style of the one that joins it, and words typed beside struck-out ones may pick up different formatting; the words are the same.
        expect(words(accept(live)), 'accept\n' + log.join('\n')).toBe(words(norm(plain.doc)))
      }
    }
  })
})

const words = (m: string): string => m.replace(/[*\\]/g, '').replace(/^(## |> |\[bullet\] )/gm, '').replace(/\s+/g, ' ').trim()

/** Places in the text a cursor can be, by how it reads: skips what is struck out. */
function readable(doc: PMNode): number[] {
  const out: number[] = []
  doc.descendants((n, pos) => {
    if (!n.isTextblock) return true
    if (String(n.attrs.brk).startsWith('del') && out.length) {
      // Reads on from the paragraph before.
    } else out.push(pos + 1)
    n.forEach((c, off) => {
      if (c.marks.some((m) => m.type.name === 'del')) return
      for (let i = 1; i <= c.nodeSize; i++) out.push(pos + 1 + off + i)
    })
    return false
  })
  return out
}

describe('text with pending changes', () => {
  const s = edit(edit(open('Hawk ran home.\n\nNowak sat.'), (tr) => tr.insertText('walked', 6, 9)), (tr) => tr.delete(tr.doc.content.size - 5, tr.doc.content.size - 1))
  const json = s.doc.toJSON() as DocJSON

  it('reads as if accepted everywhere but the editor', () => {
    expect(docText(json)).toBe('Hawk walked home.\nNowak ')
    expect(countWords(docText(json, ' '))).toBe(4)
    expect(docToMarkup(json)).toBe('Hawk walked home.\n\nNowak ')
    expect(findAll(s.doc, 'ran')).toEqual([])
    expect(searchDoc(s.doc, { text: 'hawk walked home' })).toHaveLength(1)
    const d = newProject('T', 'A')
    d.scenes[d.project.binder[0].scenes[0].id].doc = json
    const { blocks } = bookBlocks(d)
    expect(blocks.map((b) => b.outerHTML).join('')).not.toMatch(/<ins|<del|data-brk|ran home/)
    expect(blocks[1].textContent).toBe('Hawk walked home.')
  })

  it('points the pages at the right paragraph when a break is deleted', () => {
    const j = run(sel(open('One\n\nTwo\n\nThree'), 6), baseKeymap.Backspace).doc.toJSON() as DocJSON
    const d = newProject('T', 'A')
    d.scenes[d.project.binder[0].scenes[0].id].doc = j
    const { blocks, refs } = bookBlocks(d)
    expect(blocks.slice(1).map((b) => b.textContent)).toEqual(['OneTwo', 'Three'])
    expect(refs.slice(1).map((r) => r.index)).toEqual([0, 2])
  })

  it('copies without the changes', () => {
    const sl = plainSlice(s.doc.slice(1, s.doc.child(0).nodeSize - 1))
    expect(sl.content.textBetween(0, sl.content.size)).toBe('Hawk walked home.')
    expect(JSON.stringify(sl.toJSON())).not.toMatch(/"(ins|del)"/)
  })

  it('survives a save, and a file with a bad change on it is repaired, not lost', () => {
    expect(readDoc(JSON.parse(JSON.stringify(json))).repaired).toBe(false)
    const bad = JSON.parse(JSON.stringify(json).replaceAll('"by":"me"', '"by":7'))
    const r = readDoc(bad)
    expect(r.repaired).toBe(true)
    expect(r.doc.textContent).toContain('walked')
  })
})

describe('find and replace, and assistants, with tracking on', () => {
  it('replaces as tracked changes', () => {
    const doc = markupToDoc('Hawk ran. *Hawk* sat.')
    const r = replaceAllIn(doc, { text: 'hawk' }, 'Nowak', 'me')
    expect(r.count).toBe(2)
    expect(docToMarkup(r.doc)).toBe('Nowak ran. *Nowak* sat.')
    expect(docToMarkup(resolveDoc(r.doc, false).doc)).toBe('Hawk ran. *Hawk* sat.')
    const r2 = replaceText(doc, 'ran', '**fled**', false, 'Claude')
    expect(changesIn(r2.doc).map((c) => [c.by, c.kind, c.text])).toEqual([['Claude', 'del', 'ran'], ['Claude', 'ins', 'fled']])
  })

  it('rewrites a scene word by word, keeping the paragraphs that stay and the comments on them', () => {
    const before = 'Hawk ran home in the rain.\n\nNowak watched.\n\nThe lamp went out.'
    const after = 'Hawk walked home in the cold rain.\n\nNowak watched.\n\nA new paragraph.\n\n> The lamp went out.'
    const old = markComment(markupToDoc(before), 'home', 'c1')
    const out = rewriteTracked(P(old), P(markupToDoc(after)), 'Claude').toJSON() as DocJSON
    expect(docToMarkup(out)).toBe(after)
    expect(changesIn(out).map((c) => `${c.kind}:${c.text}`)).toEqual(['del:ran', 'ins:walked', 'ins: cold', 'ins:\nA new paragraph.'])
    expect(commentQuotes(out).get('c1')).toBe('home')
    // A style change isn't tracked; the words are.
    expect(docToMarkup(resolveDoc(out, false).doc)).toBe(before.replace('The lamp', '> The lamp'))
  })

  it('rewrites on top of changes already pending', () => {
    let s = edit(open('Alpha beta gamma.\n\nDelta.\n\nEcho foxtrot.'), (tr) => tr.insertText('BETA', 7, 11))
    s = run(sel(s, s.doc.child(0).nodeSize + 1), baseKeymap.Backspace)
    for (const after of ['Alpha BETA gamma.Delta.\n\nEcho.', 'Something else.\n\nEntirely different.\n\n[page break]\n\nHere', 'Echo foxtrot.', 'Alpha beta gamma.\n\nDelta.\n\nEcho foxtrot.']) {
      const out = rewriteTracked(s.doc, P(markupToDoc(after)), 'Claude').toJSON() as DocJSON
      expect(docToMarkup(out)).toBe(after)
      expect(docToMarkup(resolveDoc(out, false).doc)).toBe('Alpha beta gamma.\n\nDelta.\n\nEcho foxtrot.')
    }
  })
})
