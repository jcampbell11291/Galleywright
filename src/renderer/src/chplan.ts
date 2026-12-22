// The chapter plan panel: a planning document for each chapter (and one for
// the whole book), kept apart from the manuscript. It opens beside the text,
// follows the chapter being written unless another plan is picked, and has its
// own undo. Nothing in it is printed, exported or counted.
import { toggleMark } from 'prosemirror-commands'
import { inputRules, textblockTypeInputRule } from 'prosemirror-inputrules'
import { EditorState, type Plugin } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import type { ChapterEntry, DocJSON, ProjectData } from '../../core/model'
import { planWords } from '../../core/planning'
import { blockKind, makeState, schema, setBlock, type BlockKind } from '../../editor/editor'
import { BOOK_PLAN, getPlan, onPlans, planChanged, planFor, setSummary } from './plans'

export interface ChapterPlanHost {
  data(): ProjectData | null
  /** The chapter being written. */
  currentChapter(): string
  chapterName(ch: ChapterEntry): string
  /** A chapter's title, unless it only repeats its number. */
  ownTitle(ch: ChapterEntry): string
  /** Chapters that have plans: the story's chapters, not the title page and the like. */
  planChapters(): ChapterEntry[]
  /** The panel opened or closed: make room for it beside the text. */
  layout(): void
  /** Close the other right-hand panels. */
  closeOthers(): void
  esc(s: string): string
  toast(t: string): void
}

/** Typing "- ", "1. " or "# " at the start of a line makes a list or a heading, as in most notes apps. */
const planRules = (): Plugin =>
  inputRules({
    rules: [
      textblockTypeInputRule(/^\s*[-*•]\s$/, schema.nodes.paragraph, { style: 'ul' }),
      textblockTypeInputRule(/^\s*1[.)]\s$/, schema.nodes.paragraph, { style: 'ol' }),
      textblockTypeInputRule(/^#{1,3}\s$/, schema.nodes.heading)
    ]
  })

export function initChapterPlan(host: ChapterPlanHost) {
  const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T
  const root = $('#cplp')
  const pick = $<HTMLSelectElement>('#cplpick')
  const sum = $<HTMLTextAreaElement>('#cplsum')
  const blk = $<HTMLSelectElement>('#cplblk')
  const states = new Map<string, EditorState>()
  /** Which plan is shown: '' follows the chapter being written. */
  let chosen = ''
  let shown = ''

  const isOpen = (): boolean => root.classList.contains('open')
  const target = (): string => {
    const id = chosen || host.currentChapter()
    if (id === BOOK_PLAN) return id
    const chs = host.planChapters()
    return chs.some((c) => c.id === id) ? id : chs[0]?.id || BOOK_PLAN
  }

  const view = new EditorView($('#cpled'), {
    state: EditorState.create({ schema }),
    attributes: { spellcheck: 'true', lang: 'en', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Plan', 'data-ownundo': '' },
    dispatchTransaction(tr) {
      const next = view.state.apply(tr)
      view.updateState(next)
      if (!shown) return
      states.set(shown, next)
      if (tr.docChanged) {
        planFor(shown).doc = next.doc.toJSON() as DocJSON
        planChanged(shown)
        words()
      }
      if (tr.docChanged || tr.selectionSet) blk.value = blockKind(next)
    }
  })

  function words(): void {
    const n = planWords(getPlan(shown))
    $('#cplwc').textContent = n ? `${n.toLocaleString()} words of planning · never printed, exported or counted in the book` : 'Never printed, exported or counted in the book.'
  }

  function renderPick(): void {
    const opts = host.planChapters().map((c) => `<option value="${host.esc(c.id)}">${host.esc(host.chapterName(c) + (host.ownTitle(c) && c.kind === 'chapter' ? ' · ' + host.ownTitle(c) : ''))}</option>`)
    pick.innerHTML = `<option value="">This chapter (follows the text)</option>` + opts.join('') + `<option value="${BOOK_PLAN}">The whole book</option>`
    pick.value = chosen
  }

  /** Show the plan that should be showing now. */
  function render(force = false): void {
    if (!isOpen() || !host.data()) return
    renderPick()
    const id = target()
    const ch = host.planChapters().find((c) => c.id === id)
    $('#cplwhich').textContent = id === BOOK_PLAN ? 'The whole book' : ch ? host.chapterName(ch) + (host.ownTitle(ch) && ch.kind === 'chapter' ? ' · ' + host.ownTitle(ch) : '') : ''
    sum.placeholder = id === BOOK_PLAN ? 'The book in a sentence or two' : 'What happens in this chapter, in a line or two'
    $('#cplsuml').textContent = id === BOOK_PLAN ? 'The book in brief' : 'This chapter in brief (its line in the structure)'
    if (document.activeElement !== sum || id !== shown) sum.value = getPlan(id)?.summary || ''
    grow()
    if (id !== shown || force) {
      if (shown) states.set(shown, view.state)
      shown = id
      let st = force ? undefined : states.get(id)
      if (!st) {
        st = makeState(getPlan(id)?.doc || { type: 'doc', content: [{ type: 'paragraph' }] }, [planRules()])
        states.set(id, st)
      }
      view.updateState(st)
      blk.value = blockKind(st)
    }
    words()
  }
  const grow = (): void => {
    sum.style.height = 'auto'
    sum.style.height = Math.min(160, sum.scrollHeight + 2) + 'px'
  }

  function open(id?: string): void {
    if (!host.data()) return
    if (id !== undefined) chosen = id === host.currentChapter() ? '' : id
    if (!isOpen()) host.closeOthers()
    root.classList.add('open')
    document.body.classList.add('cplanon')
    host.layout()
    render()
  }
  function close(): void {
    root.classList.remove('open')
    document.body.classList.remove('cplanon')
    host.layout()
  }
  function toggle(): void {
    if (isOpen()) close()
    else open()
  }
  function focusText(): void {
    view.focus()
  }

  pick.addEventListener('change', () => {
    chosen = pick.value
    render()
  })
  sum.addEventListener('input', () => {
    setSummary(shown, sum.value)
    grow()
  })
  blk.addEventListener('change', () => {
    setBlock(blk.value as BlockKind)(view.state, view.dispatch)
    view.focus()
  })
  root.addEventListener('mousedown', (e) => {
    // The format buttons act on the plan's text without taking the cursor out of it.
    if ((e.target as HTMLElement).closest('[data-cplmark]')) e.preventDefault()
  })
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement
    const m = t.closest('[data-cplmark]') as HTMLElement | null
    if (m) {
      toggleMark(schema.marks[m.dataset.cplmark!])(view.state, view.dispatch)
      return view.focus()
    }
    if (t.id === 'xcpl') close()
  })

  onPlans((id, outside) => {
    if (!outside) return
    // A fresh book, or an assistant wrote this plan: show what's on disk now.
    if (!id) {
      states.clear()
      shown = ''
      chosen = ''
    } else states.delete(id)
    if (isOpen() && (!id || id === shown)) render(true)
  })

  return { open, close, toggle, isOpen, render, focusText, shownId: (): string => shown }
}
