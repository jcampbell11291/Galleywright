// The Microsoft Store version keeps its recent books in a private package
// folder. The assistant's server has to find them there too.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { recentBooks, storeDataDirs } from '../../src/mcp/book'

const book = (p: string, opened: string) => ({ path: p, title: path.basename(p), opened })
async function dataDir(dir: string, books: unknown): Promise<string> {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'recent.json'), typeof books === 'string' ? books : JSON.stringify(books))
  return dir
}

describe('books opened in the Store version', () => {
  it('finds the package’s folder, and no other app’s', async () => {
    const local = await mkdtemp(path.join(tmpdir(), 'galley-local-'))
    expect(await storeDataDirs(local)).toEqual([])
    for (const n of ['12345JamesCampbell.Galleywright_8wekyb3d8bbwe', 'Other.NotGalleywright_8wekyb3d8bbwe', 'Galleywright', 'Claude_pzs8sxrjxfjjc']) await mkdir(path.join(local, 'Packages', n), { recursive: true })
    expect(await storeDataDirs(local)).toEqual([path.join(local, 'Packages', '12345JamesCampbell.Galleywright_8wekyb3d8bbwe', 'LocalCache', 'Roaming', 'Galleywright')])
  })
  it('puts the last opened book first, whichever version opened it, and lists each once', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'galley-recent-'))
    const usual = await dataDir(path.join(root, 'usual'), [book('/b/Old.galley', '2026-12-20T10:00:00Z'), book('/b/Both.galley', '2026-12-01T10:00:00Z')])
    const store = await dataDir(path.join(root, 'store'), [book('/b/New.galley', '2026-12-22T10:00:00Z'), book('/b/Both.galley', '2026-12-21T10:00:00Z')])
    expect((await recentBooks([usual, store])).map((b) => b.path)).toEqual(['/b/New.galley', '/b/Both.galley', '/b/Old.galley'])
  })
  it('reads the others when one list is missing or damaged', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'galley-recent-'))
    const store = await dataDir(path.join(root, 'store'), [book('/b/New.galley', '2026-12-22T10:00:00Z')])
    expect(await recentBooks([path.join(root, 'none'), await dataDir(path.join(root, 'bad'), '{'), store])).toHaveLength(1)
  })
})
