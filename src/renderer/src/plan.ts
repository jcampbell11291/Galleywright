// The Plan view: the book's structure as an outline of chapters and scenes,
// planned before they are written; the scenes as index cards on a corkboard;
// as rows in an outline table, with each scene's synopsis, point of view,
// label and status; or as a plot grid, with a column for each plotline. Cards can be dragged to reorder scenes. Nothing here is printed.
import { LABEL_COLORS, STATUSES, isBreak, isPart, startsPart, newChapter, newId, numbering, sceneLabel, sceneWords, type ChapterEntry, type ProjectData, type SceneFile, type SceneStatus } from '../../core/model'
import { parseOutline, planEmpty, planWords } from '../../core/planning'
import { getPlan, setSummary, summaryOf } from './plans'

export interface PlanHost {
  data(): ProjectData | null
  /** Run a change to the binder or labels as one undo step. */
  structural(label: string, fn: () => void): Promise<void>
  /** A scene's planning details changed: save it and refresh the sidebar. */
  sceneChanged(id: string): void
  projectChanged(): void
  /** The binder order changed. */
  binderChanged(): void
  openScene(id: string): void
  chapterName(ch: ChapterEntry): string
  /** A chapter's title, unless it only repeats its number. */
  ownTitle(ch: ChapterEntry): string
  /** Names for the point-of-view list: the glossary's characters. */
  povNames(): string[]
  esc(s: string): string
  toast(t: string): void
  /** A new, empty scene file (saved soon), not yet in the binder. */
  newScene(status: SceneStatus): { id: string }
  /** Take a scene with no words out of the book's files (it is already out of the binder). */
  dropScene(id: string): void
  /** A chapter's title changed. */
  chapterChanged(): void
  /** Open a chapter's planning document beside the text. */
  openChapterPlan(id: string): void
  /** Undo or redo the last change to the book's structure. */
  undoStructure(redo: boolean): void
}

type Mode = 'structure' | 'cards' | 'outline' | 'grid'
const MODES: Mode[] = ['structure', 'cards', 'outline', 'grid']

export function initPlan(host: PlanHost) {
  const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T
  const root = $('#plan')
  const esc = host.esc
  const saved = localStorage.getItem('galley:plan') as Mode
  let mode: Mode = MODES.includes(saved) ? saved : 'structure'
  const filter = { label: '', pov: '', status: '' }

  const D = (): ProjectData => host.data()!
  /** Chapters worth planning: leave out title, copyright, contents and the like; keep prologue and epilogue. */
  const STORY_MATTER = ['prologue', 'epilogue']
  const chapters = (): ChapterEntry[] => D().project.binder.filter((ch) => !ch.matter || STORY_MATTER.includes(ch.matter))
  /** The same with the parts between them. */
  const entries = (): ChapterEntry[] => D().project.binder.filter((ch) => isPart(ch) || !ch.matter || STORY_MATTER.includes(ch.matter))
  const labels = () => (D().project.labels ??= [])
  const labelOf = (s: SceneFile | undefined) => (s?.label ? labels().find((l) => l.id === s.label) : undefined)
  const matches = (s: SceneFile | undefined): boolean =>
    !!s && (!filter.label || s.label === filter.label) && (!filter.pov || (s.pov || '') === filter.pov) && (!filter.status || s.status === filter.status)
  const filtering = (): boolean => !!(filter.label || filter.pov || filter.status)

  const opts = (list: { v: string; t: string }[], cur: string): string => list.map((o) => `<option value="${esc(o.v)}"${o.v === cur ? ' selected' : ''}>${esc(o.t)}</option>`).join('')
  const statusOpts = (cur: string): string => opts(STATUSES.map((s) => ({ v: s.id, t: s.label })), cur)
  const labelOpts = (cur: string): string => opts([{ v: '', t: 'No label' }, ...labels().map((l) => ({ v: l.id, t: l.name || 'Untitled label' }))], cur)

  function fields(s: SceneFile): string {
    return (
      `<select data-f="status" aria-label="Status">${statusOpts(s.status)}</select>` +
      `<input data-f="pov" list="planpov" placeholder="Point of view" aria-label="Point of view" value="${esc(s.pov || '')}">` +
      `<select data-f="label" aria-label="Label">${labelOpts(s.label || '')}</select>`
    )
  }

  function summary(): string {
    const counts = new Map<SceneStatus, number>()
    let n = 0
    for (const ch of chapters())
      for (const r of ch.scenes) {
        const s = D().scenes[r.id]
        if (!s || s.unreadable) continue
        n++
        counts.set(s.status, (counts.get(s.status) || 0) + 1)
      }
    return `${n} scene${n === 1 ? '' : 's'}: ` + STATUSES.filter((s) => counts.get(s.id)).map((s) => `${counts.get(s.id)} ${s.label.toLowerCase()}`).join(', ')
  }

  function renderBar(): void {
    const povs = [...new Set([...host.povNames(), ...Object.values(D().scenes).map((s) => s.pov || '').filter(Boolean)])].sort((a, b) => a.localeCompare(b))
    $('#planpov').innerHTML = povs.map((p) => `<option value="${esc(p)}">`).join('')
    $<HTMLSelectElement>('#plflabel').innerHTML = opts([{ v: '', t: 'Any label' }, ...labels().map((l) => ({ v: l.id, t: l.name || 'Untitled label' }))], filter.label)
    $<HTMLSelectElement>('#plfpov').innerHTML = opts([{ v: '', t: 'Any point of view' }, ...povs.map((p) => ({ v: p, t: p }))], filter.pov)
    $<HTMLSelectElement>('#plfstatus').innerHTML = opts([{ v: '', t: 'Any status' }, ...STATUSES.map((s) => ({ v: s.id, t: s.label }))], filter.status)
    $('#plsum').textContent = summary()
    $('#plstruct').classList.toggle('on', mode === 'structure')
    for (const id of ['#plflabel', '#plfpov', '#plfstatus', '#pllabelsb']) $(id).hidden = mode === 'structure'
    $('#plcards').classList.toggle('on', mode === 'cards')
    $('#ploutline').classList.toggle('on', mode === 'outline')
    $('#plgrid').classList.toggle('on', mode === 'grid')
  }

  function renderCards(): string {
    return entries()
      .map((ch) => {
        if (startsPart(ch)) return `<h2 class="ppart">${esc(host.chapterName(ch))}</h2>`
        const cards = ch.scenes
          .map((r, si) => {
            const s = D().scenes[r.id]
            const lab = labelOf(s)
            const dim = filtering() && !matches(s) ? ' dim' : ''
            if (!s || s.unreadable) return `<div class="card dim" data-s="${esc(r.id)}"><div class="ct">${esc(sceneLabel(s, si))}</div></div>`
            return (
              `<div class="card${dim}${s.status === 'outline' ? ' todo' : ''}" draggable="true" data-s="${esc(s.id)}" data-c="${esc(ch.id)}" style="--lab:${lab ? lab.color : 'transparent'}">` +
              `<div class="crow"><button class="ct" data-open="${esc(s.id)}" title="Write this scene">${esc(sceneLabel(s, si))}</button><span class="wc">${sceneWords(s).toLocaleString()}</span></div>` +
              `<textarea data-f="synopsis" rows="4" placeholder="What happens in this scene?" aria-label="Synopsis">${esc(s.synopsis || '')}</textarea>` +
              `<div class="cf">${fields(s)}</div></div>`
            )
          })
          .join('')
        return `<section class="pch" data-c="${esc(ch.id)}"><h3>${esc(host.chapterName(ch))}${host.ownTitle(ch) && ch.kind === 'chapter' ? ` · ${esc(host.ownTitle(ch))}` : ''}</h3><div class="cards" data-c="${esc(ch.id)}">${cards}</div></section>`
      })
      .join('')
  }

  function renderOutline(): string {
    const rows = entries()
      .map((ch) => {
        if (startsPart(ch)) return `<tr class="opart"><td colspan="7">${esc(host.chapterName(ch))}</td></tr>`
        const head = `<tr class="och"><td colspan="7">${esc(host.chapterName(ch))}${host.ownTitle(ch) && ch.kind === 'chapter' ? ` · ${esc(host.ownTitle(ch))}` : ''}</td></tr>`
        return (
          head +
          ch.scenes
            .map((r, si) => {
              const s = D().scenes[r.id]
              if (!s || s.unreadable) return ''
              const lab = labelOf(s)
              const dim = filtering() && !matches(s) ? ' class="dim"' : ''
              return (
                `<tr data-s="${esc(s.id)}"${dim}><td class="ref">${si + 1}</td><td><button class="ct" data-open="${esc(s.id)}">${esc(sceneLabel(s, si))}</button>${lab ? `<i class="lab" style="background:${lab.color}"></i>` : ''}</td>` +
                `<td><textarea data-f="synopsis" rows="2" placeholder="Synopsis" aria-label="Synopsis">${esc(s.synopsis || '')}</textarea></td>` +
                `<td><input data-f="pov" list="planpov" aria-label="Point of view" value="${esc(s.pov || '')}"></td>` +
                `<td><select data-f="label" aria-label="Label">${labelOpts(s.label || '')}</select></td>` +
                `<td><select data-f="status" aria-label="Status">${statusOpts(s.status)}</select></td><td class="wc">${sceneWords(s).toLocaleString()}</td></tr>`
              )
            })
            .join('')
        )
      })
      .join('')
    return `<table class="otab"><thead><tr><th></th><th>Scene</th><th>Synopsis</th><th>Point of view</th><th>Label</th><th>Status</th><th>Words</th></tr></thead><tbody>${rows}</tbody></table>`
  }

  /* ---------- Grid: what each scene does in each plotline ---------- */

  const plotlines = () => (D().project.plotlines ??= [])
  function renderGrid(): string {
    const cols = plotlines()
    if (!cols.length)
      return (
        `<div class="gempty"><p>A plot grid has a row for each scene and a column for each plotline: the main plot, a subplot, the case, a relationship. ` +
        `Write what a scene does for each one, and the gaps show where a plotline goes quiet. Nothing here is printed.</p>` +
        `<button id="gradd" class="pri">+ Plotline</button>${labels().length ? '<button id="grlabels">Start with my scene labels</button>' : ''}</div>`
      )
    const n = new Map(cols.map((p) => [p.id, 0]))
    const rows = entries()
      .map((ch) => {
        const name = `${esc(host.chapterName(ch))}${!isPart(ch) && host.ownTitle(ch) && ch.kind === 'chapter' ? ` · ${esc(host.ownTitle(ch))}` : ''}`
        const head = `<tr class="${startsPart(ch) ? 'opart' : 'och'}"><td colspan="${cols.length + 2}"><span>${name}</span></td></tr>`
        if (startsPart(ch)) return head
        return (
          head +
          ch.scenes
            .map((r, si) => {
              const s = D().scenes[r.id]
              if (!s || s.unreadable) return ''
              const lab = labelOf(s)
              const dim = filtering() && !matches(s) ? ' class="dim"' : ''
              return (
                `<tr data-s="${esc(s.id)}"${dim}><th scope="row"><button class="ct" data-open="${esc(s.id)}" title="${esc(s.synopsis || 'Write this scene')}">${esc(sceneLabel(s, si))}</button>${lab ? `<i class="lab" style="background:${lab.color}"></i>` : ''}</th>` +
                cols
                  .map((p) => {
                    const t = s.plots?.[p.id] || ''
                    if (t) n.set(p.id, n.get(p.id)! + 1)
                    return `<td class="${t ? 'has' : ''}" style="--lab:${p.color}"><textarea data-plot="${esc(p.id)}" rows="2" aria-label="${esc(p.name)} in ${esc(sceneLabel(s, si))}">${esc(t)}</textarea></td>`
                  })
                  .join('') +
                '<td></td></tr>'
              )
            })
            .join('')
        )
      })
      .join('')
    const heads = cols
      .map(
        (p, i) =>
          `<th data-pl="${esc(p.id)}" style="--lab:${p.color}"><div class="ghd"><input type="color" value="${esc(p.color)}" aria-label="Colour of ${esc(p.name)}"><input type="text" value="${esc(p.name)}" maxlength="60" aria-label="Plotline name"></div>` +
          `<div class="gha"><span class="gn">${n.get(p.id)} scene${n.get(p.id) === 1 ? '' : 's'}</span><button data-pm="-1" title="Move left" aria-label="Move ${esc(p.name)} left"${i ? '' : ' disabled'}>‹</button><button data-pm="1" title="Move right" aria-label="Move ${esc(p.name)} right"${i < cols.length - 1 ? '' : ' disabled'}>›</button><button data-pdel title="Delete this plotline" aria-label="Delete ${esc(p.name)}">×</button></div></th>`
      )
      .join('')
    return `<table class="otab gtab"><thead><tr><th>Scene</th>${heads}<th class="gadd"><button id="gradd">+ Plotline</button></th></tr></thead><tbody>${rows}</tbody></table>`
  }
  function countColumn(id: string): void {
    const n = entries().reduce((a, ch) => a + ch.scenes.filter((r) => D().scenes[r.id]?.plots?.[id]).length, 0)
    const el = root.querySelector(`[data-pl="${id}"] .gn`)
    if (el) el.textContent = `${n} scene${n === 1 ? '' : 's'}`
  }
  function onGridInput(el: HTMLInputElement): void {
    const plot = el.dataset.plot
    if (plot) {
      const s = sceneFor(el)
      if (!s) return
      const plots = { ...s.plots, [plot]: el.value }
      if (!el.value.trim()) delete plots[plot]
      if (Object.keys(plots).length) s.plots = plots
      else delete s.plots
      el.closest('td')!.classList.toggle('has', !!plots[plot])
      countColumn(plot)
      return host.sceneChanged(s.id)
    }
    const p = plotlines().find((x) => x.id === (el.closest('[data-pl]') as HTMLElement | null)?.dataset.pl)
    if (!p) return
    if (el.type === 'color') {
      p.color = el.value
      el.closest('th')!.style.setProperty('--lab', p.color)
    } else {
      p.name = el.value
      const th = el.closest('th')!
      for (const [sel, what] of [['[data-pm="-1"]', `Move ${p.name} left`], ['[data-pm="1"]', `Move ${p.name} right`], ['[data-pdel]', `Delete ${p.name}`], ['[type=color]', `Colour of ${p.name}`]]) th.querySelector(sel)!.setAttribute('aria-label', what)
    }
    host.projectChanged()
  }
  /** Plotline buttons. True if the click was one of them. */
  function gridClick(t: HTMLElement): boolean {
    const change = (label: string, fn: () => void, then?: () => void): true => {
      void host
        .structural(label, () => {
          fn()
          host.projectChanged()
        })
        .then(() => {
          render()
          then?.()
        })
      return true
    }
    if (t.id === 'gradd') {
      if (plotlines().length >= 50) return host.toast('A grid can have up to 50 plotlines.'), true
      return change(
        'add plotline',
        () => plotlines().push({ id: newId(), name: 'New plotline', color: LABEL_COLORS[plotlines().length % LABEL_COLORS.length] }),
        () => [...root.querySelectorAll<HTMLInputElement>('.ghd input[type=text]')].at(-1)?.select()
      )
    }
    if (t.id === 'grlabels') return change('add plotlines', () => plotlines().push(...labels().map((l) => ({ ...l, id: newId() }))))
    const id = (t.closest('[data-pl]') as HTMLElement | null)?.dataset.pl
    const i = plotlines().findIndex((p) => p.id === id)
    if (i < 0) return false
    if (t.dataset.pm)
      return change('move plotline', () => {
        const [p] = plotlines().splice(i, 1)
        plotlines().splice(i + +t.dataset.pm!, 0, p)
      })
    if ('pdel' in t.dataset) {
      const p = plotlines()[i]
      // What was written in the column stays with the scenes, so undo brings it all back.
      return change(
        'delete plotline',
        () => plotlines().splice(i, 1),
        () => host.toast(`Plotline “${p.name}” deleted. Ctrl+Z brings it back, with what you wrote in it.`)
      )
    }
    return false
  }

  function renderLabels(): void {
    $('#pllabels').innerHTML =
      labels()
        .map((l) => `<div class="lrow" data-l="${esc(l.id)}"><input type="color" value="${esc(l.color)}" aria-label="Colour"><input type="text" value="${esc(l.name)}" aria-label="Label name"><button data-ldel="${esc(l.id)}" title="Delete label" aria-label="Delete label">×</button></div>`)
        .join('') + '<div class="badd"><button id="pladdl">+ Label</button></div>'
  }

  function render(): void {
    if (!isOpen() || !host.data()) return
    renderBar()
    const body = $('#plbody')
    // Keep the scroll position and the field being typed in across a redraw.
    const top = body.scrollTop
    const left = body.scrollLeft
    body.innerHTML = mode === 'structure' ? renderStructure() : mode === 'cards' ? renderCards() : mode === 'grid' ? renderGrid() : renderOutline()
    body.scrollTop = top
    body.scrollLeft = left
    if (mode === 'structure') body.querySelectorAll<HTMLTextAreaElement>('.sline textarea').forEach(grow)
    if (!$('#pllabels').hidden) renderLabels()
  }

  const isOpen = (): boolean => !root.hidden
  function open(m?: Mode): void {
    if (!host.data()) return
    if (m) setMode(m)
    root.hidden = false
    document.body.classList.add('planning')
    render()
  }
  function close(): void {
    root.hidden = true
    document.body.classList.remove('planning')
  }
  function setMode(m: Mode): void {
    mode = m
    localStorage.setItem('galley:plan', m)
    render()
  }

  // Editing a card or row.
  const sceneFor = (el: HTMLElement): SceneFile | undefined => {
    const id = (el.closest('[data-s]') as HTMLElement | null)?.dataset.s
    return id ? D().scenes[id] : undefined
  }
  function onField(e: Event): void {
    const el = e.target as HTMLInputElement
    const f = el.dataset.f
    const s = f && sceneFor(el)
    if (!s || s.unreadable) return
    if (f === 'synopsis') s.synopsis = el.value
    else if (f === 'pov') s.pov = el.value.trim()
    else if (f === 'status') s.status = el.value as SceneStatus
    else if (f === 'label') {
      if (el.value) s.label = el.value
      else delete s.label
    }
    host.sceneChanged(s.id)
    if (f === 'label' || f === 'status') {
      const card = el.closest('.card') as HTMLElement | null
      if (card) {
        card.style.setProperty('--lab', labelOf(s)?.color || 'transparent')
        card.classList.toggle('todo', s.status === 'outline')
      }
      $('#plsum').textContent = summary()
      if (mode === 'outline') render()
    }
  }
  root.addEventListener('input', (e) => {
    const t = e.target as HTMLElement
    if (t.closest('.struct')) return onStructInput(t as HTMLInputElement)
    if (t.closest('.gtab')) return onGridInput(t as HTMLInputElement)
    if (t.closest('#plbody')) onField(e)
  })
  root.addEventListener('change', (e) => {
    const t = e.target as HTMLElement
    if (t.closest('#plbody') && t.tagName === 'SELECT') return
    if (t.id === 'plflabel') filter.label = (t as HTMLSelectElement).value
    else if (t.id === 'plfpov') filter.pov = (t as HTMLSelectElement).value
    else if (t.id === 'plfstatus') filter.status = (t as HTMLSelectElement).value
    else return
    render()
  })
  root.addEventListener('change', (e) => {
    const t = e.target as HTMLElement
    if (t.closest('#plbody') && t.tagName === 'SELECT') onField(e)
  })
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement
    const o = t.closest('[data-open]') as HTMLElement | null
    if (o) {
      close()
      host.openScene(o.dataset.open!)
      return
    }
    if (t.id === 'plstruct') return setMode('structure')
    const cp = t.closest('[data-cplan]') as HTMLElement | null
    if (cp) return host.openChapterPlan(cp.dataset.cplan!)
    if (t.id === 'staddch') return void addChapterAfter(entries().at(-1)?.id || '')
    if (t.id === 'staddpart') return void addPart()
    if (t.id === 'plcards') return setMode('cards')
    if (t.id === 'ploutline') return setMode('outline')
    if (t.id === 'plgrid') return setMode('grid')
    if (gridClick(t)) return
    if (t.id === 'plclose') return close()
    if (t.id === 'pllabelsb') {
      const box = $('#pllabels')
      box.hidden = !box.hidden
      if (!box.hidden) renderLabels()
      return
    }
    if (t.id === 'pladdl') {
      void host.structural('add label', () => {
        labels().push({ id: newId(), name: 'New label', color: LABEL_COLORS[labels().length % LABEL_COLORS.length] })
        host.projectChanged()
        render()
        renderLabels()
        const inputs = root.querySelectorAll<HTMLInputElement>('#pllabels .lrow input[type=text]')
        inputs[inputs.length - 1]?.select()
      })
      return
    }
    const del = t.closest('[data-ldel]') as HTMLElement | null
    if (del) {
      const id = del.dataset.ldel!
      const used = Object.values(D().scenes).filter((s) => s.label === id)
      void host.structural('delete label', () => {
        D().project.labels = labels().filter((l) => l.id !== id)
        host.projectChanged()
        render()
        renderLabels()
      })
      if (used.length) host.toast(`${used.length} scene${used.length === 1 ? ' keeps' : 's keep'} the label’s id until you choose another label; Ctrl+Z brings the label back.`)
    }
  })
  // Label names and colours.
  $('#pllabels').addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement
    const id = (el.closest('[data-l]') as HTMLElement | null)?.dataset.l
    const l = labels().find((x) => x.id === id)
    if (!l) return
    if (el.type === 'color') l.color = el.value
    else l.name = el.value
    host.projectChanged()
  })
  $('#pllabels').addEventListener('change', () => render())

  // Dragging cards reorders scenes: drop on a card to put the scene before
  // it (or after, on its right half), or on a chapter's empty space to put
  // it at the end of that chapter.
  let dragging: string | null = null
  root.addEventListener('dragstart', (e) => {
    const card = (e.target as HTMLElement).closest('.card[data-s]') as HTMLElement | null
    if (!card || (e.target as HTMLElement).closest('textarea,input,select')) return
    dragging = card.dataset.s!
    e.dataTransfer!.effectAllowed = 'move'
    e.dataTransfer!.setData('text/plain', dragging)
    card.classList.add('dragging')
  })
  root.addEventListener('dragend', () => {
    dragging = null
    root.querySelectorAll('.dragging,.drop-before,.drop-after,.drop-into').forEach((x) => x.classList.remove('dragging', 'drop-before', 'drop-after', 'drop-into'))
  })
  const target = (e: DragEvent): { el: HTMLElement; k: 'before' | 'after' | 'into' } | null => {
    const card = (e.target as HTMLElement).closest('.card[data-s]') as HTMLElement | null
    if (card) {
      const r = card.getBoundingClientRect()
      return { el: card, k: e.clientX > r.left + r.width / 2 ? 'after' : 'before' }
    }
    const box = (e.target as HTMLElement).closest('.cards[data-c]') as HTMLElement | null
    return box ? { el: box, k: 'into' } : null
  }
  root.addEventListener('dragover', (e) => {
    if (!dragging) return
    const t = target(e)
    root.querySelectorAll('.drop-before,.drop-after,.drop-into').forEach((x) => x.classList.remove('drop-before', 'drop-after', 'drop-into'))
    if (!t || t.el.dataset.s === dragging) return
    e.preventDefault()
    t.el.classList.add('drop-' + t.k)
  })
  root.addEventListener('drop', (e) => {
    if (!dragging) return
    const t = target(e)
    const id = dragging
    if (!t || t.el.dataset.s === id) return
    e.preventDefault()
    void host.structural('move scene', () => moveScene(id, t.el, t.k))
  })

  /** Move a scene before or after another, or to the end of a chapter. */
  function moveScene(id: string, el: HTMLElement, k: 'before' | 'after' | 'into'): void {
    const B = D().project.binder
    const src = B.find((c) => c.scenes.some((s) => s.id === id))
    const dst = B.find((c) => c.id === el.dataset.c)
    if (!src || !dst) return
    const before = JSON.stringify(B)
    const [moved] = src.scenes.splice(
      src.scenes.findIndex((s) => s.id === id),
      1
    )
    if (k === 'into') dst.scenes.push(moved)
    else {
      const ti = dst.scenes.findIndex((s) => s.id === el.dataset.s)
      dst.scenes.splice(k === 'after' ? ti + 1 : ti, 0, moved)
    }
    if (!src.scenes.length) {
      // A chapter can't be left with no scene: put it back.
      dst.scenes.splice(dst.scenes.indexOf(moved), 1)
      src.scenes.push(moved)
      host.toast('A chapter needs at least one scene. Add another scene to it first, or delete the chapter in the sidebar.')
      return
    }
    if (JSON.stringify(B) === before) return
    host.binderChanged()
    render()
  }

  /* ---------- Structure: plan chapters and scenes before writing them ---------- */

  const letter = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : String(i + 1))
  const grow = (el: HTMLTextAreaElement): void => {
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 2 + 'px'
  }
  const sceneBlank = (s: SceneFile | undefined): boolean => !!s && !s.unreadable && sceneWords(s) === 0
  /** A chapter with nothing in it yet but its line in the structure: no title, no words, no scene plans, no plan document. */
  const chapterBlank = (ch: ChapterEntry): boolean =>
    !ch.title.trim() &&
    !ch.matter &&
    ch.scenes.every((r) => sceneBlank(D().scenes[r.id]) && !D().scenes[r.id].synopsis?.trim()) &&
    planEmpty({ ...(getPlan(ch.id) || { schema: 1, id: ch.id, doc: { type: 'doc' }, updated: '' }), summary: '' })
  /** Change a scene's synopsis inside a structural step, so Ctrl+Z puts the old one back. */
  const setSynopsis = (id: string, text: string): void => {
    const s = D().scenes[id]
    if (!s || (s.synopsis || '') === text) return
    D().scenes[id] = { ...s, synopsis: text }
    host.sceneChanged(id)
  }

  function renderStructure(): string {
    const nums = numbering(D().project.binder)
    const lines = entries()
      .map((ch) => {
        const label = isBreak(ch) ? 'Intermission' : `Part ${nums.get(ch.id)}`
        const partLine =
          `<div class="sline spart" data-c="${esc(ch.id)}"><span class="snum">${label}</span>` +
          `<input class="stitle" data-k="title" value="${esc(ch.title)}" placeholder="${isBreak(ch) ? 'Intermission' : 'Part'} name (optional)" aria-label="${label} name"></div>`
        if (startsPart(ch)) return partLine
        const name = host.chapterName(ch)
        const words = ch.scenes.reduce((a, r) => a + sceneWords(D().scenes[r.id]), 0)
        const head =
          isBreak(ch) ? partLine :
          `<div class="sline sch" data-c="${esc(ch.id)}"><span class="snum" title="${esc(name)}">${esc(name)}</span>` +
          `<textarea rows="1" data-k="summary" placeholder="What happens in this chapter?" aria-label="${esc(name)}: what happens">${esc(summaryOf(ch.id))}</textarea>` +
          `<input class="stitle" data-k="title" value="${esc(ch.title)}" placeholder="Title (optional)" aria-label="${esc(name)} title">` +
          `<span class="sside"><button class="sdoc${planWords(getPlan(ch.id)) ? ' has' : ''}" data-cplan="${esc(ch.id)}" title="This chapter’s planning document, beside the text">Plan doc</button>` +
          `<span class="wc">${words ? words.toLocaleString() : ''}</span></span></div>`
        const scenes = ch.scenes
          .map((r, si) => {
            const s = D().scenes[r.id]
            if (!s || s.unreadable) return `<div class="sline ssc"><span class="snum">${letter(si)}</span><span class="note">${esc(sceneLabel(s, si))}</span></div>`
            const st = STATUSES.find((x) => x.id === s.status) || STATUSES[1]
            const w = sceneWords(s)
            return (
              `<div class="sline ssc" data-c="${esc(ch.id)}" data-s="${esc(s.id)}"><span class="snum">${letter(si)}</span>` +
              `<textarea rows="1" data-k="synopsis" placeholder="${si === 0 ? 'First scene: what happens? (optional)' : 'What happens in this scene?'}" aria-label="${esc(name)}, scene ${si + 1}: what happens">${esc(s.synopsis || '')}</textarea>` +
              `<span class="sside"><span class="sst${s.status === 'outline' ? '' : ' w'}">${esc(st.label)}</span><button data-open="${esc(s.id)}" title="Write this scene">Write</button>` +
              `<span class="wc">${w ? w.toLocaleString() : ''}</span></span></div>`
            )
          })
          .join('')
        return head + scenes
      })
      .join('')
    return (
      `<div class="struct"><p class="shint">Plan the book before you write it. Every line is a real chapter or scene, so it is in the sidebar too, ready to write; ` +
      `a scene’s plan shows greyed in the empty scene until you write over it. Nothing here is printed.<br>` +
      `<b>Enter</b> next chapter or scene · <b>Tab</b> on an empty chapter: make it a scene of the chapter above · <b>Shift+Tab</b> on a scene: start a new chapter there · ` +
      `<b>Backspace</b> on an empty line: remove it, if nothing is written there · <b>Paste</b> a list to add chapters, with indented lines as their scenes.</p>${lines}` +
      `<div class="sadd"><button id="staddch">+ Chapter</button><button id="staddpart" title="A part at the end of the book. To start one at a chapter, use + Part in the sidebar.">+ Part</button></div></div>`
    )
  }

  function onStructInput(el: HTMLInputElement | HTMLTextAreaElement): void {
    const line = el.closest('.sline') as HTMLElement | null
    if (!line) return
    const k = el.dataset.k
    if (el.tagName === 'TEXTAREA') grow(el as HTMLTextAreaElement)
    if (k === 'summary') setSummary(line.dataset.c!, el.value)
    else if (k === 'title') {
      const ch = D().project.binder.find((c) => c.id === line.dataset.c)
      if (!ch) return
      ch.title = el.value
      host.chapterChanged()
      const num = line.querySelector('.snum')
      if (num && !isPart(ch)) num.textContent = host.chapterName(ch)
    } else if (k === 'synopsis') {
      const s = D().scenes[line.dataset.s!]
      if (!s || s.unreadable) return
      s.synopsis = el.value
      host.sceneChanged(s.id)
    }
  }

  /** Put the cursor in a line after a redraw: a chapter's summary, or a scene's synopsis. */
  function focusLine(where: { c?: string; s?: string }, atEnd = true): void {
    const sel = where.s ? `.sline.ssc[data-s="${where.s}"] textarea` : `.sline.sch[data-c="${where.c}"] textarea`
    const el = root.querySelector<HTMLTextAreaElement>(sel)
    if (!el) return
    el.focus()
    const at = atEnd ? el.value.length : 0
    el.setSelectionRange(at, at)
    el.scrollIntoView({ block: 'nearest' })
  }
  const lines = (): HTMLTextAreaElement[] => [...root.querySelectorAll<HTMLTextAreaElement>('.struct .sline textarea')]
  const lineOf = (el: HTMLElement): { c: string; s?: string } => {
    const l = el.closest('.sline') as HTMLElement
    return { c: l.dataset.c!, s: l.dataset.s }
  }
  const binder = (): ChapterEntry[] => D().project.binder
  const chapterById = (id: string): ChapterEntry | undefined => binder().find((c) => c.id === id)

  /** A new chapter after `after` (or first, if '' and there are none), with one scene to write. */
  function addChapterAfter(after: string, summary = ''): Promise<void> {
    let made = ''
    return host
      .structural('plan chapter', () => {
        made = insertChapter(after, summary)
        host.binderChanged()
      })
      .then(() => {
        render()
        if (made) focusLine({ c: made })
      })
  }
  function insertChapter(after: string, summary: string): string {
    const ch = newChapter('', [])
    ch.scenes.push(host.newScene('outline'))
    const i = binder().findIndex((c) => c.id === after)
    // Before any back matter when there is nothing to go after.
    const at = i >= 0 ? i + 1 : binder().length
    binder().splice(at, 0, ch)
    if (summary) setSummary(ch.id, summary)
    return ch.id
  }
  /** A new part after the last chapter, to plan the chapters of. */
  function addPart(): Promise<void> {
    let made = ''
    return host
      .structural('add part', () => {
        const ch = newChapter('', [])
        ch.kind = 'unnumbered'
        ch.matter = 'part'
        ch.scenes.push(host.newScene('draft'))
        const last = entries().at(-1)
        binder().splice(last ? binder().indexOf(last) + 1 : binder().length, 0, ch)
        made = ch.id
        host.binderChanged()
      })
      .then(() => {
        render()
        root.querySelector<HTMLInputElement>(`.spart[data-c="${made}"] input`)?.focus()
      })
  }
  function addSceneAfter(chId: string, after: string, synopsis = ''): string {
    const ch = chapterById(chId)
    if (!ch) return ''
    const ref = host.newScene('outline')
    if (synopsis) D().scenes[ref.id].synopsis = synopsis
    const i = ch.scenes.findIndex((r) => r.id === after)
    ch.scenes.splice(i >= 0 ? i + 1 : ch.scenes.length, 0, ref)
    return ref.id
  }

  /** Tab on a chapter line: an empty chapter becomes a scene at the end of the chapter above. */
  function demote(chId: string): void {
    const ch = chapterById(chId)
    const list = chapters()
    const above = list[list.findIndex((c) => c.id === chId) - 1]
    if (!ch || !above || isPart(binder()[binder().indexOf(ch) - 1])) return
    if (!chapterBlank(ch)) {
      // Not empty: Tab goes on to its first scene.
      return focusLine({ s: ch.scenes[0]?.id }, false)
    }
    const text = summaryOf(chId).trim()
    let target = ''
    void host
      .structural('make it a scene', () => {
        binder().splice(binder().indexOf(ch), 1)
        const last = above.scenes[above.scenes.length - 1]
        const lastScene = last && D().scenes[last.id]
        if (above.scenes.length === 1 && sceneBlank(lastScene) && !lastScene!.synopsis?.trim()) {
          // The chapter above has only its empty first scene: this line fills it.
          target = last.id
          setSynopsis(last.id, text)
          for (const r of ch.scenes) host.dropScene(r.id)
        } else {
          above.scenes.push(...ch.scenes)
          target = ch.scenes[0].id
          setSynopsis(target, text)
          for (const r of ch.scenes.slice(1)) {
            above.scenes.splice(above.scenes.findIndex((x) => x.id === r.id), 1)
            host.dropScene(r.id)
          }
        }
        host.binderChanged()
      })
      .then(() => {
        render()
        focusLine({ s: target })
      })
  }

  /** Shift+Tab on a scene line: a new chapter starts with this scene; the scenes after it go with it. */
  function promote(sid: string): void {
    const ch = binder().find((c) => c.scenes.some((r) => r.id === sid))
    if (!ch) return
    const i = ch.scenes.findIndex((r) => r.id === sid)
    if (i === 0) return focusLine({ c: ch.id })
    let made = ''
    void host
      .structural('start a chapter here', () => {
        const nc = newChapter('', [])
        nc.scenes = ch.scenes.splice(i)
        binder().splice(binder().indexOf(ch) + 1, 0, nc)
        made = nc.id
        const s = D().scenes[sid]
        if (sceneBlank(s) && s.synopsis?.trim()) {
          // A scene line typed as a chapter: its words are the chapter's plan.
          setSummary(nc.id, s.synopsis.trim())
          setSynopsis(sid, '')
        }
        host.binderChanged()
      })
      .then(() => {
        render()
        focusLine({ c: made })
      })
  }

  /** Backspace on an empty line: take it out, if nothing is written there. */
  function removeLine(where: { c: string; s?: string }): boolean {
    const ch = chapterById(where.c)
    if (!ch) return false
    const all = lines()
    const me = all.findIndex((el) => {
      const l = lineOf(el)
      return l.c === where.c && l.s === where.s
    })
    const prev = all[me - 1] ? lineOf(all[me - 1]) : null
    if (where.s) {
      const s = D().scenes[where.s]
      if (ch.scenes.length < 2 || !sceneBlank(s)) return false
      void host
        .structural('remove planned scene', () => {
          ch.scenes.splice(
            ch.scenes.findIndex((r) => r.id === where.s),
            1
          )
          host.dropScene(where.s!)
          host.binderChanged()
        })
        .then(() => {
          render()
          if (prev) focusLine(prev)
        })
      return true
    }
    if (!chapterBlank(ch) || summaryOf(ch.id).trim() || binder().length < 2) return false
    void host
      .structural('remove planned chapter', () => {
        binder().splice(binder().indexOf(ch), 1)
        for (const r of ch.scenes) host.dropScene(r.id)
        host.binderChanged()
      })
      .then(() => {
        render()
        if (prev && prev.c !== ch.id) focusLine(prev)
      })
    return true
  }

  /** A pasted list: its first line goes where the cursor is, the rest become chapters and scenes after it. */
  function pasteOutline(el: HTMLTextAreaElement, text: string): boolean {
    const items = parseOutline(text)
    if (items.length < 2) return false
    const here = lineOf(el)
    let chId = here.c
    let after = here.s || ''
    let last: { c?: string; s?: string } = here
    void host
      .structural('paste outline', () => {
        const [first, ...rest] = items
        // Pasted onto the end of words already there: keep the space between them.
        const before = el.value.slice(0, el.selectionStart)
        const rawFirst = text.split(/\r?\n/).find((l) => l.trim()) || ''
        const gap = before && !/\s$/.test(before) && /^\s/.test(rawFirst) ? ' ' : ''
        const v = before + gap + first.text + el.value.slice(el.selectionEnd)
        if (here.s) setSynopsis(here.s, v)
        else setSummary(here.c, v)
        // A first scene line still empty takes the first scene pasted.
        let blankFirst = !here.s && chapterById(chId)?.scenes.length === 1 ? chapterById(chId)!.scenes[0].id : ''
        if (blankFirst && !(sceneBlank(D().scenes[blankFirst]) && !D().scenes[blankFirst].synopsis?.trim())) blankFirst = ''
        for (const it of rest) {
          if (it.level === 0) {
            chId = insertChapter(chId, it.text)
            after = ''
            blankFirst = chapterById(chId)!.scenes[0].id
            last = { c: chId }
          } else if (blankFirst) {
            setSynopsis(blankFirst, it.text)
            after = blankFirst
            last = { s: blankFirst }
            blankFirst = ''
          } else {
            after = addSceneAfter(chId, after, it.text)
            last = { s: after }
          }
        }
        host.binderChanged()
      })
      .then(() => {
        render()
        focusLine(last)
        host.toast(`Added ${items.length - 1} line${items.length === 2 ? '' : 's'} from the pasted list. Ctrl+Z takes them out again.`)
      })
    return true
  }

  // Ctrl+Z in a line not typed in since the cursor came to it undoes the last
  // structure step (a chapter or scene added, moved, removed); once you've typed
  // there, it undoes your typing first, as in any text box.
  const focusedAs = new WeakMap<HTMLTextAreaElement, string>()
  root.addEventListener('focusin', (e) => {
    const el = e.target as HTMLTextAreaElement
    if (el.tagName === 'TEXTAREA' && el.closest('.struct')) focusedAs.set(el, el.value)
  })
  root.addEventListener('keydown', (e) => {
    const el = e.target as HTMLTextAreaElement
    if (e.key === 'Enter' && el.closest('.spart')) {
      e.preventDefault()
      return void addChapterAfter(lineOf(el).c)
    }
    if (el.tagName !== 'TEXTAREA' || !el.closest('.struct')) return
    const where = lineOf(el)
    const k = e.key
    const zy = (e.ctrlKey || e.metaKey) && !e.altKey ? k.toLowerCase() : ''
    if ((zy === 'z' || zy === 'y') && focusedAs.get(el) === el.value) {
      e.preventDefault()
      const at = lines().indexOf(el)
      host.undoStructure(zy === 'y' || e.shiftKey)
      // Back to about the same line, now that the lines have changed.
      const all = lines()
      const back = all[Math.min(at, all.length - 1)]
      if (back) {
        back.focus()
        back.setSelectionRange(back.value.length, back.value.length)
      }
      return
    }
    if (k === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      if (!where.s) return void addChapterAfter(where.c)
      let made = ''
      void host
        .structural('plan scene', () => {
          made = addSceneAfter(where.c, where.s!)
          host.binderChanged()
        })
        .then(() => {
          render()
          focusLine({ s: made })
        })
      return
    }
    if (k === 'Tab' && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      if (e.shiftKey) {
        if (where.s) promote(where.s)
        return
      }
      if (!where.s) return demote(where.c)
      // Tab on a scene line goes on to the next line.
      const all = lines()
      all[all.indexOf(el) + 1]?.focus()
      return
    }
    if (k === 'Backspace' && !el.value && el.selectionStart === 0) {
      if (removeLine(where)) e.preventDefault()
      return
    }
    const up = k === 'ArrowUp' && el.selectionStart === 0 && el.selectionEnd === 0
    const down = k === 'ArrowDown' && el.selectionStart === el.value.length
    if ((up || down) && !e.shiftKey) {
      const all = lines()
      const next = all[all.indexOf(el) + (up ? -1 : 1)]
      if (!next) return
      e.preventDefault()
      next.focus()
      const at = up ? next.value.length : 0
      next.setSelectionRange(at, at)
    }
  })
  root.addEventListener('paste', (e) => {
    const el = e.target as HTMLTextAreaElement
    if (el.tagName !== 'TEXTAREA' || !el.closest('.struct')) return
    const text = e.clipboardData?.getData('text/plain') || ''
    if (pasteOutline(el, text)) e.preventDefault()
  })

  return { open, close, isOpen, render, setMode }
}
