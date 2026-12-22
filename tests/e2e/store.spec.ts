// The Microsoft Store version, as GALLEY_STORE=1 shows it: the same app
// without the AI features. The real package is checked in tests/store.
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')

test('leaves the AI features out of the Store version only', async () => {
  for (const store of ['1', '']) {
    const app = await electron.launch({
      args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
      env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-store-')), GALLEY_STORE: store, ELECTRON_RENDERER_URL: '' }
    })
    const page = await app.firstWindow()
    await page.click('#wnew')
    await page.fill('#dlgi', 'Store')
    await page.click('#dlgok')
    await page.click('#bfile')
    await expect(page.locator('#aisec')).toBeVisible({ visible: !store })
    await expect(page.locator('#goalai')).toContainText(store ? /^Words an import/ : 'AI assistant')
    const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.flatMap((m) => m.submenu?.items.map((i) => i.label) ?? []))
    expect(menu.filter((l) => /Claude|AI/.test(l))).toHaveLength(store ? 0 : 2)
    expect(menu).toContain('Read aloud')
    const calls = page.evaluate(() => (window as any).galley.aiConnection())
    if (store) await expect(calls).rejects.toThrow(/No handler/)
    else expect((await calls).args).toContain('--mcp')
    await app.close()
  }
})
