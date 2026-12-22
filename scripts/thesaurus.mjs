// Makes the thesaurus the app looks words up in from Princeton WordNet (the
// wordnet-db package): one gzipped text file, src/renderer/public/thesaurus.bin.
// Run by electron.vite.config.ts when the file is missing.
//
// Format: one line per sense, "pos|words|definition|broader|close|opposite"
// (broader and close are sense numbers in base 36, opposite is words),
// then an empty line, then one line per word: "word|noun senses|verb|adjective|adverb",
// the most common sense first.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const OUT = path.join(root, 'src/renderer/public/thesaurus.bin')
const POS = ['noun', 'verb', 'adj', 'adv']
const LETTER = { n: 'noun', v: 'verb', a: 'adj', s: 'adj', r: 'adv' }

const short = (d) => (d.length > 90 ? d.slice(0, 90).replace(/\s+\S*$/, '') + '…' : d)

export function buildThesaurus(out = OUT) {
  const dict = path.join(root, 'node_modules/wordnet-db/dict')
  const senses = new Map()
  for (const pos of POS) {
    for (const line of readFileSync(path.join(dict, 'data.' + pos), 'latin1').split('\n')) {
      if (!line || line.startsWith(' ')) continue
      const bar = line.indexOf('|')
      const f = line.slice(0, bar).trim().split(' ')
      const n = parseInt(f[3], 16)
      const words = []
      for (let i = 0; i < n; i++) words.push(f[4 + i * 2].replace(/\((a|p|ip)\)$/, '').replace(/_/g, ' '))
      const at = 4 + n * 2
      const ptrs = []
      for (let i = 0; i < +f[at]; i++) {
        const [sym, off, p, st] = f.slice(at + 1 + i * 4, at + 5 + i * 4)
        ptrs.push({ sym, to: LETTER[p] + off, src: parseInt(st.slice(0, 2), 16), dst: parseInt(st.slice(2), 16) })
      }
      // People, places and other proper names are not what a thesaurus is for.
      if (ptrs.some((p) => p.sym === '@i')) continue
      senses.set(pos + f[0], { pos, sat: f[2] === 's', words, ptrs, def: short(line.slice(bar + 1).split(/;\s*"|"/)[0].trim().replace(/[;|]+\s*$/, '').replace(/\|/g, '/')) })
    }
  }
  const num = new Map([...senses.keys()].map((k, i) => [k, i]))
  const refs = (s, syms) => s.ptrs.filter((p) => syms.includes(p.sym) && num.has(p.to)).map((p) => num.get(p.to).toString(36))
  const opposites = (s) => {
    const own = s.ptrs.filter((p) => p.sym === '!').map((p) => senses.get(p.to)?.words[p.dst - 1]).filter(Boolean)
    if (own.length || !s.sat) return own
    // "Speedy" has no opposite of its own; the adjective it is close to, "fast", has.
    return s.ptrs.filter((p) => p.sym === '&').flatMap((p) => (senses.has(p.to) ? opposites(senses.get(p.to)) : []))
  }
  const lines = [...senses.values()].map((s) => [s.pos === 'adj' ? 'a' : s.pos === 'adv' ? 'r' : s.pos[0], s.words.join(','), s.def, refs(s, ['@']).join(), refs(s, ['&', '^']).join(), [...new Set(opposites(s))].join()].join('|'))
  const index = new Map()
  POS.forEach((pos, pi) => {
    for (const line of readFileSync(path.join(dict, 'index.' + pos), 'latin1').split('\n')) {
      if (!line || line.startsWith(' ')) continue
      const f = line.trim().split(' ')
      const ids = f.slice(-parseInt(f[2], 10)).filter((o) => num.has(pos + o)).map((o) => num.get(pos + o).toString(36))
      if (!ids.length) continue
      const w = f[0].replace(/_/g, ' ')
      if (!index.has(w)) index.set(w, ['', '', '', ''])
      index.get(w)[pi] = ids.join()
    }
  })
  const text = lines.join('\n') + '\n\n' + [...index].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([w, p]) => w + '|' + p.join('|')).join('\n')
  mkdirSync(path.dirname(out), { recursive: true })
  const bin = gzipSync(Buffer.from(text, 'utf8'), { level: 9 })
  writeFileSync(out, bin)
  return { senses: lines.length, words: index.size, bytes: bin.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(buildThesaurus())
