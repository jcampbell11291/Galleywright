// Galleywright's MCP server. It runs on this computer, started by an AI app
// that speaks MCP (Claude Desktop through galleywright.mcpb; Gemini CLI, LM
// Studio and others by running `Galleywright.exe --mcp`, or the plain
// galleywright-mcp.mjs with Node), and talks to it over stdin/stdout. It reads
// and writes the book's files directly; the app, if open, notices the changes
// and shows them. Nothing goes over the network from here, and no API key is
// involved: the AI app runs the model, on whatever plan or local model it uses.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { Readable } from 'node:stream'
import { z } from 'zod'
import * as B from './book'

declare const __APP_VERSION__: string

const INSTRUCTIONS = `Galleywright is the author's book-writing app. These tools read and change the author's manuscript on their computer.

- Start with get_outline. Scenes are referred to as "chapter.scene": "8.4" is Chapter 8, scene 4. Only chapters use up chapter numbers. Parts are P1, P2…, intermissions I1…, front matter (a prologue included) F1…, back matter (an epilogue included) B1…, and other unnumbered sections U1…, with scenes like "F2.1". Chapters count straight through the book even if their printed numbers restart in each part. Ids work everywhere too and never change. Results of changes name the chapter and scene: check that it is the one you meant.
- Scene text uses light markup: blank lines between paragraphs, *italic*, **bold**, "## " headings, "> " block quotes, [epigraph], [source], [page break], [center], and paragraph tags [verse], [letter], [bullet], [numbered], [text in] (a text message received) and [text out] (one sent). A line like "[image 01J….png 60%] Caption" is a picture the writer placed: keep it as it is when you rewrite a scene. [^Words of the note] right after a word is a footnote or endnote (plain text; write a ] inside it as \\]): keep notes when you rewrite, and add one only when the writer asks. Write a literal asterisk as \\*.
- Prefer margin comments (add_comment) for suggestions, notes and continuity problems. Change the author's text only when they ask you to.
- For small edits use replace_in_scene; use write_scene only to rewrite a whole scene. Before your first edit to a scene, a snapshot of its text is saved, which the author can compare and restore in the app. Edits that follow within 30 minutes share it, unless the author changed the text in between.
- The app saves about a second after the author types, so very recent typing may not be in the files yet.
- Planning lives apart from the manuscript text: chapter and whole-book plans (read_plan, write_plan, and replace_in_plan for small edits), each scene's synopsis, point of view, status and label (update_scene_info, create_label), the plot grid of scenes against plotlines (read_plot_grid, create_plotline, update_scene_info), and planned chapters and scenes made without text (create_chapter, create_scene). Reorder with move_chapter and move_scene, then run get_outline again, since chapter numbers follow their order.
- Also here: chapter headings and running heads (update_chapter), front and back matter (add_front_back_matter), parts that group chapters (add_part; adding, moving or renaming one leaves chapter and scene references as they are), writing goals and progress (get_goals, read only), the story timeline (list_timeline), and for a book in a series its shared plot and threads (read_series, update_series).
- Nothing here deletes anything for good. move_to_trash moves a timeline event, glossary entry or case file to the book's trash folder, and update_case can remove rows the same way; do either only when the writer asks. list_trash and restore_from_trash bring things back. Scenes and chapters are deleted only by the writer, in the app.`

const book = z.string().optional().describe('Book title or folder. Leave out for the book the author opened most recently.')
const sceneRef = z.string().describe('Scene reference from get_outline, such as "2.1", or a scene id.')

const text = (t: string): { content: { type: 'text'; text: string }[] } => ({ content: [{ type: 'text', text: t }] })
// One call at a time. An assistant may send several at once, and each reads the
// book, changes it and writes it back, so side by side one would undo another.
let queue: Promise<unknown> = Promise.resolve()
const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
  const p = queue.then(f)
  queue = p.catch(() => undefined)
  return p
}

const run =
  <A>(f: (a: A) => Promise<string>) =>
  async (a: A): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> => {
    try {
      return text(await inTurn(() => f(a)))
    } catch (e) {
      return { ...text(String((e as Error)?.message || e)), isError: true }
    }
  }

const RO = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
/** Moves something out of the book, if not for good. */
const TR = { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
const WR = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

/** An object that takes only these fields, and names any other in its error. */
const known = <S extends z.ZodRawShape>(shape: S): z.ZodObject<S, z.core.$strict> =>
  z.strictObject(shape, {
    error: (e) => (e.code === 'unrecognized_keys' ? `Unknown field ${(e.keys as string[]).map((k) => `“${k}”`).join(', ')}. Nothing was changed. The fields here are: ${Object.keys(shape).join(', ')}.` : undefined)
  })

export function makeServer(): McpServer {
  const s = new McpServer({ name: 'galleywright', title: 'Galleywright', version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0' }, { instructions: INSTRUCTIONS })
  // An argument no tool knows is an error. Left to itself the SDK drops it, and
  // the assistant then reports a change that never happened. A tool with no
  // arguments takes anything: some apps send such tools a made-up one.
  const register = s.registerTool.bind(s) as (name: string, config: { inputSchema?: z.ZodRawShape }, cb: unknown) => unknown
  s.registerTool = ((name: string, config: { inputSchema?: z.ZodRawShape }, cb: unknown) => {
    const shape = config.inputSchema ?? {}
    return register(name, Object.keys(shape).length ? { ...config, inputSchema: known(shape) as unknown as z.ZodRawShape } : config, cb)
  }) as typeof s.registerTool
  // Name the assistant on its comments and snapshots after the app that connected.
  s.server.oninitialized = (): void => {
    const c = s.server.getClientVersion()
    B.setAgentFromClient(c?.name, (c as { title?: string } | undefined)?.title)
  }

  s.registerTool('list_books', { title: 'List books', description: 'Galleywright books on this computer that these tools can open.', inputSchema: {}, annotations: RO }, run(async () => {
    const list = await B.listBooks()
    return list.length ? list.map((b, i) => `${i === 0 ? '(default) ' : ''}${b.title} — ${b.path}`).join('\n') : 'No books found. Open a book in Galleywright first.'
  }))

  s.registerTool('get_outline', { title: 'Book outline', description: 'Chapters and scenes with references, word counts and comment counts, plus glossary lists and case files.', inputSchema: { book }, annotations: RO }, run((a: { book?: string }) => B.outline(a.book)))

  s.registerTool('read_scene', { title: 'Read a scene', description: 'One scene’s text (in markup) and its margin comments.', inputSchema: { scene: sceneRef, book }, annotations: RO }, run((a: { scene: string; book?: string }) => B.readSceneTool(a.scene, a.book)))

  s.registerTool('read_chapter', { title: 'Read a chapter', description: 'Every scene in a chapter.', inputSchema: { chapter: z.string().describe('Chapter number (8), or another reference from get_outline (P1, F1, B1, U1), or its id.'), book }, annotations: RO }, run((a: { chapter: string; book?: string }) => B.readChapter(a.chapter, a.book)))

  s.registerTool('search_text', { title: 'Search the manuscript', description: 'Find words or a regular expression across all scenes; returns scene references with context.', inputSchema: { query: z.string(), regex: z.boolean().optional(), book }, annotations: RO }, run((a: { query: string; regex?: boolean; book?: string }) => B.search(a.query, a)))

  s.registerTool(
    'replace_in_scene',
    {
      title: 'Edit words in a scene',
      description: 'Replace an exact passage (within one paragraph) with new words. Fails if the passage is not found or appears more than once (unless all is true). Takes a snapshot before the first of a run of edits.',
      inputSchema: { scene: sceneRef, find: z.string().describe('Exact text to replace, as read_scene shows it.'), replace: z.string().describe('New text. May use inline markup; no blank lines.'), all: z.boolean().optional(), book },
      annotations: WR
    },
    run(B.replaceInScene)
  )

  s.registerTool(
    'write_scene',
    {
      title: 'Rewrite a scene',
      description: 'Replace a whole scene’s text with new markup text. Takes a snapshot before the first of a run of edits. Margin comments stay on their words; your own are dropped if their words are gone, the writer’s are kept.',
      inputSchema: { scene: sceneRef, text: z.string(), title: z.string().optional().describe('Scene title (shown only in the sidebar).'), book },
      annotations: { ...WR, destructiveHint: true }
    },
    run(B.writeSceneTool)
  )

  s.registerTool(
    'create_scene',
    {
      title: 'Add a scene',
      description: 'Add a new scene to a chapter.',
      inputSchema: { chapter: z.string().describe('Chapter number, or another reference from get_outline, or its id.'), text: z.string().optional(), title: z.string().optional(), slug: z.string().optional().describe('Time and place line of this scene, e.g. "Foggy Bottom · Tuesday · 11:42 p.m."'), after: z.number().int().optional().describe('Put it after this many scenes (0 = first). Default: at the end.'), book },
      annotations: WR
    },
    run(B.createScene)
  )

  s.registerTool(
    'create_chapter',
    {
      title: 'Add a chapter',
      description: 'Add a new chapter with one scene. Without text, the scene is planned (status outline), as in the app’s Structure view.',
      inputSchema: { title: z.string().optional(), slug: z.string().optional().describe('Time and place line, e.g. "Foggy Bottom · Tuesday · 11:42 p.m."'), text: z.string().optional(), summary: z.string().optional().describe('What happens in the chapter: its line in the structure outline (see write_plan).'), after: z.union([z.number().int(), z.string()]).optional().describe('Put it after this chapter: its number (8), another reference (P2 = first in Part 2), or its id. 0 = before the first chapter. Default: at the end, before any back matter.'), book },
      annotations: WR
    },
    run(B.createChapter)
  )

  s.registerTool(
    'add_comment',
    {
      title: 'Add a margin comment',
      description: 'Attach a note to a passage, shown beside the text in the app and marked as from you, the assistant. Does not change the text.',
      inputSchema: { scene: sceneRef, quote: z.string().describe('The exact words to attach the note to, within one paragraph.'), comment: z.string(), book },
      annotations: WR
    },
    run(B.addComment)
  )

  s.registerTool(
    'update_scene_info',
    {
      title: 'Plan a scene',
      description: 'Set a scene’s planning details: its synopsis (what happens, shown on its index card), point of view, status (outline = not written yet, draft, revised, final), label, and what it does in each plotline of the plot grid. Also its time and place line (slug), which is printed where the scene starts; each scene has its own. Leaves the scene’s text alone. Omit a field to keep it.',
      inputSchema: { scene: sceneRef, slug: z.string().optional().describe('Time and place line of this scene, e.g. "Foggy Bottom · Tuesday · 11:42 p.m."; empty to clear. For a chapter’s first scene it is the line under the chapter title.'), synopsis: z.string().optional(), pov: z.string().optional().describe('Whose point of view, e.g. a character’s name.'), status: z.enum(['outline', 'draft', 'revised', 'final']).optional(), label: z.string().optional().describe('A label name from get_outline; empty to clear.'), plots: z.record(z.string(), z.string()).optional().describe('What happens in this scene in each plotline, by plotline name, e.g. {"The case": "Finds the ledger"}. Empty text clears one; plotlines left out stay as they are.'), book },
      annotations: WR
    },
    run(B.updateSceneInfo)
  )
  s.registerTool('read_plan', { title: 'Read a chapter plan', description: 'A chapter’s plan (or the whole book’s): its summary and its planning document, which the writer keeps apart from the manuscript (beats, research, questions). Never printed.', inputSchema: { chapter: z.string().describe('Chapter number (8) or other reference from get_outline (P1, F1, B1, U1), its id, or "book" for the whole book’s plan.'), book }, annotations: RO }, run(B.readPlanTool))
  s.registerTool(
    'write_plan',
    {
      title: 'Plan a chapter',
      description: 'Set a chapter’s plan (or the whole book’s): summary is its line in the structure outline; text replaces the planning document (the old one is kept in the book’s trash folder); append adds to the end of it. To change a line or two, use replace_in_plan instead. Uses the same markup as scenes. Does not touch the manuscript. To plan scenes, use update_scene_info; to add planned chapters or scenes, create_chapter and create_scene.',
      inputSchema: { chapter: z.string().describe('Chapter number (8) or other reference from get_outline (P1, F1, B1, U1), its id, or "book".'), summary: z.string().optional(), text: z.string().optional(), append: z.string().optional(), book },
      annotations: WR
    },
    run(B.writePlanTool)
  )
  s.registerTool(
    'replace_in_plan',
    {
      title: 'Edit words in a plan',
      description: 'Replace an exact passage (within one paragraph) of a chapter’s planning document, or the whole book’s, leaving the rest as it is. Fails if the passage is not found or appears more than once (unless all is true). An empty replacement takes the words out. The earlier version goes to the trash before the first of a run of edits. Does not touch the manuscript or the plan’s summary.',
      inputSchema: { chapter: z.string().describe('Chapter number (8) or other reference from get_outline (P1, F1, B1, U1), its id, or "book".'), find: z.string().describe('Exact text to replace, as read_plan shows it.'), replace: z.string().describe('New text. May use inline markup; no blank lines.'), all: z.boolean().optional(), book },
      annotations: WR
    },
    run(B.replaceInPlan)
  )
  const chapterRef = z.string().describe('Chapter number (8), or another reference from get_outline (P1, F1, B1, U1), or its id.')
  s.registerTool(
    'update_chapter',
    {
      title: 'Change a chapter’s heading',
      description: 'Change a chapter’s title, the time and place line under it (slug, which belongs to its first scene; for other scenes use update_scene_info) or its running head (the words at the top of its printed pages; empty = the chapter title). Fields left out stay as they are. Does not touch the text. numbered switches the chapter between numbered and unnumbered, like the Numbered box in the app: true has the app number the chapter, and takes a number typed in the title (“Chapter 8”) out of it; that changes how the chapter opening prints, so ask the writer first.',
      inputSchema: { chapter: chapterRef, title: z.string().optional(), slug: z.string().optional().describe('Time and place line, e.g. "Foggy Bottom · Tuesday · 11:42 p.m."; empty to clear.'), head: z.string().optional().describe('Running head; empty for the default.'), numbered: z.boolean().optional().describe('true = numbered by the app, false = unnumbered. With no title, a numbered chapter is called “Chapter 8” wherever its title shows.'), intermission: z.boolean().optional().describe('Only for a part: true makes it an intermission (a break with its own page and no number; the chapters after it start a new part), false makes it a part again.'), same_part: z.boolean().optional().describe('Only with an intermission: true keeps the chapters after it in the part before it, instead of a new part.'), book },
      annotations: WR
    },
    run(B.updateChapter)
  )
  s.registerTool(
    'add_front_back_matter',
    {
      title: 'Add front or back matter',
      description: 'Add a title page, copyright page, dedication, epigraph, contents page, foreword, prologue, epilogue, afterword, acknowledgments, about the author or also-by page, placed where books usually have it. The title and contents pages are made from the book itself. Others start with sample text unless you give text. Chapter numbers stay as they are.',
      inputSchema: { kind: z.enum(B.MATTER_KINDS), text: z.string().optional().describe('Its text, in scene markup. Not for title or toc.'), title: z.string().optional().describe('Heading, e.g. "Prologue". Default: the usual one.'), book },
      annotations: WR
    },
    run(B.addMatter)
  )
  s.registerTool(
    'add_part',
    {
      title: 'Start a part of the book',
      description: 'Group chapters under a named part, such as "Part Two: The Body". The part starts before the chapter you give and holds every chapter after it, up to the next part or the back matter. Leave out before to start it after the last chapter, ready for chapters not written yet. Its number is worked out for you, so leave "Part Two" out of the title. Rename a part with update_chapter. With intermission: true it adds an intermission instead: a break with a page of its own that has no number and ends the part before it; chapters after it get a new part, unless same_part is true. An intermission can have scenes like a chapter: use create_scene and move_scene with its reference (I1). Chapter and scene references stay as they are.',
      inputSchema: { before: z.string().optional().describe('The chapter it starts before: its number (8), another reference, or its id. Default: after the last chapter, before any back matter.'), title: z.string().optional().describe('The part’s name, e.g. "The Body". Optional.'), text: z.string().optional().describe('What the part’s page says under its name, such as a quotation. Usually left out.'), intermission: z.boolean().optional().describe('true: an intermission, not a part.'), same_part: z.boolean().optional().describe('Only with an intermission: true keeps the chapters after it in the part before it, instead of a new part.'), book },
      annotations: WR
    },
    run(B.addPart)
  )
  s.registerTool(
    'move_chapter',
    {
      title: 'Move a chapter',
      description: 'Move a chapter (or front or back matter) to another place in the book. Moving a part moves only where it starts, not its chapters. Moving a chapter changes chapter numbers and scene references: run get_outline again afterwards.',
      inputSchema: { chapter: chapterRef, after: z.union([z.number().int(), z.string()]).describe('Put it after this chapter: its number (8), another reference (P2, F1), or its id. 0 = first: for a chapter, before the first chapter; for a part, after the front matter.'), book },
      annotations: WR
    },
    run(B.moveChapter)
  )
  s.registerTool(
    'move_scene',
    {
      title: 'Move a scene',
      description: 'Move a scene within its chapter or to another chapter. Scene references change: run get_outline again afterwards.',
      inputSchema: { scene: sceneRef, chapter: z.string().optional().describe('Chapter to move it to (number, other reference or id). Default: its own chapter.'), after: z.number().int().optional().describe('Put it after this many scenes there (0 = first). Default: at the end.'), book },
      annotations: WR
    },
    run(B.moveScene)
  )
  s.registerTool(
    'create_label',
    {
      title: 'Add a scene label',
      description: 'Add a planning label (e.g. a subplot or a case) that scenes can carry, shown as a colour in the Plan view. Put it on scenes with update_scene_info.',
      inputSchema: { name: z.string(), color: z.string().optional().describe('#rrggbb. Default: the next colour in the app’s set.'), book },
      annotations: WR
    },
    run(B.createLabel)
  )
  s.registerTool('read_plot_grid', { title: 'Read the plot grid', description: 'The plot grid: what each scene does in each plotline (main plot, subplots, the case…). Planning only, never printed.', inputSchema: { book }, annotations: RO }, run(B.plotGrid))
  s.registerTool(
    'create_plotline',
    {
      title: 'Add a plotline',
      description: 'Add a column to the plot grid, e.g. a subplot or a relationship. Fill it in scene by scene with update_scene_info.',
      inputSchema: { name: z.string(), color: z.string().optional().describe('#rrggbb. Default: the next colour in the app’s set.'), book },
      annotations: WR
    },
    run(B.createPlotline)
  )
  s.registerTool(
    'get_goals',
    {
      title: 'Writing goals and progress',
      description: 'The writer’s word goal, daily and session goals, deadline and the pace it needs, streak, and words written each recent day. Read only: the writer sets goals in the app.',
      inputSchema: { days: z.number().int().optional().describe('How many recent days to list (1–60, default 14).'), book },
      annotations: RO
    },
    run(B.goalsTool)
  )
  s.registerTool('take_snapshot', { title: 'Snapshot a scene', description: 'Save a copy of a scene’s current text.', inputSchema: { scene: sceneRef, name: z.string().optional(), book }, annotations: WR }, run(B.snapshot))
  s.registerTool('list_snapshots', { title: 'List snapshots', description: 'Saved copies of a scene.', inputSchema: { scene: sceneRef, book }, annotations: RO }, run(B.snapshots))

  s.registerTool('read_series', { title: 'Read the series', description: 'For a book in a series: the other books, the series plot and plot threads, and which glossary lists and cases are shared across the series.', inputSchema: { book }, annotations: RO }, run((a: { book?: string }) => B.readSeriesTool(a.book)))
  const thread = z.enum(['open', 'resolved']).optional()
  s.registerTool(
    'update_series',
    {
      title: 'Change the series plot',
      description: 'For a book in a series: change the series plot (the arc of the whole series) and its plot threads. These are shared by every book in the series. Fields left out stay as they are; nothing is deleted.',
      inputSchema: {
        arc: z.string().optional().describe('Replaces the series plot.'),
        append_arc: z.string().optional().describe('Adds a paragraph to the series plot.'),
        add_threads: z.array(known({ title: z.string(), status: thread, notes: z.string().optional() })).optional().describe('New plot threads, begun in this book.'),
        update_threads: z.array(known({ thread: z.string().describe('Thread id or title from read_series.'), title: z.string().optional(), status: thread, notes: z.string().optional(), append_notes: z.string().optional() })).optional(),
        book
      },
      annotations: WR
    },
    run(B.updateSeriesTool)
  )
  s.registerTool('list_glossary', { title: 'Glossary', description: 'Glossary entries (characters, places, terms…) with aliases and summaries.', inputSchema: { list: z.string().optional().describe('Only this list, e.g. "Characters".'), book }, annotations: RO }, run(B.glossary))
  s.registerTool('read_glossary_entry', { title: 'Read a glossary entry', description: 'An entry’s full notes and the scenes that mention it.', inputSchema: { entry: z.string().describe('Name, alias or id.'), book }, annotations: RO }, run(B.readEntry))
  s.registerTool(
    'create_glossary_entry',
    {
      title: 'Add a glossary entry',
      description: 'Add a character, place, term or other entry.',
      inputSchema: { list: z.string().optional().describe('List name, e.g. "Characters". Default: the first list.'), name: z.string(), aliases: z.array(z.string()).optional(), summary: z.string().optional(), notes: z.string().optional(), book },
      annotations: WR
    },
    run(B.createEntry)
  )
  s.registerTool(
    'update_glossary_entry',
    {
      title: 'Change a glossary entry',
      description: 'Change fields of an entry. Fields left out stay as they are. append_notes adds a paragraph to the notes.',
      inputSchema: { entry: z.string(), name: z.string().optional(), aliases: z.array(z.string()).optional(), summary: z.string().optional(), notes: z.string().optional(), append_notes: z.string().optional(), list: z.string().optional(), book },
      annotations: WR
    },
    run(B.updateEntry)
  )

  const row = z.record(z.string(), z.unknown())
  const caseFields = {
    title: z.string().optional(),
    status: z.enum(['open', 'solved', 'cold']).optional(),
    summary: z.string().optional(),
    victim: z.string().optional(),
    when: z.string().optional(),
    where: z.string().optional(),
    notes: z.string().optional(),
    add: known({ suspects: z.array(row).optional(), evidence: z.array(row).optional(), clues: z.array(row).optional(), questions: z.array(row).optional(), timeline: z.array(row).optional() })
      .optional()
      .describe(
        'Rows to add. suspects: {name, motive, alibi, status: suspect|cleared|culprit}; evidence: {item, found, scene, notes}; clues: {text, kind: clue|red herring, planted, revealed}; questions: {text, answered}; timeline: {when, what, scene}. Scene fields take scene references like "2.1".'
      ),
    update: z.array(known({ row: z.string(), fields: row })).optional().describe('Change existing rows by their row id (from read_case).'),
    book
  }
  s.registerTool('read_case', { title: 'Read a case file', description: 'A case file: victim, suspects, evidence, clues, open questions, timeline, notes. get_outline lists the cases.', inputSchema: { case: z.string().describe('Case title or id.'), book }, annotations: RO }, run(B.readCase))
  s.registerTool('create_case', { title: 'Open a case file', description: 'Start a new case file.', inputSchema: caseFields, annotations: WR }, run(B.createCase))
  s.registerTool('update_case', { title: 'Change a case file', description: 'Change a case file’s fields, add rows, change rows or remove rows. Fields left out stay as they are. append_notes adds a paragraph to the notes. Removed rows go to the trash.', inputSchema: { case: z.string(), ...caseFields, append_notes: z.string().optional().describe('Adds a paragraph to the notes.'), remove: z.array(z.string()).optional().describe('Row ids (from read_case) to move to the trash.') }, annotations: WR }, run(B.updateCase))

  const refs = (what: string): z.ZodOptional<z.ZodArray<z.ZodString>> => z.array(z.string()).optional().describe(what)
  const eventFields = {
    title: z.string().optional().describe('What happens, in a few words.'),
    date: z.string().optional().describe('Story date, YYYY-MM-DD. Empty string clears it.'),
    time: z.string().optional().describe('Time of day, HH:MM 24-hour (or e.g. "11:42 pm"). Empty string clears it.'),
    when: z.string().optional().describe('Loose words for when, e.g. "Twenty years earlier", for events without a date (or to add to one).'),
    track: z.string().optional().describe('Strand of the story, e.g. Crime, Investigation, Backstory, Supernatural, Personal.'),
    scenes: refs('Scenes that show or tell it, as references like "2.1". Replaces the list.'),
    cases: refs('Case titles or ids it belongs to. Replaces the list.'),
    entries: refs('Glossary entries involved (characters, places…), by name, alias or id. Replaces the list.'),
    notes: z.string().optional(),
    append_notes: z.string().optional().describe('Adds a paragraph to the notes.'),
    book
  }
  s.registerTool(
    'list_timeline',
    {
      title: 'Story timeline',
      description: 'Events in the order they happen in the story (not reading order), then the events that have no date in a list of their own, with their scenes, cases, glossary entries and full notes. Use it to check continuity: alibis, travel times, what a character could know when.',
      inputSchema: { case: z.string().optional().describe('Only events of this case.'), entry: z.string().optional().describe('Only events involving this glossary entry.'), book },
      annotations: RO
    },
    run(B.listTimeline)
  )
  s.registerTool('create_timeline_event', { title: 'Add a timeline event', description: 'Put an event on the story timeline.', inputSchema: eventFields, annotations: WR }, run(B.createEvent))
  s.registerTool('update_timeline_event', { title: 'Change a timeline event', description: 'Change a timeline event. Fields left out stay as they are.', inputSchema: { event: z.string().describe('Event id from list_timeline.'), ...eventFields }, annotations: WR }, run(B.updateEvent))

  s.registerTool(
    'move_to_trash',
    {
      title: 'Delete a planning item',
      description: 'Move a timeline event, glossary entry or case file to the book’s trash folder. Only when the writer asks. It can be put back with restore_from_trash, and links to it from events and cases work again then. Something shared with a series goes from every book in the series. To remove one row of a case, use update_case.',
      inputSchema: { kind: z.enum(['event', 'entry', 'case']), item: z.string().describe('Its id, or its full title or name.'), book },
      annotations: TR
    },
    run(B.moveToTrash)
  )
  s.registerTool('list_trash', { title: 'Planning items in the trash', description: 'Timeline events, glossary entries, cases, case rows and earlier versions of plans that can be put back, whether deleted here or in the app. Deleted scenes are in the trash folder too but are not listed.', inputSchema: { book }, annotations: RO }, run(B.trashList))
  s.registerTool(
    'restore_from_trash',
    {
      title: 'Put a planning item back',
      description: 'Put something from list_trash back in the book as it was, with its links. An earlier plan replaces the current one, which goes to the trash.',
      inputSchema: { item: z.string().describe('Its ref from list_trash, or its id or name.'), book },
      annotations: WR
    },
    run(B.restoreFromTrash)
  )

  return s
}

/**
 * Take settings from the command line as well as the environment, since some
 * AI apps make arguments easier to set than environment variables:
 * --book <folder> (GALLEY_BOOK) and --name <assistant name> (GALLEY_AI_NAME).
 */
export function readArgs(argv: string[]): void {
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(book|name)(?:=(.*))?$/.exec(argv[i])
    if (!m) continue
    const v = m[2] ?? argv[++i] ?? ''
    if (m[1] === 'book') process.env.GALLEY_BOOK = v
    else process.env.GALLEY_AI_NAME = v
  }
}

/** Serve over stdin/stdout until the AI app closes the pipe; then call onClose. */
export async function startStdio(onClose?: () => void, stdin: Readable = process.stdin): Promise<void> {
  readArgs(process.argv.slice(1))
  const server = makeServer()
  const t = new StdioServerTransport(stdin, process.stdout)
  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    void server.close().finally(() => onClose?.())
  }
  stdin.on('end', close)
  stdin.on('close', close)
  await server.connect(t)
}

// Started directly (by Claude Desktop, or with Node): serve over stdio.
// Galleywright.exe --mcp imports this file with GALLEY_MCP_NO_START=1 and
// calls startStdio itself.
if (process.env.GALLEY_MCP_NO_START !== '1') await startStdio()
