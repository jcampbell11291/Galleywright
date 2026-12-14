# Galleywright

A free, open-source word processor for writing books. You write in a
manuscript pane and watch the text flow into book pages at your trim size,
typeface and margins, with chapter openings, epigraphs, scene breaks, running
heads and page numbers, then export a print PDF or a Word file.

Inspired by Scrivener, Atticus and Vellum, without trying to match them.
Windows first.

## Status

Version 0.1, an early build for testing. Installers are not code-signed yet,
so Windows SmartScreen will warn "unknown publisher"; choose **More info → Run
anyway**.

## What it does

- **Binder sidebar** of chapters and scenes: drag to reorder, split a scene at
  the cursor, word counts and a word goal.
- **Live page preview** at common trim sizes (5 × 8 to 8.5 × 11) or a custom
  size, single pages or spreads, with real pagination: widows and orphans,
  hyphenation, headings kept with their text.
- **Chapter openings**: modern (large numeral, spaced-caps title, a time and
  place line, small-caps first line) or classic (centered label, drop cap or
  raised cap).
- **Styles**: body text, section heading, block quote, epigraph and source,
  bold, italic, underline, small caps, alignment, page breaks, smart quotes.
- **Export**: PDF at the trim size with fonts embedded, matching the preview
  page for page; Word (.docx) with one section per chapter, mirrored margins,
  running heads and page numbers; plain text.
- **Glossary** of characters, places, terms and any lists you add (factions,
  spells, cases…). Names and aliases are underlined in the text; hover for the
  summary, Ctrl+click to open the entry, and see every scene that mentions it.
- **Case files** for crime and mystery plots: victim, time and place,
  suspects linked to your characters, evidence, clues and red herrings with
  the scenes where each is planted and pays off (with a warning when a clue
  pays off before it is planted), open questions and a timeline.
- **Quiet writing**: the toolbar and word counts fade while you type and come
  back when you move the mouse; the sidebar slides in from the left edge
  unless you pin it; light and dark themes; typewriter scrolling.
- **Margin comments**: select a passage and press Comment (Ctrl+Alt+M). Notes
  sit beside the text, are saved with the scene, and never reach the printed
  page or the exports.
- **Spelling and grammar**, checked on your computer by
  [Harper](https://github.com/automattic/harper): nothing is sent anywhere.
  Names in your glossary are accepted automatically; click an underline for
  suggestions, *Add to dictionary* (saved with the book) or *Ignore*. Turn it
  off or on with F7.
- **Claude** (optional, off until you add your own Anthropic API key): check a
  scene for continuity against your glossary, case files and earlier chapters,
  with problems added as margin comments; get notes on a selected passage
  (tighten, alternatives or a critique), applied only when you choose; and
  brainstorm in a chat that knows the book. The key is encrypted with the
  operating system's protection (Windows DPAPI) and kept in the app's data
  folder, never in a book or this repository. Requests go to Anthropic only
  when you press a button, and each shows its token use and rough cost.
- **Import**: Book Writer v1 files (`.book.json`) open as new books; `.txt`,
  `.md` and `.html` drafts are added as chapters.
- Works offline (except the optional Claude features). Ten typefaces are bundled.

## Where books are saved

Each book is a folder ending in `.galley`, saved where you choose (by default
`Documents\Galleywright`). It holds small JSON files, one per scene, so a sync
conflict in OneDrive or Google Drive touches one scene, not the whole book.

```
My Book.galley/
  project.json          title, settings, chapter and scene order
  manuscript/<id>.json  one file per scene (ProseMirror JSON)
  research/<id>.json    glossary entries
  research/cases/<id>.json  case files
  trash/<id>.json       deleted scenes and entries, kept in case you want them back
```

Saving is automatic, a moment after you stop typing, and every write goes to a
temporary file first and is then renamed, so a crash never leaves half a file.

## Building from source

Needs Node.js 22.

```
npm install
npm run dev          # run the app with live reload
npm test             # unit tests
npm run build && npm run e2e   # end-to-end tests against the built app
npm run dist         # Windows installer in dist/ (run on Windows)
```

GitHub Actions builds the installer on every push (download it from the run's
**Artifacts**). Pushing a tag such as `v0.1.0` also creates a draft GitHub
Release with the installer attached.

## Code layout

```
src/main/       Electron main process: window, menus, dialogs, file storage, PDF
src/preload/    the narrow bridge the page may call (named actions only)
src/core/       project model, migrations, importers (no Electron)
src/editor/     ProseMirror schema and commands
src/layout/     book blocks and pagination
src/export/     Word and plain-text export
src/renderer/   the app window and the hidden PDF window
tests/          unit tests (Vitest) and end-to-end tests (Playwright + Electron)
```

The page runs with context isolation and the sandbox on, and Node
integration off. It can only ask the main process for named actions; file
paths come from native dialogs or the recent-books list.

## Roadmap

- Snapshots of a scene, with compare and restore
- Writing goals per day and session
- Standard manuscript format export
- Code signing and automatic updates
- EPUB export

## Licence

Galleywright is free software under the GNU General Public License v3 or
later; see [LICENSE](LICENSE). Bundled typefaces are under the SIL Open Font
License. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Your books are
yours: the app's licence does not apply to what you write with it.
