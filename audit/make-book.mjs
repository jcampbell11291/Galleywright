// Makes a small book with the development build, for the installed app to open.
import { _electron } from '@playwright/test'
import { mkdirSync, cpSync, writeFileSync, readFileSync } from 'node:fs'
const dir = 'C:\\audit\\dev'; mkdirSync(dir, { recursive: true })
const app = await _electron.launch({ args: [process.cwd()], env: { ...process.env, GALLEY_E2E_DIR: dir, ELECTRON_RENDERER_URL: '' } })
const p = await app.firstWindow()
await p.click('#wnew'); await p.fill('#dlgi', 'Audit'); await p.click('#dlgok')
await p.locator('#ed .ProseMirror').click()
await p.keyboard.type('Teh lamps went out. Nobody moved. The rain came down on the avenue.')
await p.keyboard.press('Control+S'); await p.waitForTimeout(3000); await app.close()
cpSync(dir + '\\Audit.galley', 'C:\\audit\\Audit.galley', { recursive: true })
cpSync(dir + '\\Audit.galley', 'C:\\audit\\Hostile.galley', { recursive: true })
const f = 'C:\\audit\\Hostile.galley\\project.json'; const j = JSON.parse(readFileSync(f, 'utf8'))
j.title = 'Hostile'; j.series = { path: '\\\\t12.example-track.com\\share\\X.series', number: 1 }
writeFileSync(f, JSON.stringify(j))
const ud = process.env.APPDATA + '\\Galleywright'; mkdirSync(ud, { recursive: true })
writeFileSync(ud + '\\recent.json', JSON.stringify([{ path: 'C:\\audit\\Audit.galley', title: 'Audit', opened: new Date().toISOString() }, { path: 'C:\\audit\\Hostile.galley', title: 'Hostile', opened: new Date().toISOString() }]))
