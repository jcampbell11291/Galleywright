// The narrow bridge between the page and the main process. The page never gets
// raw file-system access: every call names an action, and paths come from
// native dialogs or the recent-books list kept by the main process.
import type { ClaudeRequest } from '../core/claude'
import type { CaseFile, GlossaryEntry, ProjectData, ProjectFile, SceneFile } from '../core/model'

export interface OpenedProject extends ProjectData {
  path: string
  /** Scenes listed in the binder whose files were missing or unreadable. */
  problems: string[]
}

export interface RecentBook {
  path: string
  title: string
  opened: string
}

export interface PdfRequest {
  title: string
  /** Page size in inches. */
  width: number
  height: number
  /** Class names for <html> (e.g. "just lead"). */
  rootClass: string
  /** CSS custom properties for <html>, as a style attribute. */
  rootStyle: string
  /** The rendered pages' HTML. */
  pages: string
}

export interface ClaudeStatus {
  hasKey: boolean
  /** Last four characters of the stored key, to tell keys apart. */
  hint: string
  model: string
  /** True on Linux without a keyring, where the encryption is only obfuscation. */
  weakStorage: boolean
}

export interface ClaudeAnswer {
  text: string
  model: string
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number }
}

export type MenuAction =
  | 'new'
  | 'open'
  | 'import'
  | 'save'
  | 'export-pdf'
  | 'export-docx'
  | 'export-text'
  | 'show-folder'
  | 'setup'
  | 'view-write'
  | 'view-both'
  | 'view-pages'
  | 'toggle-binder'
  | 'add-chapter'
  | 'add-scene'
  | 'add-entry'
  | 'toggle-theme'
  | 'typewriter'
  | 'add-comment'
  | 'claude'
  | 'proof'
  | 'about'

export interface GalleyApi {
  platform: string
  createProject(data: ProjectData): Promise<OpenedProject | null>
  openProjectDialog(): Promise<OpenedProject | null>
  openRecent(path: string): Promise<OpenedProject | null>
  listRecent(): Promise<RecentBook[]>
  writeProject(project: ProjectFile): Promise<void>
  writeScene(scene: SceneFile): Promise<void>
  trashScene(id: string): Promise<void>
  writeEntry(entry: GlossaryEntry): Promise<void>
  trashEntry(id: string): Promise<void>
  writeCase(c: CaseFile): Promise<void>
  trashCase(id: string): Promise<void>
  showProjectFolder(): Promise<void>
  importFile(): Promise<{ name: string; text: string } | null>
  saveExport(defaultName: string, kind: 'docx' | 'txt' | 'pdf', data: Uint8Array | string): Promise<string | null>
  exportPdf(req: PdfRequest): Promise<string | null>
  claudeStatus(): Promise<ClaudeStatus>
  claudeSetKey(key: string): Promise<ClaudeStatus>
  claudeClearKey(): Promise<ClaudeStatus>
  claudeAsk(id: string, req: ClaudeRequest): Promise<ClaudeAnswer>
  claudeCancel(id: string): Promise<void>
  onClaudeDelta(cb: (id: string, text: string) => void): void
  onMenu(cb: (action: MenuAction) => void): void
  onFlush(cb: () => Promise<void>): void
}

declare global {
  const __APP_VERSION__: string
  interface Window {
    galley: GalleyApi
  }
}
