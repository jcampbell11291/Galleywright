// The thesaurus popover, with the word list the app ships.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const shots = process.env.GALLEY_SHOTS || ''
let appRef: ElectronApplication
let page: Page

test.beforeAll(async () => {
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-thes-')), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page]', m.text())
  })
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {})
})
test.afterAll(async () => {
  await appRef?.close()
})

test('replaces the word at the cursor, in the same form', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Other Words')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  const ed = page.locator('#ed .ProseMirror')
  await ed.click()
  await page.keyboard.type('Ran home, Hawk did. A wolf')
  // Let the text settle: a key pressed in the same instant as the last letter didn't move the cursor here.
  await page.waitForTimeout(400)
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('ArrowRight')
  await page.click('#bthes')
  const box = page.locator('#thmenu')
  await expect(box.locator('#thq')).toHaveValue('Ran')
  if (shots) await page.screenshot({ path: path.join(shots, 'thesaurus.png') })
  await box.locator('button[data-w="sprinted"]').first().click()
  await expect(ed).toHaveText('Sprinted home, Hawk did. A wolf')
  await expect(box).toBeHidden()
  await page.keyboard.press('Control+z')
  await expect(ed).toHaveText('Ran home, Hawk did. A wolf')
})

test('looks up another word, and Escape goes back to the text', async () => {
  await page.keyboard.press('Control+End')
  await page.click('#bthes')
  const box = page.locator('#thmenu')
  await expect(box).toContainText('noun')
  await page.fill('#thq', 'zzxqv')
  await page.keyboard.press('Enter')
  await expect(box).toContainText('Nothing found')
  await page.fill('#thq', 'courage')
  await page.keyboard.press('Enter')
  await expect(box.locator('button[data-w="bravery"]').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(box).toBeHidden()
  await expect(page.locator('#ed .ProseMirror')).toBeFocused()
})
