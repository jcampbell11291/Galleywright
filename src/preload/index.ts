import { contextBridge, ipcRenderer } from 'electron'
import type { GalleyApi, MenuAction } from '../shared/api'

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

const api: GalleyApi = {
  platform: process.platform,
  testMode: process.argv.includes('--galley-e2e'),
  createProject: (data) => call('project:create', data),
  openProjectDialog: () => call('project:open-dialog'),
  openRecent: (p) => call('project:open-recent', p),
  listRecent: () => call('project:recent'),
  writeProject: (p) => call('project:write', p),
  writeScene: (s) => call('scene:write', s),
  trashScene: (id) => call('scene:trash', id),
  backupScene: (id) => call('scene:backup', id),
  writeEntry: (e) => call('entry:write', e),
  trashEntry: (id) => call('entry:trash', id),
  writeCase: (c) => call('case:write', c),
  trashCase: (id) => call('case:trash', id),
  showProjectFolder: () => call('project:show'),
  importFile: () => call('file:import'),
  saveExport: (name, kind, data) => call('file:save-export', name, kind, data),
  exportPdf: (req) => call('file:export-pdf', req),
  claudeStatus: () => call('claude:status'),
  claudeSetKey: (k) => call('claude:set-key', k),
  claudeClearKey: () => call('claude:clear-key'),
  claudeAsk: (id, req) => call('claude:ask', id, req),
  claudeCancel: (id) => call('claude:cancel', id),
  onClaudeDelta: (cb) => {
    ipcRenderer.on('claude:delta', (_e, id: string, t: string) => cb(id, t))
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
