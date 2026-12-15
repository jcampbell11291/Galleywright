import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, shell, type MenuItemConstructorOptions } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { APP_NAME, PROJECT_EXT, safeName, type CaseFile, type GlossaryEntry, type ProjectData, type ProjectFile, type SceneFile } from '../core/model'
import type { MenuAction, OpenedProject, PdfRequest, RecentBook } from '../shared/api'
import { registerClaude } from './claude'
import { assertBook, backupScene, createProjectFolder, isProjectFolder, readProjectFolder, trashCase, trashEntry, trashScene, writeAtomic, writeCase, writeEntry, writeProject, writeScene } from './store'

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

async function openAt(dir: string): Promise<OpenedProject> {
  const data = await readProjectFolder(dir)
  projectDir = dir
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
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setSpellCheckerLanguages(['en-US'])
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
        { label: 'Export plain text…', click: send('export-text') },
        { type: 'separator' },
        { label: 'Book setup', accelerator: 'CmdOrCtrl+,', click: send('setup') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: 'Exit' }
      ]
    },
    { role: 'editMenu' },
    {
      label: '&Book',
      submenu: [
        { label: 'Add chapter', accelerator: 'CmdOrCtrl+Shift+N', click: send('add-chapter') },
        { label: 'Add scene', accelerator: 'CmdOrCtrl+Shift+M', click: send('add-scene') },
        { label: 'Add to glossary', accelerator: 'CmdOrCtrl+Shift+G', click: send('add-entry') },
        { label: 'Reference', accelerator: 'CmdOrCtrl+Shift+R', click: send('reference') },
        { label: 'Comment', accelerator: 'CmdOrCtrl+Alt+M', click: send('add-comment') },
        { type: 'separator' },
        { label: 'Claude…', accelerator: 'CmdOrCtrl+Shift+K', click: send('claude') }
      ]
    },
    {
      label: '&View',
      submenu: [
        { label: 'Check spelling and grammar', accelerator: 'F7', click: send('proof') },
        { type: 'separator' },
        { label: 'Write', accelerator: 'CmdOrCtrl+1', click: send('view-write') },
        { label: 'Write and pages', accelerator: 'CmdOrCtrl+2', click: send('view-both') },
        { label: 'Pages', accelerator: 'CmdOrCtrl+3', click: send('view-pages') },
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
        { label: 'Source code and licence', click: () => shell.openExternal('https://github.com/jcampbell11291/electron') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/* ---------- dialogs ---------- */

const FILTERS: Record<'docx' | 'txt' | 'pdf', Electron.FileFilter[]> = {
  docx: [{ name: 'Word document', extensions: ['docx'] }],
  txt: [{ name: 'Plain text', extensions: ['txt'] }],
  pdf: [{ name: 'PDF', extensions: ['pdf'] }]
}

async function askSavePath(defaultName: string, kind: 'docx' | 'txt' | 'pdf'): Promise<string | null> {
  if (testDir) return path.join(testDir, defaultName)
  const base = projectDir ? path.dirname(projectDir) : app.getPath('documents')
  const r = await dialog.showSaveDialog(win!, { defaultPath: path.join(base, defaultName), filters: FILTERS[kind] })
  return r.canceled || !r.filePath ? null : r.filePath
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
      pageSize: { width: req.width, height: req.height },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      printBackground: true,
      preferCSSPageSize: true,
      generateDocumentOutline: false
    })
    return new Uint8Array(pdf)
  } finally {
    pw.destroy()
  }
}

/* ---------- IPC ---------- */

function handlers(): void {
  registerClaude()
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
  ipcMain.handle('project:write', async (_e, project: ProjectFile) => {
    const dir = await requireProject()
    await writeProject(dir, project)
    win?.setTitle(`${project.title} · ${APP_NAME}`)
  })
  ipcMain.handle('scene:write', async (_e, scene: SceneFile) => writeScene(await requireProject(), scene))
  ipcMain.handle('scene:trash', async (_e, id: string) => trashScene(await requireProject(), id))
  ipcMain.handle('scene:backup', async (_e, id: string) => backupScene(await requireProject(), id))
  ipcMain.handle('entry:write', async (_e, entry: GlossaryEntry) => writeEntry(await requireProject(), entry))
  ipcMain.handle('entry:trash', async (_e, id: string) => trashEntry(await requireProject(), id))
  ipcMain.handle('case:write', async (_e, c: CaseFile) => writeCase(await requireProject(), c))
  ipcMain.handle('case:trash', async (_e, id: string) => trashCase(await requireProject(), id))
  ipcMain.handle('project:show', () => {
    if (projectDir) shell.showItemInFolder(path.join(projectDir, 'project.json'))
  })

  ipcMain.handle('file:import', async () => {
    const testFile = testDir && process.env.GALLEY_E2E_IMPORT
    if (testFile) return { name: path.basename(testFile), text: await fs.readFile(testFile, 'utf8') }
    const r = await dialog.showOpenDialog(win!, {
      title: 'Import a draft',
      filters: [
        { name: 'Drafts', extensions: ['txt', 'md', 'markdown', 'html', 'htm', 'json'] },
        { name: 'All files', extensions: ['*'] }
      ],
      properties: ['openFile']
    })
    if (r.canceled || !r.filePaths[0]) return null
    const p = r.filePaths[0]
    const stat = await fs.stat(p)
    if (stat.size > 50 * 1024 * 1024) throw new Error('That file is over 50 MB')
    return { name: path.basename(p), text: await fs.readFile(p, 'utf8') }
  })

  ipcMain.handle('file:save-export', async (_e, name: string, kind: 'docx' | 'txt' | 'pdf', data: Uint8Array | string) => {
    if (!(kind in FILTERS)) throw new Error('Unknown export type')
    const p = await askSavePath(safeName(name.replace(/\.[a-z]+$/i, '')) + '.' + kind, kind)
    if (!p) return null
    await writeAtomic(p, typeof data === 'string' ? data : Buffer.from(data))
    if (!testDir) shell.showItemInFolder(p)
    return p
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

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app.whenReady().then(() => {
    app.setAppUserModelId('io.github.jcampbell11291.galleywright')
    serveRenderer()
    // The app needs no camera, microphone, location or notifications: refuse every request.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    handlers()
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
