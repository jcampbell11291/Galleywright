// The thesaurus: word forms, and lookups in the real word list.
import { existsSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildThesaurus, OUT } from '../../scripts/thesaurus.mjs'
import { baseForms, inflect, matchCase, readThesaurus, type Form, type Pos, type Thesaurus } from '../../src/core/thesaurus'

describe('word forms', () => {
  it('bends words and phrases', () => {
    const cases: [string, Pos, Form, string][] = [
      ['walk', 'v', 'ed', 'walked'], ['stop', 'v', 'ed', 'stopped'], ['hurry', 'v', 'ed', 'hurried'], ['sprint', 'v', 'ing', 'sprinting'], ['run', 'v', 'ing', 'running'],
      ['make', 'v', 'ing', 'making'], ['see', 'v', 'ing', 'seeing'], ['die', 'v', 'ing', 'dying'], ['prefer', 'v', 'ed', 'preferred'], ['open', 'v', 'ed', 'opened'],
      ['give up', 'v', 'ed', 'gave up'], ['take', 'v', 'en', 'taken'], ['go', 'v', 's', 'goes'], ['watch', 'v', 's', 'watches'], ['play', 'v', 'ed', 'played'], ['quit', 'v', 'ing', 'quitting'], ['outrun', 'v', 'ed', 'outran'], ['overtake', 'v', 'en', 'overtaken'], ['arise', 'v', 'ed', 'arose'],
      ['wolf', 'n', 's', 'wolves'], ['policeman', 'n', 's', 'policemen'], ['human', 'n', 's', 'humans'], ['city', 'n', 's', 'cities'], ['oak tree', 'n', 's', 'oak trees'], ['word of honor', 'n', 's', 'words of honor'],
      ['happy', 'a', 'er', 'happier'], ['big', 'a', 'est', 'biggest'], ['good', 'a', 'er', 'better'], ['dangerous', 'a', 'est', 'most dangerous'], ['careful', 'a', 'er', 'more careful'], ['pale', 'a', 'er', 'paler']
    ]
    for (const [w, p, f, out] of cases) expect(inflect(w, p, f), `${w} ${f}`).toBe(out)
  })
  it('finds the word a form comes from', () => {
    const base = (w: string): string[] => baseForms(w).slice(1).map((b) => `${b.word}+${b.form}`)
    expect(base('ran')).toEqual(['run+ed'])
    expect(base('overtook')).toEqual(['overtake+ed'])
    expect(base('taken')).toContain('take+en')
    expect(base('stopped')).toContain('stop+ed')
    expect(base('hurries')).toContain('hurry+s')
    expect(base('making')).toContain('make+ing')
    expect(base('happiest')).toContain('happy+est')
    expect(base('women')).toContain('woman+s')
  })
  it('keeps capitals', () => {
    expect(matchCase('sprint', 'Ran')).toBe('Sprint')
    expect(matchCase('sprint', 'RAN')).toBe('SPRINT')
    expect(matchCase('sprint', 'ran')).toBe('sprint')
    expect(matchCase('single', 'I')).toBe('Single')
  })
})

describe('the word list', () => {
  let th: Thesaurus
  beforeAll(() => {
    if (!existsSync(OUT)) buildThesaurus()
    th = readThesaurus(gunzipSync(readFileSync(OUT)).toString('utf8'))
  })
  it('gives other words by meaning, whatever the form', () => {
    const [happy] = th.lookup('Happy')
    expect(happy.meanings[0]).toMatchObject({ pos: 'a' })
    expect(happy.meanings[0].opposite).toContain('unhappy')
    expect(happy.meanings.flatMap((m) => m.close)).toContain('blissful')
    const ran = th.lookup('ran').find((e) => e.word === 'run')!
    expect(ran.form).toBe('ed')
    expect(ran.meanings.flatMap((m) => m.close)).toContain('sprint')
    expect(th.lookup('wolves')[0]).toMatchObject({ word: 'wolf', form: 's' })
    expect(th.lookup('fear')[0].meanings[0].same).toContain('fright')
  })
  it('gives an adjective the opposite of the one it is close to', () => {
    expect(th.lookup('speedy')[0].meanings.flatMap((m) => m.opposite)).toContain('slow')
  })
  it('has nothing for nonsense', () => {
    expect(th.lookup('zzxqv')).toEqual([])
    expect(th.lookup('')).toEqual([])
  })
})
