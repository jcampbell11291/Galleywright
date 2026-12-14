// The Claude panel: continuity check, notes on a selection, and a brainstorm chat.
// Requests go through the main process, which holds the API key; this page never sees it.
import type { EditorView } from 'prosemirror-view'
import { bookContext, costText, findQuote, parseFindings, parseNotes, type ChatTurn, type ClaudeRequest, type NoteKind } from '../../core/claude'
import { newId, type ProjectData, type SceneComment } from '../../core/model'
import type { ClaudeAnswer, ClaudeStatus } from '../../shared/api'

export interface ClaudeHost {
  data(): ProjectData | null
  view(): EditorView | null
  scene(): string
  addComment(text: string, author: SceneComment['author'], range: { from: number; to: number }): unknown
  toast(t: string): void
  esc(s: string): string
}

const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T
const api = window.galley

/** The open scene as plain text, with each character's position in the editor. */
function sceneMap(view: EditorView): { text: string; pos: number[] } {
  let text = ''
  const pos: number[] = []
  view.state.doc.descendants((node, p) => {
    if (!node.isTextblock) return true
    if (text) {
      text += '\n'
      pos.push(-1)
    }
    node.forEach((child, off) => {
      const start = p + 1 + off
      if (child.isText) {
        const t = child.text || ''
        for (let i = 0; i < t.length; i++) {
          text += t[i]
          pos.push(start + i)
        }
      } else {
        text += ' '
        pos.push(start)
      }
    })
    return false
  })
  return { text, pos }
}

export function initClaude(host: ClaudeHost): { open(): void; close(): void; test: Record<string, unknown> } {
  const panel = $('#claudep')
  const status = $('#cstatus')
  const stop = $<HTMLButtonElement>('#cstop')
  const chatEl = $('#cchat')
  const input = $<HTMLTextAreaElement>('#cin')
  let st: ClaudeStatus | null = null
  let busy = ''
  let turns: ChatTurn[] = []
  let streamTo: HTMLElement | null = null
  const esc = host.esc

  async function refresh(): Promise<void> {
    st = await api.claudeStatus()
    $('#ckey').hidden = st.hasKey
    $('#cmain').hidden = !st.hasKey
    $('#cwho').textContent = st.hasKey ? `Using your key ending ${st.hint} with ${st.model}.${st.weakStorage ? ' This system has no keyring, so the key is only lightly protected.' : ''}` : ''
  }

  function setBusy(id: string, what: string): void {
    busy = id
    status.textContent = what
    stop.hidden = !id
    for (const b of Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-ask]'))) b.disabled = !!id
  }

  async function run(req: ClaudeRequest, what: string): Promise<ClaudeAnswer | null> {
    if (busy) return null
    const id = newId()
    setBusy(id, what)
    try {
      const a = await api.claudeAsk(id, req)
      status.textContent = `Done. ${costText(a.usage)}.`
      return a
    } catch (e) {
      status.textContent = (e as Error).message
      return null
    } finally {
      setBusy('', status.textContent || '')
    }
  }

  api.onClaudeDelta((id, t) => {
    if (id !== busy || !streamTo) return
    streamTo.textContent += t
    chatEl.scrollTop = chatEl.scrollHeight
  })
  stop.onclick = (): void => void (busy && api.claudeCancel(busy))

  // Key
  $('#ckeysave').onclick = async (): Promise<void> => {
    const inp = $<HTMLInputElement>('#ckeyin')
    status.textContent = 'Checking the key with Anthropic…'
    try {
      await api.claudeSetKey(inp.value)
      inp.value = ''
      status.textContent = 'Key saved and encrypted on this computer.'
    } catch (e) {
      status.textContent = (e as Error).message
    }
    await refresh()
  }
  $('#cforget').onclick = async (): Promise<void> => {
    await api.claudeClearKey()
    status.textContent = 'Key removed from this computer.'
    await refresh()
  }

  const ready = (): { data: ProjectData; view: EditorView; scene: string } | null => {
    const data = host.data()
    const view = host.view()
    const scene = host.scene()
    if (!data || !view || !scene) {
      host.toast('Open a scene first.')
      return null
    }
    if (data.scenes[scene]?.unreadable) {
      host.toast('This scene’s file couldn’t be read, so Claude can’t work on it.')
      return null
    }
    return { data, view, scene }
  }

  // Continuity
  async function check(): Promise<void> {
    const r = ready()
    if (!r) return
    const map = sceneMap(r.view)
    if (!map.text.trim()) return host.toast('This scene is empty.')
    const out = $('#ccheckout')
    out.innerHTML = ''
    const a = await run({ kind: 'continuity', context: bookContext(r.data, r.scene), scene: map.text }, 'Claude is reading the scene against your notes and earlier chapters…')
    if (!a) return
    let found
    try {
      found = parseFindings(a.text)
    } catch (e) {
      status.textContent = (e as Error).message
      return
    }
    // The scene may have changed while Claude read it, so look the quotes up again.
    if (host.scene() !== r.scene) return void (status.textContent += ' You moved to another scene, so the comments were not added.')
    const now = sceneMap(r.view)
    const lost: string[] = []
    let placed = 0
    for (const f of found) {
      const hit = findQuote(now.text, f.quote)
      let from = hit ? now.pos[hit.from] : -1
      let to = hit ? now.pos[hit.to - 1] : -1
      if (hit && from < 0) from = now.pos[hit.from + 1]
      if (hit && to < 0) to = now.pos[hit.to - 2]
      if (from >= 0 && to >= 0 && to + 1 > from) {
        host.addComment(f.note, 'claude', { from, to: to + 1 })
        placed++
      } else lost.push(`<li><q>${esc(f.quote)}</q> ${esc(f.note)}</li>`)
    }
    out.innerHTML =
      (found.length ? `<p class="note">${placed} comment${placed === 1 ? '' : 's'} added beside the text.</p>` : '<p class="note">Claude found no continuity problems in this scene.</p>') +
      (lost.length ? `<p class="note">These couldn't be matched to the text:</p><ul class="clost">${lost.join('')}</ul>` : '')
  }
  $('#ccheck').onclick = (): void => void check()

  // Notes on a selection
  async function notes(): Promise<void> {
    const r = ready()
    if (!r) return
    const { from, to } = r.view.state.selection
    const selection = r.view.state.doc.textBetween(from, to, '\n', ' ')
    if (!selection.trim()) return host.toast('Select a passage first.')
    const mode = $<HTMLSelectElement>('#cmode').value as NoteKind
    const out = $('#cnotesout')
    out.innerHTML = ''
    const a = await run({ kind: 'notes', context: bookContext(r.data, r.scene), scene: sceneMap(r.view).text, selection, mode }, 'Claude is reading your selection…')
    if (!a) return
    let n
    try {
      n = parseNotes(a.text)
    } catch (e) {
      status.textContent = (e as Error).message
      return
    }
    out.innerHTML =
      `<div class="cnote"><p>${esc(n.comment)}</p><div class="badd"><button data-keep>Keep as a comment</button></div></div>` +
      n.suggestions.map((s, i) => `<div class="cnote sug"><p class="stext">${esc(s.text)}</p>${s.why ? `<p class="note">${esc(s.why)}</p>` : ''}<div class="badd"><button class="pri" data-use="${i}">Use this</button></div></div>`).join('')
    out.querySelector<HTMLButtonElement>('[data-keep]')!.onclick = (): void => {
      const v = host.view()
      if (!v || host.scene() !== r.scene || to > v.state.doc.content.size || v.state.doc.textBetween(from, to, '\n', ' ') !== selection)
        return host.toast('The passage has changed since you asked, so the comment was not added.')
      host.addComment(n.comment, 'claude', { from, to })
    }
    out.querySelectorAll<HTMLButtonElement>('[data-use]').forEach((b) => {
      b.onclick = (): void => {
        const v = host.view()
        const s = n.suggestions[+b.dataset.use!]
        // Replace only if the passage is still exactly what was sent.
        if (!v || host.scene() !== r.scene || to > v.state.doc.content.size || v.state.doc.textBetween(from, to, '\n', ' ') !== selection)
          return host.toast('The passage has changed since you asked, so it was not replaced.')
        v.dispatch(v.state.tr.insertText(s.text, from, to))
        v.focus()
        host.toast('Replaced. Ctrl+Z undoes it.')
        out.innerHTML = ''
      }
    })
  }
  $('#cnote').onclick = (): void => void notes()

  // Brainstorm
  const bubble = (t: ChatTurn): HTMLElement => {
    const d = document.createElement('div')
    d.className = 'cmsg ' + t.role
    d.textContent = t.text
    chatEl.append(d)
    chatEl.scrollTop = chatEl.scrollHeight
    return d
  }
  async function send(): Promise<void> {
    const data = host.data()
    const q = input.value.trim()
    if (!q || !data || busy) return
    input.value = ''
    const t: ChatTurn = { role: 'user', text: q }
    turns.push(t)
    bubble(t)
    streamTo = bubble({ role: 'assistant', text: '' })
    const a = await run({ kind: 'chat', context: bookContext(data, host.scene()), turns }, 'Claude is thinking…')
    if (a) {
      streamTo.textContent = a.text
      turns.push({ role: 'assistant', text: a.text })
    } else {
      // Drop the unanswered question so the conversation stays well-formed.
      turns.pop()
      streamTo.remove()
      input.value = q
    }
    streamTo = null
  }
  $('#csend').onclick = (): void => void send()
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      void send()
    }
  })
  $('#cclear').onclick = (): void => {
    if (busy) return
    turns = []
    chatEl.innerHTML = ''
  }

  $('#xclaude').onclick = (): void => close()
  function open(): void {
    panel.classList.add('open')
    document.body.classList.add('claudeopen')
    void refresh()
  }
  function close(): void {
    panel.classList.remove('open')
    document.body.classList.remove('claudeopen')
  }
  return { open, close, test: { check, notes, send, refresh, turns: () => turns } }
}
