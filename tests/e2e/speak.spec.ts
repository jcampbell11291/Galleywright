// Read aloud, with a stand-in voice: the test computers have none.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
let appRef: ElectronApplication
let page: Page

test.beforeAll(async () => {
  appRef = await electron.launch({
    args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, GALLEY_E2E_DIR: mkdtempSync(path.join(tmpdir(), 'galley-speak-')), ELECTRON_RENDERER_URL: '' }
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

const T = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as any).__galleyTest[f as string](...(a as unknown[])), [fn, args] as const)
/** What the voice was given to say, in order. */
const said = (): Promise<string[]> => page.evaluate(() => (window as any).__said)
const finish = (): Promise<void> => page.evaluate(() => (window as any).__finish())

test('reads from the cursor, highlights, and goes on into the next scene', async () => {
  await page.evaluate(() => {
    const w = window as any
    w.__said = []
    let live: any = null
    const voice = (name: string, localService: boolean) => ({ name, voiceURI: name, lang: 'en-US', localService, default: false })
    w.SpeechSynthesisUtterance = class {
      constructor(public text: string) {}
    }
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => [voice('Online voice', false), voice('Microsoft Zira', true), voice('Microsoft David', true)],
        speak: (u: any) => (w.__said.push(`${u.text}|${u.voice.name}|${u.rate}`), (live = u)),
        cancel: () => (live = null),
        pause: () => (w.__paused = true),
        resume: () => (w.__paused = false),
        addEventListener: () => {}
      }
    })
    w.__finish = () => live?.onend?.({})
    w.__word = (charIndex: number) => live?.onboundary?.({ name: 'word', charIndex })
  })
  await page.click('#wnew')
  await page.fill('#dlgi', 'Loud Book')
  await page.click('#dlgok')
  await expect(page.locator('#welcome')).toBeHidden()
  const ed = page.locator('#ed .ProseMirror')
  await ed.click()
  await page.keyboard.type('Dr. Hawk ran. Nowak watched.')
  await T('addScene')
  await page.keyboard.type('Next scene.')
  await T('openScene', (await T('state')).data.project.binder[0].scenes[0].id, 0)

  await page.click('#bread')
  expect(await said()).toEqual(['Dr. Hawk ran.|Microsoft David|1'])
  await expect(ed.locator('.spk')).toHaveText('Dr. Hawk ran.')
  await page.evaluate(() => (window as any).__word(4))
  await expect(ed.locator('.spkw')).toHaveText('Hawk')
  // No voice that would send the text away is offered.
  await expect(page.locator('#spkvoice option')).toHaveText(['David', 'Zira'])
  // Words added before it while it is read don't throw it off.
  await page.keyboard.type('Then ')
  await finish()
  expect((await said()).at(-1)).toMatch(/^Nowak watched\./)
  await finish()
  expect((await said()).at(-1)).toMatch(/^Next scene\./)
  await expect(ed).toContainText('Next scene.')
  await finish()
  await expect(page.locator('#spkbar')).toBeHidden()
  await expect(page.locator('#toast')).toContainText('end of the book')
})

test('pauses, steps, changes speed, and reads only a selection', async () => {
  await T('openScene', (await T('state')).data.project.binder[0].scenes[0].id, 0)
  await page.click('#bread')
  await page.click('#spkplay')
  expect(await page.evaluate(() => (window as any).__paused)).toBe(true)
  await page.click('#spkplay')
  await page.click('#spknext')
  expect((await said()).at(-1)).toMatch(/^Nowak/)
  await page.click('#spkprev')
  expect((await said()).at(-1)).toMatch(/^Then Dr/)
  await page.selectOption('#spkrate', '1.5')
  expect((await said()).at(-1)).toBe('Then Dr. Hawk ran.|Microsoft David|1.5')
  await page.click('#spkstop')
  await expect(page.locator('#ed .spk')).toHaveCount(0)

  await page.locator('#ed .ProseMirror').click({ position: { x: 40, y: 12 } })
  await page.keyboard.press('Control+Home')
  for (let i = 0; i < 8; i++) await page.keyboard.press('Shift+ArrowRight')
  await page.click('#bread')
  expect((await said()).at(-1)).toBe('Then Dr.|Microsoft David|1.5')
  await finish()
  await expect(page.locator('#spkbar')).toBeHidden()
})
