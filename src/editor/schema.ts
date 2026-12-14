// The ProseMirror schema for one scene. Its HTML output deliberately matches the
// v1 page's markup (p.epi, p.attr, h2, blockquote, hr.pb, span.sc, .al-*), so
// v1's pagination and Word export code read it unchanged.
import { Schema, type DOMOutputSpec, type Node as PMNode } from 'prosemirror-model'

export type ParaStyle = 'p' | 'epi' | 'attr'
export type BlockAlign = '' | 'l' | 'c' | 'r'

const alignAttr = { default: '' as BlockAlign }
const readAlign = (el: HTMLElement): BlockAlign =>
  el.classList.contains('al-l') ? 'l' : el.classList.contains('al-c') ? 'c' : el.classList.contains('al-r') ? 'r' : ''
const classes = (...c: (string | false | null | undefined)[]): Record<string, string> => {
  const v = c.filter(Boolean).join(' ')
  return v ? { class: v } : {}
}
const alignClass = (n: PMNode): string | false => !!n.attrs.align && 'al-' + n.attrs.align

export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'inline*',
      attrs: { style: { default: 'p' as ParaStyle }, align: alignAttr },
      parseDOM: [
        {
          tag: 'p',
          getAttrs: (el) => {
            const e = el as HTMLElement
            return { style: e.classList.contains('epi') ? 'epi' : e.classList.contains('attr') ? 'attr' : 'p', align: readAlign(e) }
          }
        },
        { tag: 'div', getAttrs: (el) => ({ align: readAlign(el as HTMLElement) }) }
      ],
      toDOM: (n): DOMOutputSpec => ['p', classes(n.attrs.style !== 'p' && n.attrs.style, alignClass(n)), 0]
    },
    heading: {
      group: 'block',
      content: 'inline*',
      defining: true,
      attrs: { align: alignAttr },
      parseDOM: [
        { tag: 'h2', getAttrs: (el) => ({ align: readAlign(el as HTMLElement) }) },
        { tag: 'h3' },
        { tag: 'h4' },
        { tag: 'h5' },
        { tag: 'h6' }
      ],
      toDOM: (n): DOMOutputSpec => ['h2', classes(alignClass(n)), 0]
    },
    blockquote: {
      group: 'block',
      content: 'inline*',
      defining: true,
      attrs: { align: alignAttr },
      parseDOM: [{ tag: 'blockquote', getAttrs: (el) => ({ align: readAlign(el as HTMLElement) }) }],
      toDOM: (n): DOMOutputSpec => ['blockquote', classes(alignClass(n)), 0]
    },
    page_break: {
      group: 'block',
      atom: true,
      selectable: true,
      parseDOM: [{ tag: 'hr.pb' }],
      toDOM: (): DOMOutputSpec => ['hr', { class: 'pb' }]
    },
    text: { group: 'inline' },
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM: (): DOMOutputSpec => ['br']
    }
  },
  marks: {
    strong: {
      parseDOM: [
        { tag: 'b' },
        { tag: 'strong' },
        { style: 'font-weight', getAttrs: (v) => /^(bold(er)?|[6-9]\d\d)$/.test(v as string) && null }
      ],
      toDOM: (): DOMOutputSpec => ['b', 0]
    },
    em: {
      parseDOM: [{ tag: 'i' }, { tag: 'em' }, { style: 'font-style=italic' }],
      toDOM: (): DOMOutputSpec => ['i', 0]
    },
    underline: {
      parseDOM: [{ tag: 'u' }, { style: 'text-decoration=underline' }],
      toDOM: (): DOMOutputSpec => ['u', 0]
    },
    strike: {
      parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }],
      toDOM: (): DOMOutputSpec => ['s', 0]
    },
    comment: {
      attrs: { id: {} },
      inclusive: false,
      excludes: '',
      parseDOM: [{ tag: 'span.cm[data-c]', getAttrs: (el) => ({ id: (el as HTMLElement).dataset.c }) }],
      toDOM: (m): DOMOutputSpec => ['span', { class: 'cm', 'data-c': m.attrs.id }, 0]
    },
    smallcaps: {
      parseDOM: [{ tag: 'span.sc' }, { style: 'font-variant=small-caps' }],
      toDOM: (): DOMOutputSpec => ['span', { class: 'sc' }, 0]
    }
  }
})
