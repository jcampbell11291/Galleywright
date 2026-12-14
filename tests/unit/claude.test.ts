// @vitest-environment node
import Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import { bookContext, costText, findQuote, parseFindings, parseNotes } from '../../src/core/claude'
import { bookWords, migrateProject, newCase, newEntry, newProject, newScene } from '../../src/core/model'
import { answerText, buildParams } from '../../src/main/claude-request'

const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })

function sampleBook() {
  const d = newProject('The Second Ledger', 'J. C.')
  const ch = d.project.binder[0]
  const s1 = d.scenes[ch.scenes[0].id]
  s1.doc = { type: 'doc', content: [para('Mara Quill found the ledger in the Foggy Bottom station.')] }
  const s2 = newScene('Morning', { type: 'doc', content: [para('Quill drank her coffee.')] })
  d.scenes[s2.id] = s2
  ch.scenes.push({ id: s2.id })
  const e = newEntry(d.project.glossaries[0].id, 'Mara Quill')
  e.aliases = ['Quill']
  e.summary = 'DC homicide detective'
  d.entries[e.id] = e
  const c = newCase('The ledger murder')
  c.victim = 'Elias Dunmore'
  c.clues.push({ id: 'k', text: 'Wet umbrella', kind: 'clue', planted: s1.id, revealed: '' })
  d.cases[c.id] = c
  return { d, s1, s2 }
}

describe('Claude context', () => {
  it('includes the glossary, cases, outline and only earlier text', () => {
    const { d, s1, s2 } = sampleBook()
    const ctx = bookContext(d, s2.id)
    expect(ctx).toContain('Mara Quill (also: Quill): DC homicide detective')
    expect(ctx).toContain('Victim: Elias Dunmore')
    expect(ctx).toMatch(/Clue: Wet umbrella; planted in .*Mara Quill found/)
    expect(ctx).toContain('Morning  <- the scene being worked on')
    expect(ctx).toContain('found the ledger in the Foggy Bottom')
    expect(ctx).not.toContain('drank her coffee')
    // On the first scene there is no earlier text at all.
    expect(bookContext(d, s1.id)).not.toContain('# Earlier text')
  })
  it('keeps the newest earlier scenes when over the cap', () => {
    const { d, s2 } = sampleBook()
    const ctx = bookContext(d, s2.id, 10)
    expect(ctx).toContain('earliest scenes left out')
  })
})

describe('Claude answers', () => {
  it('parses findings and notes, and rejects the wrong shape', () => {
    expect(parseFindings('{"findings":[{"quote":" Quill ","note":"Spelled Quil earlier."},{"quote":"x","note":""}]}')).toEqual([{ quote: 'Quill', note: 'Spelled Quil earlier.' }])
    expect(() => parseFindings('{"nope":1}')).toThrow(/unexpected shape/)
    expect(parseNotes('{"comment":"Fine.","suggestions":[{"text":"Shorter.","why":"cut"},{"text":"  "}]}').suggestions).toHaveLength(1)
  })
  it('finds quotes despite curly quotes, dashes and case', () => {
    const text = 'She said, “It’s cold” — and left.'
    // A leading quote mark is dropped, since Claude often wraps quotes in them.
    const r = findQuote(text, '"it\'s cold" - and')!
    expect(text.slice(r.from, r.to)).toBe('It\u2019s cold\u201D \u2014 and')
    expect(findQuote(text, 'not there')).toBeNull()
  })
  it('estimates cost from usage', () => {
    expect(costText({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toContain('about $4.00')
    expect(costText({ input: 1000, output: 1000, cacheRead: 100_000, cacheWrite: 0 })).toContain('100k from cache')
  })
})

describe('Claude request', () => {
  it('sends Opus 5.5 with fallbacks, cached book context and a JSON schema', async () => {
    let seen: { url: string; headers: Headers; body: Record<string, any> } | null = null
    const sse = [
      ['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"findings":[]}' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }]
    ]
      .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
      .join('')
    const client = new Anthropic({
      apiKey: 'sk-ant-test',
      fetch: async (url, init) => {
        seen = { url: String(url), headers: new Headers(init?.headers as HeadersInit), body: JSON.parse(String(init?.body)) }
        return new Response(sse, { headers: { 'content-type': 'text/event-stream' } })
      }
    })
    const { d, s2 } = sampleBook()
    const msg = await client.beta.messages.stream(buildParams({ kind: 'continuity', context: bookContext(d, s2.id), scene: 'Quill drank her coffee.' })).finalMessage()
    expect(answerText(msg)).toBe('{"findings":[]}')
    expect(seen!.url).toContain('/v1/messages')
    expect(seen!.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01')
    const b = seen!.body
    expect(b.model).toBe('claude-opus-5-5')
    expect(b.fallbacks).toBe('default')
    expect(b.stream).toBe(true)
    expect(b.thinking).toBeUndefined()
    expect(b.output_config.effort).toBe('high')
    expect(b.output_config.format.type).toBe('json_schema')
    expect(b.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' })
    expect(b.messages[0].content[0].text).toContain('<book_context>')
    expect(b.messages[0].content[1].text).toContain('Quill drank her coffee.')
  })
  it('alternates chat turns and puts the context in the first one', () => {
    const p = buildParams({ kind: 'chat', context: 'CTX', turns: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }, { role: 'user', text: 'c' }] })
    expect(p.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(JSON.stringify(p.messages[0])).toContain('CTX')
    expect(p.output_config?.format).toBeUndefined()
    expect(() => buildParams({ kind: 'chat', context: '', turns: [] })).toThrow()
  })
  it('reads only the text after a fallback point', () => {
    const msg = { content: [{ type: 'text', text: 'partial' }, { type: 'fallback' }, { type: 'text', text: 'final' }] } as never
    expect(answerText(msg)).toBe('final')
  })
})

describe('spell check words', () => {
  it('accepts glossary names, aliases and the book dictionary', () => {
    const { d } = sampleBook()
    d.project.dictionary = ['Vorthane']
    const e = newEntry(d.project.glossaries[1].id, "O'Malley's Pub")
    d.entries[e.id] = e
    const w = bookWords(d)
    expect(w).toEqual(expect.arrayContaining(['Vorthane', 'Mara', 'Quill', "O'Malley", 'Pub']))
    expect(migrateProject({ dictionary: ['ok', 3, ''] }).dictionary).toEqual(['ok'])
  })
})
