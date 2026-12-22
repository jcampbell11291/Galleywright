// The narrow bridge between the page and the main process. The page never gets
// raw file-system access: every call names an action, and paths come from
// native dialogs or the recent-books list kept by the main process.
import type { CaseFile, GlossaryEntry, GlossaryList, ProjectData, ProjectFile, SceneFile, SeriesView, Snapshot, SnapshotInfo, PlotThread, SeriesLink, TimelineEvent } from '../core/model'
import type { AiConnection, AiOptions } from './aiapps'
import type { PlanDoc } from '../core/planning'
import type { Theme } from '../core/themes'

export interface OpenedProject extends ProjectData {
  path: string
  /** Scenes listed in the binder whose files were missing or unreadable. */
  problems: string[]
  /** Scene id → why its file couldn't be read. Those files are left untouched. */
  unreadable: Record<string, string>
  /** The book's series, when it is in one. */
  series?: SeriesView | null
  /** The pictures in the book's images folder. */
  images?: { name: string; data: Uint8Array }[]
}

/** What leaving a series copied into the book, and the book read again. */
export interface LeftSeriesResult {
  lists: number
  entries: number
  cases: number
  warning?: string
  book: OpenedProject
}

/** Glossary lists, entries and cases from another book, for copying into this one. */
export interface BookLibrary {
  title: string
  glossaries: GlossaryList[]
  entries: GlossaryEntry[]
  cases: CaseFile[]
}

/** A book read for a box set, without opening it. */
export interface BoxBook extends ProjectData {
  path: string
  images: { name: string; data: Uint8Array }[]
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
  /** Extra paper past the top, bottom and outside edges, in inches, for pictures that run off the page. */
  bleed?: number
  /** Black and white PDF/X-1a, for a print shop. */
  pdfx?: boolean
  /** Class names for <html> (e.g. "just lead"). */
  rootClass: string
  /** CSS custom properties for <html>, as a style attribute. */
  rootStyle: string
  /** The rendered pages' HTML. */
  pages: string
}

/** A book file that another program (Claude, through the MCP server) changed. */
export type ExternalChange =
  | { kind: 'project'; id: ''; value: ProjectFile }
  | { kind: 'scene'; id: string; value: SceneFile }
  | { kind: 'entry'; id: string; value: GlossaryEntry }
  | { kind: 'case'; id: string; value: CaseFile }
  | { kind: 'event'; id: string; value: TimelineEvent }
  | { kind: 'snapshot'; id: string; value?: undefined }
  /** An entry, case or timeline event was moved to the trash folder. */
  | { kind: 'trashed'; id: string; what: 'entry' | 'case' | 'event' }
  /** A chapter's plan, or the book's (planning/<id>.json). */
  | { kind: 'plan'; id: string; value: PlanDoc }
  /** series.json changed: its plot, books or shared lists (`lists`: the shared lists now). */
  | { kind: 'series'; id: ''; value: SeriesView; lists: GlossaryList[] }

/** File types the page can ask the main process to save. */
export type ExportKind = 'docx' | 'txt' | 'pdf' | 'epub' | 'json'

export type MenuAction =
  | 'new'
  | 'open'
  | 'import'
  | 'save'
  | 'export-pdf'
  | 'export-docx'
  | 'export-text'
  | 'export-epub'
  | 'find'
  | 'track'
  | 'split-view'
  | 'thesaurus'
  | 'read-aloud'
  | 'replace'
  | 'show-folder'
  | 'setup'
  | 'view-write'
  | 'view-both'
  | 'view-pages'
  | 'view-plan'
  | 'chapter-plan'
  | 'add-note'
  | 'backup'
  | 'restore'
  | 'toggle-binder'
  | 'add-chapter'
  | 'add-scene'
  | 'add-entry'
  | 'reference'
  | 'toggle-theme'
  | 'typewriter'
  | 'add-comment'
  | 'undo'
  | 'redo'
  | 'snapshot'
  | 'snapshots'
  | 'goals'
  | 'export-manuscript'
  | 'connect-claude'
  | 'connect-ai'
  | 'proof'
  | 'series'
  | 'box-set'
  | 'timeline'
  | 'about'

export interface GalleyApi {
  platform: string
  createProject(data: ProjectData): Promise<OpenedProject | null>
  openProjectDialog(): Promise<OpenedProject | null>
  openRecent(path: string): Promise<OpenedProject | null>
  listRecent(): Promise<RecentBook[]>
  /** Says which book the saves that follow are for: the folder of the book the page now shows. */
  setBook(path: string): void
  writeProject(project: ProjectFile): Promise<void>
  writeScene(scene: SceneFile): Promise<void>
  trashScene(id: string): Promise<void>
  /** Copy a scene file into trash/ as it is now; returns the copy's path. */
  backupScene(id: string): Promise<string>
  /** The open book's chapter plans and book plan, by id. */
  readPlans(): Promise<Record<string, PlanDoc>>
  writePlan(p: PlanDoc): Promise<void>
  writeEntry(entry: GlossaryEntry): Promise<void>
  trashEntry(id: string): Promise<void>
  writeCase(c: CaseFile): Promise<void>
  trashCase(id: string): Promise<void>
  writeEvent(e: TimelineEvent): Promise<void>
  trashEvent(id: string): Promise<void>
  showProjectFolder(): Promise<void>
  /** A draft to import: text files as text, Word files as bytes. */
  /** Ask for a picture, copy it into the book's images folder, and return its new name and bytes. */
  addImage(): Promise<{ name: string; data: Uint8Array } | null>
  importFile(): Promise<{ name: string; text?: string; data?: Uint8Array } | null>
  /** Save the whole book (and its series folder) as a .zip. */
  backupBook(): Promise<{ path: string; files: number; bytes: number } | null>
  /** Pick a backup and a folder, restore the book there, and open it. */
  restoreBackup(): Promise<{ opened: OpenedProject; seriesRestored: boolean; linkedSeries: boolean } | null>
  saveExport(defaultName: string, kind: ExportKind, data: Uint8Array | string): Promise<string | null>
  /** The saved themes of this computer. */
  readThemes(): Promise<Theme[]>
  saveThemes(themes: Theme[]): Promise<void>
  /** Pick a theme file and read it. Null if nothing was picked. */
  importThemes(): Promise<Theme[] | null>
  /** Pick a book for a box set. */
  pickBook(): Promise<{ path: string; title: string } | null>
  /** The books of this book's series, in order, and the titles of any that aren't where they were. */
  seriesBooks(): Promise<{ books: { path: string; title: string }[]; missing: string[] }>
  /** Read other books without opening them. */
  readBooks(paths: string[]): Promise<BoxBook[]>
  exportPdf(req: PdfRequest): Promise<string | null>
  readScene(id: string): Promise<SceneFile | null>
  listSnapshots(scene: string): Promise<SnapshotInfo[]>
  readSnapshot(scene: string, id: string): Promise<Snapshot>
  writeSnapshot(snap: Snapshot): Promise<void>
  trashSnapshot(scene: string, id: string): Promise<void>
  /** Save the Claude Desktop extension where the writer chooses; null if they cancelled. */
  saveClaudeExtension(): Promise<string | null>
  /** Where the MCP server is, for other AI apps' setup. */
  aiConnection(): Promise<AiConnection>
  /** Add the server to Gemini CLI's settings; returns the settings file. */
  addToGemini(o: AiOptions): Promise<string>
  /** Open LM Studio's add-server link; returns the link. */
  openLmStudio(o: AiOptions): Promise<string>
  copyText(text: string): Promise<void>
  /** Make a new series folder (asks where); returns the link to store in project.json, or null if cancelled. */
  seriesCreate(title: string): Promise<SeriesLink | null>
  /** Pick an existing series folder (asks which); returns the link for this book, or null if cancelled. */
  seriesPick(): Promise<SeriesLink | null>
  /** The open book's series as it is on disk now. */
  seriesView(): Promise<SeriesView | null>
  /** Save the series' title, plot and threads. */
  writeSeries(info: { title: string; arc: string; threads: PlotThread[] }): Promise<SeriesView>
  /** Open another book of the series, by its id in series.json. */
  seriesOpenBook(id: string): Promise<OpenedProject | null>
  /** Create the next book of the series (asks where) and open it. */
  seriesNextBook(data: ProjectData): Promise<OpenedProject | null>
  /** Take the open book out of its series, keeping copies of what it used from it. */
  seriesLeave(): Promise<LeftSeriesResult>
  /** Read the open book again from disk. */
  reloadBook(): Promise<OpenedProject>
  /** Pick another book and read its glossary lists, entries and cases. */
  readLibrary(): Promise<BookLibrary | null>
  onExternal(cb: (c: ExternalChange) => void): void
  onMenu(cb: (action: MenuAction) => void): void
  /** Before the window closes: save, and return null if all is saved, otherwise what went wrong. */
  onFlush(cb: () => Promise<string | null>): void
  /** True only when the automated tests started the app. */
  testMode: boolean
}

declare global {
  const __APP_VERSION__: string
  interface Window {
    galley: GalleyApi
  }
}
