import { contextBridge, ipcRenderer } from 'electron'
import type { ExternalChange, GalleyApi, MenuAction } from '../shared/api'

// Electron wraps errors thrown in ipcMain.handle as
// "Error invoking remote method 'x': Error: message". Keep only the message.
const call = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T
  } catch (e) {
    const msg = String((e as Error).message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    throw new Error(msg)
  }
}

/**
 * The book the page shows. Every save names it, so one still on its way while
 * another book is being opened is refused instead of landing in that book.
 */
let book = ''
const save = <T>(channel: string, ...args: unknown[]): Promise<T> => call(channel, book, ...args)

const api: GalleyApi = {
  setBook: (p) => {
    book = String(p)
  },
  platform: process.platform,
  testMode: process.argv.includes('--galley-e2e'),
  storeVersion: process.argv.includes('--galley-store'),
  createProject: (data) => call('project:create', data),
  openProjectDialog: () => call('project:open-dialog'),
  openRecent: (p) => call('project:open-recent', p),
  listRecent: () => call('project:recent'),
  writeProject: (p) => save('project:write', p),
  writeScene: (s) => save('scene:write', s),
  trashScene: (id) => save('scene:trash', id),
  backupScene: (id) => save('scene:backup', id),
  readPlans: () => call('plan:read'),
  writePlan: (p) => save('plan:write', p),
  writeEntry: (e) => save('entry:write', e),
  trashEntry: (id) => save('entry:trash', id),
  writeCase: (c) => save('case:write', c),
  trashCase: (id) => save('case:trash', id),
  writeEvent: (e) => save('event:write', e),
  trashEvent: (id) => save('event:trash', id),
  showProjectFolder: () => call('project:show'),
  importFile: () => call('file:import'),
  backupBook: () => call('book:backup'),
  restoreBackup: () => call('book:restore'),
  addImage: () => call('image:add'),
  saveExport: (name, kind, data) => call('file:save-export', name, kind, data),
  readThemes: () => call('themes:read'),
  saveThemes: (t) => call('themes:save', t),
  importThemes: () => call('themes:import'),
  pickBook: () => call('box:pick'),
  seriesBooks: () => call('box:series'),
  readBooks: (p) => call('box:read', p),
  exportPdf: (req) => call('file:export-pdf', req),
  readScene: (id) => call('scene:read', id),
  listSnapshots: (scene) => call('snap:list', scene),
  readSnapshot: (scene, id) => call('snap:read', scene, id),
  writeSnapshot: (snap) => save('snap:write', snap),
  trashSnapshot: (scene, id) => save('snap:trash', scene, id),
  saveClaudeExtension: () => call('claude:save-extension'),
  aiConnection: () => call('ai:connection'),
  addToGemini: (o) => call('ai:add-gemini', o),
  openLmStudio: (o) => call('ai:open-lmstudio', o),
  copyText: (t) => call('ai:copy', t),
  seriesCreate: (title) => call('series:create', title),
  seriesPick: () => call('series:pick'),
  seriesView: () => call('series:view'),
  writeSeries: (info) => save('series:write', info),
  seriesOpenBook: (id) => call('series:open-book', id),
  seriesNextBook: (data) => call('series:next-book', data),
  seriesLeave: () => call('series:leave'),
  reloadBook: () => call('book:reload'),
  readLibrary: () => call('book:library'),
  onExternal: (cb) => {
    ipcRenderer.on('external', (_e, c: ExternalChange) => cb(c))
  },
  onMenu: (cb) => {
    ipcRenderer.on('menu', (_e, a: MenuAction) => cb(a))
  },
  onFlush: (cb) => {
    ipcRenderer.on('flush', async () => {
      let err: string | null
      try {
        err = await cb()
      } catch (e) {
        err = String((e as Error)?.message || e)
      }
      ipcRenderer.send('flush-done', err)
    })
  }
}

contextBridge.exposeInMainWorld('galley', api)
