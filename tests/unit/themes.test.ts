import { describe, expect, it } from 'vitest'
import { cleanSettings, FONTS } from '../../src/core/model'
import { applyTheme, BUILT_IN, freeName, hasPage, LOOK_KEYS, makeTheme, matches, mergeThemes, PAGE_KEYS, readThemes, themeFile } from '../../src/core/themes'

const book = cleanSettings({ trim: '6x9', w: 6, h: 9, headVerso: 'custom', headVersoText: 'My words', swear: 3, notes: 'book', partRestart: true })

describe('themes', () => {
  it('come with valid settings only, and leave the page size alone', () => {
    for (const t of BUILT_IN) {
      const s = applyTheme(book, t)
      expect(matches(s, t), t.name).toBe(true)
      expect(FONTS).toContain(s.font)
      expect([s.trim, s.w, s.h]).toEqual(['6x9', 6, 9])
      expect(hasPage(t)).toBe(false)
    }
  })
  it('leave the book’s own words and organization alone', () => {
    const s = applyTheme(book, makeTheme('x', cleanSettings({ font: 'Lora' }), true))
    expect(s).toMatchObject({ font: 'Lora', w: 5.5, headVersoText: 'My words', swear: 3, notes: 'book', partRestart: true })
  })
  it('survive a trip through a file', () => {
    const t = [makeTheme('One', book, true), makeTheme('Two', book, false)]
    expect(readThemes(JSON.parse(themeFile(t)))).toEqual(t)
  })
  it('are checked when read', () => {
    expect(readThemes({ themes: [] })).toBeNull()
    expect(readThemes(null)).toBeNull()
    const [t, ...rest] = readThemes({ app: 'galleywright-themes', themes: [{ id: '"><b>', name: 'X', settings: { font: "a';}", size: 900, w: 6, title: 'no' } }, { name: '' }, 4] })!
    expect(rest).toEqual([])
    expect(t.id).toMatch(/^[0-9A-Z]{26}$/)
    expect(t.settings.font).toBe('EB Garamond')
    expect(t.settings.size).toBeLessThan(100)
    // Half a page size isn't one.
    expect(Object.keys(t.settings).sort()).toEqual([...LOOK_KEYS].sort())
  })
  it('merge without doubles, and rename a clash', () => {
    const a = makeTheme('Mine', book, false)
    const b = { ...makeTheme('Mine', cleanSettings({}), false), id: a.id }
    expect(mergeThemes([a], [a]).added).toBe(0)
    const { themes, added } = mergeThemes([a], [b])
    expect(added).toBe(1)
    expect(themes[1].name).toBe('Mine 2')
    expect(themes[1].id).not.toBe(a.id)
    expect(freeName('A', ['a', 'A 2'])).toBe('A 3')
  })
  it('cover every setting on purpose', () => {
    const left = Object.keys(book).filter((k) => !(LOOK_KEYS as readonly string[]).includes(k) && !(PAGE_KEYS as readonly string[]).includes(k))
    expect(left.sort()).toEqual(['headRectoText', 'headVersoText', 'notes', 'partRestart', 'swear'])
  })
})
