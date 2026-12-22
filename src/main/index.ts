import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, session, shell, type MenuItemConstructorOptions } from 'electron'
import { createReadStream, promises as fs, watch, type FSWatcher } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ExportKind } from '../shared/api'
import { addImage, listImages, MAX_IMAGE } from './store'
import { backupBook, backupName, isInside, restoreBackup } from './backup'
import { readBookProject } from './store'
import {
  APP_NAME,
  ID_RE,
  PROJECT_EXT,
  SERIES_EXT,
  migrateCase,
  migrateEvent,
  migrateEntry,
  migrateProject,
  migrateScene,
  migrateSeries,
  safeName,
  type CaseFile,
  type TimelineEvent,
  type GlossaryEntry,
  type PlotThread,
  type ProjectData,
  type ProjectFile,
  type SceneFile,
  type SeriesLink,
  type Snapshot
} from '../core/model'
import { lmStudioLink, mergeGeminiSettings, type AiConnection, type AiOptions } from '../shared/aiapps'
import type { BookLibrary, BoxBook, ExternalChange, LeftSeriesResult, MenuAction, OpenedProject, PdfRequest, RecentBook } from '../shared/api'
import {
  assertBook,
  backupScene,
  createProjectFolder,
  createSeriesFolder,
  trustFolder,
  useTrustFile,
  isProjectFolder,
  isSeriesFolder,
  leaveSeries,
  noteSeriesLists,
  readSeries,
  relPath,
  seriesBookDir,
  seriesDirOf,
  seriesView,
  withSeries,
  writeSeriesInfo,
  listSnapshots,
  readProjectFolder,
  readScene,
  readSnapshot,
  setWriteHook,
  trashCase,
  trashEvent,
  trashEntry,
  trashScene,
  trashSnapshot,
  writeAtomic,
  writeCase,
  writeEvent,
  writeEntry,
  writeProject,
  writeScene,
  writeSnapshot,
  readPlans,
  writePlan
} from './store'
import { PdfXError, toPdfX, withPageBoxes } from '../export/pdfx'
import { readThemes, themeFile, type Theme } from '../core/themes'
import { isPlanId, migratePlan, type PlanDoc } from '../core/planning'

const here = path.dirname(fileURLToPath(import.meta.url))
const preloadPath = path.join(here, '../preload/index.cjs')
// Development and test switches. The installed app ignores them, so nothing in
// the environment can point it at another page or skip its dialogs.
const rendererUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL || undefined
// For automated tests only: skip native dialogs and use this folder instead.
const testDir = app.isPackaged ? undefined : process.env.GALLEY_E2E_DIR || undefined
if (testDir) {
  app.setPath('userData', path.join(testDir, 'userData'))
}

// The app loads nothing from the internet, so it has no use for a proxy. Without
// this, Chromium follows Windows' "Automatically detect settings" and looks for
// a machine called "wpad" on the network at every start. (The offline test names
// a proxy of its own, to watch for requests.)
if (!app.commandLine.hasSwitch('proxy-server')) app.commandLine.appendSwitch('no-proxy-server')

// The page is served from app://galleywright/ rather than file://. With file://,
// the page's Content-Security-Policy 'self' would match every file: URL,
// including ones on other computers' network shares.
const APP_SCHEME = 'app'
const APP_HOST = 'galleywright'
const rendererRoot = path.join(here, '../renderer')
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }])
const pageUrl = (file: string): string => (rendererUrl ? new URL(file, rendererUrl).toString() : `${APP_SCHEME}://${APP_HOST}/${file}`)

function serveRenderer(): void {
  protocol.handle(APP_SCHEME, async (req) => {
    const url = new URL(req.url)
    const file = path.resolve(rendererRoot, '.' + decodeURIComponent(url.pathname))
    if (url.host !== APP_HOST || (file !== rendererRoot && !file.startsWith(rendererRoot + path.sep))) {
      return new Response('Not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(file).toString())
  })
}

let win: BrowserWindow | null = null
let projectDir: string | null = null
let closing = false

/* ---------- recent books ---------- */

const recentFile = (): string => path.join(app.getPath('userData'), 'recent.json')
async function readRecent(): Promise<RecentBook[]> {
  try {
    const list = JSON.parse(await fs.readFile(recentFile(), 'utf8'))
    return Array.isArray(list) ? list.filter((r) => r && typeof r.path === 'string') : []
  } catch {
    return []
  }
}
async function addRecent(p: string, title: string): Promise<void> {
  const list = (await readRecent()).filter((r) => r.path !== p)
  list.unshift({ path: p, title, opened: new Date().toISOString() })
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await writeAtomic(recentFile(), JSON.stringify(list.slice(0, 12), null, 1))
}

/* ---------- saved themes ---------- */

const themesFile = (): string => path.join(app.getPath('userData'), 'themes.json')
async function savedThemes(): Promise<Theme[]> {
  let text: string
  try {
    text = await fs.readFile(themesFile(), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
  let themes: Theme[] | null = null
  try {
    themes = readThemes(JSON.parse(text))
  } catch {
    // not JSON
  }
  if (themes) return themes
  // Set the damaged file aside, so the next save doesn't write over it.
  await fs.rename(themesFile(), path.join(app.getPath('userData'), `themes-damaged-${Date.now()}.json`))
  throw new Error('the themes file is damaged. It was set aside in the app’s data folder.')
}

/* ---------- changes made outside the app (Claude, through the MCP server) ---------- */

// What this app last wrote to each book file, so its own saves aren't mistaken
// for someone else's change.
// The folder watcher can read a file just as a newer save of it starts, so what
// was written in the last few seconds counts as well.
interface OwnWrite {
  text: string
  /** Earlier saves, and when each stopped being the latest. */
  before: { text: string; until: number }[]
}
const OWN_WRITE_MS = 5000
const ownWrites = new Map<string, OwnWrite>()
const isOwnWrite = (file: string, text: string): boolean => {
  const w = ownWrites.get(file)
  return !!w && (w.text === text || w.before.some((b) => b.text === text && Date.now() - b.until < OWN_WRITE_MS))
}
setWriteHook((file, data) => {
  const key = path.resolve(file)
  const w = ownWrites.get(key)
  const t = Date.now()
  ownWrites.set(key, { text: data, before: w ? [...w.before.filter((b) => t - b.until < OWN_WRITE_MS), { text: w.text, until: t }].slice(-8) : [] })
  if (ownWrites.size > 5000) ownWrites.delete(ownWrites.keys().next().value!)
})
let watchers: FSWatcher[] = []
const pendingChecks = new Map<string, ReturnType<typeof setTimeout>>()

/** Which book (or series) file a changed path is, if it's one the app shows. */
function classify(rel: string, inSeries: boolean): { kind: ExternalChange['kind']; id: string } | null {
  const parts = rel.split(/[\\/]/)
  const id = (parts[parts.length - 1] || '').replace(/\.json$/, '')
  if (!inSeries && rel === 'project.json') return { kind: 'project', id: '' }
  if (inSeries && rel === 'series.json') return { kind: 'series', id: '' }
  if (!inSeries && parts.length === 2 && parts[0] === 'planning' && parts[1].endsWith('.json') && isPlanId(id)) return { kind: 'plan', id }
  if (!parts[parts.length - 1]?.endsWith('.json') || !ID_RE.test(id)) return null
  if (!inSeries && parts.length === 2 && parts[0] === 'manuscript') return { kind: 'scene', id }
  if (parts.length === 2 && parts[0] === 'research') return { kind: 'entry', id }
  if (parts.length === 3 && parts[0] === 'research' && parts[1] === 'cases') return { kind: 'case', id }
  if (!inSeries && parts.length === 3 && parts[0] === 'research' && parts[1] === 'timeline') return { kind: 'event', id }
  if (!inSeries && parts.length === 3 && parts[0] === 'snapshots') return { kind: 'snapshot', id: parts[1] }
  return null
}

/**
 * A file that is gone. If an assistant moved an entry, case or event to the
 * trash, the window takes it out too, or a later save would bring it back. A
 * file that is only missing (a sync client mid-download, a drive unplugged) or
 * that moved between the book and its series is left as the window has it.
 */
async function checkTrashed(dir: string, rel: string, what: { kind: ExternalChange['kind']; id: string }, sdir?: string): Promise<void> {
  const { kind, id } = what
  if (kind !== 'entry' && kind !== 'case' && kind !== 'event') return
  const there = (f: string): Promise<boolean> => fs.access(f).then(() => true, () => false)
  const series = (await readBookProject(dir).catch(() => null))?.sdir
  for (const root of [dir, series]) if (root && (await there(path.join(root, rel)))) return
  const prefix = kind === 'entry' ? '' : kind + '-'
  if (!(await there(path.join(sdir || dir, 'trash', `${prefix}${id}.json`)))) return
  // If it is put back just as it was, that is news, not this app's own save.
  ownWrites.delete(path.resolve(sdir || dir, rel))
  if (projectDir === dir) win?.webContents.send('external', { kind: 'trashed', id, what: kind } satisfies ExternalChange)
}

/** `root` is the open book's folder, or its series folder when `sdir` is set. */
async function checkChange(dir: string, rel: string, sdir?: string): Promise<void> {
  const what = classify(rel, !!sdir)
  if (!what || projectDir !== dir || !win) return
  const file = path.resolve(sdir || dir, rel)
  if (what.kind === 'snapshot') return void win.webContents.send('external', { kind: 'snapshot', id: what.id })
  let text: string
  try {
    text = await fs.readFile(file, 'utf8')
  } catch {
    return checkTrashed(dir, rel, what, sdir)
  }
  if (isOwnWrite(file, text)) return
  let change: ExternalChange
  try {
    const raw = JSON.parse(text)
    switch (what.kind) {
      case 'plan':
        change = { kind: 'plan', id: what.id, value: migratePlan(raw, what.id) }
        break
      case 'project':
        change = { kind: 'project', id: '', value: (await withSeries(dir, migrateProject(raw))).project }
        break
      case 'series': {
        const s = migrateSeries(raw)
        noteSeriesLists(dir, s.glossaries)
        change = { kind: 'series', id: '', value: seriesView(sdir!, s)!, lists: s.glossaries.map((g) => ({ ...g, series: true })) }
        break
      }
      case 'scene':
        change = { kind: 'scene', id: what.id, value: migrateScene(raw, what.id) }
        break
      case 'entry': {
        const e = migrateEntry(raw, what.id)
        // In the series folder, only entries of its shared lists are the book's.
        if (sdir && !(await readSeries(sdir)).glossaries.some((g) => g.id === e.list)) return
        change = { kind: 'entry', id: what.id, value: e }
        break
      }
      case 'event':
        change = { kind: 'event', id: what.id, value: migrateEvent(raw, what.id) }
        break
      default: {
        const c = migrateCase(raw, what.id)
        if (sdir) c.series = true
        else delete c.series
        change = { kind: 'case', id: what.id, value: c }
      }
    }
  } catch {
    return // half-written by a sync client; the next event will have it whole
  }
  // From now on this is what the file holds; saving the same thing back isn't a change.
  ownWrites.set(file, { text, before: [] })
  win.webContents.send('external', change)
}

function watchFolder(dir: string, sdir?: string): void {
  try {
    const w = watch(sdir || dir, { recursive: true }, (_ev, name) => {
      if (!name) return
      const rel = String(name)
      if (/\.tmp$/.test(rel) || rel.startsWith('trash')) return
      const key = (sdir ? 'series:' : '') + rel
      clearTimeout(pendingChecks.get(key))
      pendingChecks.set(
        key,
        setTimeout(() => {
          pendingChecks.delete(key)
          void checkChange(dir, rel, sdir)
        }, 150)
      )
    })
    w.on('error', () => {
      w.close()
      watchers = watchers.filter((x) => x !== w)
    })
    watchers.push(w)
  } catch {
    /* no file watching on this system: changes from Claude show when the book is reopened */
  }
}

function watchBook(dir: string, sdir?: string): void {
  for (const w of watchers) w.close()
  watchers = []
  watchFolder(dir)
  if (sdir) watchFolder(dir, sdir)
}

async function openAt(dir: string): Promise<OpenedProject> {
  // The writer chose this book, so a series beside it on the same network share may be followed.
  await trustFolder(dir)
  const data: OpenedProject = { ...(await readProjectFolder(dir)), images: await listImages(dir) }
  projectDir = dir
  watchBook(dir, data.series && !data.series.problem ? data.series.folder : undefined)
  await addRecent(dir, data.project.title)
  win?.setTitle(`${data.project.title} · ${APP_NAME}`)
  return data
}

/** The open book's folder, after checking it is still there (see assertBook). */
const requireProject = async (): Promise<string> => {
  if (!projectDir) throw new Error('No book is open')
  const dir = projectDir
  await assertBook(dir)
  return dir
}

/* ---------- window ---------- */

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 760,
    minHeight: 520,
    title: APP_NAME,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Spelling and grammar are checked on this computer by Harper instead,
      // so Chromium never downloads dictionaries or sends words anywhere.
      spellcheck: false,
      additionalArguments: testDir ? ['--galley-e2e'] : []
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('context-menu', (_e, params) => {
    const items: MenuItemConstructorOptions[] = []
    for (const s of params.dictionarySuggestions.slice(0, 6)) {
      items.push({ label: s, click: () => win?.webContents.replaceMisspelling(s) })
    }
    if (params.misspelledWord) {
      items.push({
        label: 'Add to dictionary',
        click: () => win?.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      })
      items.push({ type: 'separator' })
    }
    // Right-clicking a word in the text (not in a box to fill in) offers other words for it.
    if (params.isEditable && params.formControlType === 'none') items.push({ label: 'Thesaurus', click: () => win?.webContents.send('menu', 'thesaurus') }, { type: 'separator' })
    if (params.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' })
    else if (params.selectionText) items.push({ role: 'copy' })
    if (items.length) Menu.buildFromTemplate(items).popup()
  })
  // Let the page save anything pending before the window closes. If saving
  // fails (or hangs), ask before closing, so unsaved writing is never dropped silently.
  let flushing = false
  win.on('close', (e) => {
    if (closing) return
    e.preventDefault()
    if (flushing || !win) return
    flushing = true
    const w = win
    const finish = async (err: string | null): Promise<void> => {
      clearTimeout(t)
      ipcMain.removeListener('flush-done', onDone)
      flushing = false
      if (w.isDestroyed()) return
      if (!err) {
        closing = true
        w.destroy()
        return
      }
      if (testDir) {
        // Tests read this instead of answering a native dialog; the window stays open.
        ;(globalThis as Record<string, unknown>).__galleyCloseBlocked = err
        return
      }
      const r = await dialog.showMessageBox(w, {
        type: 'warning',
        buttons: [`Keep ${APP_NAME} open`, 'Close and lose them'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: APP_NAME,
        message: 'Your latest changes couldn’t be saved.',
        detail: `${err}\n\nIf you close now, those changes will be lost. Keep the app open to try again, or copy the text somewhere safe.`
      })
      if (r.response === 1 && !w.isDestroyed()) {
        closing = true
        w.destroy()
      }
    }
    const onDone = (ev: Electron.IpcMainEvent, err: unknown): void => {
      if (ev.sender !== w.webContents) return
      void finish(typeof err === 'string' && err ? err : null)
    }
    const t = setTimeout(() => void finish('Saving is taking much longer than usual.'), 20000)
    ipcMain.on('flush-done', onDone)
    w.webContents.send('flush')
  })
  win.on('closed', () => {
    win = null
    closing = false
  })
  win.loadURL(pageUrl('index.html'))
}

const send = (a: MenuAction) => (): void => win?.webContents.send('menu', a)

function buildMenu(): void {
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'New book…', accelerator: 'CmdOrCtrl+N', click: send('new') },
        { label: 'Open book…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Import into this book…', click: send('import') },
        { type: 'separator' },
        { label: 'Save now', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Show book folder', click: send('show-folder') },
        { type: 'separator' },
        { label: 'Export PDF…', accelerator: 'CmdOrCtrl+P', click: send('export-pdf') },
        { label: 'Export Word (.docx)…', click: send('export-docx') },
        { label: 'Export ebook (.epub)…', click: send('export-epub') },
        { label: 'Export plain text…', click: send('export-text') },
        { label: 'Export standard manuscript (.docx)…', click: send('export-manuscript') },
        { type: 'separator' },
        { label: 'Back up whole book (.zip)…', accelerator: 'CmdOrCtrl+Shift+B', click: send('backup') },
        { label: 'Restore from backup…', click: send('restore') },
        { type: 'separator' },
        { label: 'Book setup', accelerator: 'CmdOrCtrl+,', click: send('setup') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: 'Exit' }
      ]
    },
    {
      label: '&Edit',
      submenu: [
        // Undo and redo go to the page, which decides between the text's own
        // undo and undoing a change to chapters, scenes or the glossary.
        // The keys themselves are handled by the page (registerAccelerator: false),
        // so typing in a text box keeps its own undo; the menu items still work.
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', registerAccelerator: false, click: send('undo') },
        { label: 'Redo', accelerator: process.platform === 'darwin' ? 'Cmd+Shift+Z' : 'CmdOrCtrl+Y', registerAccelerator: false, click: send('redo') },
        { type: 'separator' },
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', registerAccelerator: false, click: send('find') },
        { label: 'Replace…', accelerator: 'CmdOrCtrl+H', registerAccelerator: false, click: send('replace') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'selectAll' }
      ]
    },
    {
      label: '&Book',
      submenu: [
        { label: 'Add chapter', accelerator: 'CmdOrCtrl+Shift+N', click: send('add-chapter') },
        { label: 'Add scene', accelerator: 'CmdOrCtrl+Shift+M', click: send('add-scene') },
        { label: 'Add to glossary', accelerator: 'CmdOrCtrl+Shift+G', click: send('add-entry') },
        { label: 'Reference', accelerator: 'CmdOrCtrl+Shift+R', click: send('reference') },
        { label: 'Story timeline', accelerator: 'CmdOrCtrl+Shift+Y', click: send('timeline') },
        { label: 'Comment', accelerator: 'CmdOrCtrl+Alt+M', click: send('add-comment') },
        { label: 'Note (footnote or endnote)', accelerator: 'CmdOrCtrl+Alt+F', click: send('add-note') },
        { label: 'Track changes', accelerator: 'CmdOrCtrl+Shift+E', click: send('track') },
        { type: 'separator' },
        { label: 'Take snapshot of this scene', accelerator: 'CmdOrCtrl+5', click: send('snapshot') },
        { label: 'Snapshots…', accelerator: 'CmdOrCtrl+Shift+5', click: send('snapshots') },
        { label: 'Writing goals…', click: send('goals') },
        { type: 'separator' },
        { label: 'Series…', click: send('series') },
        { label: 'Box set…', click: send('box-set') },
        { type: 'separator' },
        { label: 'Connect Claude Desktop…', click: send('connect-claude') },
        { label: 'Connect other AI apps…', click: send('connect-ai') }
      ]
    },
    {
      label: '&View',
      submenu: [
        { label: 'Read aloud', accelerator: 'F8', click: send('read-aloud') },
        { label: 'Thesaurus', accelerator: 'Shift+F7', click: send('thesaurus') },
        { label: 'Check spelling and grammar', accelerator: 'F7', click: send('proof') },
        { type: 'separator' },
        { label: 'Write', accelerator: 'CmdOrCtrl+1', click: send('view-write') },
        { label: 'Write and pages', accelerator: 'CmdOrCtrl+2', click: send('view-both') },
        { label: 'Pages', accelerator: 'CmdOrCtrl+3', click: send('view-pages') },
        { label: 'Two scenes side by side', accelerator: 'CmdOrCtrl+Shift+2', click: send('split-view') },
        { label: 'Plan: structure, cards and outline', accelerator: 'CmdOrCtrl+4', click: send('view-plan') },
        { label: 'Chapter plan beside the text', accelerator: 'CmdOrCtrl+Shift+4', click: send('chapter-plan') },
        { label: 'Pin sidebar', accelerator: 'CmdOrCtrl+\\', click: send('toggle-binder') },
        { label: 'Light or dark', accelerator: 'CmdOrCtrl+Shift+L', click: send('toggle-theme') },
        { label: 'Typewriter scrolling', accelerator: 'CmdOrCtrl+Shift+T', click: send('typewriter') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      role: 'help',
      submenu: [
        { label: `About ${APP_NAME}`, click: send('about') },
        { label: 'Source code and licence', click: () => shell.openExternal('https://github.com/jcampbell11291/Galleywright') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/* ---------- dialogs ---------- */

const FILTERS: Record<ExportKind, Electron.FileFilter[]> = {
  docx: [{ name: 'Word document', extensions: ['docx'] }],
  txt: [{ name: 'Plain text', extensions: ['txt'] }],
  pdf: [{ name: 'PDF', extensions: ['pdf'] }],
  epub: [{ name: 'EPUB ebook', extensions: ['epub'] }],
  json: [{ name: 'Galleywright theme', extensions: ['json'] }]
}

/** Where the last backup went, so the next one is offered the same folder. */
let lastBackupFile: string | null = null
const backupPrefs = (): string => path.join(app.getPath('userData'), 'backups.json')
async function lastBackupDir(): Promise<string | null> {
  try {
    const d = JSON.parse(await fs.readFile(backupPrefs(), 'utf8')).dir
    return typeof d === 'string' && (await fs.stat(d)).isDirectory() ? d : null
  } catch {
    return null
  }
}

async function askSavePath(defaultName: string, kind: ExportKind): Promise<string | null> {
  if (testDir) return path.join(testDir, defaultName)
  const base = projectDir ? path.dirname(projectDir) : app.getPath('documents')
  const r = await dialog.showSaveDialog(win!, { defaultPath: path.join(base, defaultName), filters: FILTERS[kind] })
  return r.canceled || !r.filePath ? null : r.filePath
}

/* ---------- Claude Desktop ---------- */

/** The packed MCP extension: shipped beside the app, or built into out/mcp in development. */
const mcpbPath = (): string => (app.isPackaged ? path.join(process.resourcesPath, 'galleywright.mcpb') : path.join(here, '../mcp/galleywright.mcpb'))

/**
 * Save the extension where the writer chooses (Downloads to start with), to add
 * in Claude Desktop's settings. Returns the file, or null if they cancelled.
 */
async function saveClaudeExtension(): Promise<string | null> {
  let dst: string | undefined
  if (testDir) dst = path.join(testDir, 'galleywright.mcpb')
  else {
    const r = await dialog.showSaveDialog(win!, {
      title: 'Save the Claude Desktop extension',
      defaultPath: path.join(app.getPath('downloads'), 'galleywright.mcpb'),
      filters: [{ name: 'Claude Desktop extension', extensions: ['mcpb'] }]
    })
    dst = r.canceled ? undefined : r.filePath
  }
  if (!dst) return null
  await fs.writeFile(dst, await fs.readFile(mcpbPath()))
  if (!testDir) shell.showItemInFolder(dst)
  return dst
}

/* ---------- other AI apps (Gemini CLI, LM Studio, …) ---------- */

/**
 * How another AI app starts Galleywright's MCP server: this program with
 * --mcp (no Node needed), or the plain server script for apps that prefer
 * to run it with their own Node. The page turns these into each app's config.
 */
function aiConnection(): AiConnection {
  const script = app.isPackaged ? path.join(process.resourcesPath, 'galleywright-mcp.mjs') : path.join(here, '../mcp/server/index.mjs')
  // In development the program is electron itself, which needs the app's folder first.
  const args = app.isPackaged ? ['--mcp'] : [app.getAppPath(), '--mcp']
  return { command: process.execPath, args, script, book: projectDir || '' }
}

/** Only the book open now may be named; anything else from the page is ignored. */
const aiOptions = (o: AiOptions | undefined): AiOptions => (o?.book && o.book === projectDir ? { book: projectDir } : {})

/**
 * Add Galleywright to Gemini CLI's user settings (~/.gemini/settings.json),
 * keeping everything else in the file and a copy of the old file beside it.
 */
async function addToGemini(o?: AiOptions): Promise<string> {
  const file = testDir ? path.join(testDir, '.gemini', 'settings.json') : path.join(os.homedir(), '.gemini', 'settings.json')
  let old = ''
  try {
    old = await fs.readFile(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  let next: string
  try {
    next = mergeGeminiSettings(old, aiConnection(), aiOptions(o))
  } catch {
    throw new Error(`Couldn’t read ${file} (it may have comments in it). Add the command shown instead.`)
  }
  await fs.mkdir(path.dirname(file), { recursive: true })
  if (old) await fs.writeFile(file + '.before-galleywright', old)
  await writeAtomic(file, next)
  return file
}

/**
 * `Galleywright --mcp`: serve the book tools over stdin/stdout for an AI app
 * and open no window. The installed app can't be run as plain Node (its
 * runAsNode fuse is off), so this is how apps without Node, or without
 * Claude Desktop's bundled one, start the server. It runs beside the open
 * app without taking its single-instance lock, keeps Chromium's own session
 * files in a temporary folder so the two never share them, and quits when
 * the AI app closes the pipe. It runs the same script that apps with Node
 * use, which ships beside app.asar (electron-builder leaves out/mcp out of
 * the archive).
 */
async function runMcp(): Promise<void> {
  app.disableHardwareAcceleration()
  app.dock?.hide()
  // Read the app's recent books from its real data folder before moving Chromium's files aside.
  process.env.GALLEY_USERDATA ||= app.getPath('userData')
  app.setPath('sessionData', path.join(os.tmpdir(), 'galleywright-mcp-session'))
  process.env.GALLEY_MCP_NO_START = '1'
  try {
    const mod = (await import(pathToFileURL(aiConnection().script).href)) as { startStdio(onClose?: () => void, stdin?: Readable): Promise<void> }
    // On Windows, Electron's process.stdin doesn't read from a pipe in the main
    // process, so the AI app's messages never arrive. Read file descriptor 0
    // directly there instead.
    const stdin = process.platform === 'win32' ? createReadStream('', { fd: 0, autoClose: false }) : undefined
    await mod.startStdio(() => app.exit(0), stdin)
  } catch (e) {
    process.stderr.write(`Galleywright MCP server failed to start: ${(e as Error)?.stack || e}\n`)
    app.exit(1)
  }
}

/* ---------- PDF ---------- */

async function renderPdf(req: PdfRequest): Promise<Uint8Array> {
  const pw = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, javascript: true }
  })
  try {
    await pw.loadURL(pageUrl('print.html'))
    await pw.webContents.executeJavaScript(`window.__galleyPrint(${JSON.stringify(req)})`)
    const pdf = await pw.webContents.printToPDF({
      pageSize: { width: req.width + (req.bleed || 0), height: req.height + 2 * (req.bleed || 0) },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      printBackground: true,
      preferCSSPageSize: true,
      generateDocumentOutline: false
    })
    const o = { title: req.title, width: req.width, height: req.height, bleed: req.bleed || 0 }
    if (req.pdfx)
      return await toPdfX(new Uint8Array(pdf), o).catch((e: Error) => {
        throw e instanceof PdfXError ? new Error(`this can’t be made into PDF/X-1a: ${e.message}. An ordinary PDF will still work.`) : e
      })
    return req.bleed ? await withPageBoxes(new Uint8Array(pdf), o) : new Uint8Array(pdf)
  } finally {
    pw.destroy()
  }
}

/* ---------- IPC ---------- */

/** A save: the page says which book it is for, and it must still be the open one. */
function onBook<A extends unknown[], R>(channel: string, f: (dir: string, ...args: A) => Promise<R>): void {
  ipcMain.handle(channel, async (_e, book: string, ...args) => {
    const dir = await requireProject()
    if (book !== dir) throw new Error('Another book was opened, so this wasn’t saved into it.')
    return f(dir, ...(args as A))
  })
}

function handlers(): void {
  ipcMain.handle('scene:read', async (_e, id: string) => readScene(await requireProject(), id))
  ipcMain.handle('snap:list', async (_e, scene: string) => listSnapshots(await requireProject(), scene))
  ipcMain.handle('snap:read', async (_e, scene: string, id: string) => readSnapshot(await requireProject(), scene, id))
  onBook('snap:write', async (dir, snap: Snapshot) => writeSnapshot(dir, snap))
  onBook('snap:trash', async (dir, scene: string, id: string) => trashSnapshot(dir, scene, id))
  ipcMain.handle('claude:save-extension', () => saveClaudeExtension())
  ipcMain.handle('ai:connection', () => aiConnection())
  ipcMain.handle('ai:add-gemini', (_e, o?: AiOptions) => addToGemini(o))
  ipcMain.handle('ai:open-lmstudio', async (_e, o?: AiOptions) => {
    const link = lmStudioLink(aiConnection(), aiOptions(o))
    if (testDir) return link
    await shell.openExternal(link)
    return link
  })
  ipcMain.handle('ai:copy', (_e, text: string) => clipboard.writeText(String(text)))
  ipcMain.handle('project:create', async (_e, data: ProjectData): Promise<OpenedProject | null> => {
    const name = safeName(data.project.title) + PROJECT_EXT
    let dir: string | null
    if (testDir) dir = path.join(testDir, name)
    else {
      const r = await dialog.showSaveDialog(win!, {
        title: 'Create a new book',
        buttonLabel: 'Create book',
        defaultPath: path.join(app.getPath('documents'), APP_NAME, name),
        properties: ['createDirectory', 'showOverwriteConfirmation']
      })
      dir = r.canceled || !r.filePath ? null : r.filePath
    }
    if (!dir) return null
    if (!dir.endsWith(PROJECT_EXT)) dir += PROJECT_EXT
    try {
      const existing = await fs.readdir(dir)
      if (existing.length) throw new Error(`“${path.basename(dir)}” already exists. Pick another name, or open it instead.`)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    await fs.mkdir(path.dirname(dir), { recursive: true })
    await createProjectFolder(dir, data)
    return openAt(dir)
  })

  ipcMain.handle('project:open-dialog', async (): Promise<OpenedProject | null> => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Open a book',
      buttonLabel: 'Open book',
      defaultPath: path.join(app.getPath('documents'), APP_NAME),
      properties: ['openDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return null
    let dir = r.filePaths[0]
    // Picking project.json's folder or a file inside it both work.
    if (!(await isProjectFolder(dir)) && (await isProjectFolder(path.dirname(dir)))) dir = path.dirname(dir)
    if (!(await isProjectFolder(dir))) throw new Error(`That folder isn’t a ${APP_NAME} book. Choose a folder ending in ${PROJECT_EXT}.`)
    return openAt(dir)
  })

  ipcMain.handle('project:open-recent', async (_e, p: string): Promise<OpenedProject | null> => {
    const list = await readRecent()
    if (!list.some((r) => r.path === p)) throw new Error('That book isn’t in the recent list')
    if (!(await isProjectFolder(p))) throw new Error('That book has moved or been deleted')
    return openAt(p)
  })

  ipcMain.handle('project:recent', () => readRecent())
  onBook('project:write', async (dir, project: ProjectFile) => {
    await writeProject(dir, project)
    win?.setTitle(`${project.title} · ${APP_NAME}`)
  })
  onBook('scene:write', async (dir, scene: SceneFile) => writeScene(dir, scene))
  onBook('scene:trash', async (dir, id: string) => trashScene(dir, id))
  onBook('scene:backup', async (dir, id: string) => backupScene(dir, id))
  ipcMain.handle('plan:read', async () => readPlans(await requireProject()))
  onBook('plan:write', async (dir, p: PlanDoc) => writePlan(dir, p))
  onBook('entry:write', async (dir, entry: GlossaryEntry) => writeEntry(dir, entry))
  onBook('entry:trash', async (dir, id: string) => trashEntry(dir, id))
  onBook('case:write', async (dir, c: CaseFile) => writeCase(dir, c))
  onBook('case:trash', async (dir, id: string) => trashCase(dir, id))
  onBook('event:write', async (dir, ev: TimelineEvent) => writeEvent(dir, ev))
  onBook('event:trash', async (dir, id: string) => trashEvent(dir, id))
  ipcMain.handle('series:create', async (_e, title: string): Promise<SeriesLink | null> => {
    const dir = await requireProject()
    const name = safeName(String(title)) + SERIES_EXT
    let sdir: string | null
    if (testDir) sdir = path.join(testDir, name)
    else {
      const r = await dialog.showSaveDialog(win!, {
        title: 'Create a series folder',
        buttonLabel: 'Create series',
        defaultPath: path.join(path.dirname(dir), name),
        properties: ['createDirectory', 'showOverwriteConfirmation']
      })
      sdir = r.canceled || !r.filePath ? null : r.filePath
    }
    if (!sdir) return null
    if (!sdir.endsWith(SERIES_EXT)) sdir += SERIES_EXT
    await trustFolder(sdir)
    await createSeriesFolder(sdir, String(title).trim() || 'Untitled series')
    return { path: relPath(dir, sdir), number: 1 }
  })
  ipcMain.handle('series:pick', async (): Promise<SeriesLink | null> => {
    const dir = await requireProject()
    let sdir: string | null = null
    const testSeries = testDir && process.env.GALLEY_E2E_SERIES
    if (testSeries) sdir = testSeries
    else {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Choose the series folder',
        buttonLabel: 'Choose series',
        defaultPath: path.dirname(dir),
        properties: ['openDirectory']
      })
      if (r.canceled || !r.filePaths[0]) return null
      sdir = r.filePaths[0]
    }
    await trustFolder(sdir)
    if (!(await isSeriesFolder(sdir)) && (await isSeriesFolder(path.dirname(sdir)))) sdir = path.dirname(sdir)
    if (!(await isSeriesFolder(sdir))) throw new Error(`That folder isn’t a ${APP_NAME} series. Choose a folder ending in ${SERIES_EXT}.`)
    const s = await readSeries(sdir)
    const me = s.books.find((b) => path.resolve(sdir!, b.path) === path.resolve(dir))
    return { path: relPath(dir, sdir), number: me ? me.number : Math.max(0, ...s.books.map((b) => b.number)) + 1 }
  })
  ipcMain.handle('series:view', async () => (await readProjectFolder(await requireProject())).series ?? null)
  onBook('series:write', async (dir, info: { title: string; arc: string; threads: PlotThread[] }) => writeSeriesInfo(dir, info))
  ipcMain.handle('series:open-book', async (_e, id: string): Promise<OpenedProject | null> => {
    const dir = await requireProject()
    const project = migrateProject(JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8')))
    const sdir = seriesDirOf(dir, project)
    if (!sdir) throw new Error('This book isn’t in a series')
    const b = (await readSeries(sdir)).books.find((x) => x.id === id)
    if (!b) throw new Error('That book isn’t in the series any more')
    const target = seriesBookDir(sdir, b.path)
    if (!(await isProjectFolder(target))) throw new Error(`“${b.title}” isn’t at ${target} any more. Open it from its new place with Open book…; it rejoins the list when it is saved.`)
    return openAt(target)
  })
  ipcMain.handle('series:next-book', async (_e, data: ProjectData): Promise<OpenedProject | null> => {
    const from = await requireProject()
    const cur = migrateProject(JSON.parse(await fs.readFile(path.join(from, 'project.json'), 'utf8')))
    const sdir = seriesDirOf(from, cur)
    if (!sdir) throw new Error('This book isn’t in a series')
    const s = await readSeries(sdir)
    const name = safeName(data.project.title) + PROJECT_EXT
    let dir: string | null
    if (testDir) dir = path.join(testDir, name)
    else {
      const r = await dialog.showSaveDialog(win!, {
        title: 'Create the next book in the series',
        buttonLabel: 'Create book',
        defaultPath: path.join(path.dirname(from), name),
        properties: ['createDirectory', 'showOverwriteConfirmation']
      })
      dir = r.canceled || !r.filePath ? null : r.filePath
    }
    if (!dir) return null
    if (!dir.endsWith(PROJECT_EXT)) dir += PROJECT_EXT
    try {
      if ((await fs.readdir(dir)).length) throw new Error(`“${path.basename(dir)}” already exists. Pick another name.`)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    await fs.mkdir(path.dirname(dir), { recursive: true })
    data.project.series = { path: relPath(dir, sdir), number: Math.max(0, ...s.books.map((b) => b.number)) + 1 }
    await createProjectFolder(dir, data)
    return openAt(dir)
  })
  ipcMain.handle('series:leave', async (): Promise<LeftSeriesResult> => {
    const dir = await requireProject()
    const r = await leaveSeries(dir)
    return { ...r, book: await openAt(dir) }
  })
  ipcMain.handle('book:reload', async () => openAt(await requireProject()))
  ipcMain.handle('book:library', async (): Promise<BookLibrary | null> => {
    const dir = await requireProject()
    let other: string | null = null
    const testLib = testDir && process.env.GALLEY_E2E_LIBRARY
    if (testLib) other = testLib
    else {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Copy glossaries and cases from a book',
        buttonLabel: 'Copy from this book',
        defaultPath: path.dirname(dir),
        properties: ['openDirectory']
      })
      if (r.canceled || !r.filePaths[0]) return null
      other = r.filePaths[0]
    }
    if (!(await isProjectFolder(other)) && (await isProjectFolder(path.dirname(other)))) other = path.dirname(other)
    if (!(await isProjectFolder(other))) throw new Error(`That folder isn’t a ${APP_NAME} book. Choose a folder ending in ${PROJECT_EXT}.`)
    if (path.resolve(other) === path.resolve(dir)) throw new Error('That’s this book. Choose another one.')
    const o = await readProjectFolder(other)
    return { title: o.project.title, glossaries: o.project.glossaries, entries: Object.values(o.entries), cases: Object.values(o.cases) }
  })
  ipcMain.handle('box:pick', async (): Promise<{ path: string; title: string } | null> => {
    const dir = await requireProject()
    let other = testDir ? process.env.GALLEY_E2E_LIBRARY : undefined
    if (!testDir) {
      const r = await dialog.showOpenDialog(win!, { title: 'Add a book to the set', buttonLabel: 'Add this book', defaultPath: path.dirname(dir), properties: ['openDirectory'] })
      other = r.canceled ? undefined : r.filePaths[0]
    }
    if (!other) return null
    if (!(await isProjectFolder(other)) && (await isProjectFolder(path.dirname(other)))) other = path.dirname(other)
    if (!(await isProjectFolder(other))) throw new Error(`That folder isn’t a ${APP_NAME} book. Choose a folder ending in ${PROJECT_EXT}.`)
    await trustFolder(other)
    return { path: other, title: (await readBookProject(other)).project.title }
  })
  ipcMain.handle('box:series', async (): Promise<{ books: { path: string; title: string }[]; missing: string[] }> => {
    const dir = await requireProject()
    const { sdir, series } = await readBookProject(dir)
    if (!sdir || !series) throw new Error('This book isn’t in a series, or the series can’t be read.')
    const books: { path: string; title: string }[] = []
    const missing: string[] = []
    for (const b of [...series.books].sort((x, y) => x.number - y.number)) {
      const at = seriesBookDir(sdir, b.path)
      if (await isProjectFolder(at)) books.push({ path: path.resolve(at) === path.resolve(dir) ? dir : at, title: b.title })
      else missing.push(b.title)
    }
    return { books, missing }
  })
  ipcMain.handle('box:read', async (_e, paths: string[]): Promise<BoxBook[]> => {
    await requireProject()
    const out: BoxBook[] = []
    for (const p of paths.map(String)) {
      // The list is kept by the page, so a network path in it must be one the writer chose.
      const at = seriesBookDir(p, '.')
      if (!(await isProjectFolder(at))) throw new Error(`there is no book at ${p} any more. Take it out of the set and add it again from its new place.`)
      const { project, scenes, entries, cases, events } = await readProjectFolder(at)
      out.push({ path: p, project, scenes, entries, cases, events, images: await listImages(at) })
    }
    return out
  })
  ipcMain.handle('project:show', () => {
    if (projectDir) shell.showItemInFolder(path.join(projectDir, 'project.json'))
  })

  ipcMain.handle('image:add', async () => {
    const dir = await requireProject()
    let file = testDir ? process.env.GALLEY_E2E_IMAGE : undefined
    if (!file) {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Add a picture',
        filters: [
          { name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] },
          { name: 'All files', extensions: ['*'] }
        ],
        properties: ['openFile']
      })
      if (r.canceled || !r.filePaths[0]) return null
      file = r.filePaths[0]
    }
    if ((await fs.stat(file)).size > MAX_IMAGE) throw new Error('That picture is over 25 MB. Save a smaller copy and try again.')
    const data = new Uint8Array(await fs.readFile(file))
    return { name: await addImage(dir, data), data }
  })

  ipcMain.handle('file:import', async () => {
    const testFile = testDir && process.env.GALLEY_E2E_IMPORT
    const read = async (p: string): Promise<{ name: string; text?: string; data?: Uint8Array }> =>
      /\.docx$/i.test(p) ? { name: path.basename(p), data: new Uint8Array(await fs.readFile(p)) } : { name: path.basename(p), text: await fs.readFile(p, 'utf8') }
    if (testFile) return read(testFile)
    const r = await dialog.showOpenDialog(win!, {
      title: 'Import a draft',
      filters: [
        { name: 'Drafts', extensions: ['docx', 'txt', 'md', 'markdown', 'html', 'htm', 'json'] },
        { name: 'All files', extensions: ['*'] }
      ],
      properties: ['openFile']
    })
    if (r.canceled || !r.filePaths[0]) return null
    const p = r.filePaths[0]
    const stat = await fs.stat(p)
    if (stat.size > 50 * 1024 * 1024) throw new Error('That file is over 50 MB')
    return read(p)
  })

  ipcMain.handle('book:backup', async (): Promise<{ path: string; files: number; bytes: number } | null> => {
    const dir = await requireProject()
    const { project, sdir } = await readBookProject(dir)
    const name = backupName(safeName(project.title))
    const last = await lastBackupDir()
    let file: string | null
    if (testDir) file = path.join(testDir, name)
    else {
      const r = await dialog.showSaveDialog(win!, { title: 'Back up the whole book', buttonLabel: 'Back up', defaultPath: path.join(last || path.dirname(dir), name), filters: [{ name: 'Zip file', extensions: ['zip'] }] })
      file = r.canceled || !r.filePath ? null : r.filePath
    }
    if (!file) return null
    if (!file.toLowerCase().endsWith('.zip')) file += '.zip'
    if (isInside(dir, file) || (sdir && isInside(sdir, file))) throw new Error('Save the backup outside the book’s own folder, for example on another drive or in a cloud folder.')
    const { data, manifest } = await backupBook(dir, app.getVersion())
    await writeAtomic(file, data)
    lastBackupFile = file
    await fs.writeFile(backupPrefs(), JSON.stringify({ dir: path.dirname(file) })).catch(() => undefined)
    if (!testDir) shell.showItemInFolder(file)
    return { path: file, files: manifest.files, bytes: data.length }
  })
  ipcMain.handle('book:restore', async (): Promise<{ opened: OpenedProject; seriesRestored: boolean; linkedSeries: boolean } | null> => {
    // Tests restore the backup they just made.
    let zip: string | null = testDir ? process.env.GALLEY_E2E_BACKUP || lastBackupFile : null
    let into: string | null = testDir ? path.join(testDir, 'restored') : null
    if (!testDir) {
      const r = await dialog.showOpenDialog(win!, { title: 'Restore a book from a backup', buttonLabel: 'Restore', defaultPath: (await lastBackupDir()) || app.getPath('documents'), filters: [{ name: 'Galleywright backup', extensions: ['zip'] }], properties: ['openFile'] })
      zip = r.canceled ? null : r.filePaths[0] || null
      if (!zip) return null
      const d = await dialog.showOpenDialog(win!, { title: 'Choose where to put the restored book', buttonLabel: 'Restore here', defaultPath: path.join(app.getPath('documents'), APP_NAME), properties: ['openDirectory', 'createDirectory'] })
      into = d.canceled ? null : d.filePaths[0] || null
    }
    if (!zip || !into) return null
    await trustFolder(into)
    const st = await fs.stat(zip)
    if (st.size > 4 * 1024 * 1024 * 1024) throw new Error('That backup is too big to restore.')
    const r = await restoreBackup(await fs.readFile(zip), into)
    return { opened: await openAt(r.dir), seriesRestored: !!r.series?.restored, linkedSeries: !!r.series && !r.series.restored }
  })

  ipcMain.handle('file:save-export', async (_e, name: string, kind: ExportKind, data: Uint8Array | string) => {
    if (!(kind in FILTERS)) throw new Error('Unknown export type')
    const p = await askSavePath(safeName(name.replace(/\.[a-z]+$/i, '')) + '.' + kind, kind)
    if (!p) return null
    await writeAtomic(p, typeof data === 'string' ? data : Buffer.from(data))
    if (!testDir) shell.showItemInFolder(p)
    return p
  })

  ipcMain.handle('themes:read', () => savedThemes())
  ipcMain.handle('themes:save', async (_e, themes: unknown) => {
    const ok = readThemes({ app: 'galleywright-themes', themes })
    if (!ok) throw new Error('Not a list of themes')
    await fs.mkdir(app.getPath('userData'), { recursive: true })
    await writeAtomic(themesFile(), themeFile(ok))
  })
  ipcMain.handle('themes:import', async (): Promise<Theme[] | null> => {
    let file: string | undefined = testDir ? process.env.GALLEY_E2E_THEME : undefined
    if (!testDir) {
      const r = await dialog.showOpenDialog(win!, { title: 'Add a theme', filters: FILTERS.json, properties: ['openFile'] })
      file = r.canceled ? undefined : r.filePaths[0]
    }
    if (!file) return null
    if ((await fs.stat(file)).size > 1024 * 1024) throw new Error('that file is too big to be a theme.')
    let themes: Theme[] | null = null
    try {
      themes = readThemes(JSON.parse(await fs.readFile(file, 'utf8')))
    } catch {
      // not JSON
    }
    if (!themes?.length) throw new Error('that isn’t a Galleywright theme file.')
    return themes
  })

  ipcMain.handle('file:export-pdf', async (_e, req: PdfRequest) => {
    const p = await askSavePath(safeName(req.title) + '.pdf', 'pdf')
    if (!p) return null
    const bytes = await renderPdf(req)
    await writeAtomic(p, bytes)
    if (!testDir) shell.openPath(p)
    return p
  })
}

/* ---------- start ---------- */

if (process.argv.includes('--mcp')) void runMcp()
else if (!app.requestSingleInstanceLock()) app.quit()
else {
  // No window here, the hidden one that prints included, ever goes to another page.
  app.on('web-contents-created', (_e, wc) => {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.on('will-attach-webview', (e) => e.preventDefault())
  })
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app.whenReady().then(() => {
    app.setAppUserModelId('io.github.jcampbell11291.galleywright')
    serveRenderer()
    useTrustFile(path.join(app.getPath('userData'), 'trusted-network-folders.json'))
    // Harper checks spelling on this computer. Chromium's own checker downloads
    // a dictionary from Google at the start, even when it is turned off here and
    // for the window, unless it has no language to download one for.
    session.defaultSession.setSpellCheckerLanguages([])
    // The app needs no camera, microphone, location or notifications: refuse every request.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    handlers()
    // Earlier versions kept an Anthropic API key here for the in-app Claude
    // panel, which Claude Desktop has replaced. Don't leave it lying around.
    void fs.rm(path.join(app.getPath('userData'), 'claude-key.bin'), { force: true }).catch(() => {})
    buildMenu()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
