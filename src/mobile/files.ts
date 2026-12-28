// The phone app's file access. The Android side (android/…/Bridge.java) does the
// reading and writing; this is the page's half. A book is named by the id the
// Android side gave it, and a file by its path in the book's folder.

export interface BookRef {
  id: string
  /** The folder's name, e.g. "Chain of Custody.galley". */
  name: string
}

export type SaveResult = { ok: true } | { ok: false; current: string | null }

export interface Files {
  /** Ask for a book folder. Null when the writer backs out. */
  pick(): Promise<BookRef | null>
  books(): Promise<BookRef[]>
  /** Take a book off the list. Its files stay where they are. */
  forget(book: string): Promise<void>
  /** Each file's text, or null for one that isn't there. */
  read(book: string, paths: string[]): Promise<(string | null)[]>
  /**
   * Replace a file, but only if it still holds `expected`. If it doesn't, nothing
   * is written and `current` says what it holds now (null: it is gone).
   */
  save(book: string, path: string, text: string, expected: string): Promise<SaveResult>
  /** Write a new file. Fails if there is one already. */
  create(book: string, path: string, text: string): Promise<void>
}

interface Native {
  call(id: number, method: string, args: string): void
  dark(): boolean
  bars(color: string, dark: boolean): void
  exit(): void
}

declare global {
  interface Window {
    GalleyNative?: Native
    /** The Android side answers a call here. */
    __reply?: (id: number, error: string | null, value: unknown) => void
    /** …and says here when something happens: Back, leaving or returning to the app, light or dark. */
    __event?: (name: 'back' | 'pause' | 'resume' | 'dark' | 'light') => void
  }
}

const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>()
let seq = 0
window.__reply = (id, error, value) => {
  const w = waiting.get(id)
  waiting.delete(id)
  if (error !== null) w?.no(new Error(error))
  else w?.ok(value)
}

function call<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  return new Promise<T>((ok, no) => {
    const id = ++seq
    waiting.set(id, { ok: ok as (v: unknown) => void, no })
    if (!window.GalleyNative) return void window.__reply!(id, 'This page only works inside the Galleywright app.', null)
    window.GalleyNative.call(id, method, JSON.stringify(args))
  })
}

export const files: Files = {
  pick: () => call('pick'),
  books: () => call('books'),
  forget: (book) => call('forget', { book }),
  read: (book, paths) => call('read', { book, paths }),
  save: (book, path, text, expected) => call('save', { book, path, text, expected }),
  create: (book, path, text) => call('create', { book, path, text })
}
