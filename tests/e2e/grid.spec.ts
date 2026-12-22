// The plot grid: plotlines as columns, scenes as rows, with undo.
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
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-grid-')), ELECTRON_RENDERER_URL: '' }
  })
  page = await appRef.firstWindow()
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page]', m.text())
  })
  page.on('pageerror', (e) => console.log('[error]', e.message))
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {})
})
test.afterAll(async () => {
  await appRef?.close()
})

const T = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
const project = async () => (await T('state')).data.project

test('starts from the labels, and keeps what is written in it', async () => {
  await page.click('#wnew')
  await page.fill('#dlgi', 'Grid Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  await page.locator('#ed .ProseMirror').click({ position: { x: 60, y: 12 } })
  await page.keyboard.type('Hawk found the ledger.')
  await T('addScene')
  await page.keyboard.type('She called home.')
  await page.click('#bplan')
  await page.click('#plgrid')
  await page.click('#grlabels')
  await expect(page.locator('.gtab [data-pl]')).toHaveCount(4)
  await expect(page.locator('.gtab tbody tr[data-s]')).toHaveCount(2)
  await page.locator('.gtab tbody tr[data-s]').nth(0).locator('textarea').nth(2).fill('Finds the ledger')
  await page.locator('.gtab tbody tr[data-s]').nth(1).locator('textarea').nth(1).fill('Her brother picks up')
  await expect(page.locator('[data-pl] .gn').nth(2)).toHaveText('1 scene')
  if (shots) await page.screenshot({ path: path.join(shots, 'grid.png') })
  await T('saveNow')
  const st = await T('state')
  const s = st.data.scenes[st.data.project.binder[0].scenes[0].id]
  expect(s.plots).toEqual({ [st.data.project.plotlines[2].id]: 'Finds the ledger' })
})

test('adds, names, moves and deletes a plotline, and undoes the delete', async () => {
  await page.click('#gradd')
  await expect(page.locator('.gtab [data-pl]')).toHaveCount(5)
  await page.keyboard.type('Romance')
  await expect.poll(async () => (await project()).plotlines[4].name).toBe('Romance')
  await page.click('[aria-label="Move Romance left"]')
  await expect.poll(async () => (await project()).plotlines[3].name).toBe('Romance')
  await page.click('[aria-label="Delete The case"]')
  await expect(page.locator('.gtab [data-pl]')).toHaveCount(4)
  await T('undo')
  await expect(page.locator('.gtab [data-pl]')).toHaveCount(5)
  await expect(page.locator('.gtab textarea').filter({ hasText: 'Finds the ledger' })).toHaveCount(1)
  // A scene opens from its row.
  await page.locator('.gtab [data-open]').first().click()
  await expect(page.locator('#plan')).toBeHidden()
  await expect(page.locator('#ed .ProseMirror')).toHaveText('Hawk found the ledger.')
})
