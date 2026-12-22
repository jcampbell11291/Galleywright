// The installed Store package: does it start with Windows' package identity,
// open a book and save to it, and leave the AI features out?
import { chromium, expect, test, type Browser, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { newProject } from '../../src/core/model'
import { createProjectFolder } from '../../src/main/store'

const root = path.resolve(import.meta.dirname, '../..')
const id = JSON.parse(readFileSync(path.join(root, 'build/store.json'), 'utf8')) as { identityName: string }
const ps = (cmd: string): string => execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim()
const shots = path.join(root, 'dist', 'store-check')
let installed = ''
let dataDir = ''
let book = ''
let scene = ''
let browser: Browser
let page: Page

test.beforeAll(async () => {
  const [family, where] = ps(`$p = Get-AppxPackage '${id.identityName}'; $p.PackageFamilyName; $p.InstallLocation`).split(/\r?\n/)
  installed = path.join(where, 'app')
  dataDir = path.join(process.env.LOCALAPPDATA!, 'Packages', family, 'LocalCache', 'Roaming', 'Galleywright')
  const inPackage = (command: string, args: string): string => ps(`Invoke-CommandInDesktopPackage -PackageFamilyName '${family}' -AppId Galleywright -Command '${command}' -Args '${args}'`)

  const data = newProject('Store Check', 'A. Writer')
  scene = data.project.binder[0].scenes[0].id
  book = path.join(mkdtempSync(path.join(homedir(), 'galley-store-')), 'Store Check.galley')
  await createProjectFolder(book, data)
  // Opening a book for the first time takes a Windows dialog. Put it in the
  // recent list instead, written from inside the package as the app would.
  const seed = path.join(tmpdir(), 'galley-seed.ps1')
  writeFileSync(seed, `New-Item -ItemType Directory -Force "$env:APPDATA\\Galleywright" | Out-Null\n[IO.File]::WriteAllText("$env:APPDATA\\Galleywright\\recent.json", '${JSON.stringify([{ path: book, title: 'Store Check', opened: '2026-01-01T00:00:00.000Z' }])}')`)
  inPackage('powershell.exe', `-NoProfile -ExecutionPolicy Bypass -File "${seed}"`)
  await expect.poll(() => existsSync(path.join(dataDir, 'recent.json')), { timeout: 30_000 }).toBe(true)

  inPackage(path.join(installed, 'Galleywright.exe'), '--remote-debugging-port=9333')
  await expect(async () => {
    browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  }).toPass({ timeout: 60_000 })
  page = browser.contexts()[0].pages()[0] ?? (await browser.contexts()[0].waitForEvent('page'))
})
test.afterAll(async () => {
  await browser?.close().catch(() => {})
})

test('opens a book and saves what is typed in it', async () => {
  await page.locator('#wrecent button').first().click()
  await expect(page.locator('#welcome')).toBeHidden()
  await page.locator('#ed .ProseMirror').click()
  await page.keyboard.type('Written in the Store version.')
  await expect.poll(() => readFileSync(path.join(book, 'manuscript', scene + '.json'), 'utf8'), { timeout: 15_000 }).toContain('Written in the Store version.')
  await page.screenshot({ path: path.join(shots, 'store-app.png') })
})

test('keeps its own data in the package’s private folder', () => {
  expect(JSON.parse(readFileSync(path.join(dataDir, 'recent.json'), 'utf8'))[0].opened > '2026-01-02').toBe(true)
  expect(existsSync(path.join(process.env.APPDATA!, 'Galleywright', 'recent.json'))).toBe(false)
})

test('Read aloud finds the Windows voices', async () => {
  await expect.poll(() => page.evaluate(() => speechSynthesis.getVoices().filter((v) => v.localService).length)).toBeGreaterThan(0)
})

test('has no AI features, and none of their files', async () => {
  expect(await page.evaluate(() => (window as any).galley.storeVersion)).toBe(true)
  await page.click('#bfile')
  await expect(page.locator('#filep')).toHaveClass(/open/)
  await expect(page.locator('#aisec')).toBeHidden()
  await expect(page.evaluate(() => (window as any).galley.aiConnection())).rejects.toThrow(/No handler/)
  expect(readdirSync(path.join(installed, 'resources')).filter((f) => /mcp/.test(f))).toEqual([])
  // The list of files at the start of app.asar.
  const head = Buffer.alloc(200_000)
  readSync(openSync(path.join(installed, 'resources', 'app.asar'), 'r'), head, 0, head.length, 0)
  expect(head.toString('latin1')).toContain('"preload":{')
  expect(head.toString('latin1')).not.toContain('"mcp":{')
})
