/**
 * Quick-win keys for the files area (meta.ts): the slide maker. The ceiling and the offer's note (document-agents/pptx.ts;
 * a deck's count is its outline's rows plus the cover, decks S2), the slide prompts' framing lines and the maker's limits
 * (slide-maker/prompts.ts, make.ts), the cover kicker and the calculated-figures source line, the checks' tolerance and
 * word lists (slide-maker/checks.ts, claims.ts, mend.ts), and the Word file's minimum (document-agents/docx.ts).
 *
 * Split brains kept as they are (reported, not fixed): `setting:slides.headline_words` is the code's last cut for an
 * outline title too long for its slide's two lines; the word counts in
 * `prompt:slides.SKELETON_FIELDS` are what the design library's checker enforces in code.
 */
import { SLIDES_CHANGE_LINES_DEFAULT } from "../../simpleslides.js";
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const PPTX = `${API}/document-agents/pptx.ts`;
const MAKE = `${API}/slide-maker/make.ts`;
const PROMPTS = `${API}/slide-maker/prompts.ts`;
const CHECKS = `${API}/slide-maker/checks.ts`;
const CLAIMS = `${API}/slide-maker/claims.ts`;
const MEND = `${API}/slide-maker/mend.ts`;
const DOCX = `${API}/document-agents/docx.ts`;
const EDIT = `${API}/slide-maker/edit.ts`;
const DECK_EDIT = `${API}/document-agents/deck-edit.ts`;
const SIMPLESLIDES = `${API}/simpleslides/words.ts`;
const SIMPLESLIDES_SWITCH = `${API}/simpleslides/switch.ts`;
const SIMPLESLIDES_PICTURES = `${API}/simpleslides/pictures.ts`;
const SIMPLESLIDES_CHANGE = `${API}/simpleslides/change-lines.ts`;
const SIMPLESLIDES_HINTS = `${API}/simpleslides/hints.ts`;
const AGENT = `${API}/moe-next/agent.ts`;
const PUT_ROUTE = `${API}/routes/moe/put-in-report.ts`;
const BRIEF_PAGES = `${API}/document-agents/brief-pages.ts`;

/** The placeholders each entry holds: the contract keeps them through an edit. */
const placeholdersOf = (text: string): string[] => [
  ...new Set([...text.matchAll(/\{\{([A-Za-z0-9_]+)\}\}/g)].map((m) => m[1]!)),
];

export const SLOTS: readonly QwSlot[] = [
  // job.offer
  {
    node: "job.offer",
    id: "config:slide-count",
    kind: "config",
    label: "The most slides a set holds",
    path: PPTX,
    anchor: "setting:slides.max_slides",
  },
  {
    node: "job.offer",
    id: "copy:slide-notes",
    kind: "copy",
    label: "The offer's line when the ask is over the most a set holds",
    path: PPTX,
    anchor: "copy:slides.LIMIT_NOTE",
  },
  // job.pptx
  {
    node: "job.pptx",
    id: "prompt:outline-lines",
    kind: "prompt",
    label: "The planning call's outline lines (the rows, which rows it plans, the summary row)",
    path: PROMPTS,
    anchor: "prompt:slides.OUTLINE_LINES",
  },
  {
    node: "job.pptx",
    id: "prompt:head-lines",
    kind: "prompt",
    label: "The title, question and reader lines every slide call opens with",
    path: PROMPTS,
    anchor: "prompt:slides.HEAD_LINES",
  },
  {
    node: "job.pptx",
    id: "prompt:fill-words",
    kind: "prompt",
    label: "The fill's word counts, by skeleton",
    path: PROMPTS,
    anchor: "prompt:slides.SKELETON_FIELDS",
  },
  {
    node: "job.pptx",
    id: "prompt:fill-lines",
    kind: "prompt",
    label: "The fill's headline, edit and other-slides lines",
    path: PROMPTS,
    anchor: "prompt:slides.FILL_LINES",
  },
  {
    node: "job.pptx",
    id: "config:per-call",
    kind: "config",
    label: "Most slides one planning call plans",
    path: PROMPTS,
    anchor: "setting:slides.max_slides_per_call",
  },
  {
    node: "job.pptx",
    id: "config:limits",
    kind: "config",
    label: "Fix rounds, calls at once, reading and output allowances",
    path: MAKE,
    anchor: "setting:slides.max_rounds",
  },
  {
    node: "job.pptx",
    id: "config:time",
    kind: "config",
    label: "How long a set may take",
    path: MAKE,
    anchor: "setting:slides.time_cap_ms",
  },
  {
    node: "job.pptx",
    id: "config:headline",
    kind: "config",
    label: "Words a title too long for its slide is cut to, when no clause of it fits",
    path: MAKE,
    anchor: "setting:slides.headline_words",
  },
  {
    node: "job.pptx",
    id: "copy:cover",
    kind: "copy",
    label: "The cover's kicker",
    path: MAKE,
    anchor: "copy:slides.COVER_KICKER",
  },
  {
    node: "job.pptx",
    id: "copy:source-line",
    kind: "copy",
    label: "The source line's words for figures code worked out",
    path: CHECKS,
    anchor: "copy:slides.CALC_SOURCE_LINE",
  },
  // job.pptx.checks
  {
    node: "job.pptx.checks",
    id: "config:figure-checks",
    kind: "config",
    label: "When two figures are the same, and what states a total",
    path: CHECKS,
    anchor: "setting:slides.figure_tolerance_bp",
  },
  {
    node: "job.pptx.checks",
    id: "config:claim-words",
    kind: "config",
    label: "Units that change a value; words too common to name a figure",
    path: CLAIMS,
    anchor: "rule:slides.VALUE_UNITS",
  },
  {
    node: "job.pptx.checks",
    id: "config:mend",
    kind: "config",
    label: "How hard code shortens a slide before handing it back",
    path: MEND,
    anchor: "setting:slides.mend_passes",
  },
  // job.pptx: a deck changed in place (decks S4)
  {
    node: "job.pptx",
    id: "prompt:edit-lines",
    kind: "prompt",
    label:
      "How a change starts from the slide's words in the file, what a new slide is for, and how a slide whose layout is the analyst's changes by its words alone",
    path: EDIT,
    anchor: "prompt:slides.EDIT_FROM_FILE",
  },
  {
    node: "job.pptx",
    id: "copy:edited-line",
    kind: "copy",
    label: "The change card's line once the deck is changed",
    path: DECK_EDIT,
    anchor: "copy:slides.EDITED_LINE",
  },
  {
    node: "job.pptx",
    id: "copy:edit-declined",
    kind: "copy",
    label: "The change card's reason when a figure the change asks for never landed on the slide",
    path: EDIT,
    anchor: "copy:slides.EDIT_FIGURE_NOT_SHOWN",
  },
  // job.pptx: simpleslides (slice 1), the deck made as HTML pages
  {
    node: "job.pptx",
    id: "config:simpleslides",
    kind: "config",
    label:
      "Decks made as HTML pages (simpleslides) instead of a PPTX file, and their output allowance",
    path: SIMPLESLIDES_SWITCH,
    anchor: "setting:slides.simpleslides",
  },
  // Slides with pictures (23 Nov): whether Moe may draw a deck's pictures, and how many.
  {
    node: "job.pptx",
    id: "config:simpleslides-pictures",
    kind: "config",
    label:
      "Pictures on slides: whether Moe may draw a deck's pictures (and the analyst add them by hand), and how many a deck may ask for",
    path: SIMPLESLIDES_PICTURES,
    anchor: "setting:slides.pictures.enabled",
  },
  {
    node: "job.pptx",
    id: "config:simpleslides-hints",
    kind: "config",
    label:
      "What code notices in a simpleslides page's words and space and cannot prove: hints for the reviewer, never a rewrite on their own (the trigger lists and thresholds)",
    path: SIMPLESLIDES_HINTS,
    anchor: "rule:slides.QUALIFIERS",
  },
  {
    node: "job.pptx",
    id: "prompt:simpleslides",
    kind: "prompt",
    label: "How a simpleslides page is designed: density, composition, one exhibit, the colours",
    path: SIMPLESLIDES,
    anchor: "prompt:slides.WRITE",
  },
  {
    node: "job.pptx",
    id: "copy:simpleslides",
    kind: "copy",
    label: "A simpleslides deck's steps, progress and result line",
    path: SIMPLESLIDES,
    anchor: "copy:slides.BUILD_LINES",
  },
  {
    node: "job.pptx",
    id: "copy:simpleslides-change",
    kind: "copy",
    label: "What a simpleslides deck says when it is changed after it was made",
    path: SIMPLESLIDES_CHANGE,
    anchor: "copy:slides.CHANGE_LINES",
  },
  // job.docx
  {
    node: "job.docx",
    id: "config:min-words",
    kind: "config",
    label: "Words a simpledoc needs before a DOCX file is offered",
    path: DOCX,
    anchor: "setting:docx.min_words",
  },
  // 28 Nov (PRD 3.5.19): a brief asked in pages.
  {
    node: "job.docx",
    id: "config:page-words",
    kind: "config",
    label: "Words a page of a DOCX brief holds, for a length asked in pages",
    path: BRIEF_PAGES,
    anchor: "setting:docx.page_words",
  },
  // 28 Nov (PRD 3.5.2): the storyline first, for anything large.
  {
    node: "skill.role",
    id: "prompt:storyline",
    kind: "prompt",
    label: "Storyline first: who it is for, the parts and their points, before anything is written",
    path: AGENT,
    anchor: "prompt:agent.STORYLINE",
  },
  // 28 Nov (PRD 3.5.18): the analyst's own contents list, kept as written.
  {
    node: "tool.put_in_report",
    id: "prompt:own-contents",
    kind: "prompt",
    label: "What Moe hears when its headings are not the analyst's own contents list",
    path: PUT_ROUTE,
    anchor: "prompt:put-in-report.OWN_CONTENTS",
  },
];

const count = at("job.offer", "config:slide-count");
const limits = at("job.pptx", "config:limits");
const time = at("job.pptx", "config:time");
const figureChecks = at("job.pptx.checks", "config:figure-checks");
const claimWords = at("job.pptx.checks", "config:claim-words");

export const KEYS: readonly QwKey[] = [
  // ── job.offer: the counts (document-agents/pptx.ts) ──
  count.num("slides.max_slides", "The most slides in one set", 10, 40),
  count.num(
    "slides.min_report_words",
    "Words a simpledoc needs before a slide of its slides is changed",
    1,
    300
  ),
  // ── job.offer: the notes ──
  at("job.offer", "copy:slide-notes").copy(
    "slides.LIMIT_NOTE",
    "The offer's line when the analyst asks for more than a set holds",
    {
      placeholders: ["max"],
    }
  ),
  // ── job.offer: a deck's outline card (decks S2, document-agents/deck-material.ts and pptx.ts) ──
  at("job.offer", "copy:slide-notes").copyTable(
    "slides.OUTLINE_FROM",
    "An outline row's line: what the slide is made from",
    {
      entries: {
        lead: ["items"],
        answer: ["heading"],
        answer_plain: ["n"],
        answer_this: [],
        part: ["title"],
        file: ["name"],
        joiner: [],
        nothing: [],
      },
    }
  ),
  at("job.offer", "copy:slide-notes").copyTable(
    "slides.OUTLINE_FLAG",
    "An outline row with nothing behind it yet",
    { entries: { empty: [], missing: ["missing"], unsourced: ["missing"], unread: ["missing"] } }
  ),
  // Phase 1 S6 (document-agents/row-material.ts): a row whose material has figures and whose title names none.
  at("job.offer", "copy:slide-notes").copyTable(
    "slides.OUTLINE_NOTE",
    "An outline row's quiet note, in the analyst's words: its material has figures, its title names none; a title figure its sources don't give (Make puts theirs in its place or takes it out), one code can't check, or a title too long for a slide (never holds Make slides)",
    {
      entries: {
        figures: [],
        missing: ["figures", "it"],
        unread: ["figures", "it"],
        long: [],
      },
    }
  ),
  // 23 Nov (document-agents/row-material.ts): research wrote a title or the one sentence other than the one signed off.
  at("job.offer", "copy:slide-notes").copyTable(
    "slides.SIGNED_OFF",
    "The researched card keeps the storyline the analyst signed off: a row's or the one sentence's suggested wording, shown on the card",
    {
      entries: {
        row: ["title"],
        thesis: ["thesis"],
      },
    }
  ),
  at("job.offer", "copy:slide-notes").copyTable(
    "slides.CHANGE_FLAG",
    "A change card's new slide with nothing behind it yet",
    { entries: { empty: [], missing: ["missing"], unsourced: ["missing"], unread: ["missing"] } }
  ),
  at("job.offer", "copy:slide-notes").copy(
    "slides.CHANGES_CUT",
    "The change card's line when more changes were asked than one card holds",
    { placeholders: ["max"] }
  ),
  at("job.offer", "copy:slide-notes").copyTable(
    "slides.DECK_LINES",
    "A deck that lost what it is made from between Start and the build",
    { entries: { nothing: [], row: ["n"], add: ["n"] } }
  ),

  // ── job.pptx: prompts (slide-maker/prompts.ts) ──
  at("job.pptx", "prompt:outline-lines").promptTable(
    "slides.OUTLINE_LINES",
    "The planning call's lines: the agreed outline, one row, the kind of point a row makes, the rows this call plans, the summary row",
    {
      entries: {
        outline: [],
        row: ["n", "title", "sources"],
        message: ["message"],
        yours: ["first", "last", "count"],
        summary: [],
      },
    }
  ),
  at("job.pptx", "prompt:head-lines").promptTable(
    "slides.HEAD_LINES",
    "The lines every slide call opens with (each only when it has a value)",
    { entries: { title: ["title"], question: ["question"], reader: ["reader"] } }
  ),
  at("job.pptx", "prompt:fill-words").promptTable(
    "slides.SKELETON_FIELDS",
    "What a fill writes beside its block, by skeleton (the checker's counts are code)",
    { entries: { panel: [], full: [], two: [], summary: [] } }
  ),
  at("job.pptx", "prompt:fill-lines").promptTable(
    "slides.FILL_LINES",
    "The fill's headline line, the analyst's change, and the other slides' heading",
    { entries: { keep_headline: [], edit: ["edit"], others: [] } }
  ),
  at("job.pptx", "config:per-call").num(
    "slides.max_slides_per_call",
    "No call plans more slides than this; a longer outline is planned in runs of rows",
    5,
    20
  ),
  // ── job.pptx: the maker's limits (slide-maker/make.ts) ──
  limits.num("slides.max_rounds", "Fix rounds after the first fill", 1, 5),
  limits.num("slides.parallel", "Calls in flight at once", 1, 24),
  limits.num(
    "slides.digest_chars",
    "Characters of facts a planning call reads",
    20_000,
    100_000,
    1_000
  ),
  limits.num("slides.render_batch", "Pages per render and review batch", 1, 20),
  limits.num(
    "slides.reasoning_room",
    "A reasoning model's output allowance, in times a slide's",
    1,
    8
  ),
  limits.num("slides.section_tokens", "Output tokens of a planning call", 1_000, 8_000, 100),
  limits.num("slides.fill_tokens", "Output tokens of a slide's fill or fix", 1_000, 6_000, 100),
  time.num(
    "slides.time_cap_ms",
    "Time a set may take before fixing stops (ms, plus the time a slide)",
    30_000,
    600_000,
    1_000
  ),
  time.num("slides.time_per_slide_ms", "Time added for each slide (ms)", 1_000, 30_000, 500),
  time.num(
    "slides.hard_stop_ms",
    "Past the cap by this much no call is made (ms)",
    30_000,
    600_000,
    1_000
  ),
  at("job.pptx", "config:headline").num(
    "slides.headline_words",
    "Words a title too long for its slide's two lines is cut to, when no clause of it fits (a title that fits is built as written)",
    8,
    30
  ),
  at("job.pptx", "copy:cover").copyTable("slides.COVER_KICKER", "The cover's kicker", {
    entries: { reader: ["reader"], none: [] },
    maxChars: 160,
  }),
  at("job.pptx", "copy:source-line").copy(
    "slides.CALC_SOURCE_LINE",
    "Said after the sources when a slide shows a figure code worked out"
  ),

  // ── job.pptx.checks ──
  figureChecks.num(
    "slides.figure_tolerance_bp",
    "Two figures differ when they are more than this far apart (hundredths of a per cent)",
    10,
    500,
    10
  ),
  figureChecks.rule("slides.TOTAL", "Words that say a passage states a total", {
    form: "regex",
    flags: "i",
    match: [
      "The total reached 40",
      "it totalled 12",
      "altogether 9 firms",
      "in all, 40",
      "combined sales",
    ],
    miss: ["The market grew", "totally different"],
  }),
  claimWords.rule(
    "slides.VALUE_UNITS",
    "Units that change a value (a fact's unit is checked only for these)",
    {
      form: "lines",
      test: "word",
      match: ["%", "USD", "million", "crore", "pp"],
      miss: ["cars", "vehicles", "stores"],
    }
  ),
  claimWords.rule("slides.GENERIC", "Words too common to say which figure a comparison is about", {
    form: "lines",
    test: "word",
    match: ["growth", "share", "the"],
    miss: ["exports", "Nespresso", "discounters"],
  }),
  at("job.pptx.checks", "config:mend").num(
    "slides.mend_passes",
    "Times code shortens an over-long text before the slide goes back to the model",
    1,
    30
  ),

  // ── job.pptx: simpleslides (slice 1, simpleslides/make.ts) ──
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.simpleslides",
      "A new deck from its outline is made as HTML pages (simpleslides), not a PPTX file",
      0,
      1
    ),
    choices: ["Off", "On"],
  },
  at("job.pptx", "config:simpleslides").num(
    "slides.simpleslides_tokens",
    "Output tokens of one simpleslides page's call (its HTML, charts and facts)",
    2_000,
    16_000,
    500
  ),
  // simpleslides (17 Nov): the editor, after the pages are written and before the look; and how long a deck takes.
  at("job.pptx", "config:simpleslides").num(
    "slides.edit.casual",
    "Whether an HTML deck's editor tightens its wording, casual tier (1 on, 0 off)",
    0,
    1
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.edit.serious",
    "Whether an HTML deck's editor tightens its wording, serious tier (1 on, 0 off)",
    0,
    1
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.edit_tokens",
    "Output tokens of one call of an HTML deck's editor (the words of the pages it is given)",
    2_000,
    32_000,
    500
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.edit_batch",
    "Pages one call of an HTML deck's editor takes (a longer deck goes in several calls at once)",
    4,
    40
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.expect_per_slide_ms",
    "About how long an HTML deck takes per slide, the cover included, for the card's time left (ms; never a limit)",
    10_000,
    180_000,
    5_000
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.change_base_ms",
    "About how long any HTML deck change takes before its slides, for its card before three changes have finished (ms; never a limit)",
    5_000,
    600_000,
    5_000
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.change_per_slide_ms",
    "About how long an HTML deck change takes per slide it writes, for its card before three changes have finished (ms; never a limit)",
    5_000,
    180_000,
    5_000
  ),
  {
    ...at("job.pptx", "config:simpleslides-pictures").num(
      "slides.pictures.enabled",
      "Pictures on slides: Moe may draw a deck's pictures and the analyst may add them (1), or not (0)",
      0,
      1
    ),
    choices: ["Off", "On"],
  },
  at("job.pptx", "config:simpleslides-pictures").num(
    "slides.pictures.max_per_deck",
    "The most pictures Moe draws for one deck, the cover's included (each at the image settings' quality and price cap)",
    0,
    8
  ),
  at("job.pptx", "prompt:simpleslides").prompt(
    "slides.PICTURE",
    "What Moe's picture call is asked to draw for a slide: the plan's one line, then the house style (no text, no figures, no logos)",
    { placeholders: ["what"] }
  ),
  at("job.pptx", "prompt:simpleslides").prompt(
    "slides.EDIT",
    "An HTML deck's editor: tightens titles and text into plain analyst English, removes machine-writing patterns; keeps every token, every piece, the meaning and the length (code checks each slide)"
  ),
  // 28 Nov (live walk S6): the editor's line for slides whose title the analyst wrote themselves.
  at("job.pptx", "prompt:simpleslides").prompt(
    "slides.EDIT_OWN_TITLE",
    "An HTML deck's editor, before its slides: a slide whose title the analyst wrote themselves keeps that title as it is"
  ),
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.early_open",
      "A new HTML deck opens as soon as its slides are written, its editing and review finishing behind it (1), or only when all is done (0)",
      0,
      1
    ),
    choices: ["Off", "On"],
  },
  // simpleslides step B (16 Nov): plan first, then write in order from the example slides.
  at("job.pptx", "config:simpleslides").num(
    "slides.batch_size",
    "Pages of an HTML deck written at once, after the first batch (the cover and two slides)",
    1,
    6
  ),
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.effort_write",
      "How hard an HTML deck's writer thinks on each page (and its fix round)",
      1,
      3
    ),
    choices: ["Low", "Medium", "High"],
  },
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.effort_plan",
      "How hard an HTML deck's planner thinks",
      1,
      3
    ),
    choices: ["Low", "Medium", "High"],
  },
  // 3.5.1: every role's effort is the Bench's; the reviewer's and the editor's ask none until set (the call as before).
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.effort_look",
      "How hard an HTML deck's reviewer thinks over the drawn slides (and when it looks again)",
      0,
      3
    ),
    choices: ["The host's own", "Low", "Medium", "High"],
  },
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.effort_edit",
      "How hard an HTML deck's editor thinks over the slides' words",
      0,
      3
    ),
    choices: ["The host's own", "Low", "Medium", "High"],
  },
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.simpleslides_time_base_ms",
      "Time an HTML deck may take before its pages, for the plan and the first batch (ms)",
      60_000,
      1_200_000,
      10_000
    ),
  },
  at("job.pptx", "config:simpleslides").num(
    "slides.simpleslides_time_per_page_ms",
    "Time added for each page of an HTML deck (ms)",
    10_000,
    300_000,
    5_000
  ),
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.simpleslides_cap_cents.casual",
      "The most a 10-slide HTML deck may cost us, casual tier (a deck's cap is sized from it)",
      25,
      400
    ),
    unit: "cents",
  },
  {
    ...at("job.pptx", "config:simpleslides").num(
      "slides.simpleslides_cap_cents.serious",
      "The most a 10-slide HTML deck may cost us, serious tier (a deck's cap is sized from it)",
      25,
      400
    ),
    unit: "cents",
  },
  at("job.pptx", "config:simpleslides").num(
    "slides.plan_tokens",
    "Output tokens of an HTML deck's planning call",
    2_000,
    16_000,
    500
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.plan_digest_chars",
    "Characters of facts an HTML deck's planning call reads",
    4_000,
    60_000,
    1_000
  ),
  // simpleslides step D (16 Nov): look at every page as drawn, fix only the failing ones, keep the better version.
  at("job.pptx", "config:simpleslides").num(
    "slides.fix_rounds.casual",
    "Fix rounds after an HTML deck's look, casual tier (0: look only)",
    0,
    4
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.fix_rounds.serious",
    "Fix rounds after an HTML deck's look, serious tier (0: look only)",
    0,
    4
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.look_tokens",
    "Output tokens of an HTML deck's look (its verdict and issues for every page)",
    2_000,
    16_000,
    500
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.look_time_ms",
    "Time an HTML deck's look and its fix rounds may take after the pages are written (ms)",
    60_000,
    1_200_000,
    10_000
  ),
  at("job.pptx", "prompt:simpleslides").prompt(
    "slides.LOOK_REVIEW",
    "What an HTML deck's look checks on the drawn pages: each title proved, figures read right, the deck agrees with itself, the brief answered, nothing unfinished, no word stronger than its facts; severity and owner",
    { placeholders: ["deck_look"] }
  ),
  at("job.pptx", "prompt:simpleslides").promptTable(
    "slides.LOOK_LINES",
    "An HTML deck's look's lines (the brief, the plan, the deck as text, code's measures) and the fixer's lines (its lead, the issues, the picture)",
    {
      entries: {
        brief: ["brief"],
        count: ["n"],
        // 28 Nov (3.5.8/3.5.10): the deck's one sentence, as its cover draws it.
        sentence: ["sentence"],
        plan: [],
        plan_row: ["n", "job", "claim", "exhibit"],
        deck: [],
        slide: ["n", "title", "figures", "source", "measures"],
        figure: ["ref", "written", "sentence"],
        no_figures: [],
        shown: ["pages"],
        picture: ["n"],
        fill_pct: ["pct"],
        band: ["px", "pct"],
        hollow: ["pct"],
        scale: ["scale"],
        over: [],
        wide: ["n"],
        hard: ["list"],
        notes: ["list"],
        fix_lead: [],
        fix_issue: ["severity", "what", "fix"],
        fix_remove: ["refs"],
        fix_measures: ["measures"],
        fix_picture: [],
        deck_issue: ["what", "slides"],
        brief_what: ["point"],
        brief_fix: [],
        hard_fix: [],
        check_fix: [],
      },
    }
  ),
  // simpleslides G1 (18 Nov): what code cannot prove is a hint for the reviewer; its triggers and thresholds, today's.
  at("job.pptx", "config:simpleslides-hints").rule(
    "slides.QUALIFIERS",
    "Words that qualify a figure: a label or kicker left on one is a hint",
    {
      form: "lines",
      test: "word",
      match: ["nearly", "up to", "more than"],
      miss: ["China", "2030 mid case", "Announced investment"],
    }
  ),
  at("job.pptx", "config:simpleslides-hints").rule(
    "slides.JOINING",
    "Words a block cut from a sentence starts on (lower case, as written): a hint",
    {
      form: "lines",
      test: "word",
      match: ["of NMC cathodes", "and the rest"],
      miss: ["China's share", "Market size"],
    }
  ),
  at("job.pptx", "config:simpleslides-hints").rule(
    "slides.VAGUE_LABELS",
    "Chart labels that name no period, place or case (the whole label): a hint",
    {
      form: "lines",
      test: "word",
      match: ["Comparison baseline", "Other", "Previous"],
      miss: ["H1 2024", "2030 mid case", "Germany"],
    }
  ),
  at("job.pptx", "config:simpleslides-hints").rule(
    "slides.NOT_COUNTED",
    "Plural words that name an amount, not a thing counted (a chart title of counts made of these is a hint)",
    {
      form: "lines",
      test: "word",
      match: ["sales", "prices", "emissions"],
      miss: ["registrations", "homes", "projects"],
    }
  ),
  at("job.pptx", "config:simpleslides-hints").rule(
    "slides.DURATION_UNITS",
    "Units of time a figure is counted in (plural, lower case; the singular is the same unit): a chart whose figures the facts give in one of these names it in its title or labels (a check)",
    {
      form: "lines",
      test: "word",
      match: ["weeks", "days", "months"],
      miss: ["jobs", "patients"],
    }
  ),
  at("job.pptx", "config:simpleslides-hints").rule(
    "slides.TITLE_COUNTS",
    "A chart title that says what its plain counts count",
    {
      form: "regex",
      flags: "i",
      match: ["Heat pump sales, units sold", "Number of projects", "Sales (units)"],
      miss: ["Heat pump sales", "Grid capacity"],
    }
  ),
  at("job.pptx", "config:simpleslides-hints").rule(
    "slides.META",
    "Words about the deck, the data or another slide rather than the subject: a hint",
    {
      form: "regex",
      flags: "i",
      match: [
        "the prior slide's baseline",
        "Do not infer a capacity decline",
        "the source does not date this snapshot",
      ],
      miss: ["Prices fell in 2024", "Sales slid in the quarter"],
    }
  ),
  at("job.pptx", "config:simpleslides-hints").rule(
    "slides.PROCESS_NOTES",
    "A process note (a claim still to be checked before use): Make flags it on a slide for the fix round, and never drops it",
    {
      form: "regex",
      flags: "i",
      match: [
        "The government's future annual ambition needs confirmation before it can anchor a demand forecast",
        "note that the cited sources do not substantiate the government's stated aim",
        "The 2030 target is still to be confirmed",
        "Figures not yet verified",
        "The figure needs confirmation before it can be used in the forecast",
        "The figure for 2030 is still to be confirmed",
        "The 2030 target, which is still to be confirmed",
        "Market size is still to be confirmed",
        "Growth rate not yet verified",
        "Chart of growth rate, not yet verified",
        "The 2030 target, still to be confirmed.",
        "The 2030 figure (still to be confirmed)",
        "Growth rate for Q3 not yet verified",
        "Market size in 2030 is still to be confirmed",
        "The 2030 target still needs to be confirmed",
        "these sources do not substantiate the stated aim",
        "Column chart of installs (unconfirmed figure)",
      ],
      // A slide's own subject is never a note (review of the fact-library PR: regulation, fraud, medicine, engineering).
      miss: [
        "Confirm that slot reuse increases usable capacity",
        "Installations rose in 2025",
        "Hydrogen must be purified before use in fuel cells",
        "All installers have to be verified by MCS before they can claim the grant",
        "Every new account needs verification before its first payment",
        "The diagnosis was not confirmed in 40% of suspected cases",
        "The ASA found the claims were not substantiated",
        "Unverified accounts made up 12% of fraud losses",
        "Delivery date TBC",
        "Applicants' identities are still to be verified by the Home Office",
        "Every transaction needs verification before it can be settled",
        "The new drug's efficacy has not yet been confirmed in trials",
        "Open sources do not substantiate claims of a cover-up",
        "Unconfirmed estimates put the death toll at 200",
        "Unconfirmed figure puts the toll at 200",
        "The cause of the outage has not yet been confirmed.",
        "The species has not yet been confirmed as extinct",
        "The result remains to be confirmed experimentally",
        "Each part needs checking before it can be used in flight",
        "Donor blood needs to be checked before it can be used for transfusion",
        "These sources do not substantiate the minister's claim",
        "Fraud claims are yet to be verified by investigators",
        "Trial data have not yet been verified by the regulator",
        "New emissions targets to be confirmed at COP31",
        "Full-year figures to be confirmed at the March results",
        "Its market share grew to 12%, though the acquisition is not yet confirmed.",
        "The forecast assumes a merger that is not yet confirmed.",
        "Data centres in Slough, whose planning approval is yet to be confirmed.",
        "Data from the pilot, not yet verified, shows a 12% fall.",
        "Insurance claims need to be verified.",
        "Customer data needs to be verified.",
        "Tariff rates in the US are yet to be confirmed.",
      ],
    }
  ),
  at("job.pptx", "config:simpleslides-hints").num(
    "slides.title_words",
    "Words in an action title past which the reviewer hears a hint",
    5,
    40
  ),
  at("job.pptx", "config:simpleslides-hints").num(
    "slides.empty_band_pct",
    "An empty band across the body taller than this share of its box (per cent) is a hint",
    5,
    80
  ),
  at("job.pptx", "config:simpleslides-hints").num(
    "slides.thin_chart_points",
    "A chart drawn on fewer values than this is thin: a hint for the reviewer and a log line, never a round",
    2,
    12
  ),
  at("job.pptx", "config:simpleslides-hints").num(
    "slides.card_ink_pct",
    "A stretched card with words in less than this share of its height (per cent) is a hint",
    10,
    90
  ),
  at("job.pptx", "prompt:simpleslides").promptTable(
    "slides.LOOK_HINTS",
    "How code's hints (what it noticed and cannot prove) reach an HTML deck's reviewer, beside its measures",
    { entries: { hints: ["list"] } }
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.source_limit",
    "Sources a simpleslides page's foot names before \"+N more\" (the deck's Sources slide lists them all)",
    1,
    12
  ),
  at("job.pptx", "config:simpleslides").num(
    "slides.line_zero",
    "A simpleslides line chart's value axis starts at zero (1) or is cut round the data (0)",
    0,
    1
  ),
  at("job.pptx", "prompt:simpleslides").prompt(
    "slides.PLAN",
    "An HTML deck's planning call: one plan row per outline row (job, claim, refs, example, exhibit), and the cover's sentence",
    { placeholders: ["deck_storyline"] }
  ),
  // 3.5.16 (28 Nov): a long deck's section openers and summary, as the planner and the writer read them.
  at("job.pptx", "prompt:simpleslides").promptTable(
    "slides.LONG_DECK",
    "A long HTML deck's own pages: a section opener's and the summary's lines for the planner and the writer, and the summary's title",
    {
      entries: {
        summary_title: [],
        plan_opener: ["section", "count", "from", "to"],
        plan_summary: [],
        write_opener: ["section", "from", "to"],
        write_summary: [],
      },
    }
  ),
  at("job.pptx", "prompt:simpleslides").promptTable(
    "slides.PLAN_LINES",
    "An HTML deck's planning call's lines (the thesis, the outline, the facts, the example catalogue) and what code's check of the plan says back",
    {
      entries: {
        thesis: ["thesis"],
        outline: ["n"],
        row: ["n", "title", "sources"],
        row_none: ["n", "title"],
        // 28 Nov (live walk S6): a row titled by the analyst, and a thesis in their own words.
        own_row: [],
        thesis_own: ["thesis"],
        message: ["message"],
        // fix-chart-density-2: what a row's facts hold that code could chart (a fact, never an ask).
        holds: ["points", "measure", "period"],
        holds_many: ["n", "points", "measure", "period"],
        holds_unnamed: [],
        // fact-library (10 Dec): the deck's fact sheet in place of the digest, and the plan from the approved outline.
        sheet: [],
        sheet_rival: ["n", "ref", "written", "kept", "own"],
        sheet_none: ["n", "ref"],
        complete: [],
        facts: [],
        catalogue: [],
        example: ["name", "when", "words"],
        // Wave 1: an example that names the slide type it shows.
        example_typed: ["name", "type", "when", "words"],
        cover: [],
        cover_example: ["name", "why", "sentence"],
        fix: [],
        count: ["got", "want"],
        not_json: [],
        no_row: ["n"],
        bad_ref: ["n", "ref", "sources"],
        bad_example: ["n", "example"],
        cover_example_row: ["n", "example"],
        no_claim: ["n"],
        // Wave 1: a row's slide type or chart kind code does not know.
        bad_type: ["n", "type", "types"],
        bad_chart: ["n", "chart", "charts"],
        // 28 Nov (3.5.8): three rows in a row that look alike; (3.5.10) a figure that rivals one the answer states.
        look_alike: ["from", "mid", "to", "example"],
        look_alike_piece: ["from", "mid", "to", "piece", "layout"],
        rival_claim: ["n", "ref", "written", "said", "period", "own"],
        rival_cover: ["ref", "written", "said", "period", "own"],
        // G2: a deck type that shows the planner its sections, and what code's check says of a row's section and piece.
        deck_type: ["name", "when"],
        sections: [],
        section: ["id", "name", "question", "pieces"],
        pieces: [],
        piece: ["id", "name", "use_when"],
        section_fields: ["layouts"],
        bad_section: ["n", "section"],
        bad_piece: ["n", "piece", "section"],
        // Round 3: each piece's examples, a row's example that shows another piece, a section the type requires.
        piece_examples: ["examples"],
        bad_piece_example: ["n", "example", "shown", "piece", "examples"],
        no_piece_example: ["n", "piece", "example"],
        missing_section: ["n", "section"],
        // Pictures (23 Nov): offered while the Bench allows them; what code's check says of a row's picture.
        pictures: ["n", "examples"],
        bad_picture: ["n", "example", "examples"],
        too_many_pictures: ["got", "max"],
      },
    }
  ),
  at("job.pptx", "prompt:simpleslides").prompt(
    "slides.WRITE",
    "A simpleslides page's call: how it is designed (action title, density, one exhibit, colours, house classes), its JSON, the body's box and tags, the figure tokens, a chart's spec",
    { placeholders: ["w", "h", "deck_write"] }
  ),
  at("job.pptx", "prompt:simpleslides").promptTable(
    "slides.WRITE_LINES",
    "A simpleslides page call's lines: the outline, the plan, the slides already written, the slide it writes, its facts, its example, the fix round's lead",
    {
      entries: {
        outline: [],
        row: ["n", "title"],
        plan: [],
        plan_row: ["n", "job", "claim", "refs", "example", "exhibit"],
        // fact-library (10 Dec): each slide already written, one line (its title, its example, the figure it leads with).
        earlier_line: [],
        earlier_row: ["n", "title", "example", "lead"],
        earlier_none: [],
        earlier_title: ["n", "title"],
        // fact-library: the deck's fact sheet's legend (shared by every slide's call), and the slide's own rows.
        sheet: [],
        sheet_rows: [],
        sheet_row: ["token", "written", "label", "period", "source", "confidence"],
        // 28 Nov (3.5.8/3.5.10): the deck's one sentence, which every slide agrees with.
        sentence: ["sentence"],
        slide: ["n", "total", "title"],
        // 28 Nov (live walk S6): the slide's title is the analyst's own.
        own_title: ["title"],
        your_plan: ["job", "claim", "refs", "exhibit"],
        // fix-walk-1207 F: a changed page's plan row read as the plan before the change, and the analyst's ask.
        your_plan_asked: ["job", "claim", "refs", "exhibit"],
        asked_change: ["change"],
        // Wave 1: the chart kind the plan names for this slide.
        chart_kind: ["kind"],
        // fix-walk-1205: a pillars or process page: its items take icons (a page changed by asking: unless it asks otherwise).
        icons: ["type"],
        icons_asked: ["type"],
        // W2-A: a page the deck's Style frames in a rail, band or side panel: its body's box, and the panel's hero.
        box: ["frame", "w", "h"],
        rail: ["w", "h"],
        panel: ["w", "h"],
        // Round 3: the piece its plan row names, and what it reads when no example shows that piece.
        piece: ["name", "id", "shows", "use_when"],
        piece_no_example: ["renderer", "words"],
        message: ["message"],
        facts: [],
        none: [],
        example: ["name", "when", "words", "why", "label", "title", "html", "charts"],
        fix: [],
        // Pictures (23 Nov): the slot this slide's picture goes in, and what it shows.
        picture: ["id", "what"],
      },
    }
  ),
  at("job.pptx", "prompt:simpleslides").promptTable(
    "slides.WRITE_CHECKS",
    "What code's check on a simpleslides page says back to the model in the fix round",
    {
      entries: {
        where_title: [],
        where_body: [],
        where_chart: ["id"],
        typed: ["where", "text", "figures"],
        not_fact: ["where", "ref"],
        // fact-library (10 Dec): a working note, and the deck's fact sheet's check at save (fact-sheet.ts factCheck).
        process_note: ["where", "text"],
        sheet_rival: ["where", "ref", "written", "kept", "own"],
        sheet_none: ["where", "ref", "written"],
        sheet_worked: ["where", "op", "figures"],
        sheet_two: ["where", "op", "figures"],
        sheet_kind: ["where", "written", "said", "own"],
        sheet_word: ["where", "said"],
        other_source: ["where", "ref", "written", "source"],
        label: ["label"],
        title_long: ["n", "max"],
        no_chart: ["id"],
        // fix-charter-charts (A): the page draws no chart of the kind its plan row names.
        chart_kind_none: ["kind"],
        chart_kind_other: ["kind", "drawn"],
        chart_kind_one: ["kind"],
        chart_kind_many: ["kinds"],
        no_slot: ["id"],
        picture_unknown: ["id"],
        icon_unknown: ["names"],
        icon_unnamed: [],
        icon_token: [],
        icon_where: [],
        icon_alone: [],
        icons_some: [],
        chart_icons: ["where", "reason"],
        icons_bars_only: [],
        icons_names: [],
        icons_count: ["n", "bars"],
        icons_many: ["max"],
        chart_no_id: [],
        chart_type: ["where", "types"],
        chart_table: ["where"],
        chart_shape: ["where", "issue"],
        chart_words: ["where", "figures"],
        chart_unread: ["where", "type"],
        chart_room: ["where", "reason"],
        sign_stacked: ["where", "text"],
        sign_donut: ["where", "label", "text"],
        sign_waterfall_total: ["where", "label", "text"],
        sign_waterfall_up: ["where", "label", "text"],
        sign_waterfall_walk: ["where", "label"],
        sign_range: ["where", "label", "text"],
        sign_bubble: ["where", "label", "text"],
        sign_combo: ["where", "label", "text"],
        combo_one_measure: ["where", "line", "unit"],
        combo_line_rate: ["where", "line"],
        unit_wrong: ["where", "wrote", "token", "unit"],
        unit_extra: ["where", "wrote", "token", "written"],
        too_tall: ["h", "max"],
        too_empty: ["h", "pct", "min"],
        cards_hollow: ["pct", "min"],
        too_wide: ["n"],
        // W2-A: a Style's side panel holds the page's hero, its rail the hero and takeaway line.
        panel_no_hero: [],
        lift_tall: ["frame", "h", "max"],
        lift_panel: [],
        lift_rail: [],
        value_bare: ["token", "written"],
        // fix-walk-1207 D: a figure its table row gives a unit for, printed bare.
        unit_unstated: ["token", "written", "unit"],
        chart_range: ["where", "text"],
        // 28 Nov (3.5.8): two bars whose gap nothing on the slide names.
        gap_unnamed: ["where", "a", "b", "token"],
        // fix-chart-density-2: a thin chart (a hint) and a chart that names its figures' unit nowhere (a check).
        thin_chart: ["where", "n", "min"],
        thin_chart_mixed: ["where"],
        chart_unit_unstated: ["where", "unit"],
        value_word: ["text"],
        kicker_qualifier: ["text"],
        chart_label_qualifier: ["where", "label", "word"],
        chart_label_vague: ["where", "label"],
        chart_count: ["where", "title"],
        chart_units_mixed: ["where", "units"],
        chart_scale_step: ["where", "figures", "scale"],
        chart_unit_partial: ["where"],
        per_base: ["where", "ref", "said"],
        label_qualifier: ["where", "text", "word"],
        mid_sentence: ["where", "text"],
        unit_twice: ["where", "text"],
        source_marks: ["faults"],
        ids: ["where", "ids"],
        source_line: [],
        type_size: ["text", "size", "sizes"],
        type_family: ["text", "family", "families"],
        meta: ["where", "text"],
        not_json: [],
        not_envelope: ["issue"],
      },
    }
  ),
  at("job.pptx", "copy:simpleslides").copyTable(
    "slides.BUILD_LINES",
    "A simpleslides deck's steps on the card, its progress, what it says it made, a foot's \"+N more\" and the Sources slide's words",
    {
      entries: {
        step_read: [],
        step_plan: ["n?"],
        step_write: [],
        step_check: [],
        progress: ["done", "total"],
        units: ["n"],
        made: ["n"],
        summary: ["n"],
        units_sources: ["n", "sources"],
        made_sources: ["n", "sources"],
        summary_sources: ["n", "sources"],
        source_pages_one: [],
        source_pages_many: ["s"],
        // 29 Nov (review of #1359): pages that keep the writer's wording because the edit changed their claim.
        edit_kept_one: ["pages"],
        edit_kept_many: ["pages"],
        trimmed_one: ["pages"],
        trimmed_many: ["pages"],
        // 28 Nov (live walk C5): an analyst's title drawn with the sources' figure in place of theirs.
        own_figure: ["page", "said", "used"],
        // 29 Nov: signed titles a model changed, put back by code.
        own_kept_one: ["pages"],
        own_kept_many: ["pages"],
        bare_one: ["pages", "why"],
        bare_many: ["pages", "why"],
        why_limit: ["limit"],
        why_reply: [],
        why_failed: [],
        plan_failed: [],
        flag: ["pages"],
        cover_for: [],
        cover_scope: [],
        cover_scope_value: ["n"],
        cover_scope_value_sources: ["n", "sources"],
        cover_asof: [],
        cover_sources: [],
        cover_sources_value: ["n"],
        untitled: [],
        source_more: ["names", "n"],
        sources_label: [],
        sources_title: [],
        sources_title_more: ["title", "n"],
        pictures_one: ["usd"],
        pictures_many: ["n", "usd"],
        pictures_missed: ["n", "why"],
        picture_why_check: [],
        picture_why_limit: [],
        picture_why_down: [],
      },
    }
  ),
  // G2: the outline card's deck type line and its list.
  at("job.pptx", "copy:simpleslides").copyTable(
    "slides.DECK_TYPE_LINES",
    "A new deck card's deck type line (\"Deck type: Board paper · Change\"), its list's close, and the line for a type Moe suggests after the card has one (\"Moe suggests Board paper · Use it\"); the types' names and lines are their own records'",
    { entries: { label: [], change: [], close: [], suggests: ["name"], use: [] } }
  ),
  // A simpleslides deck changed by asking (Moe's deck-change tool): the writer's turn, and the job's own lines.
  at("job.pptx", "prompt:simpleslides").prompt(
    "slides.CHANGE",
    "An HTML deck's page changed by asking: the writer's turn after the page as it stands, with the analyst's change in their words; keeps what the change does not touch",
    { placeholders: ["change"] }
  ),
  // chat-copy-1 (walk 8 Dec): what a slide change can do, one statement for chat Moe (make_file's edit) and the writer.
  at("job.pptx", "prompt:simpleslides").promptTable(
    "slides.CHANGE_REACH",
    "What a change to a slide can and cannot do (words, figures, charts, tables and layout within the Style; never one slide's own colours or fonts), read by chat Moe under make_file's edit and by the writer under its change turn, with each one's line on it",
    { entries: { reach: [], moe: [], writer: [] } }
  ),
  // chat-copy-1: our words for how a slide is drawn; a writer's reason holding one never reaches the analyst's card.
  at("job.pptx", "copy:simpleslides-change").rule(
    "slides.CODE_WORDS",
    "Our own words for how a slide is drawn: a writer's reason that holds one is not put on the change card (the card says the slide wasn't changed in its own words)",
    {
      form: "lines",
      test: "word",
      match: ["renderer", "house kit", "dark-ground"],
      miss: ["background", "test kit", "Style"],
    }
  ),
  at("job.pptx", "copy:simpleslides-change").copyTable(
    "slides.SIMPLE_CHANGE",
    "What an HTML deck changed by asking says: a change to the Sources slide declined, a page or new slide the writer gave nothing for, a deck that can't be changed, a deck that moved while Moe worked, a change to a slide also removed, and a sidebar rename's version note",
    {
      entries: {
        sources: ["slide"],
        no_page: ["slide", "why"],
        no_page_plain: ["slide"],
        part_done_plain: ["slide"],
        no_new: ["slide", "why"],
        no_plan: [],
        before_editing: [],
        no_kit: [],
        unreadable: [],
        changed_meanwhile: [],
        renamed: ["title"],
        removed_too: ["slide"],
      },
    }
  ),
  at("job.pptx", "copy:simpleslides-change").copyTable(
    "slides.CHANGE_LINES",
    "What a simpleslides deck says when it is changed after it was made: a deck made before editing, a slide moved, removed or copied, words typed by hand, a version restored, why a change was refused, and the editor's own words (its buttons, the slide menu, Versions)",
    {
      entries: Object.fromEntries(
        Object.entries(SLIDES_CHANGE_LINES_DEFAULT).map(([id, text]) => [id, placeholdersOf(text)])
      ),
    }
  ),

  // ── job.pptx: a deck changed in place (decks S4) ──
  at("job.pptx", "prompt:edit-lines").prompt(
    "slides.EDIT_FROM_FILE",
    "A changed slide's fill starts from its words as the file holds them now",
    { placeholders: ["text"] }
  ),
  at("job.pptx", "prompt:edit-lines").prompt(
    "slides.EDIT_NEW_SLIDE",
    "What a new slide's fill is for: the analyst's ask",
    { placeholders: ["ask"] }
  ),
  at("job.pptx", "prompt:edit-lines").promptTable(
    "slides.EDIT_WORDS",
    "A slide whose layout is the analyst's (added by hand, or with their pictures on it): only its words change, in place",
    {
      entries: {
        role: [],
        ask: ["page", "change"],
        slide: ["paragraphs"],
        rules: [],
        repair: ["failures"],
      },
    }
  ),
  at("job.pptx", "prompt:edit-lines").promptTable(
    "slides.EDIT_LINES",
    "A changed slide's fill and fix: the sentences the analyst typed (kept unless asked), a figure the change asks for that the slide left out, and the fix round's last line (make it or decline, never drop it)",
    { entries: { typed: ["typed"], asked_figure: ["figure"], repair: [] } }
  ),
  at("job.pptx", "prompt:edit-lines").num(
    "slides.add_digest_chars",
    "Characters of facts a new slide's fill, or a change to a slide's words alone, reads (narrowed to its ask)",
    2_000,
    40_000,
    500
  ),
  at("job.pptx", "copy:edited-line").copyTable(
    "slides.EDITED_LINE",
    "The change card's line: what changed, was added or removed, came out the same, and what was declined; and what the card says before Start about a slide whose layout is the analyst's",
    {
      entries: {
        one: ["slides", "others"],
        many: ["slides", "others"],
        changed_one: ["slides"],
        changed_many: ["slides"],
        added_one: ["slides"],
        added_many: ["slides"],
        removed_one: ["slides"],
        moved: ["slide", "to"],
        move_cover: ["slide"],
        move_pptx: ["slide", "to"],
        removed_many: ["slides"],
        others: ["others"],
        none: [],
        title: ["title"],
        layout_one: ["slides"],
        layout_many: ["slides"],
        typed_gone_one: ["slides", "words"],
        typed_gone_many: ["slides", "words"],
        words_one: ["slides"],
        words_many: ["slides"],
        same_one: ["slides"],
        same_many: ["slides"],
        too_many: ["max", "slide"],
        last_slide: ["slide"],
        by_hand_ahead: ["slide"],
        own_layout_ahead: ["slide"],
      },
    }
  ),

  at("job.pptx", "copy:edit-declined").copy(
    "slides.EDIT_FIGURE_NOT_SHOWN",
    "Why a change wasn't made when a figure it asks for never landed on the slide (\", so slide 2 wasn't changed.\" follows)",
    { placeholders: ["figures"] }
  ),
  at("job.pptx", "copy:edit-declined").copy(
    "slides.EDIT_NOT_HELD",
    "Why a change wasn't made when its new words didn't hold with their sources: the change as the card says it, then the check that stood (\", so slide 2 wasn't changed.\" follows)",
    { placeholders: ["change", "why"] }
  ),
  at("job.pptx", "copy:edit-declined").copyTable(
    "slides.KEPT_FIGURE",
    "The change card's note on a figure a changed slide already showed that its check would fail now: the change landed all the same",
    {
      entries: {
        period: ["slide", "figure", "shown"],
        label: ["slide", "figure"],
        rejected: ["slide", "figure", "why"],
      },
    }
  ),
  at("job.pptx", "copy:edit-declined").copyTable(
    "slides.EDIT_ADD_LINES",
    "An added slide's card words: why it wasn't added when nothing of its own material can stand (\", so the slide after 4 wasn't added.\" follows), and the line for one added as its sources' own sentences",
    {
      entries: {
        nothing: ["ask"],
        as_text: ["after", "ask"],
      },
    }
  ),
  at("job.pptx", "copy:edited-line").copyTable(
    "slides.CARD_SLIDE",
    "How the change card names each slide before Start: its number and its headline as the newest saved file shows it",
    {
      entries: {
        change: ["slide", "words"],
        remove: ["slide", "words"],
        add: ["slide", "words"],
        add_many: ["n", "slide", "words"],
        move: ["slide", "to", "words"],
      },
    }
  ),

  // ── job.docx ──
  at("job.docx", "config:min-words").num(
    "docx.min_words",
    "Words a simpledoc needs before a DOCX file is offered",
    1,
    300
  ),
  // 28 Nov (PRD 3.5.19): a brief asked in pages is that many pages' words, and the file is checked to fit them.
  at("job.docx", "config:page-words").num(
    "docx.page_words",
    "Words a page of a DOCX brief holds, for a length asked in pages",
    200,
    700,
    10
  ),
  // 28 Nov (PRD 3.5.2, 3.5.18): the storyline first for a simpledoc, a deck or a model; the analyst's own headings.
  at("skill.role", "prompt:storyline").prompt(
    "agent.STORYLINE",
    "Storyline first, for anything large: the reader in one line, then each part and its point; nothing written and no file offered before the analyst's go"
  ),
  at("tool.put_in_report", "prompt:own-contents").prompt(
    "put-in-report.OWN_CONTENTS",
    "What Moe hears when the headings it files are not the analyst's own contents list (code names each change)",
    { placeholders: ["changes"] }
  ),
];
