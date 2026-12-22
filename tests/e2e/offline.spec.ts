// Galleywright doesn't go online by itself. Its traffic is sent through a proxy
// here that writes down every address asked for and lets nothing through.
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')

test('asks for nothing online: starting, writing and exporting', async () => {
  const asked: string[] = []
  const proxy = createServer((q, r) => {
    asked.push(q.url || '')
    r.writeHead(502).end()
  })
  proxy.on('connect', (q, socket) => {
    asked.push(q.url || '')
    socket.end('HTTP/1.1 502 Blocked\r\n\r\n')
  })
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
  const app = await electron.launch({
    args: [root, `--proxy-server=127.0.0.1:${(proxy.address() as AddressInfo).port}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-offline-')), ELECTRON_RENDERER_URL: '' }
  })
  try {
    const page = await app.firstWindow()
    await page.click('#wnew')
    await page.fill('#dlgi', 'Offline')
    await page.click('#dlgok')
    await page.locator('#ed .ProseMirror').click()
    await page.keyboard.type('Teh lamps went out.')
    await page.click('#bfile')
    await page.click('#xpdf')
    await expect(page.locator('#status')).toContainText('Exported', { timeout: 20_000 })
    // The dictionary used to be asked for within a second or two of the start.
    await page.waitForTimeout(5000)
    expect(asked).toEqual([])
    // And the proxy does see what the app asks for.
    await app.evaluate(({ net }) => net.fetch('http://example.invalid/seen').catch(() => {}))
    expect(asked).toEqual(['http://example.invalid/seen'])
  } finally {
    await app.close()
    proxy.close()
  }
})
