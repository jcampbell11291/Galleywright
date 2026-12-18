// The Plan view: the book's scenes as index cards on a corkboard, or as rows
// in an outline, with each scene's synopsis, point of view, label and status.
// Cards can be dragged to reorder scenes. Nothing here is printed.
import { LABEL_COLORS, STATUSES, newId, sceneLabel, sceneWords, type ChapterEntry, type ProjectData, type SceneFile, type SceneStatus } from '../../core/model'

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
  /** Names for the point-of-view list: the glossary's characters. */
  povNames(): string[]
  esc(s: string): string
  toast(t: string): void
}

type Mode = 'cards' | 'outline'

export function initPlan(host: PlanHost) {
  const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T
  const root = $('#plan')
  const esc = host.esc
  let mode: Mode = (localStorage.getItem('galley:plan') as Mode) === 'outline' ? 'outline' : 'cards'
  const filter = { label: '', pov: '', status: '' }

  const D = (): ProjectData => host.data()!
  /** Chapters worth planning: leave out title, copyright, contents and the like; keep prologue and epilogue. */
  const STORY_MATTER = ['prologue', 'epilogue']
  const chapters = (): ChapterEntry[] => D().project.binder.filter((ch) => !ch.matter || STORY_MATTER.includes(ch.matter))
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
    $('#plcards').classList.toggle('on', mode === 'cards')
    $('#ploutline').classList.toggle('on', mode === 'outline')
  }

  function renderCards(): string {
    return chapters()
      .map((ch) => {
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
        return `<section class="pch" data-c="${esc(ch.id)}"><h3>${esc(host.chapterName(ch))}${ch.title.trim() && ch.kind === 'chapter' ? ` · ${esc(ch.title.trim())}` : ''}</h3><div class="cards" data-c="${esc(ch.id)}">${cards}</div></section>`
      })
      .join('')
  }

  function renderOutline(): string {
    const rows = chapters()
      .map((ch) => {
        const head = `<tr class="och"><td colspan="7">${esc(host.chapterName(ch))}${ch.title.trim() && ch.kind === 'chapter' ? ` · ${esc(ch.title.trim())}` : ''}</td></tr>`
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
    body.innerHTML = mode === 'cards' ? renderCards() : renderOutline()
    body.scrollTop = top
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
    if ((e.target as HTMLElement).closest('#plbody')) onField(e)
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
    if (t.id === 'plcards') return setMode('cards')
    if (t.id === 'ploutline') return setMode('outline')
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

  return { open, close, isOpen, render, setMode }
}
