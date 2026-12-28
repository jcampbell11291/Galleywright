# Galleywright

A free, open-source word processor for writing books. You write in a
manuscript pane and watch the text flow into book pages at your trim size,
typeface and margins, with chapter openings, epigraphs, scene breaks, running
heads and page numbers, then export a print PDF or a Word file.

Inspired by Scrivener, Atticus and Vellum, without trying to match them.
Windows first.

![Galleywright with a chapter open for writing on the left and the same text laid out as book pages on the right](docs/images/write-and-pages.png)

## Status

Galleywright is still pre-release: expect rough edges, and keep backups of your
books. Installers are not code-signed yet, so Windows SmartScreen will warn
"unknown publisher"; choose **More info → Run anyway**.

## Screenshots

These show a made-up sample book. Click a picture to see it full size.

**Pages as they will print**, here with a classic chapter opening and drop cap:

![Two facing book pages with a centered chapter title, a drop cap and a scene break ornament](docs/images/pages.png)

| Scenes as index cards | Plot grid |
| --- | --- |
| ![Index cards grouped by chapter, each with a synopsis, status, point of view and label](docs/images/plan-cards.png) | ![A table with a row for each scene and a coloured column for each plotline](docs/images/plot-grid.png) |
| **Characters and places beside the text** | **Track changes** |
| ![The Reference panel listing characters and places next to a scene](docs/images/reference.png) | ![A scene with deleted words struck out and new words underlined, and a bar to accept or reject them](docs/images/track-changes.png) |

## What it does

- **Binder sidebar** of chapters and scenes: drag to reorder, split a scene at
  the cursor, word counts and a word goal.
- **Live page preview** at common trim sizes (5 × 8 to 8.5 × 11) or a custom
  size, single pages or spreads, with real pagination: widows and orphans,
  hyphenation, headings kept with their text.
- **Chapter openings**: modern (large numeral, title, a time and place line,
  small-caps first line) or classic (centered label, drop cap or raised cap).
  Every scene can have its own time and place, printed where it starts.
  Titles print as typed, or in capitals if you choose.
- **Styles**: body text, section heading, block quote, epigraph and source,
  bold, italic, underline, small caps, alignment, page breaks, smart quotes.
- **Special blocks** (the style list): verse (lines kept as typed), letter
  or document (set in from both sides), bulleted and numbered lists
  (numbers count up until other text comes between), and text messages
  received (a bubble on the left) and sent (a shaded bubble on the right).
  Enter continues the same style; Enter on an empty one goes back to body
  text. They carry through the PDF, Word (with their own styles, which
  read back on import), EPUB, plain text and the standard manuscript.
- **Front and back matter** (sidebar → "+ Front or back matter…"): title
  page, copyright page (with starter wording), dedication, epigraph,
  contents, foreword, prologue, epilogue, afterword, acknowledgments, about
  the author, and "also by". Each goes where books usually have it. The
  title page and contents are made from the book; the contents page shows
  page numbers in the preview and PDF, is a Word table of contents field in
  .docx, and is the ebook's own contents in EPUB. Title, copyright,
  dedication and epigraph pages carry no running head or page number. The
  standard manuscript leaves all of it out.
- **Parts** (sidebar → "+ Part", optional): group chapters under named parts,
  such as "Part One: The Body". A part starts at the open chapter and holds
  the chapters after it, up to the next part or the back matter. Fold a part
  in the sidebar, or drag it to move it with its chapters; removing it leaves
  its chapters in the book. Each part prints a right-hand page of its own with
  its number and name (type below it for a quotation), and is listed in the
  contents with its chapters set in under it; ebooks nest them the same way.
  Book setup → Parts of the book turns the pages off, so parts only organize
  the sidebar and the plan, and picks "Part One", "Part I", "Part 1" or no
  number, and whether chapter numbers start again in each part. The File panel
  can export one part. Headings like "Part Two" in a draft you import become
  parts when a chapter follows them.
- **Intermission**: tick *Intermission* on a part's page to make it a break in
  the book instead. It prints a right-hand page that says "Intermission", with
  a name if you type one, and is listed in the contents. It
  has no part number and ends the part before it: ticking it puts the chapters
  after it in a new part, ready to name. Tick *Same part after* to keep them in
  the part before it instead. It prints even with part pages off. It can have
  scenes like a chapter (*+ Scene*): the first starts under the name, on the
  intermission's own page, and they run on with running heads and page numbers.
- **Box sets** (File panel): several books as one ebook, PDF or Word file, in
  the order you choose. Each keeps its text and chapter numbers and its own
  name in the running heads; the set gets one title page, one contents page
  with the chapters under their books, and one look. The books don't change.
- **For printers**: a picture can fill its page to the edges, and *Bleed* in
  Book setup adds the 0.125 in past the cut that KDP and IngramSpark ask for.
  Book setup says so when the margins are too small for the page count. The
  File panel can make a PDF/X-1a:2001 in black and white for a print shop
  (experimental: no print shop has checked one yet), and
  a large print edition at 16 or 18 points, without changing the book.
- **Plot grid** (*Plan > Grid*): a row for each scene, a column for each
  plotline. Write what the scene does for each one and see where a plotline
  goes quiet. Columns have a colour, can be moved, and can start from your
  scene labels. Assistants can read it and fill it in. Never printed.
- **Themes** (top of *Book setup*): six looks to start from, one of them large
  print, and your own. *Save this look* keeps the book's typeface, spacing,
  openings, headers and part pages under a name, with the page size too if you
  tick the box, for every book on this computer. A theme can be saved as a file
  and added on another one. Using a theme can be undone from the message that
  appears.
- **Two scenes side by side** (*Side by side* in the top bar, Ctrl+Shift+2, or
  Shift+click a scene in the sidebar): another scene, or the same one at
  another place, opens in a second pane where the pages were. Both can be
  edited; undo and the formatting buttons work in whichever you typed in last.
  Comments, notes and the scene's details are in the first pane; ⇄ swaps the
  two. In a narrow window the panes stack.
- **Track changes** (*Track* in the toolbar, Ctrl+Shift+E, per book): new
  words are marked and deleted ones stay, struck out, until you accept or
  reject them. Paragraph breaks, page breaks and pictures added or removed are
  tracked too; formatting and paragraph styles are not. A bar over the text
  says who changed what and when, goes to the next change anywhere in the
  book, and accepts or rejects one change, all in the scene or all in the
  book. Find and replace is tracked as well. Everything outside the editor
  (pages, exports, word counts, search, spelling) reads the text as if the
  changes were accepted. While tracking is on, or a scene has changes waiting,
  edits by an AI assistant are marked with its name in another colour, word by
  word, instead of replacing your text.
- **Read aloud** (*Read aloud* in the toolbar, F8): your computer's own voices
  read from the cursor, sentence by sentence, on through the following scenes
  (or only the selected text). The sentence and word being read are
  highlighted. Pause, step back or on a sentence, and pick a voice and speed
  in the bar at the bottom. Only voices installed on the computer are used, so
  nothing is sent anywhere; Windows adds more under Settings → Time & language
  → Speech.
- **Thesaurus** (*Thesaurus* in the toolbar, Shift+F7, or right-click a word):
  other words for the one at the cursor, by meaning: the same, more exact or
  close, broader, and opposite. They come in the same form ("ran" offers
  "sprinted", "wolves" "canids") with the same capitals; click one to use it,
  or Ctrl+click to look it up. Works offline, from Princeton WordNet.
- **Footnotes and endnotes**: *Note* in the toolbar (Ctrl+Alt+F) puts a
  numbered mark at the cursor and opens a bar to type the note. Book setup →
  Notes prints them at the foot of the page, at the end of each chapter, or in a
  Notes section at the end of the book (listed in the contents, before About
  the author). Numbers restart each chapter. Word export makes real Word
  footnotes; ebooks show notes as pop-ups; Word imports keep a draft's notes.
- **Pictures**: *Picture* in the toolbar adds a PNG, JPEG, GIF or WebP
  (up to 25 MB) at the cursor. Select it to set its width (a quarter to full
  width), put it on a page of its own (a map, a document) or add a caption.
  Each chapter can have a picture above its opening, and the ebook a cover
  (File panel). Pictures are copied into the book's `images/` folder and
  appear in the preview, PDF, Word file and ebook; the standard manuscript
  and plain text get a "[Picture: caption]" note instead. WebP pictures may
  not show in older versions of Word.
- **Export**: PDF at the trim size with fonts embedded, matching the preview
  page for page; Word (.docx) with one section per chapter, mirrored margins,
  running heads and page numbers; EPUB 3 ebook (one file per chapter, a
  title page and a table of contents; it reflows, so trim, margins and
  running heads don't apply, and the typeface is named but not embedded);
  plain text. From the File panel you can
  export the whole book, the chapter or scene you are in, or a run of
  chapters (numbered as in the whole book).
- **Find and replace** across the whole book: Ctrl+F opens a small find bar
  (Enter for the next match, Shift+Enter for the previous one, "3 of 12"),
  Ctrl+H adds Replace and Replace all. Like Word, case is ignored unless you
  tick *Match case*, and curly and straight quotes match each other. One
  Ctrl+Z undoes a Replace all in every scene it changed.
- **Glossary** of characters, places, terms and any lists you add (factions,
  spells, cases…). Names and aliases are underlined in the text; hover for the
  summary, Ctrl+click to open the entry, and see every scene that mentions it.
- **Structure planning** (Plan → Structure): plan the book before you write it,
  one line per chapter and per scene, typed straight through. Enter adds the
  next chapter or scene, Tab makes an empty chapter a scene of the one above,
  Shift+Tab starts a new chapter at a scene, and a pasted list (indented lines
  as scenes) adds many at once. Every line is a real chapter or scene, marked
  *to write*; an empty scene shows its plan greyed where the text will go, and
  its first words make it a first draft.
- **Chapter plans** (Chapter plan under the chapter title, or Ctrl+Shift+4):
  a planning document for each chapter, and one for the whole book, open
  beside the text: beats, research, questions. It has its own undo and is
  never printed, exported or counted in the book's words.
- **Plan view** (the Plan button, or View → Plan, Ctrl+4): every scene as an
  index card with a synopsis, point of view, status (to write, first draft,
  revised, final) and a colour label you name yourself (Main plot, The case…).
  Drag cards to reorder scenes, filter by label, point of view or status, or
  switch to an outline table. The same details sit under each scene's title in
  the editor, and labels show as dots in the sidebar. Nothing here is printed.
- **Case files** for crime and mystery plots: victim, time and place,
  suspects linked to your characters, evidence, clues and red herrings with
  the scenes where each is planted and pays off (with a warning when a clue
  pays off before it is planted), open questions and a timeline.
- **Story timeline** (Book > Story timeline, Ctrl+Shift+Y): the book's events
  by date and time in story order, grouped by day with the gaps between them,
  each linked to the scenes that show it, its cases and the characters and
  places involved. Filter by strand, case, character or the open scene.
  Reading order lists the same events scene by scene and marks any that jump
  back to an earlier day.
- **Quiet writing**: the toolbar and word counts fade while you type and come
  back when you move the mouse; the sidebar slides in from the left edge
  unless you pin it (in a narrow window ☰ opens it over the page); light and
  dark themes; typewriter scrolling.
- **Margin comments**: select a passage and press Comment (Ctrl+Alt+M). Notes
  sit beside the text, are saved with the scene, and never reach the printed
  page or the exports.
- **Spelling and grammar**, checked on your computer by
  [Harper](https://github.com/automattic/harper): nothing is sent anywhere.
  Names in your glossary are accepted automatically; click an underline for
  suggestions, *Add to dictionary* (saved with the book) or *Ignore*. Turn it
  off or on with F7.
- **Claude, through Claude Desktop** (optional): Book → *Connect Claude
  Desktop…* saves a Claude Desktop extension (`galleywright.mcpb`, a local
  MCP server) to add under Claude Desktop's Settings → Extensions → Advanced
  settings. Claude can then read and search the manuscript, add margin
  comments, make the edits you ask for, add scenes and chapters, and keep the
  glossary and case files up to date. It runs on your own Claude plan; there
  is no API key, and the book never leaves your computer except as the text
  Claude reads in your chats. Every scene Claude changes gets a snapshot of the
  earlier text first, and its changes appear in the open app as they happen
  (Ctrl+Z undoes them). It can move timeline events, glossary
  entries, case files and case rows to the book's trash folder when you ask, and
  put them back; it can't delete scenes or chapters, or anything for good.
  Claude calls scenes by chapter and scene number: 8.4 is Chapter 8, scene 4,
  however many parts or front matter pages come before it. Parts are P1, P2…,
  intermissions I1…, front matter F1…, back matter B1… and other unnumbered sections U1….
- **Numbered chapters**: if a chapter's title is a number typed by hand
  ("Chapter 8"), ticking *Numbered* takes it out of the title so it doesn't
  print twice. A numbered chapter with no title is called "Chapter 8" in the
  sidebar, contents and running heads, and the number follows its place.
  So does one still titled "Chapter 4" after it becomes Chapter 3; a note under
  the title says so.
- **Other AI apps** (optional): Gemini CLI, LM Studio (local models), VS Code,
  Cursor, Codex CLI and other apps that support MCP can use the same tools.
  Book → *Connect other AI apps…* shows the setup for each, and adds itself to
  Gemini CLI or LM Studio. They start `Galleywright.exe --mcp`, which needs
  nothing else installed. See [docs/ai-apps.md](docs/ai-apps.md).
- **Undo for everything**: Ctrl+Z undoes typing and also adding, moving,
  splitting and deleting chapters, scenes, glossary entries, lists and cases,
  in the order they happened. Ctrl+Y redoes.
- **Snapshots** of a scene (Ctrl+5, or the Snapshots button): compare any
  snapshot with the scene as it is now, word by word, and restore it. Restoring
  keeps a snapshot of the text it replaces.
- **Whole-book backup** (File → Back up whole book, Ctrl+Shift+B): one .zip
  with every scene, picture, snapshot, glossary entry and case file (and the
  series folder, for a book in a series); deleted things in trash/ are left
  out. Keep it off the book's own drive or in a cloud folder. File → Restore
  from backup (also on the start screen) makes a new copy, never overwriting
  a book: "Title (restored).galley" if the name is taken.
- **Running heads**: each side can show the book title, the author, the
  chapter, custom text or nothing. Any chapter can have its own shorter
  running head.
- **Standard manuscript** (File → Export standard manuscript): a Word file
  after William Shunn's manuscript format, for agents and editors: title page
  with your contact details and rounded word count, 12 pt Times New Roman or
  Courier, double spaced, one-inch margins, "Surname / Title / page" header,
  chapters on new pages, `#` scene breaks, END. Your contact details are kept
  on your computer, not in the book.
- **Series** (Book → *Series…*): books in a series share glossary lists,
  case files and the series plot (an overall arc plus plot threads that run
  across books). Shared lists live in a series folder, so a change made in one
  book shows in all of them; each book can still keep lists of its own.
  *Start the next book* makes book two with the same page setup and the shared
  lists. *Copy from a book* copies lists, entries and cases from any book once.
  *Leave the series* takes a book out: it keeps its own copies of the shared
  lists, entries and cases, and a read-only copy of the series plot, while the
  series folder keeps the originals for the other books.
- **Import**: Book Writer v1 files (`.book.json`) open as new books; `.txt`,
  `.md` and `.html` drafts are added as chapters.
- Works offline. Ten typefaces are bundled.
- **Word import**: Word (`.docx`) drafts are added as chapters too, before
  any back matter. From Word: Heading 1 (or a "Chapter 12" line when there
  are no headings) starts a chapter, a line like `* * *` or `#` starts a
  scene, Heading 2 becomes a section heading, Quote styles a block quote;
  bold, italic, underline, strikethrough, small caps, line breaks, page
  breaks and alignment are kept; tracked deletions are dropped. The title,
  tables, images and comments are left out. A Galleywright Word export
  reads back with its chapter titles, epigraphs and scenes.

## Where books are saved

Each book is a folder ending in `.galley`, saved where you choose (by default
`Documents\Galleywright`). It holds small JSON files, one per scene (pictures go in `images/`), so a sync
conflict in OneDrive or Google Drive touches one scene, not the whole book.

```
My Book.galley/
  project.json          title, settings, chapter and scene order
  manuscript/<id>.json  one file per scene (ProseMirror JSON)
  research/<id>.json    glossary entries
  research/cases/<id>.json  case files
  research/timeline/<id>.json  story timeline events
  snapshots/<scene>/<id>.json  saved copies of a scene
  planning/<chapter>.json  a chapter's plan (planning/_book.json: the book's)
  trash/                deleted scenes, entries, cases and events, and earlier plans, kept in case you want them back
```

A book in a series also uses a series folder, by default next to the book's:

```
The Hawk Files.series/
  series.json           series title, shared lists, books, series plot and threads
  research/<id>.json    entries of the shared lists
  research/cases/<id>.json  shared case files
  trash/
```

The book's `project.json` records where its series folder is, relative to the
book, so moving both folders together keeps them linked. If the series folder
can't be found, the book opens with its own lists only, and Series → *Find the
series folder* links it again.

Saving is automatic, a moment after you stop typing, and every write goes to a
temporary file first and is then renamed, so a crash never leaves half a file.

## Privacy

Galleywright has no accounts, ads, tracking, crash reporting or update checks.
Your book stays on your computer unless you share it or connect an AI app.

- **AI apps**: if you connect one, what it reads from your book goes to that
  AI's company, unless the AI runs on your own computer.
- **Synced folders**: a book kept in a OneDrive or Google Drive folder is
  uploaded by that service.
- **Read aloud** offers only the voices installed in Windows. A third-party
  voice you have added may work online.
- **At start-up on Windows**, older pre-release builds asked the network whether
  a computer named "wpad" exists, as part of Windows' proxy settings. That says
  nothing about you or your book, and the current build doesn't ask.
- **Photos**: books exported with photos by older pre-release builds can hold
  hidden details, such as where a photo was taken. Export them again with the
  current build before sharing.

## Building from source

Needs Node.js 22.

```
npm install
npm run dev          # run the app with live reload
npm test             # unit tests
npm run build && npm run e2e   # end-to-end tests against the built app
                     # (build also packs out/mcp/galleywright.mcpb)
npm run dist         # Windows installer in dist/ (run on Windows)
```

GitHub Actions builds the installer on every push (download it from the run's
**Artifacts**). Pushing a version tag (`v` and the number) also creates a draft GitHub
Release with the installer attached.

## Code layout

```
src/main/       Electron main process: window, menus, dialogs, file storage, PDF
src/preload/    the narrow bridge the page may call (named actions only)
src/core/       project model, migrations, importers, text compare (no Electron)
src/mcp/        the MCP server (stdio): Claude Desktop extension, Galleywright --mcp
src/editor/     ProseMirror schema and commands; scene text as plain markup
src/layout/     book blocks and pagination
src/export/     Word, EPUB, standard manuscript and plain-text export
src/renderer/   the app window and the hidden PDF window
tests/          unit tests (Vitest) and end-to-end tests (Playwright + Electron)
```

The page runs with context isolation and the sandbox on, and Node
integration off. It can only ask the main process for named actions; file
paths come from native dialogs or the recent-books list.

## Roadmap

- Writing goals per day and session
- Code signing and automatic updates

## Support

Galleywright is free. If it helps you write, you can
[buy me a coffee](https://buymeacoffee.com/jcampbell11291).

Galleywright will never have ads.

## Licence

Galleywright is free software under the GNU General Public License v3 or
later; see [LICENSE](LICENSE). Bundled typefaces are under the SIL Open Font
License. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Your books are
yours: the app's licence does not apply to what you write with it.
