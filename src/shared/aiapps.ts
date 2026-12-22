// How AI apps other than Claude Desktop start Galleywright's MCP server, and
// the setup text each one needs. Shared by the page (which shows it) and the
// main process (which can add it to Gemini CLI and LM Studio directly).

/** Where the server is on this computer, from the main process. */
export interface AiConnection {
  /** The program to run: Galleywright.exe (or electron, in development). */
  command: string
  /** Its arguments: ["--mcp"] (development adds the app folder first). */
  args: string[]
  /** The plain server script, for apps that would rather run it with Node; empty in the Store version, where they can't read it. */
  script: string
  /** The book open in the app now, if any. */
  book: string
}

export interface AiOptions {
  /** Limit the AI app to this book folder; empty for the books opened recently. */
  book?: string
}

export type AiApp = 'gemini' | 'lmstudio' | 'json' | 'vscode' | 'codex' | 'node'

export const AI_APPS: { id: AiApp; label: string }[] = [
  { id: 'gemini', label: 'Gemini CLI' },
  { id: 'lmstudio', label: 'LM Studio' },
  { id: 'json', label: 'Cursor, Jan, AnythingLLM and other apps (mcpServers)' },
  { id: 'vscode', label: 'VS Code (Copilot)' },
  { id: 'codex', label: 'Codex CLI' },
  { id: 'node', label: 'Any app, run with Node.js' }
]

/** The ways to connect that work with this copy of the app. */
export const aiAppsFor = (c: AiConnection): typeof AI_APPS => AI_APPS.filter((a) => a.id !== 'node' || !!c.script)

/** The fixed name Windows gives the Store version, whatever folder its current version is in. */
export const storeAlias = (localAppData: string): string => `${localAppData}\\Microsoft\\WindowsApps\\Galleywright.exe`

/** The name every config uses for the server. Gemini CLI asks for no underscores. */
export const SERVER_NAME = 'galleywright'

/** The command and arguments that start the server. */
export function serverEntry(c: AiConnection, o: AiOptions = {}, node = false): { command: string; args: string[] } {
  const extra = o.book ? ['--book', o.book] : []
  return node ? { command: 'node', args: [c.script, ...extra] } : { command: c.command, args: [...c.args, ...extra] }
}

/** Quote one word for PowerShell, only if it needs it. PowerShell takes curly double quotes for plain ones, so they are escaped too. */
const shellWord = (s: string): string => (/^[\w@%+=:,./\\-]+$/.test(s) ? s : `"${s.replace(/(["“”„`$])/g, '`$1')}"`)

/** Setup for one app: what to do, where, and the text to paste. */
export function configFor(app: AiApp, c: AiConnection, o: AiOptions = {}): { how: string; text: string } {
  const e = serverEntry(c, o, app === 'node')
  const entry = { command: e.command, args: e.args }
  const servers = JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2)
  switch (app) {
    case 'gemini':
      return {
        how: 'Click “Add to Gemini CLI” below, or run this once in a terminal (PowerShell or Command Prompt). Then start gemini and type /mcp to check that Galleywright is connected. Gemini asks before each change unless you trust the server.',
        text: ['gemini', 'mcp', 'add', '--scope', 'user', SERVER_NAME, e.command, '--', ...e.args].map(shellWord).join(' ')
      }
    case 'lmstudio':
      return {
        how: 'Click “Add to LM Studio” below, or in LM Studio open the Program tab on the right, then Install → Edit mcp.json, and put this in it (inside "mcpServers" if the file already has other servers). Use a model that supports tool use, and keep “Ask before running” on if you want to approve each change.',
        text: servers
      }
    case 'json':
      return {
        how: 'Most apps that support MCP (Cursor, Windsurf, Jan, AnythingLLM, Msty and others) take this “mcpServers” form in their MCP settings or mcp.json file.',
        text: servers
      }
    case 'vscode':
      return {
        how: 'In VS Code, run “MCP: Open User Configuration” from the Command Palette and add this server to the file, then choose Galleywright’s tools in Copilot Chat’s agent mode.',
        text: JSON.stringify({ servers: { [SERVER_NAME]: { type: 'stdio', ...entry } } }, null, 2)
      }
    case 'codex':
      return {
        how: 'Add this to Codex’s config.toml (in the .codex folder in your home folder).',
        // JSON strings are valid TOML basic strings.
        text: `[mcp_servers.${SERVER_NAME}]\ncommand = ${JSON.stringify(e.command)}\nargs = [${e.args.map((a) => JSON.stringify(a)).join(', ')}]`
      }
    case 'node':
      return {
        how: 'For apps that would rather run the server with their own Node.js (version 18 or later): the same tools, from the plain script that comes with Galleywright.',
        text: servers
      }
  }
}

/**
 * Add the server to a Gemini CLI settings.json text and return the new text.
 * Other settings are kept. Throws if the file isn't plain JSON, so nothing
 * is overwritten that can't be read.
 */
export function mergeGeminiSettings(existing: string, c: AiConnection, o: AiOptions = {}): string {
  let j: Record<string, unknown> = {}
  if (existing.trim()) {
    const parsed = JSON.parse(existing) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Gemini’s settings.json isn’t a JSON object')
    j = parsed as Record<string, unknown>
  }
  const cur = j.mcpServers
  const servers = cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>) : {}
  const e = serverEntry(c, o)
  j.mcpServers = { ...servers, [SERVER_NAME]: { command: e.command, args: e.args } }
  return JSON.stringify(j, null, 2) + '\n'
}

/** LM Studio's link that offers to add one MCP server (lmstudio://add_mcp). Main process only (Buffer). */
export function lmStudioLink(c: AiConnection, o: AiOptions = {}): string {
  const e = serverEntry(c, o)
  const b64 = Buffer.from(JSON.stringify(e), 'utf8').toString('base64')
  return `lmstudio://add_mcp?name=${SERVER_NAME}&config=${encodeURIComponent(b64)}`
}
