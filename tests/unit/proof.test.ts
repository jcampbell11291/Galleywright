// The swearing check: no per-word flags, only a warning when a scene swears more than the book's limit.
import { describe, expect, it } from 'vitest'
import { cleanSettings, DEFAULT_SETTINGS } from '../../src/core/model'
import { readDoc } from '../../src/editor/editor'
import { buildDecorations, countSwearing, heavySwearing, swearIssues } from '../../src/editor/proof'
import { markupToDoc } from '../../src/editor/textops'

const doc = (md: string) => readDoc(markupToDoc(md)).doc
const filler = (n: number): string => Array.from({ length: n }, (_, i) => `word${i % 10 === 0 ? '' : 's'}`).join(' ')

describe('swearing', () => {
  it('counts swear words, not innocent look-alikes', () => {
    const c = countSwearing(doc('Damn it. What the hell? Shitty day, you bastards. Hello, Dick, the bloody knife, a class assessment, a prick of the needle, the Shell station.'))
    expect(c.swears).toBe(4)
    expect(c.words).toBe(25)
  })
  it('flags nothing at an ordinary rate, and every swear word once the scene is over the limit', () => {
    const light = doc(`Fuck. ${filler(300)} Shit. ${filler(300)} Damn.`)
    expect(heavySwearing(countSwearing(light), 10)).toBe(false)
    expect(swearIssues(light, 10).size).toBe(0)

    const heavy = doc(`“Fuck this,” he said. “Shit. Damn it to hell, you asshole.”\n\n${filler(100)}`)
    expect(countSwearing(heavy).swears).toBe(5)
    expect(heavySwearing(countSwearing(heavy), 10)).toBe(true)
    const lints = [...swearIssues(heavy, 10).values()].flat()
    expect(lints.map((l) => l.kind)).toEqual(Array(5).fill('Swearing'))
    expect(lints[0].message).toContain('more than 10 per 1,000 words')
    expect(buildDecorations(heavy, new Map(), new Set(), 10).find().length).toBe(5)
  })
  it('follows the limit: higher means fewer warnings, 0 means never', () => {
    const heavy = doc(`Fuck. Shit. Damn. Hell. Bastard. ${filler(200)}`)
    expect(heavySwearing(countSwearing(heavy), 20)).toBe(true)
    expect(heavySwearing(countSwearing(heavy), 30)).toBe(false)
    expect(heavySwearing(countSwearing(heavy), 0)).toBe(false)
  })
  it('never flags a short scene with only a few swear words', () => {
    expect(heavySwearing(countSwearing(doc('Fuck. Shit. Damn.')), 10)).toBe(false)
  })
  it('keeps the limit in the book settings, 10 by default, 0 to 100', () => {
    expect(DEFAULT_SETTINGS.swear).toBe(10)
    expect(cleanSettings({}).swear).toBe(10)
    expect(cleanSettings({ swear: 25 }).swear).toBe(25)
    expect(cleanSettings({ swear: 500 }).swear).toBe(100)
    expect(cleanSettings({ swear: 'lots' }).swear).toBe(10)
  })
})
