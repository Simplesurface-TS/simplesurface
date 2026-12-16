/** Quick-win keys for the turn area: the gate, the briefing, history, the planner, errors (meta.ts). */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const HARNESS = `${API}/routes/moe/harness-turn.ts`;
const ORCH = `${API}/routes/moe/orchestrator.ts`;
const REFUSALS = `${API}/routes/moe/refusals.ts`;
const BRIEFING = `${API}/moe-next/briefing.ts`;
const GATHER = `${API}/routes/moe/briefing.ts`;
const PLAN = `${API}/moe-next/plan.ts`;

export const SLOTS: readonly QwSlot[] = [
  // Registry finding 1: the v1 setting no slot pointed at.
  {
    node: "turn.history",
    id: "config:history-quotes",
    kind: "config",
    label: "Quote length kept in history",
    path: HARNESS,
    anchor: "setting:quotes.history_chars",
    existing: ["setting:quotes.history_chars"],
  },
  // turn.gate
  {
    node: "turn.gate",
    id: "copy:concurrent",
    kind: "copy",
    label: "Another question is still running",
    path: REFUSALS,
    anchor: "copy:gate.CONCURRENT_RUNS",
  },
  {
    node: "turn.gate",
    id: "copy:gate-lines",
    kind: "copy",
    label: "Why a question is turned away",
    path: ORCH,
    anchor: "copy:gate.LINES",
  },
  // turn.brief
  {
    node: "turn.brief",
    id: "config:briefing-size",
    kind: "config",
    label: "How long the briefing runs, and what each step-down keeps",
    path: BRIEFING,
    anchor: "setting:briefing.token_cap",
  },
  {
    node: "turn.brief",
    id: "config:briefing-reads",
    kind: "config",
    label: "How much of the workspace the briefing reads",
    path: GATHER,
    anchor: "setting:briefing.files_read",
  },
  {
    node: "turn.brief",
    id: "prompt:briefing-blocks",
    kind: "prompt",
    label: "The briefing's sentences, block by block",
    path: BRIEFING,
    anchor: "prompt:briefing.BLOCKS",
  },
  {
    node: "turn.brief",
    id: "prompt:job-status",
    kind: "prompt",
    label: "A file job's status in the briefing",
    path: GATHER,
    anchor: "prompt:briefing.JOB_STATUS",
  },
  {
    node: "turn.brief",
    id: "prompt:offer-rows",
    kind: "prompt",
    label: "An open card's rows and changes in the briefing",
    path: BRIEFING,
    anchor: "prompt:briefing.OFFER_ROWS",
  },
  // turn.history
  {
    node: "turn.history",
    id: "config:earlier-reading",
    kind: "config",
    label: "How much earlier reading a follow-up gets",
    path: ORCH,
    anchor: "setting:history.earlier_sources_max",
  },
  // turn.plan
  {
    node: "turn.plan",
    id: "prompt:sizing",
    kind: "prompt",
    label: "The planner's prompt, and the research plan's words",
    path: PLAN,
    anchor: "prompt:plan.SIZING",
  },
  {
    node: "turn.plan",
    id: "config:planner",
    kind: "config",
    label: "The planner's angles and output room",
    path: PLAN,
    anchor: "setting:plan.max_angles",
  },
  // turn.error
  {
    node: "turn.error",
    id: "copy:internal-error",
    kind: "copy",
    label: "The line in place of an internal error",
    path: ORCH,
    anchor: "copy:error.INTERNAL",
  },
  // turn.persist
  {
    node: "turn.persist",
    id: "config:excerpt",
    kind: "config",
    label: "How much of a passage a source and a citation keep",
    path: HARNESS,
    anchor: "setting:persist.excerpt_chars",
  },
  // tool.make_file
  {
    node: "tool.make_file",
    id: "prompt:assumptions",
    kind: "prompt",
    label: "What Moe hears when the offer carries its own assumptions",
    path: ORCH,
    anchor: "prompt:make-file.ASSUMPTIONS_NOTE",
  },
];

const size = at("turn.brief", "config:briefing-size");
const reads = at("turn.brief", "config:briefing-reads");
const history = at("turn.history", "config:earlier-reading");

/** Each step-down level's counts: [level, what, min, max]. Level 1 is the fullest (moe-next/briefing.ts LEVELS). */
const LEVEL_RANGES: readonly (readonly [number, string, number, number])[] = [
  [1, "files", 5, 50],
  [1, "canvas_titles", 0, 20],
  [1, "tabs", 1, 40],
  [1, "nudges", 1, 20],
  [2, "files", 2, 30],
  [2, "canvas_titles", 0, 10],
  [2, "tabs", 1, 10],
  [2, "nudges", 0, 10],
  [3, "files", 0, 20],
  [3, "canvas_titles", 0, 5],
  [3, "tabs", 0, 5],
  [3, "nudges", 0, 5],
];

const LEVEL_WHAT: Record<string, string> = {
  files: "files listed",
  canvas_titles: "canvas titles named",
  tabs: "open tabs named",
  nudges: "suggestions recalled",
};

export const KEYS: readonly QwKey[] = [
  // turn.gate
  at("turn.gate", "copy:concurrent").copyTable(
    "gate.CONCURRENT_RUNS",
    "Another question is still running: one, or several",
    { entries: { one: [], many: ["count"] } }
  ),
  at("turn.gate", "copy:gate-lines").copyTable(
    "gate.LINES",
    "Why a question is turned away: an eval stopped, agents paused, a second Retry, a chat still answering"
  ),

  // turn.brief: sizes
  size.num(
    "briefing.token_cap",
    "The briefing's ceiling, in tokens (4 characters each); past it the briefing steps down, then is cut",
    600,
    3000,
    100
  ),
  ...LEVEL_RANGES.map(([level, what, min, max]) =>
    size.num(
      `briefing.level${level}_${what}`,
      `Step-down level ${level}: ${LEVEL_WHAT[what]} at most`,
      min,
      max
    )
  ),
  size.num(
    "briefing.name_chars",
    "A quoted file name or title, at most this many characters",
    40,
    200,
    5
  ),
  size.num(
    "briefing.made_line_chars",
    "One line about a file this chat made, at most this many characters",
    200,
    2000,
    50
  ),
  // turn.brief: what the gather reads
  reads.num(
    "briefing.files_read",
    "Workspace files read for the briefing (newest first)",
    20,
    200,
    10
  ),
  reads.num("briefing.canvas_titles_read", "Canvas block titles read for the briefing", 1, 20),
  reads.num("briefing.file_jobs_shown", "The chat's newest file jobs the briefing names", 1, 10),
  reads.num("briefing.open_offers_shown", "The chat's open file offers the briefing names", 1, 10),
  // turn.brief: words
  at("turn.brief", "prompt:briefing-blocks").promptTable(
    "briefing.BLOCKS",
    "The briefing's sentences, block by block (labels and plurals stay code)",
    {
      entries: {
        header: [],
        files_none: [],
        files_more: ["more"],
        file_added: ["day"],
        file_report: [],
        file_read: [],
        file_unread: [],
        saved_none: [],
        saved_more: ["more"],
        saved_on: ["day"],
        report_none: [],
        report_none_taken_back: [],
        report_open_doc: [],
        report_now: [],
        report_taken_back: ["filings"],
        report_aim: ["aim"],
        report_earlier: ["titles"],
        part_to_come: [],
        part_edited: [],
        part_unseen: ["count"],
        report_no_parts: [],
        plan_none: [],
        plan_have: ["have", "parts", "words"],
        plan_first_empty: ["part"],
        plan_none_empty: [],
        plan_last_added: ["part"],
        attention_unknown: [],
        attention_open: ["name"],
        attention_open_closed: ["name"],
        attention_panel_empty: [],
        attention_nothing_open: [],
        attention_unnamed: [],
        attention_tabs: ["tabs"],
        attention_tabs_more: ["tabs", "more"],
        attention_opened: ["names"],
        attention_report_seen: [],
        attention_report_unseen: [],
        canvas_unknown: [],
        canvas_open: [],
        canvas_closed: [],
        canvas_line: ["state", "blocks"],
        canvas_line_titles: ["state", "blocks", "titles"],
        thread_answers: ["answers"],
        thread_answers_list: ["answers", "list"],
        thread_answer: ["n", "label"],
        thread_exploring: [],
        thread_nudges: ["nudges"],
        thread_nudge: ["kind", "at", "outcome"],
        thread_waiting: ["question"],
        cut: [],
      },
    }
  ),
  at("turn.brief", "prompt:offer-rows").promptTable(
    "briefing.OFFER_ROWS",
    "An open card in the briefing: its rows with their flags, or its changes, and what holds Make back",
    {
      entries: {
        head: ["slides", "waiting"],
        head_none: ["slides"],
        added: ["added", "pages"],
        row: ["slide", "title"],
        row_flagged: ["slide", "title", "why"],
        more: ["more", "read"],
        counts: ["slides", "list"],
        changes_head: ["changes"],
        change: ["slide", "words"],
        add: ["slide", "words"],
        add_ok: ["slide", "words"],
        add_flagged: ["slide", "words", "why"],
        remove: ["slide"],
        move: ["slide", "to"],
        new_title: ["title"],
        changes_counts: ["changes", "list"],
        changes_waiting: ["list"],
        changes_no_button: [],
        blocked: ["reason"],
        sign_off: ["cap", "slides"],
        // S6: a card the analyst changed (their edits are saved on it).
        edited: [],
        joiner: [],
        // 28 Nov (live walk S2-S6): who the card is for, and what on it is the analyst's own.
        reader: ["reader"],
        reader_theirs: ["reader"],
        typed: ["slides"],
        thesis_theirs: ["thesis"],
      },
    }
  ),
  // 28 Nov (live walk C4): the turn that researches a first outline brings its card back.
  at("turn.brief", "prompt:offer-rows").promptTable(
    "briefing.SIGNED_OFF",
    "A first outline is open: its card comes back from the turn that researches it (in the briefing, at the last tool rounds, and in a write with no tools when it did not)",
    {
      entries: {
        briefing: ["sign_off"],
        rounds_left: ["address"],
        no_card: ["address"],
      },
    }
  ),
  // Walk 5 Dec (N-B1): a researched card with a waiting slide comes back from the turn that writes what it needs.
  at("turn.brief", "prompt:offer-rows").promptTable(
    "briefing.WAITING_CARD",
    "A card has a slide with nothing to draw on: it comes back from the turn that writes what the slide needs, offered before the answer (in the briefing, and on a turn the card's button started, at the last tool rounds and in a write with no tools when it did not)",
    {
      entries: {
        briefing: [],
        rounds_left: ["address"],
        no_card: ["address"],
      },
    }
  ),
  at("turn.brief", "prompt:job-status").promptTable(
    "briefing.JOB_STATUS",
    "A file job's status: a word per status, and the line they make",
    {
      entries: {
        running: [],
        done: [],
        failed: [],
        stopped: [],
        line: ["status"],
        line_extra: ["status", "extra"],
      },
    }
  ),

  // turn.history
  history.num(
    "history.earlier_sources_max",
    "Earlier sources a follow-up is handed, at most",
    5,
    60
  ),
  history.num("history.earlier_passages_per_source", "Passages kept per earlier source", 1, 10),
  history.num(
    "history.earlier_passage_chars",
    "One earlier passage, at most this many characters",
    200,
    3000,
    100
  ),
  history.num(
    "history.earlier_body_chars",
    "How much of a stored page a follow-up reads back, in characters",
    1000,
    20000,
    500
  ),
  history.num(
    "history.earlier_rebuild_max",
    "Earlier sources whose figures are rebuilt from their page in one turn (0: none)",
    0,
    20
  ),

  // turn.plan
  at("turn.plan", "prompt:sizing").prompt(
    "plan.SIZING",
    "The planner's prompt: how to size a question"
  ),
  at("turn.plan", "prompt:sizing").promptTable(
    "plan.AGENDA",
    "The research plan's words (serious tier); the numbers are the tier's budget",
    {
      entries: {
        brief: ["quick", "standard", "deep"],
        line: ["depth", "rounds", "searches", "reads"],
      },
    }
  ),
  at("turn.plan", "config:planner").num(
    "plan.max_angles",
    "Search angles kept from the planner, at most (its prompt asks for 2 to 6)",
    2,
    12
  ),
  at("turn.plan", "config:planner").num(
    "plan.max_tokens",
    "The planner's output room, in tokens",
    500,
    4000,
    100
  ),

  // turn.error
  at("turn.error", "copy:internal-error").copy(
    "error.INTERNAL",
    "Said in place of an internal error (the patterns that pick one stay code)"
  ),

  // turn.persist
  at("turn.persist", "config:excerpt").num(
    "persist.excerpt_chars",
    "A source's stored excerpt and a citation card's passage, at most this many characters",
    100,
    2000,
    50
  ),

  // tool.make_file
  at("tool.make_file", "prompt:assumptions").promptTable(
    "make-file.ASSUMPTIONS_NOTE",
    "Added to the offer's result when it carries Moe's own assumptions: one, or several",
    { entries: { one: ["list"], many: ["list"] } }
  ),
];
