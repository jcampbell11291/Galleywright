// Claude help, run in the main process so the API key never reaches the page.
// The key is the author's own Anthropic API key. It is encrypted with the
// operating system's protection (DPAPI on Windows, Keychain on macOS) through
// Electron's safeStorage and kept in the app's own data folder: never in a book
// folder, never in the repository. Nothing is sent until the author asks.
import Anthropic from '@anthropic-ai/sdk'
import { app, ipcMain, safeStorage, type WebContents } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { CLAUDE_MODEL, type ClaudeRequest } from '../core/claude'
import { answerText, buildParams } from './claude-request'
import type { ClaudeAnswer, ClaudeStatus } from '../shared/api'
import { writeAtomic } from './store'

// Tests only: answer from canned text without the network. The installed app ignores it.
const FAKE = !app.isPackaged && process.env.GALLEY_E2E_CLAUDE === 'fake'
const keyFile = (): string => path.join(app.getPath('userData'), 'claude-key.bin')
const running = new Map<string, AbortController>()

async function readKey(): Promise<string | null> {
  try {
    const buf = await fs.readFile(keyFile())
    return (await safeStorage.decryptStringAsync(buf)).result
  } catch {
    return null
  }
}

function weakStorage(): boolean {
  // On Linux without a keyring, Electron falls back to a fixed password.
  return process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text'
}

async function status(): Promise<ClaudeStatus> {
  const key = await readKey()
  return { hasKey: !!key, hint: key ? `…${key.slice(-4)}` : '', model: CLAUDE_MODEL, weakStorage: weakStorage() }
}

/** Turn an SDK error into a sentence a writer can act on. */
function friendly(e: unknown): Error {
  if (e instanceof Anthropic.APIUserAbortError) return new Error('Stopped.')
  if (e instanceof Anthropic.AuthenticationError) return new Error('Anthropic did not accept this API key. Check it in the Claude panel, or make a new one at console.anthropic.com.')
  if (e instanceof Anthropic.PermissionDeniedError) return new Error(`This API key can't use ${CLAUDE_MODEL}. Check your Anthropic Console workspace.`)
  if (e instanceof Anthropic.RateLimitError) return new Error('Anthropic says you are sending requests too fast. Wait a minute and try again.')
  if (e instanceof Anthropic.APIConnectionError) return new Error("Couldn't reach Anthropic. Check your internet connection.")
  if (e instanceof Anthropic.APIError) {
    const msg = String(e.message || '')
    if (/credit balance/i.test(msg)) return new Error('Your Anthropic account is out of credit. Add some at console.anthropic.com → Billing.')
    if (e.status === 529 || e.status === 503) return new Error('Claude is busy right now. Try again in a moment.')
    return new Error(`Claude request failed (${e.status ?? 'error'}): ${msg}`)
  }
  return e instanceof Error ? e : new Error(String(e))
}

function fake(req: ClaudeRequest, send: (d: string) => void): ClaudeAnswer {
  const usage = { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }
  if (req.kind === 'continuity') {
    const words = req.scene.split(/\s+/).filter(Boolean).slice(0, 3).join(' ')
    return { text: JSON.stringify({ findings: [{ quote: words, note: 'Test finding: check this against the glossary.' }, { quote: 'no such words anywhere', note: 'Unanchored test finding.' }] }), usage, model: CLAUDE_MODEL }
  }
  if (req.kind === 'notes') return { text: JSON.stringify({ comment: 'Test comment.', suggestions: [{ text: 'Tighter test text.', why: 'Shorter.' }] }), usage, model: CLAUDE_MODEL }
  const reply = `Test reply to: ${req.turns[req.turns.length - 1].text}`
  send(reply)
  return { text: reply, usage, model: CLAUDE_MODEL }
}

async function ask(id: string, req: ClaudeRequest, sender: WebContents): Promise<ClaudeAnswer> {
  const send = (d: string): void => {
    if (!sender.isDestroyed()) sender.send('claude:delta', id, d)
  }
  if (FAKE) return fake(req, send)
  const key = await readKey()
  if (!key) throw new Error('Add your Anthropic API key in the Claude panel first.')
  const client = new Anthropic({ apiKey: key, maxRetries: 2, timeout: 10 * 60 * 1000 })
  const ctl = new AbortController()
  running.set(id, ctl)
  try {
    const stream = client.beta.messages.stream(buildParams(req), { signal: ctl.signal })
    if (req.kind === 'chat') stream.on('text', (d) => send(d))
    const msg = await stream.finalMessage()
    if (msg.stop_reason === 'refusal') throw new Error('Claude declined to help with this request.')
    if (msg.stop_reason === 'max_tokens' && req.kind !== 'chat') throw new Error('Claude ran out of room for its answer. Try a shorter scene or selection.')
    const u = msg.usage
    return {
      text: answerText(msg),
      model: msg.model,
      usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }
    }
  } catch (e) {
    throw friendly(e)
  } finally {
    running.delete(id)
  }
}

export function registerClaude(): void {
  // Test machines have no keyring; an in-memory key still exercises the code.
  if (FAKE && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true)
  ipcMain.handle('claude:status', () => status())
  ipcMain.handle('claude:set-key', async (_e, raw: unknown) => {
    const key = String(raw ?? '').trim()
    if (!/^sk-ant-[\w-]{20,}$/.test(key)) throw new Error('That doesn\'t look like an Anthropic API key (they start with "sk-ant-").')
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("This computer can't encrypt the key, so Galleywright won't store it.")
    if (!FAKE) {
      // Check the key works before keeping it. This lists one model; it costs nothing.
      try {
        await new Anthropic({ apiKey: key, maxRetries: 1, timeout: 30_000 }).models.retrieve(CLAUDE_MODEL)
      } catch (e) {
        throw friendly(e)
      }
    }
    await writeAtomic(keyFile(), await safeStorage.encryptStringAsync(key))
    return status()
  })
  ipcMain.handle('claude:clear-key', async () => {
    await fs.rm(keyFile(), { force: true })
    return status()
  })
  ipcMain.handle('claude:ask', (e, id: unknown, req: ClaudeRequest) => {
    if (typeof id !== 'string' || !req || !['continuity', 'notes', 'chat'].includes(req.kind)) throw new Error('Bad request.')
    return ask(id, req, e.sender)
  })
  ipcMain.handle('claude:cancel', (_e, id: unknown) => {
    running.get(String(id))?.abort()
  })
}
