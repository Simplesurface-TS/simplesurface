/**
 * Quick-win keys for the research area (see meta.ts): the image reader, the research loop and its forced write, the
 * model calls' timeouts, the search and read tools (Exa, the page check), the canvas tool, citation ranges, the
 * citation check's batches and rewrite, and the doubts' claim clip.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const VISION = `${API}/moe-next/vision.ts`;
const RUN = `${API}/moe-next/run.ts`;
const FALLBACK = `${API}/moe-next/fallback.ts`;
const LLM = `${API}/moe-next/llm.ts`;
const CANVAS = `${API}/moe-next/canvas.ts`;
const PLACER = `${API}/routes/moe/canvas-placement.ts`;
const EXA = `${API}/lib/search-providers/exa.ts`;
const TOOLS = `${API}/moe-next/tools.ts`;
const PAGE_CHECK = `${API}/moe-next/page-check.ts`;
const CITE = `${API}/moe-next/cite.ts`;
const CHECK = `${API}/moe-next/check.ts`;
const DOUBTS = `${API}/moe-next/doubts.ts`;
const SOURCES = `${API}/moe-content/sources.ts`;

const slot = (node: string, id: string, label: string, path: string, anchor: string): QwSlot => ({
  node,
  id,
  kind: id.split(":")[0] as QwSlot["kind"],
  label,
  path,
  anchor,
});

export const SLOTS: readonly QwSlot[] = [
  slot(
    "turn.images",
    "prompt:image-reader",
    "What the image reader is told",
    VISION,
    "prompt:vision.IMAGE_READER_PROMPT"
  ),
  slot(
    "turn.images",
    "config:image-reader",
    "The image reader's limits",
    VISION,
    "setting:vision.timeout_ms"
  ),
  slot(
    "turn.research",
    "config:research-loop",
    "The research loop's limits",
    RUN,
    "setting:run.max_calls_per_round"
  ),
  slot(
    "turn.research",
    "config:answer-hygiene",
    "What is taken out of a reply before it is an answer: tool-call markup, working notes, internal words",
    `${API}/moe-next/answer-hygiene.ts`,
    "rule:answer.TOOL_MARKUP"
  ),
  slot(
    "turn.research",
    "copy:internal-words",
    "The analyst's words for the loop's limits and the filing's source rule",
    `${API}/moe-next/answer-hygiene.ts`,
    "copy:answer.INTERNAL_WORDS"
  ),
  slot(
    "turn.research",
    "prompt:loop-nudges",
    "What the loop tells the model between rounds",
    RUN,
    "prompt:run.LOOP_NUDGES"
  ),
  slot(
    "turn.research",
    "copy:fallback-line",
    "When the $$ models aren't answering",
    FALLBACK,
    "copy:fallback.LINE"
  ),
  slot(
    "turn.answer",
    "config:forced-write",
    "The last call, tools off",
    RUN,
    "setting:run.write_attempts"
  ),
  slot(
    "turn.llm",
    "config:timeouts",
    "How long a model call may take",
    LLM,
    "setting:llm.call_timeout_ms"
  ),
  slot(
    "turn.llm",
    "config:temperature",
    "Each model's sampling temperature, when a call asks for none",
    LLM,
    "setting:llm.temperature_pct"
  ),
  slot(
    "skill.tooldesc",
    "config:canvas-title",
    "The canvas title's cap in code",
    CANVAS,
    "setting:canvas.title_max_chars"
  ),
  slot(
    "tool.search",
    "config:search",
    "A search's results and limits",
    EXA,
    "setting:search.results"
  ),
  slot(
    "tool.search",
    "config:search-rules",
    "Sources a search leaves out",
    EXA,
    "rule:search.EXCLUDED_DOMAINS"
  ),
  slot(
    "tool.read",
    "config:read",
    "What a read shows, and how much",
    TOOLS,
    "setting:read.shown_chars"
  ),
  slot("tool.read", "config:exa", "Exa's retries and time limits", EXA, "setting:exa.retries"),
  slot(
    "tool.read",
    "config:page-check",
    "When a page is not the page",
    PAGE_CHECK,
    "rule:page-check.WALL_PHRASES"
  ),
  slot(
    "tool.read",
    "prompt:read-artefact",
    "What Moe reads of its own card or file job",
    `${API}/routes/moe/artefact-read.ts`,
    "prompt:read.ARTEFACT"
  ),
  slot(
    "tool.read",
    "prompt:read-results",
    "What Moe hears when a read gives nothing",
    TOOLS,
    "prompt:tools.READ_RESULTS"
  ),
  slot(
    "tool.canvas",
    "config:canvas",
    "Blocks a turn may place",
    PLACER,
    "setting:canvas.max_blocks"
  ),
  slot(
    "tool.canvas",
    "prompt:canvas-messages",
    "What Moe hears when a block can't be placed or changed",
    CANVAS,
    "prompt:canvas.MESSAGES"
  ),
  slot("turn.cite", "config:ranges", "How long an id range may be", CITE, "setting:cite.max_range"),
  slot(
    "turn.check.claims",
    "prompt:repair",
    "The one rewrite's prompt",
    CHECK,
    "prompt:check.REPAIR_SYSTEM"
  ),
  slot(
    "turn.check.claims",
    "config:check",
    "The check's batches and limits",
    CHECK,
    "setting:check.batch"
  ),
  slot(
    "turn.check.doubts",
    "config:doubts",
    "How much of a claim a doubt keeps",
    DOUBTS,
    "setting:doubts.claim_chars"
  ),
  // F2 (18 Nov): a stored source's clean title and publisher, captured once (packages/shared/src/source-label.ts).
  slot(
    "tool.search",
    "config:source-names",
    "How a source's title is cleaned when it is stored: words that name no document, labels, boilerplate",
    SOURCES,
    "rule:sources.GENERIC_TITLE"
  ),
];

/** Exa's retries and time limits apply to searches and reads alike: shown on both nodes. */
const EXA_ALSO = [{ node: "tool.search", slot: "config:search" }];

export const KEYS: readonly QwKey[] = [
  // turn.images (vision.ts)
  at("turn.images", "prompt:image-reader").prompt(
    "vision.IMAGE_READER_PROMPT",
    "What the image reader is told to write out"
  ),
  at("turn.images", "config:image-reader").num(
    "vision.timeout_ms",
    "The longest one image read may take (ms)",
    15_000,
    180_000,
    1_000
  ),
  at("turn.images", "config:image-reader").num(
    "vision.max_tokens",
    "The most the image reader may write (tokens)",
    1_000,
    16_000,
    100
  ),

  // turn.research (run.ts, fallback.ts)
  at("turn.research", "config:research-loop").num(
    "run.max_calls_per_round",
    "Tool calls run in one round at most (the rest are skipped)",
    1,
    12
  ),
  at("turn.research", "config:research-loop").num(
    "run.round_max_tokens",
    "The most the model may write in one research round (tokens)",
    4_000,
    32_000,
    1_000
  ),
  at("turn.research", "config:research-loop").num(
    "run.draft_min_chars",
    "Text beside a tool call longer than this is kept as a draft answer (characters)",
    200,
    3_000,
    50
  ),
  // 12 Nov: what a model writes that is not an answer (moe-next/answer-hygiene.ts).
  at("turn.research", "config:answer-hygiene").rule(
    "answer.TOOL_MARKUP",
    "A tool call written as text (DSML and the common wrappers)",
    {
      form: "regex",
      flags: "",
      match: [
        '<｜DSML｜tool_calls><｜DSML｜invoke name="place_on_canvas">',
        "<tool_call>{}</tool_call>",
      ],
      miss: ["The table is on the canvas.", "Use <b>bold</b> sparingly."],
    }
  ),
  at("turn.research", "config:answer-hygiene").rule(
    "answer.NOTES_LEAD",
    "Working notes at the start of a reply",
    {
      form: "regex",
      flags: "i",
      match: [
        "I have what I need. Here is the answer.",
        "I have enough to write a solid answer. Let me note the key finding. ---",
        "Let me pull the FY25 figures from the table.",
      ],
      miss: [
        "Here is the answer.",
        "Revenue was SEK 168 billion.",
        "Let me know if you want more.",
      ],
    }
  ),
  at("turn.research", "config:answer-hygiene").rule(
    "answer.LIMIT_WORDS",
    "The research loop's words for its limits",
    {
      form: "regex",
      flags: "i",
      match: [
        "I ran out of tool budget",
        "my search budget ran out",
        "two tool rounds",
        "The search budget ran out",
        "I ran out of search budget",
      ],
      miss: [
        "the marketing budget",
        "I ran out of time",
        "a round of funding",
        "the EU research budget rose",
        "a paid search budget",
      ],
    }
  ),
  at("turn.research", "config:answer-hygiene").rule(
    "answer.SOURCE_RULE_WORDS",
    "The filing's rule that every figure has a source, by its internal name",
    {
      form: "regex",
      flags: "i",
      match: ["left out by its source check", "the source check left out"],
      miss: ["check the source", "the sources I checked"],
    }
  ),
  at("turn.research", "copy:internal-words").copyTable(
    "answer.INTERNAL_WORDS",
    "Said in place of the loop's limits and the filing's source rule",
    { entries: { limit: [], source_rule: [] } }
  ),
  at("turn.research", "prompt:loop-nudges").promptTable(
    "run.LOOP_NUDGES",
    "What the loop tells the model: no tool call, too many calls, rounds left, write now",
    {
      entries: {
        no_tool_call: [],
        not_answer: [],
        think_less: [],
        skipped: [],
        rounds_left_one: [],
        rounds_left_many: ["left"],
        last_round: [],
        report_budget: [],
      },
    }
  ),
  at("turn.research", "copy:fallback-line").copy(
    "fallback.LINE",
    "The line when the $$ models aren't answering and the answer runs on $"
  ),

  // turn.answer (run.ts: the forced write)
  at("turn.answer", "config:forced-write").num(
    "run.write_attempts",
    "Calls asking for the answer, tools off, before the turn fails",
    1,
    4
  ),
  at("turn.answer", "config:forced-write").num(
    "run.write_max_tokens",
    "The most the model may write in the answer call (tokens)",
    4_000,
    32_000,
    1_000
  ),

  // turn.llm (llm.ts)
  at("turn.llm", "config:timeouts").num(
    "llm.network_retry_ms",
    "Wait before asking a host again after a network failure (ms, times the try)",
    250,
    10_000,
    250
  ),
  at("turn.llm", "config:timeouts").num(
    "llm.call_timeout_ms",
    "The longest a whole model call may run (ms)",
    60_000,
    600_000,
    5_000
  ),
  at("turn.llm", "config:timeouts").num(
    "llm.first_byte_ms",
    "How long a host may stay silent before the next host is asked (ms, for a normal call)",
    15_000,
    240_000,
    5_000
  ),
  at("turn.llm", "config:timeouts").num(
    "llm.first_token_ms",
    "How long a chat turn's streamed call waits for the host's first token before the backup host is asked (ms; the last host gets the full wait, and a started answer is never cut)",
    3_000,
    120_000,
    1_000
  ),
  at("turn.llm", "config:timeouts").num(
    "llm.first_token_build_ms",
    "The same first-token wait for a build step's or a workflow helper's streamed call (ms)",
    5_000,
    180_000,
    1_000
  ),
  // Per-model temperature, in hundredths, read in llm.ts where the request is built (models.ts holds the defaults).
  // Only the models whose request carries one: the OpenAI models take only their default and are sent none.
  ...[
    ["kimi-k3", "Kimi K3"],
    ["deepseek-v4-pro", "DeepSeek V4 Pro"],
    ["minimax-m3", "MiniMax M3"],
    ["glm-5.3", "GLM-5.3"],
    ["glm-5.3-flash", "GLM-5.3 Flash"],
    ["deepseek-v4-flash", "DeepSeek V4 Flash"],
    ["image-reader", "the image reader"],
    ["voice-groq", "the chat voice (Groq)"],
  ].map(([model, name]) =>
    at("turn.llm", "config:temperature").num(
      `llm.temperature_pct.${model}`,
      `Temperature for ${name} (hundredths: 60 = 0.6)`,
      0,
      120,
      5
    )
  ),

  // skill.tooldesc: the canvas title's cap in code (the spec says "under 80"; the split brain stays, see the report)
  {
    ...at("skill.tooldesc", "config:canvas-title").num(
      "canvas.title_max_chars",
      "A canvas block's title is cut to this many characters",
      40,
      200,
      10
    ),
    also: [{ node: "tool.canvas", slot: "config:canvas" }],
  },

  // tool.search (exa.ts, tools.ts)
  at("tool.search", "config:search").num("search.results", "Results a search asks for", 1, 10),
  at("tool.search", "config:search").num(
    "search.highlight_chars",
    "The longest passage a search result gives (characters)",
    200,
    2_400,
    50
  ),
  at("tool.search", "config:search").num(
    "search.highlight_min_chars",
    "A search passage this short or shorter is dropped (characters)",
    0,
    200,
    5
  ),
  {
    ...at("tool.read", "config:exa").num("exa.retries", "Retries when Exa is busy or down", 0, 4),
    also: EXA_ALSO,
  },
  {
    ...at("tool.read", "config:exa").num(
      "exa.retry_backoff_ms",
      "Wait before an Exa retry (ms, times the retry)",
      250,
      10_000,
      250
    ),
    also: EXA_ALSO,
  },
  {
    ...at("tool.read", "config:exa").num(
      "exa.timeout_ms",
      "The longest a search may take (ms)",
      10_000,
      120_000,
      1_000
    ),
    also: EXA_ALSO,
  },
  // Not audit rows: the page read's and the whole-page read's own time limits (exa.ts), found unkeyed beside the rest.
  at("tool.read", "config:exa").num(
    "exa.read_timeout_ms",
    "The longest a page read may take (ms; keep it above the live-crawl wait)",
    30_000,
    120_000,
    1_000
  ),
  at("tool.read", "config:exa").num(
    "exa.full_read_timeout_ms",
    "The longest a whole-page read may take (ms; a cited source read in full)",
    30_000,
    180_000,
    1_000
  ),
  at("tool.search", "config:search-rules").rule(
    "search.EXCLUDED_DOMAINS",
    "Sites a search never returns (one a line; a site's subdomains too)",
    {
      form: "lines",
      test: "host",
      match: ["linkedin.com", "in.linkedin.com", "reddit.com", "www.youtube.com"],
      miss: ["statista.com", "mckinsey.com", "reuters.com", "example.org"],
    }
  ),
  at("tool.search", "config:search-rules").rule(
    "search.PROXY_URL",
    "Links dropped from results: library proxies and Exa's library pages",
    {
      form: "regex",
      flags: "i",
      match: [
        "https://www-statista-com.libproxy.mit.edu/statistics/1",
        "https://ezproxy.lib.uni.edu/login?url=https://www.ft.com/a",
        "https://exa.ai/library/abc",
      ],
      miss: [
        "https://www.statista.com/statistics/1",
        "https://www.reuters.com/business/proxy-war-2024",
        "https://www.library.org/report",
      ],
    }
  ),

  // tool.read (tools.ts, exa.ts, page-check.ts)
  at("tool.read", "config:read").num(
    "read.shown_chars",
    "A page's passages are chosen from its first this many characters",
    2_000,
    20_000,
    500
  ),
  at("tool.read", "config:read").num(
    "read.doc_passages",
    "Passages one read of a workspace file gives back at most",
    4,
    40
  ),
  at("tool.read", "config:read").num(
    "read.page_passages",
    "Passages a PDF read shows at most",
    1,
    12
  ),
  at("tool.read", "config:read").num(
    "read.doc_reads",
    "Workspace files (and stored PDF pages) one turn may read",
    1,
    20
  ),
  at("tool.read", "config:read").num(
    "exa.read_highlight_chars",
    "The longest passage Exa picks from a page read (characters)",
    400,
    6_000,
    100
  ),
  at("tool.read", "config:read").num(
    "exa.livecrawl_timeout_ms",
    "How long Exa may spend fetching a page live (ms; under the read's own 45 s)",
    3_000,
    25_000,
    1_000
  ),
  at("tool.read", "config:page-check").num(
    "page-check.thin_chars",
    "A page with less text than this is no article (characters)",
    50,
    1_500,
    10
  ),
  at("tool.read", "config:page-check").num(
    "page-check.wall_one_max_chars",
    "One wall phrase on a page shorter than this makes it a wall (characters)",
    300,
    3_000,
    100
  ),
  at("tool.read", "config:page-check").num(
    "page-check.wall_two_max_chars",
    "Two wall phrases on a page shorter than this make it a wall (characters)",
    1_000,
    10_000,
    100
  ),
  at("tool.read", "config:page-check").num(
    "page-check.menus_max_chars",
    "A page shorter than this with almost no sentences is menus (characters)",
    1_000,
    10_000,
    100
  ),
  at("tool.read", "config:page-check").num(
    "page-check.menus_prose_min_chars",
    "Sentence text such a page needs to count as an article (characters)",
    50,
    1_500,
    10
  ),
  at("tool.read", "config:page-check").rule(
    "page-check.WALL_PHRASES",
    "Phrases of pages that stand in for the content: sign-ins, paywalls, cookie and robot checks (one pattern a line, lower case)",
    {
      form: "regex-lines",
      flags: "",
      match: [
        "please enable javascript to view this page",
        "subscribe now to keep reading",
        "sign in to continue",
        "are you a robot?",
        "we use cookies to improve your experience",
        "access denied",
      ],
      miss: [
        "revenue grew 12% in 2024",
        "the company signed in 2023 a deal worth $3 billion",
        "capsule sales in germany were 1.3 billion euros",
      ],
    }
  ),
  at("tool.read", "prompt:read-artefact").promptTable(
    "read.ARTEFACT",
    "What Moe reads of its own card (offer://) or file job (job://)",
    {
      entries: {
        not_found: [],
        card_head: ["address", "status", "kind", "title"],
        card_deck: ["address"],
        card_reader: ["reader"],
        card_units: ["units"],
        card_added: ["count", "added", "pages"],
        card_rows: [],
        card_row: ["slide", "title", "from"],
        card_row_flagged: ["slide", "title", "from", "flag"],
        card_changes: [],
        change: ["slide", "words"],
        add: ["slide", "words"],
        add_from: ["slide", "words", "from"],
        add_flagged: ["slide", "words", "from", "flag"],
        remove: ["slide"],
        move: ["slide", "to"],
        new_title: ["title"],
        card_note: ["note"],
        card_blocked: ["reason"],
        card_sign_off: ["cap", "slides"],
        // S6: a card the analyst changed (their edits are saved on it).
        card_edited: [],
        card_edited_title: ["title"],
        card_edited_thesis: ["thesis"],
        // 28 Nov: the analyst's own reader and titles on the card.
        card_reader_theirs: ["reader"],
        card_typed: ["slides"],
        // Looks (S4): the look a new deck's card shows, whose it is, and Moe's suggestion on it.
        card_look: ["look"],
        card_look_analyst: ["look"],
        card_look_workspace: ["look"],
        card_look_suggested: ["suggested"],
        status_open: [],
        status_started: [],
        status_replaced: [],
        status_declined: [],
        job_head: ["address", "status", "kind", "title"],
        job_running: [],
        job_done: [],
        job_failed: [],
        job_stopped: [],
        job_from: ["address"],
        job_file: ["address"],
        job_units: ["units"],
        job_outcome: ["line"],
        job_ended: ["note"],
        job_edited: ["line"],
        job_earlier: ["version"],
        job_not_done: ["items"],
        job_not_done_item: ["slide", "why"],
        job_cost: ["cost"],
        job_cost_free: ["cost"],
      },
    }
  ),
  at("tool.read", "prompt:read-results").promptTable(
    "tools.READ_RESULTS",
    "What Moe hears when a page is empty or a wall, pages can't be read, or it reads a simpledoc",
    { entries: { nothing_read: [], wall_read: [], pages_note: [], draft_note: ["pages"] } }
  ),

  // tool.canvas (canvas-placement.ts, canvas.ts)
  at("tool.canvas", "config:canvas").num(
    "canvas.max_blocks",
    "Blocks one answer may place or change on the canvas",
    1,
    20
  ),
  at("tool.canvas", "prompt:canvas-messages").promptTable(
    "canvas.MESSAGES",
    "What Moe hears when a block can't be placed or changed, and the board's words",
    {
      entries: {
        no_pages: [],
        no_columns: [],
        no_rows: [],
        board_head: ["count"],
        board_more: ["count"],
        board_ask: ["refs"],
        no_block: ["ref"],
        bad_action: [],
        no_near: [],
        not_editable: ["ref", "kind"],
        chart_not_editable: ["ref"],
        no_from: [],
        not_a_table: ["ref", "kind"],
        table_unread: ["ref"],
        bad_cite_column: ["row", "col"],
        cite_in_source_column: ["row", "col"],
        ask_first: ["ref"],
        changed_since: ["ref", "line"],
        gone: ["ref"],
        not_connected: [],
        unread: [],
        edited: ["ref"],
        moved: ["ref", "near"],
        removed: ["ref"],
        receipt: [],
        // H5: a picture of this chat on the canvas.
        no_image: [],
        unknown_picture: ["id"],
        drawn_on_canvas: [],
        drawn_chat_only: [],
        no_picture: [],
        // T12: a placement the analyst's message did not ask for.
        not_asked: [],
        // K8: a colleague's shared block on the analyst's canvas (its board mark, and the refusal to change it).
        board_author: ["name"],
        a_colleague: [],
        ask_first_shared: ["ref", "name"],
        colleagues_block: ["ref", "name"],
      },
    }
  ),

  // turn.cite (cite.ts)
  at("turn.cite", "config:ranges").num(
    "cite.max_range",
    "The most ids a range like [S11–S16] may stand for",
    5,
    100
  ),

  // turn.check.claims (check.ts)
  at("turn.check.claims", "prompt:repair").prompt(
    "check.REPAIR_SYSTEM",
    "The rewrite's prompt for claims that failed the check (its JSON line stays code)"
  ),
  at("turn.check.claims", "config:check").num("check.batch", "Claims checked in one call", 1, 20),
  at("turn.check.claims", "config:check").num(
    "check.judge_max_tokens",
    "The most the checker may write for one batch (tokens)",
    1_000,
    16_000,
    100
  ),
  at("turn.check.claims", "config:check").num(
    "check.judge_timeout_ms",
    "The longest the check waits on the checker; a batch not back by then stays unchecked (ms)",
    10_000,
    240_000,
    5_000
  ),
  at("turn.check.claims", "config:check").num(
    "check.repair_max_tokens",
    "The most the rewrite may write (tokens)",
    1_000,
    16_000,
    100
  ),

  // turn.check.doubts (doubts.ts)
  at("turn.check.doubts", "config:doubts").num(
    "doubts.claim_chars",
    "A doubt keeps this much of its sentence (characters)",
    60,
    1_000,
    10
  ),

  // tool.search: a source's title as stored (moe-content/sources.ts, read by db/moe-sources.ts)
  at("tool.search", "config:source-names").rule(
    "sources.GENERIC_TITLE",
    "A part of a page title that names no document (a search page's, a site's own)",
    {
      form: "regex",
      flags: "i",
      match: ["Search for All Records", "Home", "PDF", "Full Text", "Sign in", "Untitled"],
      miss: ["Global EV Outlook 2025", "Heat pump sales in Europe", "Homes for sale index"],
    }
  ),
  at("tool.search", "config:source-names").rule(
    "sources.LEAD_LABEL",
    "A label before a document's name, taken off (when a word follows it, or it is in brackets)",
    {
      form: "regex",
      flags: "i",
      match: ["Article Heat pumps in Europe", "[PDF] Annual report", "Review Article The market"],
      miss: ["Articles of association", "Heat pump article", "The article"],
    }
  ),
  at("tool.search", "config:source-names").rule(
    "sources.BOILERPLATE",
    "Text that opens a page's boilerplate, not a title (one pattern a line)",
    {
      form: "regex-lines",
      flags: "i",
      match: [
        "DISCLAIMER This report was prepared as an account of work",
        "This website uses cookies to improve your experience",
        "Copyright 2025 Example Ltd. All rights reserved",
        "Privacy Policy",
        "Cookie settings",
      ],
      miss: [
        "Notices of proposed rulemaking in 2025",
        "Cookie market in Europe 2025",
        "Copyright reform in the EU",
        "Privacy policy enforcement trends",
        "Neither boom nor bust: storage in 2025",
      ],
    }
  ),
  at("tool.search", "config:source-names").rule(
    "sources.SECOND_LANGUAGE_WORDS",
    "A second language's small words: a title given in two languages keeps its first",
    {
      form: "lines",
      test: "word",
      match: ["Transición energética y expansión de energías renovables", "die Energiewende"],
      miss: ["Energy transition and expansion of renewables"],
    }
  ),
  at("tool.search", "config:source-names").rule(
    "sources.SECOND_LEVEL_LABELS",
    "Labels under a country code that are no site's own name (gov in ons.gov.uk)",
    {
      form: "lines",
      test: "word",
      match: ["gov", "co", "ac"],
      miss: ["ons", "ehpa", "osti"],
    }
  ),
];
