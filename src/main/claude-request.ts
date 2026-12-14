// The request Galleywright sends to the Claude API, kept apart from Electron so it can be tested.
import type Anthropic from '@anthropic-ai/sdk'
import { CHAT_TASK, CLAUDE_MODEL, CONTINUITY_TASK, FINDINGS_SCHEMA, NOTES_SCHEMA, notesTask, SYSTEM, type ClaudeRequest } from '../core/claude'

export function buildParams(req: ClaudeRequest): Anthropic.Beta.Messages.MessageCreateParamsNonStreaming {
  const context: Anthropic.Beta.Messages.BetaTextBlockParam = {
    type: 'text',
    text: `<book_context>\n${req.context}\n</book_context>`,
    // The book context repeats across requests, so cache it.
    cache_control: { type: 'ephemeral' }
  }
  const base = {
    model: CLAUDE_MODEL,
    // If Claude declines for policy reasons, let Anthropic retry on its default
    // fallback model rather than failing outright.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default' as const,
    system: SYSTEM
  }
  if (req.kind === 'continuity')
    return {
      ...base,
      max_tokens: 16000,
      output_config: { effort: 'high', format: { type: 'json_schema', schema: FINDINGS_SCHEMA } },
      messages: [{ role: 'user', content: [context, { type: 'text', text: `${CONTINUITY_TASK}\n\n<scene>\n${req.scene}\n</scene>` }] }]
    }
  if (req.kind === 'notes')
    return {
      ...base,
      max_tokens: 8000,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: NOTES_SCHEMA } },
      messages: [{ role: 'user', content: [context, { type: 'text', text: `<scene>\n${req.scene}\n</scene>\n\n${notesTask(req.mode, req.selection)}` }] }]
    }
  const turns = req.turns.filter((t) => t.text.trim())
  if (!turns.length || turns[0].role !== 'user') throw new Error('Nothing to send.')
  return {
    ...base,
    system: `${SYSTEM}\n\n${CHAT_TASK}`,
    max_tokens: 8000,
    output_config: { effort: 'medium' },
    messages: turns.map((t, i) =>
      i === 0 ? { role: 'user' as const, content: [context, { type: 'text' as const, text: t.text }] } : { role: t.role, content: t.text }
    )
  }
}

/** The answer's text, from after any fallback point (where a second model took over). */
export function answerText(msg: Anthropic.Beta.Messages.BetaMessage): string {
  const blocks = msg.content
  let start = 0
  blocks.forEach((b, i) => {
    if ((b as { type: string }).type === 'fallback') start = i + 1
  })
  return blocks
    .slice(start)
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
}

