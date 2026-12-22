// Setup text for AI apps other than Claude Desktop.
import { describe, expect, it } from 'vitest'
import { AI_APPS, aiAppsFor, configFor, lmStudioLink, mergeGeminiSettings, serverEntry, storeAlias, type AiConnection } from '../../src/shared/aiapps'

const c: AiConnection = {
  command: 'C:\\Users\\James Campbell\\AppData\\Local\\Programs\\Galleywright\\Galleywright.exe',
  args: ['--mcp'],
  script: 'C:\\Users\\James Campbell\\AppData\\Local\\Programs\\Galleywright\\resources\\galleywright-mcp.mjs',
  book: 'D:\\Books\\Chain of Custody.galley'
}

describe('AI app setup', () => {
  it('starts the app with --mcp, or Node with the script, and adds --book only when asked', () => {
    expect(serverEntry(c)).toEqual({ command: c.command, args: ['--mcp'] })
    expect(serverEntry(c, { book: c.book })).toEqual({ command: c.command, args: ['--mcp', '--book', c.book] })
    expect(serverEntry(c, {}, true)).toEqual({ command: 'node', args: [c.script] })
  })
  it('gives every app valid text', () => {
    for (const a of AI_APPS) {
      const t = configFor(a.id, c, { book: c.book })
      expect(t.how.length).toBeGreaterThan(20)
      if (a.id === 'json' || a.id === 'lmstudio' || a.id === 'node') expect(JSON.parse(t.text).mcpServers.galleywright.args).toContain('--book')
    }
    expect(JSON.parse(configFor('vscode', c).text).servers.galleywright).toEqual({ type: 'stdio', command: c.command, args: ['--mcp'] })
    expect(configFor('codex', c).text).toBe(`[mcp_servers.galleywright]\ncommand = ${JSON.stringify(c.command)}\nargs = ["--mcp"]`)
  })
  it('quotes paths with spaces in the Gemini command and passes --mcp after --', () => {
    expect(configFor('gemini', c).text).toBe(`gemini mcp add --scope user galleywright "${c.command}" -- --mcp`)
    expect(configFor('gemini', { ...c, command: 'C:\\Galleywright\\Galleywright.exe' }).text).toBe('gemini mcp add --scope user galleywright C:\\Galleywright\\Galleywright.exe -- --mcp')
  })
  it('adds the server to Gemini’s settings and keeps the rest', () => {
    const old = JSON.stringify({ theme: 'Dracula', mcpServers: { other: { command: 'x' } } })
    const j = JSON.parse(mergeGeminiSettings(old, c))
    expect(j.theme).toBe('Dracula')
    expect(j.mcpServers.other).toEqual({ command: 'x' })
    expect(j.mcpServers.galleywright).toEqual({ command: c.command, args: ['--mcp'] })
    expect(JSON.parse(mergeGeminiSettings('', c)).mcpServers.galleywright.command).toBe(c.command)
    expect(() => mergeGeminiSettings('{ // a comment\n}', c)).toThrow()
    expect(() => mergeGeminiSettings('[]', c)).toThrow()
  })
  it('makes an LM Studio add link with the entry in base64', () => {
    const link = lmStudioLink(c)
    expect(link.startsWith('lmstudio://add_mcp?name=galleywright&config=')).toBe(true)
    const cfg = decodeURIComponent(new URL(link).searchParams.get('config')!)
    expect(JSON.parse(Buffer.from(cfg, 'base64').toString('utf8'))).toEqual({ command: c.command, args: ['--mcp'] })
  })
})

describe('the Microsoft Store version', () => {
  const store: AiConnection = { ...c, command: storeAlias('C:\\Users\\James Campbell\\AppData\\Local'), script: '' }
  it('is started by the name Windows keeps for it, not from its versioned folder', () => {
    expect(serverEntry(store)).toEqual({ command: 'C:\\Users\\James Campbell\\AppData\\Local\\Microsoft\\WindowsApps\\Galleywright.exe', args: ['--mcp'] })
  })
  it('doesn’t offer the plain script, which other programs can’t read there', () => {
    expect(aiAppsFor(store).map((a) => a.id)).not.toContain('node')
    expect(aiAppsFor(c)).toEqual(AI_APPS)
  })
})
