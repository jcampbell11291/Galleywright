// The thesaurus: reads the file scripts/thesaurus.mjs makes from WordNet, finds
// a word's senses whatever form it is in ("ran", "wolves", "happier"), and puts
// the words it offers into the same form. No DOM.

export type Pos = 'n' | 'v' | 'a' | 'r'
export const POS_NAME: Record<Pos, string> = { n: 'noun', v: 'verb', a: 'adjective', r: 'adverb' }
const ORDER: Pos[] = ['n', 'v', 'a', 'r']

/** How a word is bent: walks, walked, walking, wolves, happier. */
export type Form = '' | 's' | 'ed' | 'en' | 'ing' | 'er' | 'est'

export interface Meaning {
  pos: Pos
  def: string
  /** Words for the same thing. */
  same: string[]
  /** Close words (adjectives), or more exact ones (nouns and verbs). */
  close: string[]
  /** More general words. */
  broader: string[]
  opposite: string[]
}
export interface Entry {
  /** The dictionary form that was found. */
  word: string
  form: Form
  meanings: Meaning[]
}

/* ---------- word forms ---------- */

// base, past, past participle (if different)
const VERBS =
  'be was been,bear bore borne,beat beat beaten,become became become,begin began begun,bend bent,bet bet,bind bound,bite bit bitten,bleed bled,blow blew blown,break broke broken,breed bred,bring brought,build built,burst burst,buy bought,cast cast,catch caught,choose chose chosen,cling clung,come came come,cost cost,creep crept,cut cut,deal dealt,dig dug,do did done,draw drew drawn,drink drank drunk,drive drove driven,eat ate eaten,fall fell fallen,feed fed,feel felt,fight fought,find found,flee fled,fling flung,fly flew flown,forbid forbade forbidden,forget forgot forgotten,forgive forgave forgiven,freeze froze frozen,get got gotten,give gave given,go went gone,grind ground,grow grew grown,hang hung,have had,hear heard,hide hid hidden,hit hit,hold held,hurt hurt,keep kept,kneel knelt,know knew known,lay laid,lead led,leap leapt,leave left,lend lent,let let,lie lay lain,light lit,lose lost,make made,mean meant,meet met,pay paid,put put,quit quit,read read,rend rent,rid rid,ride rode ridden,ring rang rung,rise rose risen,run ran run,say said,see saw seen,seek sought,sell sold,send sent,set set,sew sewed sewn,shake shook shaken,shed shed,shine shone,shoot shot,show showed shown,shrink shrank shrunk,shut shut,sing sang sung,sink sank sunk,sit sat,slay slew slain,sleep slept,slide slid,sling slung,slink slunk,slit slit,speak spoke spoken,speed sped,spend spent,spin spun,spit spat,split split,spread spread,spring sprang sprung,stand stood,steal stole stolen,stick stuck,sting stung,stink stank stunk,stride strode stridden,strike struck,string strung,strive strove striven,swear swore sworn,sweep swept,swell swelled swollen,swim swam swum,swing swung,take took taken,teach taught,tear tore torn,tell told,think thought,throw threw thrown,thrust thrust,tread trod trodden,understand understood,wake woke woken,wear wore worn,weave wove woven,weep wept,win won,wind wound,wring wrung,write wrote written'
    .split(',')
    .map((v) => v.split(' '))
const PAST = new Map(VERBS.map(([b, p]) => [b, p]))
const PART = new Map(VERBS.map(([b, p, q]) => [b, q || p]))
const NOUNS = 'man men,woman women,child children,person people,foot feet,tooth teeth,goose geese,mouse mice,louse lice,ox oxen,die dice,wolf wolves,knife knives,life lives,wife wives,half halves,leaf leaves,loaf loaves,thief thieves,shelf shelves,self selves,calf calves,elf elves,scarf scarves,hoof hooves,sheaf sheaves,crisis crises,analysis analyses,basis bases,oasis oases,thesis theses,phenomenon phenomena,criterion criteria,hero heroes,echo echoes,potato potatoes,tomato tomatoes,sheep sheep,deer deer,fish fish,series series,species species'
  .split(',')
  .map((v) => v.split(' '))
/** "Outrun", "overtake", "withhold": as irregular as the verb inside them. */
function irregular(w: string, list: Map<string, string>): string | undefined {
  if (list.has(w)) return list.get(w)
  const m = /^(out|over|under|re|un|fore|with|mis|up|a)(.{2,})$/.exec(w)
  return m && list.has(m[2]) && !REGULAR.has(w) ? m[1] + list.get(m[2]) : undefined
}
// Look like one, but aren't.
const REGULAR = new Set(['alight', 'relet', 'abet'])
const PLURAL = new Map(NOUNS.map(([a, b]) => [a, b]))
const COMP: Record<string, [string, string]> = { good: ['better', 'best'], well: ['better', 'best'], bad: ['worse', 'worst'], far: ['farther', 'farthest'], little: ['less', 'least'], many: ['more', 'most'] }

const DOUBLE = /^[^aeiou]*(?:qu)?[aeiou][bdgklmnprtvz]$/
/** Words of more than one syllable, stressed on the last, that double their last letter. */
const DOUBLED = new Set('admit,begin,commit,compel,control,defer,equip,expel,forbid,forget,infer,occur,omit,patrol,permit,prefer,propel,rebel,recur,refer,regret,repel,submit,transfer,transmit'.split(','))
const dbl = (w: string): string => (DOUBLE.test(w) || DOUBLED.has(w) ? w + w[w.length - 1] : w)

/** Put one word in a form. */
function bend(w: string, pos: Pos, form: Form): string {
  switch (form) {
    case 's':
      if (pos === 'v' && (w === 'be' || w === 'have')) return w === 'be' ? 'is' : 'has'
      if (pos === 'n' && PLURAL.has(w)) return PLURAL.get(w)!
      if (pos === 'n' && /(?:wo)?man$/.test(w) && !/(?:hu|ger|ro|otto)man$/.test(w)) return w.slice(0, -2) + 'en'
      if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + 'ies'
      return w + (/(?:s|x|z|ch|sh)$/.test(w) || (pos === 'v' && /[^aeiou]o$/.test(w)) ? 'es' : 's')
    case 'ed':
    case 'en': {
      const irr = irregular(w, form === 'ed' ? PAST : PART)
      if (irr) return irr
      if (/e$/.test(w)) return w + 'd'
      if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + 'ied'
      return dbl(w) + 'ed'
    }
    case 'ing':
      if (/ie$/.test(w)) return w.slice(0, -2) + 'ying'
      if (/[^eoy]e$/.test(w) && w !== 'be') return w.slice(0, -1) + 'ing'
      return dbl(w) + 'ing'
    case 'er':
    case 'est': {
      if (COMP[w]) return COMP[w][form === 'er' ? 0 : 1]
      const syl = (w.replace(/e$/, '').match(/[aeiouy]+/g) || []).length
      if (syl > 2 || (syl === 2 && !/(?:y|le|ow|er)$/.test(w))) return (form === 'er' ? 'more ' : 'most ') + w
      if (/e$/.test(w)) return w + form.slice(1)
      if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + 'i' + form
      return dbl(w) + form
    }
    default:
      return w
  }
}

/** Put a word or phrase in a form: "give up" becomes "gave up", "oak tree" "oak trees". */
export function inflect(phrase: string, pos: Pos, form: Form): string {
  if (!form) return phrase
  const parts = phrase.split(' ')
  if (pos === 'v') return [bend(parts[0], pos, form), ...parts.slice(1)].join(' ')
  // "Mother-in-law", "word of honor": the plural goes on the first word.
  const at = pos === 'n' && parts.length > 2 && /^(?:of|in|for|to|at|with)$/.test(parts[1]) ? 0 : parts.length - 1
  parts[at] = bend(parts[at], pos, form)
  return parts.join(' ')
}

/** The dictionary forms a word could be a form of, likeliest first. */
export function baseForms(w: string): { word: string; form: Form; pos: Pos[] }[] {
  const out: { word: string; form: Form; pos: Pos[] }[] = [{ word: w, form: '', pos: ORDER }]
  const add = (word: string, form: Form, ...pos: Pos[]): void => {
    if (word.length > 1 && !out.some((o) => o.word === word && o.form === form && o.pos[0] === pos[0])) out.push({ word, form, pos })
  }
  for (const [b, p, q] of VERBS) {
    if (p === w) add(b, 'ed', 'v')
    else if ((q || p) === w) add(b, 'en', 'v')
  }
  // "Overtook": the irregular past of a longer verb.
  for (const [b, p, q] of VERBS)
    for (const [end, form] of [[p, 'ed'], [q || p, 'en']] as [string, Form][])
      if (w.length > end.length + 1 && w.endsWith(end) && end.length > 2) {
        const long = w.slice(0, -end.length) + b
        if (irregular(long, form === 'ed' ? PAST : PART) === w) add(long, form, 'v')
      }
  if (w === 'were') add('be', 'ed', 'v')
  if (w === 'is' || w === 'are' || w === 'am') add('be', 's', 'v')
  if (w === 'has') add('have', 's', 'v')
  for (const [a, b] of NOUNS) if (b === w) add(a, 's', 'n')
  for (const [a, [c, s]] of Object.entries(COMP)) {
    if (c === w) add(a, 'er', 'a')
    if (s === w) add(a, 'est', 'a')
  }
  // A form counts only if bending the guess gives the word back.
  const guess = (word: string, form: Form, ...pos: Pos[]): void => {
    for (const p of pos) if (bend(word, p, form) === w) add(word, form, p)
  }
  if (/men$/.test(w)) guess(w.slice(0, -2) + 'an', 's', 'n')
  for (const [end, form, pos] of [['ies', 's', 'nv'], ['es', 's', 'nv'], ['s', 's', 'nv'], ['ied', 'ed', 'v'], ['ed', 'ed', 'v'], ['d', 'ed', 'v'], ['ying', 'ing', 'v'], ['ing', 'ing', 'v'], ['ier', 'er', 'ar'], ['er', 'er', 'ar'], ['r', 'er', 'ar'], ['iest', 'est', 'ar'], ['est', 'est', 'ar'], ['st', 'est', 'ar']] as [string, Form, string][]) {
    if (!w.endsWith(end) || w.length <= end.length + 1) continue
    const stem = w.slice(0, -end.length)
    const tries = end === 'ying' ? [stem + 'ie'] : end[0] === 'i' && end !== 'ing' ? [stem + 'y'] : [stem, stem + 'e', /(.)\1$/.test(stem) ? stem.slice(0, -1) : '']
    for (const t of tries) if (t) guess(t, form, ...([...pos] as Pos[]))
  }
  return out
}

/* ---------- looking up ---------- */

export interface Thesaurus {
  lookup(word: string): Entry[]
}

export function readThesaurus(text: string): Thesaurus {
  const gap = text.indexOf('\n\n')
  const senses = text.slice(0, gap).split('\n')
  const index = new Map<string, string>()
  for (const line of text.slice(gap + 2).split('\n')) {
    const i = line.indexOf('|')
    index.set(line.slice(0, i), line.slice(i + 1))
  }
  // More exact words: every sense that names this one as its more general one. Worked out on first use.
  let under: Map<number, number[]> | null = null
  const below = (id: number): number[] => {
    if (!under) {
      under = new Map()
      senses.forEach((s, i) => {
        for (const b of s.split('|')[3].split(',')) {
          if (!b) continue
          const up = parseInt(b, 36)
          const l = under!.get(up)
          if (l) l.push(i)
          else under!.set(up, [i])
        }
      })
    }
    return under.get(id) || []
  }
  const ids = (s: string): number[] => (s ? s.split(',').map((x) => parseInt(x, 36)) : [])
  const wordsOf = (id: number): string[] => senses[id].split('|')[1].split(',')
  const uniq = (list: string[], not: Set<string>, max: number): string[] => {
    const seen = new Set<string>()
    return list.filter((w) => !not.has(w.toLowerCase()) && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase())).slice(0, max)
  }
  return {
    lookup(raw) {
      const w = raw.trim().toLowerCase().replace(/’/g, "'").replace(/'s?$/, '').replace(/\s+/g, ' ')
      const out: Entry[] = []
      for (const b of baseForms(w)) {
        const line = index.get(b.word)
        if (!line) continue
        const by = line.split('|')
        const meanings: Meaning[] = []
        for (const pos of b.pos)
          for (const id of ids(by[ORDER.indexOf(pos)])) {
            const [, words, def, up, near, opp] = senses[id].split('|')
            const not = new Set([b.word, w])
            const same = uniq(words.split(','), not, 20)
            for (const x of same) not.add(x.toLowerCase())
            const close = uniq((pos === 'a' || pos === 'r' ? ids(near) : below(id)).flatMap(wordsOf), not, 24)
            const broader = uniq(ids(up).flatMap(wordsOf), not, 8)
            const opposite = uniq(opp ? opp.split(',') : [], new Set(), 6)
            if (same.length || close.length || broader.length || opposite.length) meanings.push({ pos, def, same, close, broader, opposite })
          }
        if (meanings.length) out.push({ word: b.word, form: b.form, meanings })
      }
      return out
    }
  }
}

/** Give a word the capitals of the one it replaces. */
export function matchCase(word: string, like: string): string {
  if (like.length > 1 && like === like.toUpperCase() && like !== like.toLowerCase()) return word.toUpperCase()
  if (/^\p{Lu}/u.test(like)) return word[0].toUpperCase() + word.slice(1)
  return word
}
