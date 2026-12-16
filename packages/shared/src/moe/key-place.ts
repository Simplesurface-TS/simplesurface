/**
 * Where each content key shows up, for the Bench's key list (B3, 28 Oct 2026): a group (by where it shows up for the
 * analyst, not by node) and one plain sentence, `where`. content.ts puts both on every key's metadata.
 *
 * A quick-win key takes its node's place (NODE_PLACE): the keys of one node show up in the same place. The other keys,
 * and any quick-win key a node's sentence would not describe, are placed by KEY_PLACE (exact key, then prefix).
 * The shared test checks that every key has a place, so a new key without one fails CI.
 */

/** The Bench's key groups, in the order the key list shows them. */
export const CONTENT_GROUPS = [
  "Chat",
  "Research",
  "Checks",
  "Simpledocs",
  "Decks",
  "Files",
  "Canvas",
  "Images",
  "Workflows",
  "Models",
  "Every turn",
  "Bench",
] as const;
export type ContentGroup = (typeof CONTENT_GROUPS)[number];

export type KeyPlace = { group: ContentGroup; where: string };

const p = (group: ContentGroup, where: string): KeyPlace => ({ group, where });

/** A quick-win key's place, from the registry node it fills (quickwins/*.ts `at(node, …)`). */
export const NODE_PLACE: Readonly<Record<string, KeyPlace>> = {
  "chat.next_questions": p(
    "Chat",
    "Shows up under an answer that asks nothing: the questions the analyst could ask next."
  ),
  "chat.replies": p(
    "Chat",
    "Shows up under an answer that ends with a question: the replies the analyst can send in one click."
  ),
  "turn.ack": p(
    "Chat",
    "Shows up first on every turn: the one line saying what Moe is about to do."
  ),
  "turn.answer": p("Chat", "Shows up in every answer Moe writes."),
  "turn.voice.answer": p(
    "Chat",
    "Runs on an answer that came out broken (tables, run-on lines, walls of text) and tidies it."
  ),
  "turn.voice.round": p("Chat", "Shows up under the progress strip after each research round."),
  "turn.voice.sofar": p("Chat", "Shows up on a long turn: the line saying what Moe has so far."),

  "turn.plan": p(
    "Research",
    "Runs at the start of every research turn: sizes the ask as quick, standard or deep."
  ),
  "turn.research": p(
    "Research",
    "Runs on every research turn: Moe calls its tools inside the turn's budget."
  ),
  "turn.images": p(
    "Research",
    "Shows up when the analyst attaches an image: Moe reads it before it researches."
  ),
  "tool.search": p("Research", "Shows up whenever Moe searches the web."),
  "tool.read": p("Research", "Shows up whenever Moe reads a web page or a workspace file."),
  "tool.gather": p(
    "Research",
    "Shows up when Moe runs several searches at once and reads every page they find."
  ),
  "skill.tooldesc": p("Research", "Read by Moe on every research turn: what each tool does."),

  "turn.cite": p(
    "Checks",
    "Runs on every answer: unknown citations come out and the answer is split into claims."
  ),
  "turn.check.claims": p(
    "Checks",
    "Runs after every answer: each claim is read against its sources and labelled, never blocked."
  ),
  "turn.check.doubts": p(
    "Checks",
    "Runs after every answer: code's own doubts about figures, logged and never shown."
  ),

  "tool.put_in_report": p(
    "Simpledocs",
    "Shows up when the analyst asks Moe to file an answer into the simpledoc."
  ),
  "tool.edit_simpledoc": p(
    "Simpledocs",
    "Shows up when the analyst asks Moe to change what the simpledoc holds."
  ),
  "filing.planner": p(
    "Simpledocs",
    "Shows up when Moe files into a simpledoc: which part changes, and how."
  ),
  "filing.writer": p(
    "Simpledocs",
    "Shows up when Moe files: the writers that put the change into the simpledoc's parts."
  ),
  "filing.guards": p(
    "Simpledocs",
    "Shows up after Moe writes a simpledoc part: what code drops or fixes before it goes in."
  ),
  "filing.figure_check": p(
    "Simpledocs",
    "Shows up in every part Moe writes into a simpledoc: each figure is looked up in its source."
  ),
  "filing.apply": p(
    "Simpledocs",
    "Shows up when Moe files into a simpledoc: how the change is written in, and Undo."
  ),

  "job.pptx": p("Decks", "Shows up in every deck: how the slides are planned, filled and drawn."),
  "job.pptx.checks": p(
    "Decks",
    "Shows up in every deck: the checks on each slide and the fixes code makes."
  ),

  "tool.make_file": p("Files", "Shows up when Moe offers a file under its answer."),
  "job.offer": p(
    "Files",
    "Shows up when Moe offers a file under an answer: what it is, its size and its price."
  ),
  "job.runner": p(
    "Files",
    "Shows up while any file is being made: how the job runs, stops and is charged."
  ),
  "job.xlsx": p("Files", "Shows up when the analyst makes an Excel file."),
  "job.docx": p("Files", "Shows up when the analyst makes a Word file from a simpledoc."),
  "tool.edit_file": p(
    "Files",
    "Shows up when the analyst asks Moe to change a Word file open in the editor."
  ),
  "tool.edit_simplesheet": p(
    "Files",
    "Shows up when the analyst asks Moe about a model Moe built, or to change it."
  ),
  "tool.rename_file": p(
    "Files",
    "Shows up when the analyst asks Moe to name or rename a deck or file."
  ),

  "tool.canvas": p(
    "Canvas",
    "Shows up when the workspace has a canvas: how Moe places and changes blocks on it."
  ),
  "tool.image": p("Images", "Shows up when Moe draws a picture in the chat."),

  "wf.check": p(
    "Workflows",
    "Shows up in workflows: the checks run on a step's output, item by item."
  ),
  "wf.gate": p("Workflows", "Shows up on a workflow's Start card, before anything runs."),
  "wf.helper": p("Workflows", "Shows up in workflows: the helper that researches one step."),

  "turn.gate": p(
    "Every turn",
    "Runs at the start of every turn: who may ask, which tier, which models."
  ),
  "turn.brief": p(
    "Every turn",
    "Read by Moe on every turn: what the workspace holds (files, simpledoc parts, offers, canvas)."
  ),
  "turn.history": p(
    "Every turn",
    "Read by Moe on a follow-up: the earlier answers and the sources they read."
  ),
  "turn.llm": p(
    "Every turn",
    "Runs on every model call: which provider, and what to fall back to."
  ),
  "turn.persist": p("Every turn", "Runs when every answer is saved."),
  "turn.done": p(
    "Bench",
    "Runs on the Bench's turn box: Moe's own lines about what it did, read against what the turn did."
  ),
  "turn.error": p("Every turn", "Shows up when a turn fails: what the analyst reads."),
};

const MODEL_ROLE_WHERE: Readonly<Record<string, string>> = {
  research: "Researches and writes Moe's answers",
  planner: "Sizes each ask before Moe researches it",
  update: "Writes simpledoc parts when Moe files",
  voice: "Writes the short lines around an answer",
  check: "Checks the claims in an answer against their sources",
  slides: "Plans and writes decks",
  maker: "Makes Excel files",
  slides_review: "Looks at every deck as drawn and lists what to fix",
  slides_plan: "Plans an HTML deck's slides before they are written",
  slides_write: "Writes an HTML deck's slides from the plan",
  slides_fix: "Fixes an HTML deck's slides that fail the look",
  slides_look: "Looks at an HTML deck's slides as drawn and says which to fix",
  slides_edit: "Tightens an HTML deck's wording before it is looked at",
};

/** Exact keys: the keys content.ts lists itself, and quick-win keys their node's sentence would not describe. */
const KEY_PLACE: Readonly<Record<string, KeyPlace>> = {
  // H5: the receipt's line for a workflow Moe ran (its node, turn.done, has no place of its own).
  "copy:receipt.WORKFLOW_RUN": p(
    "Workflows",
    "Shows up under an answer that ran a workflow: the line saying it ran."
  ),
  "skill:chat/CHARACTER.md": p(
    "Chat",
    "Read on every turn: who Moe is, in the research prompt and in every line the analyst reads."
  ),
  "skill:chat/AGENT.md": p(
    "Chat",
    "Read for every line the analyst reads around an answer: the start, rounds, so-far and outcome."
  ),
  "skill:chat/comms/SKILL.md": p(
    "Chat",
    "Read for the lines Moe writes at each moment of the work: start, round, so-far, outcome, check."
  ),
  "skill:chat/format/SKILL.md": p(
    "Chat",
    "Shows up in every answer: its length, its structure and how a citation looks."
  ),
  "skill:chat/suggestions/SKILL.md": p(
    "Chat",
    "Shows up on Home and in the workspace: the wording of the suggestion chips."
  ),
  "prompt:agent.CHIPS": p(
    "Chat",
    "Shows up under answers: the Reply with chips and the Next steps (questions and one make step)."
  ),
  "copy:voice.PLAIN_ACK": p(
    "Chat",
    "Shows up as the first line of a turn when the model is late: code's plain line."
  ),
  "setting:voice.sofar_every_ms": p(
    "Chat",
    "Shows up on long turns: how often the so-far line comes."
  ),
  "setting:voice.sofar_min_rounds": p(
    "Chat",
    "Shows up on long turns: how many rounds pass before the first so-far line."
  ),
  "setting:voice.max_replies": p("Chat", "Shows up under answers: how many chips at most."),

  "prompt:agent.MOE_ROLE": p("Research", "Read on every research turn: Moe's brief."),
  "prompt:agent.STORYLINE": p(
    "Research",
    "Read on every research turn: agree the storyline of a large simpledoc, deck or model before writing it."
  ),
  "prompt:agent.MOE_REACH": p(
    "Research",
    "Read on every research turn: what Moe may do (files and filing only when asked)."
  ),
  "prompt:agent.PLATFORM_RULES": p(
    "Research",
    "Read on every research turn: the evidence and citation rules."
  ),
  "prompt:agent.CITE_ORIGIN": p(
    "Research",
    "Read on every research turn: cite whoever published a figure, not a page that repeats it."
  ),
  "prompt:tools.SPECS": p("Research", "Read on every research turn: what each research tool does."),
  "prompt:help.LINES": p(
    "Research",
    "Read when Moe opens a help page: the line naming the page, and what he hears for a page that isn't there."
  ),

  "prompt:check.JUDGE_SYSTEM": p(
    "Checks",
    "Read by the citation check after an answer: does each cited passage support its claim?"
  ),
  "prompt:check.QUOTING_NOTE": p(
    "Checks",
    "Read by the citation check after an answer: how a quoted figure is matched."
  ),

  "skill:report/writing-standard/SKILL.md": p(
    "Simpledocs",
    "Shows up in every simpledoc part Moe writes."
  ),
  "prompt:put-in-report.SPEC": p(
    "Simpledocs",
    "Read on every research turn: what the filing tool does and takes."
  ),
  "prompt:update.PLANNER_SYSTEM": p(
    "Simpledocs",
    "Read when Moe updates a simpledoc: plans what changes."
  ),
  "prompt:update.FILING_PLANNER_SYSTEM": p(
    "Simpledocs",
    "Read when the analyst asks Moe to file: picks the part and the change."
  ),
  "prompt:update.WRITER_SYSTEM": p(
    "Simpledocs",
    "Read by each writer that writes a simpledoc part."
  ),
  "prompt:update.TASK": p("Simpledocs", "Read by the writers: the task for each kind of change."),
  "setting:budget.report_ceiling_cents": p(
    "Simpledocs",
    "Shows up in every simpledoc. Once a simpledoc has cost us this much, Moe plans no new research for it and finishes with what it has."
  ),
  "setting:budget.casual.report_allowance_cents": p(
    "Simpledocs",
    "Sizes each casual turn's share of what a simpledoc is planned to cost."
  ),
  "setting:budget.serious.report_allowance_cents": p(
    "Simpledocs",
    "Sizes each serious turn's share of what a simpledoc is planned to cost."
  ),
  "setting:budget.casual.turns_per_report": p(
    "Simpledocs",
    "Sizes each casual turn's share of what a simpledoc is planned to cost."
  ),
  "setting:budget.serious.turns_per_report": p(
    "Simpledocs",
    "Sizes each serious turn's share of what a simpledoc is planned to cost."
  ),
  "setting:budget.turn_boundary_pct": p(
    "Simpledocs",
    "Applies on every research turn: past this share of its allowance, Moe starts no new round."
  ),

  "skill:design/reading-standard/SKILL.md": p(
    "Decks",
    "Shows up in every deck: read in every slide call."
  ),
  "skill:design/theme/SKILL.md": p(
    "Decks",
    "Shows up in every deck: the colours and font of every slide. Code reads it; no model does."
  ),
  "prompt:slides.SECTION_ROLE": p(
    "Decks",
    "Shows up in every deck: plans each slide of the outline the analyst agreed."
  ),
  "prompt:slides.FILL_ROLE": p("Decks", "Shows up in every deck: writes each slide's words."),
  "prompt:slides.SKELETONS": p(
    "Decks",
    "Shows up in every deck: the menu of slide layouts. Read-only: it changes only with the layouts in code."
  ),
  "prompt:slides.SOWHAT_RULE": p(
    "Decks",
    "Shows up in every deck: the so-what line on each slide."
  ),
  "prompt:slides.SCOPE_RULE": p("Decks", "Shows up in every deck: what a slide may cover."),
  "prompt:slides.FACTS_KEY": p(
    "Decks",
    "Shows up in every deck: how a slide call reads its facts."
  ),
  "prompt:slides.FACTS_RULE": p("Decks", "Shows up in every deck: how a slide uses its facts."),
  "prompt:slides.SLIDE_RULES": p(
    "Decks",
    "Shows up in every deck: the first rules every slide follows."
  ),
  // C6: the design check (slide-maker/visual-review.ts, design-check.ts).
  "prompt:slides.DESIGN_REVIEW": p(
    "Decks",
    "Read on every deck as drawn: what the design check looks for on each page."
  ),
  "prompt:slides.DESIGN_CHECK": p(
    "Decks",
    "Read by Moe after a deck is made: what the design check found, fixed and left."
  ),

  "skill:file-maker/xlsx": p("Files", "Shows up in every Excel file: how the workbook is built."),
  "prompt:file-maker.ROLE": p("Files", "Read when Moe makes an Excel file: the maker's brief."),
  "prompt:file-maker.BOX_RULES": p(
    "Files",
    "Read when Moe makes an Excel file: what the sealed box that runs it allows."
  ),
  "prompt:make-file.SPEC": p(
    "Files",
    "Read on every research turn: what the make_file tool does and takes."
  ),
  "prompt:briefing.OPEN_OFFERS": p(
    "Files",
    "Read by Moe when a file offer is still open in the chat."
  ),
  "setting:jobs.stale_ms": p(
    "Files",
    "Applies to every file job: when a job that has gone quiet counts as stalled."
  ),

  "prompt:canvas.SPEC": p(
    "Canvas",
    "Read when the workspace has a canvas: what the canvas tools do and take."
  ),
  "setting:canvas.title_max_chars": p(
    "Canvas",
    "Shows up on the canvas: a block's title is cut to this length."
  ),

  "setting:quotes.history_chars": p(
    "Every turn",
    "Read by Moe on a follow-up: how much of an earlier quote it keeps."
  ),

  "rule:evalset.golden-conversations": p(
    "Bench",
    "Used only by the Bench's eval runs; no answer reads it."
  ),

  "rule:decks.SCORE_THRESHOLDS": p(
    "Bench",
    "Used only by the Bench's deck score rows; no answer reads it."
  ),
  "rule:slides.MESSAGE_BLOCKS": p(
    "Decks",
    "Read when a deck is made: which blocks fit each kind of point. A mismatch is a note on the job, never a failure."
  ),
  "rule:numbers.STYLES": p(
    "Checks",
    'Read whenever a number is read from a source or an answer: whether "139.500" is 139,500 or 139.5, and what "mil millones" is.'
  ),
  "rule:units": p(
    "Checks",
    'Read whenever a figure\'s unit is read or compared: "GW" and "gigawatts" are one unit, "Mt" a megatonne.'
  ),
  "prompt:bench.DECK_TITLES_JUDGE": p(
    "Bench",
    "Used only by the Bench's deck titles judge; no answer reads it."
  ),
  "prompt:bench.OUTLINE_TITLES_JUDGE": p(
    "Bench",
    "Used only by the Bench's outline titles judge; no answer reads it."
  ),
  "rule:evalset.decks-design": p(
    "Bench",
    "Used only by the Bench's eval runs; no answer reads it."
  ),
  "prompt:bench.DECK_LOOK_JUDGE": p(
    "Bench",
    "Used only by the Bench's deck look judge; no answer reads it."
  ),
};

/** Prefixes, longest first: whole families of keys that show up in one place. */
const PREFIX_PLACE: readonly [string, KeyPlace][] = [
  [
    "skill:slides/example-",
    p(
      "Decks",
      "Shows up on an HTML deck's slide whose plan names this example: the page it adapts."
    ),
  ],
  [
    "skill:design/block-",
    p("Decks", "Shows up on a slide that uses this block: how the block is filled."),
  ],
  [
    "setting:budget.",
    p(
      "Research",
      "Applies on every research turn: the most rounds, searches, reads and minutes for its depth and tier."
    ),
  ],
  ["setting:wf.", p("Workflows", "Applies to every workflow job.")],
  [
    "setting:founder_alerts.",
    p("Bench", "Emails the founder only (never an analyst): whether this kind of alert is sent."),
  ],
  [
    "prompt:wf.",
    p("Workflows", "Read by Moe when a workflow job's result comes back to the chat."),
  ],
  ["copy:wf.START_", p("Workflows", "Shows up on a workflow's Start card, before anything runs.")],
  [
    "copy:wf.SIGNOFF_",
    p("Workflows", "Shows up on a workflow's Start card, before anything runs."),
  ],
  ["copy:wf.BUSY", p("Workflows", "Shows up when a workflow job can't start.")],
  ["copy:wf.LIMIT_", p("Workflows", "Shows up when a workflow job can't start.")],
  ["copy:wf.", p("Workflows", "Shows up on a workflow job's progress card in the chat.")],
  // S6: the looks (Decks › Looks): a deck's palette and kit, added many at a time in the Bench's Looks studio.
  [
    "slides:look/",
    p(
      "Decks",
      "Looks: a deck's colours and kit, offered to the analyst when published and not a draft, and drawn on every slide of a deck made in it."
    ),
  ],
  // G2: the simpleslides catalogue (deck types, sections, pieces, examples and the kit).
  [
    "slides:",
    p(
      "Decks",
      "Read by every HTML deck: its deck types, sections, slide pieces, examples and kit."
    ),
  ],
  ["workflow:", p("Workflows", "Runs when Moe picks this workflow for an ask.")],
  [
    "library:",
    p(
      "Workflows",
      "Read by a workflow helper that names this research skill, or picks it by its when-to-use line."
    ),
  ],
];

/**
 * Where `key` shows up: its exact place, else its family's, else (a model pick) its role's, else its quick-win node's.
 * Null when none is known.
 */
export function keyPlace(key: string, node?: string): KeyPlace | null {
  const exact = KEY_PLACE[key];
  if (exact) return exact;
  const model = /^model:([a-z_]+)\.(casual|serious)$/.exec(key);
  if (model && MODEL_ROLE_WHERE[model[1]!])
    return p("Models", `${MODEL_ROLE_WHERE[model[1]!]}, on the ${model[2]} tier.`);
  if (node && NODE_PLACE[node])
    // A model pick shows with the models, saying where its node's work shows up.
    return key.startsWith("model:") ? p("Models", NODE_PLACE[node]!.where) : NODE_PLACE[node]!;
  for (const [prefix, place] of PREFIX_PLACE) if (key.startsWith(prefix)) return place;
  return null;
}
