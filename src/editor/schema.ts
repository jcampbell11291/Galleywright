// The ProseMirror schema for one scene. Its HTML output deliberately matches the
// v1 page's markup (p.epi, p.attr, h2, blockquote, hr.pb, span.sc, .al-*), so
// v1's pagination and Word export code read it unchanged.
import { Schema, type DOMOutputSpec, type Node as PMNode } from 'prosemirror-model'
import { getImage, ratio } from '../layout/images'

/**
 * Paragraph styles. Besides body text and epigraphs: verse (lines kept as
 * typed), a letter or other document set in from both sides, bulleted and
 * numbered list items (consecutive numbered items count up), and text
 * messages received (left) and sent (right).
 */
export type ParaStyle = 'p' | 'epi' | 'attr' | 'verse' | 'letter' | 'ul' | 'ol' | 'msgin' | 'msgout'
export const PARA_STYLES: ParaStyle[] = ['p', 'epi', 'attr', 'verse', 'letter', 'ul', 'ol', 'msgin', 'msgout']
export type BlockAlign = '' | 'l' | 'c' | 'r'

// `validate` makes a file whose attribute has the wrong type go through readDoc's repair, not into the page.
const alignAttr = { default: '' as BlockAlign, validate: 'string' }
const readAlign = (el: HTMLElement): BlockAlign =>
  el.classList.contains('al-l') ? 'l' : el.classList.contains('al-c') ? 'c' : el.classList.contains('al-r') ? 'r' : ''
const classes = (...c: (string | false | null | undefined)[]): Record<string, string> => {
  const v = c.filter(Boolean).join(' ')
  return v ? { class: v } : {}
}
// Track changes: "ins|who|when" or "del|who|when" when the paragraph break before
// this block (or the picture or page break itself) was added or deleted.
const brkAttr = { default: '', validate: 'string' }
const brkOut = (n: PMNode): Record<string, string> => (n.attrs.brk ? { 'data-brk': String(n.attrs.brk).slice(0, 3), 'data-by': String(n.attrs.brk).split('|')[1] === 'me' ? 'me' : 'ai' } : {})
const alignClass = (n: PMNode): string | false => !!n.attrs.align && 'al-' + n.attrs.align

export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'inline*',
      attrs: { style: { default: 'p' as ParaStyle, validate: 'string' }, align: alignAttr, brk: brkAttr },
      parseDOM: [
        {
          tag: 'p',
          getAttrs: (el) => {
            const e = el as HTMLElement
            return { style: PARA_STYLES.find((st) => st !== 'p' && e.classList.contains(st)) ?? 'p', align: readAlign(e) }
          }
        },
        { tag: 'div', getAttrs: (el) => ({ align: readAlign(el as HTMLElement) }) }
      ],
      toDOM: (n): DOMOutputSpec => ['p', { ...classes(n.attrs.style !== 'p' && n.attrs.style, alignClass(n)), ...brkOut(n) }, 0]
    },
    heading: {
      group: 'block',
      content: 'inline*',
      defining: true,
      attrs: { align: alignAttr, brk: brkAttr },
      parseDOM: [
        { tag: 'h2', getAttrs: (el) => ({ align: readAlign(el as HTMLElement) }) },
        { tag: 'h3' },
        { tag: 'h4' },
        { tag: 'h5' },
        { tag: 'h6' }
      ],
      toDOM: (n): DOMOutputSpec => ['h2', { ...classes(alignClass(n)), ...brkOut(n) }, 0]
    },
    blockquote: {
      group: 'block',
      content: 'inline*',
      defining: true,
      attrs: { align: alignAttr, brk: brkAttr },
      parseDOM: [{ tag: 'blockquote', getAttrs: (el) => ({ align: readAlign(el as HTMLElement) }) }],
      toDOM: (n): DOMOutputSpec => ['blockquote', { ...classes(alignClass(n)), ...brkOut(n) }, 0]
    },
    // A picture from the book's images folder, at a share of the text width,
    // or on a page of its own (a map, a document). Its caption prints under it.
    image: {
      group: 'block',
      atom: true,
      selectable: true,
      draggable: true,
      attrs: { src: { default: '', validate: 'string' }, size: { default: 100, validate: 'number' }, page: { default: false, validate: 'boolean' }, fill: { default: false, validate: 'boolean' }, caption: { default: '', validate: 'string' }, brk: brkAttr },
      parseDOM: [
        {
          tag: 'figure.img[data-img]',
          getAttrs: (el) => {
            const e = el as HTMLElement
            const size = Math.round(+(e.dataset.size || 100))
            return {
              src: e.dataset.img || '',
              size: Number.isFinite(size) ? Math.min(100, Math.max(10, size)) : 100,
              page: e.dataset.page === '1',
              fill: e.dataset.fill === '1',
              caption: e.querySelector('figcaption')?.textContent || ''
            }
          }
        }
      ],
      toDOM: (n): DOMOutputSpec => {
        const info = getImage(n.attrs.src)
        const img: DOMOutputSpec = [
          'img',
          {
            ...(info ? { src: info.url } : {}),
            alt: n.attrs.caption || '',
            style: `aspect-ratio:1 / ${ratio(n.attrs.src).toFixed(4)}`,
            draggable: 'false'
          }
        ]
        const kids: DOMOutputSpec[] = [img]
        if (!info) kids.push(['span', { class: 'imiss' }, 'Missing picture'])
        if (n.attrs.caption) kids.push(['figcaption', n.attrs.caption])
        return [
          'figure',
          {
            class: 'img' + (n.attrs.page ? (n.attrs.fill ? ' page fill' : ' page') : '') + (info ? '' : ' missing'),
            'data-img': n.attrs.src,
            'data-size': String(n.attrs.size),
            'data-page': n.attrs.page ? '1' : '0',
            ...(n.attrs.page && n.attrs.fill ? { 'data-fill': '1' } : {}),
            style: `width:${n.attrs.page ? 100 : n.attrs.size}%`,
            ...brkOut(n)
          },
          ...kids
        ]
      }
    },
    page_break: {
      group: 'block',
      atom: true,
      selectable: true,
      attrs: { brk: brkAttr },
      parseDOM: [{ tag: 'hr.pb' }],
      toDOM: (n): DOMOutputSpec => ['hr', { class: 'pb', ...brkOut(n) }]
    },
    text: { group: 'inline' },
    // A footnote or endnote: a numbered mark in the text, with the note's
    // words (plain text) kept on it. Book setup says where notes print.
    note: {
      inline: true,
      group: 'inline',
      atom: true,
      selectable: true,
      attrs: { text: { default: '', validate: 'string' } },
      parseDOM: [{ tag: 'sup.fn', getAttrs: (el) => ({ text: (el as HTMLElement).dataset.t ?? '' }) }],
      toDOM: (n): DOMOutputSpec => ['sup', { class: 'fn' + (n.attrs.text.trim() ? '' : ' empty'), 'data-t': n.attrs.text, title: n.attrs.text || 'Empty note' }]
    },
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM: (): DOMOutputSpec => ['br']
    }
  },
  marks: {
    // Tracked changes come first, so they wrap the words' own formatting.
    ins: {
      attrs: { by: { validate: 'string' }, at: { default: '', validate: 'string' } },
      inclusive: false,
      excludes: 'ins del',
      parseDOM: [{ tag: 'ins.tc', getAttrs: (el) => ({ by: (el as HTMLElement).dataset.by || 'me', at: (el as HTMLElement).dataset.at || '' }) }],
      toDOM: (m): DOMOutputSpec => ['ins', { class: m.attrs.by === 'me' ? 'tc' : 'tc ai', 'data-by': m.attrs.by, 'data-at': m.attrs.at }, 0]
    },
    del: {
      attrs: { by: { validate: 'string' }, at: { default: '', validate: 'string' } },
      inclusive: false,
      excludes: 'ins del',
      // Before plain <del>, which is struck-through text.
      parseDOM: [{ tag: 'del.tc', priority: 60, getAttrs: (el) => ({ by: (el as HTMLElement).dataset.by || 'me', at: (el as HTMLElement).dataset.at || '' }) }],
      toDOM: (m): DOMOutputSpec => ['del', { class: m.attrs.by === 'me' ? 'tc' : 'tc ai', 'data-by': m.attrs.by, 'data-at': m.attrs.at }, 0]
    },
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
      attrs: { id: { validate: 'string' } },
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
