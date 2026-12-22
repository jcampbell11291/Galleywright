// The themes at the top of Book setup: looks to use, save, share and delete.

import { type BookSettings } from '../../core/model'
import { applyTheme, BUILT_IN, freeName, hasPage, makeTheme, matches, MAX_THEMES, mergeThemes, themeFile, type Theme } from '../../core/themes'
import type { GalleyApi } from '../../shared/api'

export interface ThemesHost {
  api: GalleyApi
  settings(): BookSettings | null
  /** Change the book's settings and lay it out again. */
  setSettings(s: BookSettings): void
  /** Tells one book from another, so an undo can't land in the wrong one. */
  book(): string
  ask(text: string, ok: string, opts?: { input?: string; label?: string }): Promise<string | null>
  toast(text: string, undo?: () => void): void
  esc(s: string): string
}

export function initThemes(host: ThemesHost): { render(): void } {
  const box = document.querySelector<HTMLElement>('#themes')!
  let own: Theme[] = []
  const all = (): Theme[] => [...BUILT_IN, ...own]
  const failed = (what: string) => (e: Error) => host.toast(`${what}: ${e.message}`)

  function render(): void {
    const s = host.settings()
    if (!s) return
    const row = (t: Theme, mine: boolean): string =>
      `<div class="theme" data-t="${t.id}"><button data-ta="use" class="tuse" aria-pressed="${matches(s, t)}" style="font-family:'${t.settings.font}',serif" title="${mine && hasPage(t) ? `Use this look and its page size, ${t.settings.w} × ${t.settings.h} in` : 'Use this look. Page size and margins stay as they are.'}">${host.esc(t.name)}</button>` +
      (mine ? `<button data-ta="share" title="Save this theme as a file" aria-label="Save ${host.esc(t.name)} as a file">Export</button><button data-ta="del" title="Delete this theme" aria-label="Delete ${host.esc(t.name)}">×</button>` : '') +
      '</div>'
    box.innerHTML = `<div class="tgrid">${BUILT_IN.map((t) => row(t, false)).join('')}</div>${own.length ? `<h4>Yours</h4>${own.map((t) => row(t, true)).join('')}` : ''}`
  }
  /** Keep the list on disk first, so what's shown is what's saved. */
  async function keep(next: Theme[]): Promise<void> {
    await host.api.saveThemes(next)
    own = next
    render()
  }
  function use(t: Theme): void {
    const s = host.settings()
    if (!s || matches(s, t)) return
    const before = { ...s }
    const book = host.book()
    host.setSettings(applyTheme(s, t))
    host.toast(`The book now uses “${t.name}”.`, () => {
      if (host.book() === book && host.settings()) host.setSettings(before)
    })
  }
  box.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ta]')
    const t = b && all().find((x) => x.id === b.closest<HTMLElement>('[data-t]')!.dataset.t)
    if (!b || !t) return
    if (b.dataset.ta === 'use') use(t)
    else if (b.dataset.ta === 'share') void host.api.saveExport(`${t.name} theme`, 'json', themeFile([t])).then((p) => p && host.toast(`Theme saved to ${p}.`), failed('Couldn’t save the theme'))
    else {
      const was = own
      void keep(own.filter((x) => x !== t)).then(
        () => host.toast(`Theme “${t.name}” deleted. Books that use it keep their look.`, () => void keep(was).catch(failed('Couldn’t bring the theme back'))),
        failed('Couldn’t delete the theme')
      )
    }
  })
  document.querySelector<HTMLElement>('#themesave')!.onclick = async (): Promise<void> => {
    if (!host.settings()) return
    if (own.length >= MAX_THEMES) return host.toast(`There’s room for ${MAX_THEMES} themes. Delete one first.`)
    const name = (await host.ask('Save this book’s look as a theme', 'Save', { input: freeName('My theme', all().map((t) => t.name)), label: 'Name' }))?.trim()
    const s = host.settings()
    if (!name || !s) return
    const t = makeTheme(name, s, document.querySelector<HTMLInputElement>('#themepage')!.checked)
    const same = own.find((x) => x.name.toLowerCase() === t.name.toLowerCase())
    if (same && (await host.ask(`Replace your theme “${same.name}”?`, 'Replace')) === null) return
    await keep(same ? own.map((x) => (x === same ? { ...t, id: same.id } : x)) : [...own, { ...t, name: freeName(t.name, BUILT_IN.map((x) => x.name)) }]).then(() => host.toast('Theme saved. It’s in Book setup in every book on this computer.'), failed('Couldn’t save the theme'))
  }
  document.querySelector<HTMLElement>('#themeimport')!.onclick = async (): Promise<void> => {
    try {
      const got = await host.api.importThemes()
      if (!got) return
      const { themes, added } = mergeThemes(own, got)
      await keep(themes)
      host.toast(added === 1 ? `Theme “${themes[themes.length - 1].name}” added.` : added ? `${added} themes added.` : 'You have that theme already.')
    } catch (e) {
      failed('Couldn’t add the theme')(e as Error)
    }
  }
  void host.api.readThemes().then((t) => ((own = t), render()), failed('Couldn’t read your themes'))
  return { render }
}
