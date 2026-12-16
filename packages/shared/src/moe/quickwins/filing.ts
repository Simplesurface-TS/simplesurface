/**
 * Quick-win keys for the filing area (meta.ts): the asks guards, put_in_report, the filing planner, writer, guards,
 * figure check and apply.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const ASKS = `${API}/moe-next/asks.ts`;
const PUT_ROUTE = `${API}/routes/moe/put-in-report.ts`;
const PUT = `${API}/moe-next/put-in-report.ts`;
const FILE_ROUTE = `${API}/routes/moe/file.ts`;
const ENGINE = `${API}/moe-next/update/engine.ts`;
const PROMPTS = `${API}/moe-next/update/prompts.ts`;
const MATERIAL = `${API}/moe-next/update/material.ts`;
const GUARDS = `${API}/moe-next/update/guards.ts`;
const LEAD = `${API}/moe-next/filing/lead.ts`;
const LEAVE_OUT = `${API}/moe-next/filing/leave-out.ts`;
const FILING_ENGINE = `${API}/moe-next/filing/engine.ts`;
const UNDO = `${API}/moe-next/filing/undo.ts`;

/** A slot whose kind is its id's prefix. */
const slot = (node: string, id: string, label: string, path: string, anchor: string): QwSlot => ({
  node,
  id,
  kind: id.split(":")[0] as QwSlot["kind"],
  label,
  path,
  anchor,
});

export const SLOTS: readonly QwSlot[] = [
  {
    node: "tool.make_file",
    id: "config:ask-rules",
    kind: "config",
    label: "When an assumption on a file is the analyst's own",
    path: ASKS,
    anchor: "setting:asks.their_words_pct",
  },
  {
    node: "tool.make_file",
    id: "copy:moes-assumption",
    kind: "copy",
    label: "How Moe's own assumption is marked",
    path: ASKS,
    anchor: "copy:asks.MOES_ASSUMPTION",
  },
  {
    node: "tool.put_in_report",
    id: "copy:untitled",
    kind: "copy",
    label: "A new simpledoc's name when Moe gave none and the work has no heading",
    path: PUT,
    anchor: "copy:put-in-report.UNTITLED",
  },
  {
    node: "tool.put_in_report",
    id: "config:simpledoc-match",
    kind: "config",
    label: "When a new simpledoc's title is close to one the workspace has (Moe asks once)",
    path: "apps/api/src/routes/moe/simpledoc-match.ts",
    anchor: "setting:put-in-report.near_title_pct",
  },
  {
    node: "tool.put_in_report",
    id: "config:ask-rules",
    kind: "config",
    label: "The ask words the Bench records on a filing (a warning, never a refusal)",
    path: ASKS,
    anchor: "rule:asks.REPORT_WORDS",
  },
  // put_in_report: what Moe hears back.
  slot(
    "tool.put_in_report",
    "prompt:results",
    "What Moe hears when nothing went in",
    PUT_ROUTE,
    "prompt:put-in-report.RESULTS"
  ),
  slot(
    "tool.put_in_report",
    "prompt:put-line-words",
    "The words of the line Moe hears back",
    PUT,
    "prompt:put-in-report.PUT_LINE"
  ),
  slot(
    "tool.put_in_report",
    "copy:gate-words",
    "An empty balance, in plain words",
    FILE_ROUTE,
    "copy:file.GATE_WORDS"
  ),
  // The filing planner.
  slot(
    "filing.planner",
    "config:planner-call",
    "The planner's call",
    ENGINE,
    "setting:update.planner_max_tokens"
  ),
  slot(
    "filing.planner",
    "config:planner-prompt",
    "How much of each input the planner reads",
    PROMPTS,
    "setting:update.filing_prompt_chars"
  ),
  slot(
    "filing.planner",
    "prompt:clipped",
    "The note on a cut answer",
    PROMPTS,
    "prompt:update.CLIPPED"
  ),
  slot("filing.planner", "config:lead", "The lead's budget", LEAD, "setting:lead.nudge_every"),
  slot(
    "filing.planner",
    "config:make-rules",
    "A question that asks Moe to make something",
    LEAD,
    "rule:lead.MAKING"
  ),
  // The writers.
  slot(
    "filing.writer",
    "config:writer",
    "The writers' calls",
    ENGINE,
    "setting:update.writer_concurrency"
  ),
  slot(
    "filing.writer",
    "config:material",
    "The answers one filing reads",
    MATERIAL,
    "setting:update.max_answers"
  ),
  // The guards.
  slot(
    "filing.guards",
    "config:headline",
    "A part's card headline",
    GUARDS,
    "setting:guards.headline_chars"
  ),
  slot(
    "filing.guards",
    "copy:left-out-lines",
    "A sentence or row left out, on the preview card",
    GUARDS,
    "copy:guards.LEFT_OUT"
  ),
  // The figure check's leaving out.
  slot(
    "filing.figure_check",
    "config:leave-out",
    "When a clause can go alone",
    LEAVE_OUT,
    "setting:leave-out.words_needed"
  ),
  slot(
    "filing.figure_check",
    "copy:left-out-note",
    "What was left out, in the filed line",
    LEAVE_OUT,
    "copy:leave-out.NOTE"
  ),
  // Apply and undo.
  slot(
    "filing.apply",
    "copy:apply-lines",
    "Nothing went in, a write failed, off the plan",
    FILING_ENGINE,
    "copy:filing.NOT_ADDED"
  ),
  slot(
    "filing.apply",
    "copy:undo-changed",
    "An undo that cannot put a figure back",
    UNDO,
    "copy:filing.UNDO_CHANGED"
  ),
  // Next questions: what the lead keeps, and what it reads.
  slot(
    "chat.next_questions",
    "config:lead-next",
    "Which next questions are kept",
    LEAD,
    "setting:lead.next_kept"
  ),
  slot(
    "chat.next_questions",
    "config:make-rules",
    "A question that asks Moe to make something",
    LEAD,
    "rule:lead.MAKING"
  ),
  slot(
    "chat.next_questions",
    "config:lead-chat",
    "How much of the chat the lead reads",
    FILE_ROUTE,
    "setting:file.lead_chat_chars"
  ),
];

const MAKE_RULES_ALSO = [{ node: "chat.next_questions", slot: "config:make-rules" }];

export const KEYS: readonly QwKey[] = [
  // asks.ts: the ask words a filing's record shows (11 Nov: a warning on the Bench, never a refusal; Moe decides).
  at("tool.put_in_report", "config:ask-rules").rule(
    "asks.REPORT_WORDS",
    "Words that ask for the simpledoc (recorded on a filing; none is a warning)",
    {
      form: "regex",
      flags: "i",
      match: ["Put this in the report", "add it to section 3", "file the answer", "update the doc"],
      miss: ["How big is the market?", "Make slides from this", "yes"],
    }
  ),
  // 12 Nov: a document named as a source ("the 2024 annual report") is never an ask for the simpledoc; its words are
  // taken out before the ask words are read (round 4bf88aa2 filed an answer nobody asked to file).
  at("tool.put_in_report", "config:ask-rules").rule(
    "asks.SOURCE_DOCUMENT",
    "A document named as a source, never an ask for the simpledoc",
    {
      form: "regex",
      flags: "i",
      match: [
        "Using Atlas Copco's 2024 annual report, what was revenue?",
        "the 10-K report",
        "an analyst report says",
        "the quarterly report",
      ],
      miss: ["Put this in the report", "add it to my report", "update the doc", "yes"],
    }
  ),
  // 12 Nov (thread 152cf6dd): an answer Moe wrote with no tools is filed by code; with no simpledoc of the chat's own
  // and one open beside it, these words send it to a new simpledoc, else it goes where the analyst sees "the simpledoc".
  at("tool.put_in_report", "config:ask-rules").rule(
    "asks.NEW_SIMPLEDOC",
    "Words that ask for a new simpledoc, where code files an answer written with no tools",
    {
      form: "regex",
      flags: "i",
      match: [
        "put a short summary of this in a new simpledoc",
        "Put a short cited brief in a new simpledoc.",
        "start a separate doc for this",
      ],
      // A document named as a source ("a new report from Gartner") is not the simpledoc.
      miss: [
        "put it into the simpledoc",
        "Add that answer to the simpledoc.",
        "A new report from Gartner says the market doubled; put that in the simpledoc",
        "yes",
      ],
    }
  ),
  // C4b: a short yes is still read with Moe's question for the record of the simpledoc ask (askMatches); make_file reads
  // no word pattern any more (rule:asks.FILE_WORDS and rule:asks.STORYLINE retired).
  at("tool.put_in_report", "config:ask-rules").rule("asks.YES", "A reply that only says yes", {
    form: "regex",
    flags: "i",
    match: ["yes", "Yes, make them", "looks right, go", "let's go with your recommendations"],
    miss: ["no", "How big is the market?", "Put this in the report"],
  }),
  at("tool.put_in_report", "config:ask-rules").num(
    "asks.short_words",
    "A go-ahead is read with Moe's question when it is at most this many words",
    3,
    20
  ),
  at("tool.make_file", "config:ask-rules").num(
    "asks.their_words_pct",
    "An assumption is the analyst's when at least this share of its words are theirs (%)",
    25,
    100,
    5
  ),
  at("tool.make_file", "config:ask-rules").num(
    "asks.assumption_notes_max",
    "Moe's own assumptions shown on the offer at most",
    1,
    10
  ),
  at("tool.make_file", "copy:moes-assumption").copy(
    "asks.MOES_ASSUMPTION",
    "The mark on an assumption of Moe's own",
    { maxChars: 40 }
  ),
  at("tool.make_file", "copy:moes-assumption").copy(
    "asks.MORE_ASSUMPTIONS",
    "After the offer's list of Moe's assumptions, when it shows fewer than there are",
    { placeholders: ["n"], maxChars: 60 }
  ),
  at("tool.make_file", "copy:moes-assumption").copy(
    "asks.CARRIED_OVER",
    "After an assumption of Moe's whose figures only a file Moe made earlier holds (never a source)",
    { placeholders: ["name"], maxChars: 160 }
  ),

  // ── put_in_report ──
  // R10 (18 Nov): a new simpledoc is never named by a sentence of the chat; with no title and no heading, this.
  at("tool.put_in_report", "copy:untitled").copy(
    "put-in-report.UNTITLED",
    "A new simpledoc's name when Moe gave none and the work has no heading"
  ),
  // F1 (18 Nov): how much two titles' words must share to count as close (then Moe asks the analyst once).
  at("tool.put_in_report", "config:simpledoc-match").num(
    "put-in-report.near_title_pct",
    "Titles sharing this share of their words count as close (%)",
    40,
    90,
    5
  ),
  at("tool.put_in_report", "prompt:results").promptTable(
    "put-in-report.RESULTS",
    "What Moe hears when nothing went in, by reason",
    {
      entries: {
        no_answer: [],
        nothing: [],
        nothing_in_content: [],
        could_not: [],
        no_thread: [],
        document_not_found: [],
        other_workspace: [],
        no_report_to_chart: [],
        which: ["title", "address"],
        similar: ["title", "address"],
        new_not_asked: ["title", "address"],
        // T12: "new" from a chat that has its own simpledoc, never asked for.
        new_not_asked_own: ["title", "address"],
        not_a_simpledoc: ["address"],
      },
    }
  ),
  at("tool.put_in_report", "prompt:put-line-words").promptTable(
    "put-in-report.PUT_LINE",
    "The line Moe hears back after a filing, by what happened",
    {
      entries: {
        report: ["title"],
        no_report: [],
        started: ["report"],
        question: ["started", "text"],
        off_plan: ["started", "text"],
        filed: ["started", "report", "changes", "not_filed", "notes"],
        not_added: ["started", "text", "notes"],
        not_filed: ["started", "text", "notes"],
        nothing_new: [],
      },
    }
  ),
  // Money: the words of a refused billing gate.
  at("tool.put_in_report", "copy:gate-words").copyTable(
    "file.GATE_WORDS",
    "Nothing went in: the balance, in plain words",
    { entries: { trial_expired: [], out_of_budget: [] } }
  ),

  // ── the filing planner ──
  at("filing.planner", "config:planner-call").num(
    "update.planner_max_tokens",
    "The planner's reply at most (tokens)",
    1_000,
    8_000,
    500
  ),
  at("filing.planner", "config:planner-call").num(
    "update.planner_timeout_ms",
    "The planner's call at most (ms)",
    30_000,
    180_000,
    5_000
  ),
  at("filing.planner", "config:planner-call").num(
    "update.planner_attempts",
    "Planner calls at most (one retry with the problems shown)",
    1,
    3
  ),
  at("filing.planner", "config:planner-call").num(
    "update.max_changes",
    "Changes one filing makes at most (the reply's schema takes 12)",
    1,
    12
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.figures_per_section",
    "Figures shown on a section's map line",
    0,
    10
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.older_summary_chars",
    "Older answers' summaries, all together (characters)",
    1_000,
    12_000,
    500
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.planner_answer_chars",
    "The newest answer as /update's planner reads it (characters)",
    4_000,
    40_000,
    1_000
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.filing_prompt_chars",
    "A filing's whole planner prompt at most (characters)",
    15_000,
    60_000,
    1_000
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.filing_map_chars",
    "A filing's document map at most (characters)",
    2_000,
    20_000,
    500
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.filing_answer_chars",
    "A filing's newest answer at most (characters)",
    2_000,
    20_000,
    500
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.filing_older_chars",
    "A filing's older answers at most (characters)",
    500,
    6_000,
    500
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.filing_planned_chars",
    "A filing's planned parts at most (characters)",
    300,
    6_000,
    100
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.filing_sources",
    "Sources a filing's planner sees at most",
    5,
    40
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.filing_chat_chars",
    "The chat so far a filing's planner reads (characters)",
    500,
    10_000,
    500
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.line_chars",
    "One section line of the map at most (characters)",
    80,
    300,
    10
  ),
  at("filing.planner", "config:planner-prompt").num(
    "update.map_chars",
    "/update's document map at most (characters)",
    10_000,
    80_000,
    1_000
  ),
  at("filing.planner", "prompt:clipped").prompt(
    "update.CLIPPED",
    "The note where an answer is cut",
    { maxChars: 200 }
  ),
  at("filing.planner", "config:lead").num(
    "lead.next_slice",
    "Next questions read from the planner's reply at most",
    2,
    12
  ),
  at("filing.planner", "config:lead").num(
    "lead.nudge_every",
    "A nudge at most once in this many answers",
    1,
    20
  ),
  at("filing.planner", "config:lead").num(
    "lead.short_follow_up_words",
    "A question under this many words is a quick follow-up: no nudge",
    0,
    30
  ),
  at("filing.planner", "config:lead").num(
    "lead.nudge_chars",
    "A nudge's text at most (characters)",
    100,
    400,
    10
  ),
  {
    ...at("filing.planner", "config:make-rules").rule(
      "lead.MAKING",
      "A question that asks Moe to make or add something",
      {
        form: "regex",
        flags: "i",
        match: [
          "Can you add this to the report?",
          "Draft the silicon-share slide next?",
          "and now make the deck",
          "Do you want me to export a table of prices?",
        ],
        miss: [
          "How do suppliers price presentation templates?",
          "Who are the largest providers in Europe?",
          "What should be added to the market estimate?",
        ],
      }
    ),
    also: MAKE_RULES_ALSO,
  },
  {
    ...at("filing.planner", "config:make-rules").rule(
      "lead.CHANGING",
      "A question about changing the simpledoc",
      {
        form: "regex",
        flags: "i",
        match: [
          "Should the 92% figure in Supply-side tiers be corrected to 86%?",
          "Does it need to be updated for 2025?",
        ],
        miss: [
          "How do suppliers price presentation templates?",
          "What should be added to the market estimate?",
        ],
      }
    ),
    also: MAKE_RULES_ALSO,
  },

  // ── the writers ──
  at("filing.writer", "config:writer").num(
    "update.writer_concurrency",
    "Writers at work at once",
    1,
    8
  ),
  at("filing.writer", "config:writer").num(
    "update.writer_material_chars",
    "Material one writer reads at most (characters)",
    10_000,
    120_000,
    1_000
  ),
  at("filing.writer", "config:writer").num(
    "update.writer_max_tokens_new_document",
    "A new simpledoc's writer reply at most (tokens)",
    4_000,
    32_000,
    1_000
  ),
  at("filing.writer", "config:writer").num(
    "update.writer_max_tokens",
    "A part's writer reply at most (tokens)",
    2_000,
    16_000,
    500
  ),
  at("filing.writer", "config:writer").num(
    "update.writer_timeout_ms",
    "A writer's call at most (ms)",
    30_000,
    300_000,
    5_000
  ),
  at("filing.writer", "config:material").num(
    "update.max_answers",
    "Answers one filing reads at most (the rest wait for the next)",
    1,
    20
  ),
  at("filing.writer", "config:material").num(
    "update.max_answer_chars",
    "One answer's text at most (characters)",
    5_000,
    80_000,
    1_000
  ),

  // ── the guards ──
  at("filing.guards", "config:headline").num(
    "guards.headline_chars",
    "A card headline at most (characters)",
    60,
    300,
    10
  ),
  at("filing.guards", "copy:left-out-lines").copyTable(
    "guards.LEFT_OUT",
    "A sentence or table row left out, on the preview card",
    { entries: { figure: ["text"], row: ["text"] } }
  ),

  // ── the figure check: leaving out ──
  at("filing.figure_check", "config:leave-out").num(
    "leave-out.words_needed",
    "Words a sentence must keep for a clause to go alone",
    1,
    8
  ),
  at("filing.figure_check", "copy:left-out-note").copyTable(
    "leave-out.NOTE",
    "What was left out, in the filed line (counts and plurals stay code)",
    {
      entries: {
        sentence_one: [],
        sentence_many: [],
        clause_one: [],
        clause_many: [],
        row_one: [],
        row_many: [],
        cell_one: [],
        cell_many: [],
        its_figure: [],
        their_figures: [],
        list_last: ["rest", "last"],
        note: ["list", "whose"],
        what: ["items"],
        // T12: table rows kept as written though no cited source shows their figure.
        kept_note: ["list", "whose"],
        kept_what: ["items"],
        restored_note: ["list"],
        table: ["table"],
        more: ["n"],
      },
    }
  ),

  // ── apply and undo ──
  at("filing.apply", "copy:apply-lines").copyTable(
    "filing.NOT_ADDED",
    "Nothing went in and Moe asks nothing",
    {
      entries: { fits_no_part: [], nothing_new: [] },
    }
  ),
  at("filing.apply", "copy:apply-lines").copyTable(
    "filing.FAIL_WORDS",
    "Why a change did not go in",
    {
      entries: { changed: [], missing: [], empty: [], not_written: [] },
    }
  ),
  at("filing.apply", "copy:apply-lines").copy(
    "filing.OFF_PLAN",
    "Material that fits no part of the plan",
    {
      placeholders: ["topic"],
    }
  ),
  at("filing.apply", "copy:undo-changed").copy(
    "filing.UNDO_CHANGED",
    "An undo that cannot put an answered figure back"
  ),

  // ── next questions ──
  at("chat.next_questions", "config:lead-next").num(
    "lead.next_kept",
    "Next questions kept (the filing's schema holds 2)",
    1,
    2
  ),
  at("chat.next_questions", "config:lead-next").num(
    "lead.next_max_words",
    "A next question longer than this many words is dropped (0: no cap)",
    0,
    40
  ),
  at("chat.next_questions", "config:lead-next").num(
    "lead.digest_question_chars",
    "The chat digest: a question at most (characters)",
    100,
    1_000,
    10
  ),
  at("chat.next_questions", "config:lead-next").num(
    "lead.digest_answer_chars",
    "The chat digest: an answer's opening (characters)",
    100,
    2_000,
    10
  ),
  at("chat.next_questions", "config:lead-next").num(
    "lead.digest_latest_tail_chars",
    "The chat digest: the latest answer's closing lines (characters)",
    0,
    3_000,
    10
  ),
  at("chat.next_questions", "config:lead-chat").num(
    "file.lead_chat_chars",
    "The chat the lead and next questions read (characters)",
    500,
    10_000,
    500
  ),
];
