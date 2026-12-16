/** Quick-win keys for the voice area: the ack, round, so-far, answer, check, and the chips' limits (meta.ts). */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const VOICE = `${API}/moe-next/voice.ts`;
const CLAIMS = `${API}/moe-next/check-claims.ts`;
const SUGGESTIONS = `${API}/moe-next/suggestions.ts`;
const CHIPS = `${API}/moe-next/chips.ts`;

export const SLOTS: readonly QwSlot[] = [
  // Registry finding 1: the v1 settings no slot pointed at.
  {
    node: "turn.voice.sofar",
    id: "config:sofar-timing",
    kind: "config",
    label: "When the so-far line comes",
    path: VOICE,
    anchor: "setting:voice.sofar_every_ms",
    existing: ["setting:voice.sofar_every_ms", "setting:voice.sofar_min_rounds"],
  },
  {
    node: "chat.replies",
    id: "config:max-replies",
    kind: "config",
    label: "Chips under an answer at most",
    path: CHIPS,
    anchor: "setting:voice.max_replies",
    existing: ["setting:voice.max_replies"],
  },
  {
    node: "turn.ack",
    id: "config:ack-limits",
    kind: "config",
    label: "The opening line's time, length and material",
    path: VOICE,
    anchor: "setting:voice.ack_timeout_ms",
  },
  {
    node: "turn.ack",
    id: "config:line-rules",
    kind: "config",
    label: "What keeps a voice line off the screen",
    path: VOICE,
    anchor: "rule:voice.INTERNAL_NAMES",
  },
  {
    node: "turn.voice.round",
    id: "config:round-limits",
    kind: "config",
    label: "The round line's time, length and material",
    path: VOICE,
    anchor: "setting:voice.round_timeout_ms",
  },
  {
    node: "turn.voice.sofar",
    id: "config:sofar-limits",
    kind: "config",
    label: "The so-far line's time, length and material",
    path: VOICE,
    anchor: "setting:voice.sofar_timeout_ms",
  },
  {
    node: "turn.voice.sofar",
    id: "copy:plain-sofar-words",
    kind: "copy",
    label: "Code's own so-far line, in words",
    path: VOICE,
    anchor: "copy:voice.PLAIN_SOFAR",
  },
  {
    node: "turn.voice.answer",
    id: "config:reflow-limits",
    kind: "config",
    label: "When an answer is re-flowed, and the call's room",
    path: VOICE,
    anchor: "setting:voice.answer_timeout_ms",
  },
  {
    node: "turn.done",
    id: "config:claim-rules",
    kind: "config",
    label: "How the turn box reads Moe's own claims of what it did against the ledger",
    path: CLAIMS,
    anchor: "rule:check-claims.FILING_WORDS",
  },
  {
    node: "chat.next_questions",
    id: "config:chips",
    kind: "config",
    label: "Home and workspace chips: time, room, chips per set, context",
    path: SUGGESTIONS,
    anchor: "setting:suggestions.timeout_ms",
  },
  {
    node: "chat.replies",
    id: "config:chip-length",
    kind: "config",
    label: "A chip at most (characters)",
    path: CHIPS,
    anchor: "setting:voice.replies_line_chars",
  },
];

const ack = at("turn.ack", "config:ack-limits");
const lineRules = at("turn.ack", "config:line-rules");
const round = at("turn.voice.round", "config:round-limits");
const sofar = at("turn.voice.sofar", "config:sofar-limits");
const reflow = at("turn.voice.answer", "config:reflow-limits");
const claims = at("turn.done", "config:claim-rules");
const chips = at("chat.next_questions", "config:chips");
const chipLength = at("chat.replies", "config:chip-length");

/** A claim's item as the check-claims rules test it: lowercase words and numbers, single-spaced (plainText). */
const NAMES_MISS = ["the report", "a chart", "report the size"];

export const KEYS: readonly QwKey[] = [
  // turn.ack
  ack.num("voice.ack_timeout_ms", "The opening line waits at most (ms)", 1_000, 8_000, 100),
  ack.num("voice.ack_max_tokens", "The opening line's call writes at most (tokens)", 40, 200, 10),
  ack.num("voice.ack_line_chars", "The opening line at most (characters)", 80, 200, 10),
  ack.num(
    "voice.ack_workspace_chars",
    "The workspace it reads at most (characters)",
    300,
    4_000,
    100
  ),
  ack.num(
    "voice.ack_question_chars",
    "The question it reads at most (characters)",
    300,
    4_000,
    100
  ),
  lineRules.rule("voice.INTERNAL_NAMES", "Action names a voice line may not show", {
    form: "regex",
    flags: "",
    match: [
      "Checking what make_file can do",
      "Filing it with put_in_report",
      "place_on_canvas next",
      "Drawing it with generate_image",
    ],
    miss: [
      "Making the file now",
      "Putting it in the report",
      "Placing it on the canvas",
      "Drawing an image",
    ],
  }),
  lineRules.rule("voice.MARKDOWN_IN_LINE", "Markdown a one-line voice line may not carry", {
    form: "regex",
    flags: "",
    match: ["**Sizing** the market", "Sizing it: # Heading", "- a list line", "a __bold__ word"],
    miss: ["Sizing the market in India.", "Item #3 of the list", "Prices - and costs"],
  }),
  lineRules.num(
    "voice.name_stem_chars",
    "A name in a line is held by the material when its first this many letters are",
    3,
    8
  ),
  lineRules.num(
    "voice.name_min_chars",
    "A name this many letters or longer must be in the material",
    2,
    6
  ),
  // turn.voice.round
  round.num("voice.round_timeout_ms", "The round line waits at most (ms)", 500, 5_000, 100),
  round.num("voice.round_max_tokens", "The round line's call writes at most (tokens)", 20, 120, 10),
  round.num("voice.round_line_chars", "The round line at most (characters)", 80, 300, 10),
  round.num("voice.round_args_chars", "Each action it reads at most (characters)", 100, 1_000, 50),
  round.num(
    "voice.round_question_chars",
    "The question it reads at most (characters)",
    200,
    2_000,
    100
  ),
  round.num(
    "voice.round_title_chars",
    "Each page title it reads at most (characters)",
    60,
    400,
    10
  ),
  // turn.voice.sofar
  sofar.num("voice.sofar_timeout_ms", "The so-far line waits at most (ms)", 1_000, 8_000, 100),
  sofar.num(
    "voice.sofar_max_tokens",
    "The so-far line's call writes at most (tokens)",
    60,
    400,
    10
  ),
  sofar.num("voice.sofar_line_chars", "The so-far line at most (characters)", 120, 500, 10),
  sofar.num("voice.sofar_max_facts", "The facts it reads: the newest, at most", 10, 80),
  sofar.num(
    "voice.sofar_question_chars",
    "The question it reads at most (characters)",
    200,
    2_000,
    100
  ),
  sofar.num("voice.sofar_fact_chars", "Each fact it reads at most (characters)", 80, 600, 10),
  at("turn.voice.sofar", "copy:plain-sofar-words").copyTable(
    "voice.PLAIN_SOFAR",
    "Code's own so-far line: its parts and the whole line (never a time: the strip does not count up)",
    {
      entries: {
        searched_once: [],
        searched_twice: [],
        searched_many: ["count"],
        read_one: [],
        read_many: ["count"],
        line: ["parts"],
      },
    }
  ),
  // turn.voice.answer
  reflow.num("voice.answer_timeout_ms", "The re-flow waits at most (ms)", 2_000, 20_000, 500),
  reflow.num("voice.answer_max_tokens", "The re-flow writes at most (tokens)", 2_000, 16_000, 500),
  reflow.num(
    "voice.answer_chars_per_token",
    "The re-flow's room: one token for this many characters of the answer",
    2,
    6
  ),
  reflow.num("voice.answer_token_room", "The re-flow's room on top (tokens)", 100, 2_000, 50),
  reflow.num("voice.answer_temperature_pct", "The re-flow's temperature (hundredths)", 0, 100, 5),
  reflow.num(
    "voice.long_paragraph_chars",
    "A paragraph longer than this is re-flowed (characters)",
    400,
    3_000,
    50
  ),
  // turn.done: the turn box's claim test (evals/bench/claim-mismatch.ts, check-claims.ts coveringFact).
  claims.rule("check-claims.XLSX_NAMES", "A claim names a workbook", {
    form: "regex",
    flags: "",
    match: ["the spreadsheet", "an excel model", "the xlsx"],
    miss: ["the slides", "a word file", ...NAMES_MISS],
  }),
  claims.rule("check-claims.SLIDES_NAMES", "A claim names slides", {
    form: "regex",
    flags: "",
    match: ["the slides deck", "a powerpoint", "the presentation", "one slide"],
    miss: ["the spreadsheet", "a word file", ...NAMES_MISS],
  }),
  claims.rule("check-claims.DOCX_NAMES", "A claim names a DOCX file", {
    form: "regex",
    flags: "",
    match: ["a word document", "the docx", "a word file"],
    miss: ["the slides", "the spreadsheet", ...NAMES_MISS],
  }),
  // Edit walk, 4 Nov: beside a slide or deck word, a change asked of the deck, which a change card covers; never "make".
  claims.rule("check-claims.DECK_CHANGE_WORDS", "A claim asks for a change to a deck", {
    form: "regex",
    flags: "",
    match: [
      "slide 2 takeaway line not changed",
      "add one more slide to the deck",
      "the new headline on slide 3",
      "retitle the deck",
    ],
    miss: ["make me a deck", "the slides", "a powerpoint of the answer", ...NAMES_MISS],
  }),
  claims.rule("check-claims.TABLE_NAMES", "A claim names a table", {
    form: "regex",
    flags: "",
    match: ["add a table to the report", "add the rows", "one row"],
    miss: ["a summary paragraph", "a bullet list", ...NAMES_MISS],
  }),
  claims.rule("check-claims.TEXT_NAMES", "A claim names text", {
    form: "regex",
    flags: "",
    match: ["a summary paragraph", "the text in part 2", "a sentence in section 1", "a note"],
    miss: ["add a table to the report", "a bullet list", ...NAMES_MISS],
  }),
  claims.rule("check-claims.LIST_NAMES", "A claim names a list", {
    form: "regex",
    flags: "",
    match: ["a bullet list", "the list", "bullets"],
    miss: ["add a table to the report", "a summary paragraph", ...NAMES_MISS],
  }),
  claims.rule("check-claims.PARTS_NAMES", "A claim names the simpledoc's parts or contents", {
    form: "regex",
    flags: "",
    match: ["the contents outline", "the headings", "the toc", "the parts"],
    miss: ["add a table to the report", "a summary paragraph", "a new part", ...NAMES_MISS],
  }),
  claims.rule("check-claims.CANVAS_NAMES", "A claim names the canvas", {
    form: "regex",
    flags: "",
    match: ["the table on the canvas", "put it on the canvas", "canvas"],
    miss: ["the table in the report", "a bullet list", ...NAMES_MISS],
  }),
  claims.rule("check-claims.IMAGE_NAMES", "A claim names a picture", {
    form: "regex",
    flags: "",
    match: ["the cover image", "a picture of a heat pump", "both images", "an illustration"],
    miss: ["the table on the canvas", "a summary paragraph", ...NAMES_MISS],
  }),
  claims.rule(
    "check-claims.FILING_WORDS",
    "Words that ask for something to go into the simpledoc",
    {
      form: "regex",
      flags: "",
      match: [
        "put the report in the workspace",
        "update the report",
        "file it in the report",
        "added to the report",
      ],
      miss: ["share the report", "the report", "report file", "a file"],
    }
  ),
  claims.rule("check-claims.REPORT_NOUN", "The simpledoc named as a thing", {
    form: "regex",
    flags: "",
    match: [
      "share the report",
      "a simple doc",
      "report file",
      "the report itself",
      "a new simpledoc",
    ],
    miss: ["report the size", "reports", "the reporting"],
  }),
  claims.rule(
    "check-claims.REPORT_WORDS",
    "Words that make a claim about the simpledoc, not a file",
    {
      form: "regex",
      flags: "",
      match: ["the report", "section 3", "a table", "the headings", "added"],
      miss: ["a chart", "the slides", "the market size"],
    }
  ),
  // chat.next_questions: the suggestion chips on Home and in the workspace's empty document panel (suggestions.ts).
  chips.num("suggestions.timeout_ms", "The chips wait at most (ms)", 2_000, 20_000, 500),
  chips.num("suggestions.max_tokens", "The chips' call writes at most (tokens)", 200, 2_000, 50),
  // The web shows three chips at most and fills a shorter set from its fixed prompts: a count past three shows three.
  chips.num("suggestions.chip_count", "Chips per set from Moe (the rest are fixed prompts)", 1, 3),
  chips.num("suggestions.home_workspaces", "Recent workspaces Home's chips read", 1, 5),
  chips.num(
    "suggestions.context_chars",
    "The material the chips read at most (characters)",
    1_500,
    12_000,
    500
  ),
  // chat.replies: the chips Moe writes under its answer (moe-next/chips.ts); the count is setting:voice.max_replies.
  chipLength.num("voice.replies_line_chars", "A chip at most (characters)", 80, 300, 10),
];
