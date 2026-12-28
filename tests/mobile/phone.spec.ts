import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const WWW = path.resolve('android/app/src/main/assets/www')
const TYPES: Record<string, string> = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' }

/** The Android side, in memory: the same calls Bridge.java answers. */
function fakeAndroid(): void {
  const w = window as unknown as Record<string, any>
  const disk: Record<string, string> = (w.__disk = {})
  w.__exits = 0
  const at = (a: any, p = a.path): string => `${a.book}/${p}`
  const does: Record<string, (a: any) => unknown> = {
    books: () => [],
    pick: () => null,
    forget: () => null,
    read: (a) => a.paths.map((p: string) => disk[at(a, p)] ?? null),
    save: (a) => {
      if (w.__fail) throw new Error('The folder can’t be reached.')
      if (disk[at(a)] !== a.expected) return { ok: false, current: disk[at(a)] ?? null }
      disk[at(a)] = a.text
      return { ok: true }
    },
    create: (a) => {
      disk[at(a)] = a.text
      return null
    }
  }
  w.GalleyNative = {
    call: (id: number, m: string, args: string) =>
      setTimeout(() => {
        try {
          w.__reply(id, null, does[m](JSON.parse(args)))
        } catch (e) {
          w.__reply(id, (e as Error).message, null)
        }
      }, 5),
    dark: () => !!w.__startDark,
    bars: () => {},
    exit: () => w.__exits++
  }
}

const problems: string[] = []
async function start(page: Page, dark = false): Promise<void> {
  problems.length = 0
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  await page.route('**/*', async (r) => {
    const f = path.join(WWW, new URL(r.request().url()).pathname)
    try {
      await r.fulfill({ body: await readFile(f), contentType: TYPES[path.extname(f).slice(1)] })
    } catch {
      await r.fulfill({ status: 404 })
    }
  })
  if (dark) await page.addInitScript(() => ((window as any).__startDark = true))
  await page.addInitScript(fakeAndroid)
  await page.goto('https://appassets.androidplatform.net/index.html')
}
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.SHOTS) await page.waitForTimeout(350).then(() => page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }))
}
const scene = (page: Page, title: string): Promise<any> =>
  page.evaluate((t) => Object.values((window as any).__disk as Record<string, string>).map((x) => JSON.parse(x)).find((x) => x.doc && x.title === t && !x.scene), title)
const words = (s: any): string => JSON.stringify(s.doc)
const event = (page: Page, name: string): Promise<void> => page.evaluate((n) => (window as any).__event(n), name)
async function toScene(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Try the sample book' }).tap()
  await page.getByRole('button', { name: title }).tap()
  await expect(page.locator('.ProseMirror')).toBeVisible()
}

test.afterEach(() => expect(problems).toEqual([]))

test('open the sample, type, format and save', async ({ page }) => {
  await start(page)
  await shot(page, 'home')
  await page.getByRole('button', { name: 'Try the sample book' }).tap()
  await expect(page.getByRole('heading', { level: 1, name: 'The Night Desk' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Chapter 2' })).toBeVisible()
  await shot(page, 'book')
  await page.getByRole('button', { name: 'The reading room' }).tap()
  await page.locator('.ProseMirror p').last().tap()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('"I will," she said.')
  await page.getByRole('button', { name: 'Italic' }).tap()
  await page.keyboard.type(' Probably.')
  await expect(page.getByRole('button', { name: 'Italic' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Saved')).toBeVisible()
  await shot(page, 'scene')
  const s = await scene(page, 'The reading room')
  expect(words(s)).toContain('“I will,” she said.')
  expect(words(s)).toContain('"em"')
  await event(page, 'back')
  await expect(page.getByRole('heading', { level: 1, name: 'The Night Desk' })).toBeVisible()
  await event(page, 'back')
  await expect(page.getByRole('heading', { level: 1, name: 'Galleywright' })).toBeVisible()
  await event(page, 'back')
  expect(await page.evaluate(() => (window as any).__exits)).toBe(1)
})

test('paragraph styles, text size, and Back closing a sheet first', async ({ page }) => {
  await start(page)
  await toScene(page, 'The reading room')
  await page.locator('.ProseMirror p').first().tap()
  await page.getByRole('button', { name: 'Paragraph style' }).tap()
  await shot(page, 'styles')
  await event(page, 'back')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.ProseMirror')).toBeVisible()
  await page.getByRole('button', { name: 'Paragraph style' }).tap()
  await page.getByRole('radio', { name: 'Block quote' }).tap()
  await expect(page.locator('.ProseMirror blockquote')).toHaveCount(1)
  await page.getByRole('button', { name: 'Text size' }).tap()
  await page.getByRole('slider').fill('5')
  await page.getByRole('button', { name: 'Done' }).tap()
  expect(await page.locator('.ProseMirror').evaluate((e) => getComputedStyle(e).fontSize)).toBe('28px')
})

test('a scene changed in two places keeps both', async ({ page }) => {
  await start(page)
  await toScene(page, 'The reading room')
  await page.locator('.ProseMirror p').last().tap()
  await page.keyboard.type('PHONE ')
  await page.evaluate(() => {
    const d = (window as any).__disk as Record<string, string>
    const k = Object.keys(d).find((x) => x.includes('manuscript') && JSON.parse(d[x]).title === 'The reading room')!
    d[k] = d[k].replace('green lamp', 'COMPUTER lamp')
  })
  await expect(page.getByRole('dialog')).toBeVisible()
  await shot(page, 'clash')
  await event(page, 'back')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: 'Use the other device’s text' }).tap()
  await expect(page.locator('.ProseMirror')).toContainText('COMPUTER')
  const snaps = await page.evaluate(() => Object.entries((window as any).__disk as Record<string, string>).filter(([k]) => k.includes('/snapshots/')).map(([, v]) => v))
  expect(snaps).toHaveLength(1)
  expect(snaps[0]).toContain('PHONE')
})

test('words survive the app being closed while the folder can’t be reached', async ({ page }) => {
  await start(page)
  await toScene(page, 'The call')
  await page.evaluate(() => ((window as any).__fail = true))
  await page.locator('.ProseMirror p').last().tap()
  await page.keyboard.type('KEPT ')
  await event(page, 'pause')
  await expect(page.getByText('Not saved')).toBeVisible()
  await event(page, 'back')
  await expect(page.getByRole('heading', { level: 1, name: 'The Night Desk' })).toBeVisible()
  await page.evaluate(() => ((window as any).__fail = false))
  await page.getByRole('button', { name: 'The call' }).tap()
  await expect(page.locator('.ProseMirror')).toContainText('KEPT')
  await expect.poll(async () => words(await scene(page, 'The call'))).toContain('KEPT')
})

test('dark, a planned scene, and nothing wider than the screen', async ({ page }) => {
  await start(page, true)
  await shot(page, 'home-dark')
  await toScene(page, 'What the guard saw')
  await expect(page.locator('.ghost')).toHaveAttribute('data-ghost', /camera footage/)
  await shot(page, 'scene-dark')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.locator('.ProseMirror').tap()
  await page.keyboard.type('It never opened.')
  await expect.poll(async () => (await scene(page, 'What the guard saw')).status).toBe('draft')
  await event(page, 'light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})
