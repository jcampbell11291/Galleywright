// The installed Store package: does it start, where does Windows put its data,
// and can AI apps outside the package still find the book and start the server?
import { chromium, expect, test, type Browser, type Page } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { newProject } from '../../src/core/model'
import { createProjectFolder } from '../../src/main/store'
import { storeAlias } from '../../src/shared/aiapps'
import { storeDataDirs } from '../../src/mcp/book'

const root = path.resolve(import.meta.dirname, '../..')
const id = JSON.parse(readFileSync(path.join(root, 'build/store.json'), 'utf8')) as { identityName: string }
const ps = (cmd: string): string => execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim()

const alias = storeAlias(process.env.LOCALAPPDATA!)
const usual = path.join(process.env.APPDATA!, 'Galleywright', 'recent.json')
const shots = path.join(root, 'dist', 'store-check')
let family = ''
let book = ''
let browser: Browser
let page: Page

/** What an AI app sees when it starts the server this way. */
async function listBooks(command: string, args: string[]): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !k.startsWith('GALLEY_'))) as Record<string, string>
  const client = new Client({ name: 'store-check', version: '1.0.0' })
  await client.connect(new StdioClientTransport({ command, args, env }))
  try {
    const r = (await client.callTool({ name: 'list_books', arguments: {} })) as { content: { text: string }[] }
    return r.content[0].text
  } finally {
    await client.close()
  }
}

test.beforeAll(async () => {
  family = ps(`(Get-AppxPackage '${id.identityName}').PackageFamilyName`)
  expect(family).toContain('Galleywright_')
  const data = newProject('Store Check', 'A. Writer')
  book = path.join(mkdtempSync(path.join(homedir(), 'galley-store-')), 'Store Check.galley')
  await createProjectFolder(book, data)
  // Opening a book for the first time takes a Windows dialog. Put it in the
  // recent list instead, written from inside the package as the app would.
  const seed = path.join(tmpdir(), 'galley-seed.ps1')
  writeFileSync(seed, `New-Item -ItemType Directory -Force "$env:APPDATA\\Galleywright" | Out-Null\n[IO.File]::WriteAllText("$env:APPDATA\\Galleywright\\recent.json", '${JSON.stringify([{ path: book, title: 'Store Check', opened: '2026-01-01T00:00:00.000Z' }])}')`)
  ps(`Invoke-CommandInDesktopPackage -PackageFamilyName '${family}' -AppId Galleywright -Command powershell.exe -Args '-NoProfile -ExecutionPolicy Bypass -File "${seed}"'`)
  const [dir] = await storeDataDirs(process.env.LOCALAPPDATA!)
  await expect.poll(() => existsSync(path.join(dir, 'recent.json')), { timeout: 30_000 }).toBe(true)

  spawn(alias, ['--remote-debugging-port=9333'], { detached: true, stdio: 'ignore' }).unref()
  await expect(async () => {
    browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  }).toPass({ timeout: 60_000 })
  page = browser.contexts()[0].pages()[0] ?? (await browser.contexts()[0].waitForEvent('page'))
})
test.afterAll(async () => {
  await browser?.close().catch(() => {})
})

test('opens a book, and its data is in the package’s private folder', async () => {
  await page.locator('#wrecent button').first().click()
  await expect(page.locator('#welcome')).toBeHidden()
  await page.screenshot({ path: path.join(shots, 'store-app.png') })
  const [dir] = await storeDataDirs(process.env.LOCALAPPDATA!)
  await expect.poll(() => JSON.parse(readFileSync(path.join(dir, 'recent.json'), 'utf8'))[0].opened > '2026-01-02').toBe(true)
  // This is why the server has to look in both places.
  expect(existsSync(usual)).toBe(false)
})

test('gives AI apps the fixed name, not the versioned folder', async () => {
  const c = await page.evaluate(() => (window as any).galley.aiConnection())
  expect(c.command.toLowerCase()).toBe(alias.toLowerCase())
  expect(c.script).toBe('')
})

test('the Claude Desktop extension’s server finds the book', async () => {
  expect(await listBooks(process.execPath, [path.join(root, 'out/mcp/server/index.mjs')])).toContain('Store Check')
})

test('Galleywright.exe --mcp works through its fixed name, beside the open window', async () => {
  expect(await listBooks(alias, ['--mcp'])).toContain('Store Check')
})
