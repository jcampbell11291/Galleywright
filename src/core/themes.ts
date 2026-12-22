// Themes: a book's look saved under a name, to use in another book. They belong
// to the app on this computer, not to a book, and hold settings only, no text.

import { cleanSettings, newId, type BookSettings } from './model'

/** What a theme always sets. A book's own wording (custom page headers) and how it's organized stay with the book. */
export const LOOK_KEYS = [
  'font', 'size', 'lead', 'align', 'indent', 'hyph', 'widows',
  'opening', 'chLabel', 'sink', 'recto', 'dropcap', 'leadin', 'capsTitle', 'orn',
  'headVerso', 'headRecto', 'headStyle', 'folio', 'openerHead', 'openerFolio',
  'partPage', 'partLabel'
] as const satisfies readonly (keyof BookSettings)[]
/** What it sets only if it was saved with the page size. */
export const PAGE_KEYS = ['trim', 'w', 'h', 'mt', 'mb', 'mi', 'mo', 'bleed'] as const satisfies readonly (keyof BookSettings)[]

export interface Theme {
  id: string
  name: string
  settings: Partial<BookSettings>
}
export interface ThemeFile {
  app: 'galleywright-themes'
  schema: 1
  themes: Theme[]
}
export const MAX_THEMES = 200

const pick = (s: BookSettings, keys: readonly (keyof BookSettings)[]): Partial<BookSettings> => Object.fromEntries(keys.map((k) => [k, s[k]]))
export const hasPage = (t: Theme): boolean => t.settings.w !== undefined

export function makeTheme(name: string, s: BookSettings, page: boolean): Theme {
  return { id: newId(), name: name.trim().slice(0, 60), settings: { ...pick(s, LOOK_KEYS), ...(page ? pick(s, PAGE_KEYS) : {}) } }
}

/** The book's settings with a theme's on top, everything checked. */
export function applyTheme(s: BookSettings, t: Theme): BookSettings {
  return cleanSettings({ ...s, ...t.settings })
}

/** True if the book looks as the theme says already. */
export const matches = (s: BookSettings, t: Theme): boolean => Object.entries(t.settings).every(([k, v]) => s[k as keyof BookSettings] === v)

/** Themes from a file: only known settings with sensible values, and whole page sizes or none. Null if it isn't a theme file. */
export function readThemes(raw: unknown): Theme[] | null {
  const f = raw as ThemeFile
  if (!f || typeof f !== 'object' || f.app !== 'galleywright-themes' || !Array.isArray(f.themes)) return null
  return f.themes
    .filter((t) => t && typeof t === 'object' && typeof t.name === 'string' && t.name.trim() && t.settings && typeof t.settings === 'object')
    .slice(0, MAX_THEMES)
    .map((t) => ({ ...makeTheme(t.name, cleanSettings(t.settings), PAGE_KEYS.every((k) => k in t.settings)), id: typeof t.id === 'string' && /^[0-9A-Z]{26}$/.test(t.id) ? t.id : newId() }))
}
export const themeFile = (themes: Theme[]): string => JSON.stringify({ app: 'galleywright-themes', schema: 1, themes } satisfies ThemeFile, null, 1)

/** `name`, or `name 2`, `name 3`… if it's taken. */
export function freeName(name: string, taken: string[]): string {
  const low = new Set(taken.map((t) => t.toLowerCase()))
  let out = name
  for (let i = 2; low.has(out.toLowerCase()); i++) out = `${name} ${i}`
  return out
}
/** Add themes from a file to the ones here. One that's here already, look and all, is left out. */
export function mergeThemes(own: Theme[], incoming: Theme[]): { themes: Theme[]; added: number } {
  const themes = [...own]
  for (const t of incoming) {
    if (themes.length >= MAX_THEMES) break
    if (themes.some((o) => o.name === t.name && JSON.stringify(o.settings) === JSON.stringify(t.settings))) continue
    themes.push({ ...t, id: themes.some((o) => o.id === t.id) ? newId() : t.id, name: freeName(t.name, themes.map((o) => o.name)) })
  }
  return { themes, added: themes.length - own.length }
}

const base = cleanSettings({})
const built = (id: string, name: string, s: Partial<BookSettings>): Theme => ({ id, name, settings: { ...pick(base, LOOK_KEYS), ...s } })
/** The ones that come with the app. */
export const BUILT_IN: Theme[] = [
  built('modern', 'Modern', {}),
  built('classic', 'Classic', { opening: 'classic', dropcap: '3', sink: 25, font: 'Libre Caslon Text', size: 10.5, lead: 1.4, orn: '* * *', headStyle: 'it', recto: true }),
  built('literary', 'Literary', { opening: 'classic', chLabel: 'bare', dropcap: 'raised', sink: 30, font: 'Cormorant Garamond', size: 13, lead: 1.25, orn: '⁂', folio: 'bc' }),
  built('thriller', 'Thriller', { font: 'Source Serif 4', size: 11, lead: 1.35, sink: 15, orn: '◆', headStyle: 'plain', folio: 'to' }),
  built('plain', 'Plain', { opening: 'classic', chLabel: 'digit', dropcap: 'none', leadin: false, font: 'Crimson Pro', size: 12, orn: '', headStyle: 'plain', sink: 15 }),
  built('large', 'Large print', { opening: 'classic', chLabel: 'num', dropcap: 'none', leadin: false, font: 'Literata', size: 16, lead: 1.4, align: 'left', hyph: false, indent: 1.5, orn: '* * *', headStyle: 'plain', sink: 10 })
]
