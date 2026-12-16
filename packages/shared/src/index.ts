export * from "./types/index.js";
export * from "./validation/index.js";
export * from "./moe-tools.js";
export * from "./migrations/blocks.js";
// Sprint 26.1 — pure helpers that convert legacy result-table block-data
// (researchResultTable / marketSizingResultTable / swotResultTable) into
// unified TableBlockData + aiProvenance. Consumed by both the v2 block
// migration step and the SSE bridge once it emits the unified shape
// directly (Sprint 26.2/26.3/26.4).
export * from "./migrations/result-table-to-table.js";
export * from "./onlyoffice-steps.js";
// Sprint M2 (PR M2-A leg 3) — deterministic strip of a leaked tool/block
// directive lead-in ("table:Now let me…") from Moe chat prose. Shared by the
// server (orchestrator, new runs) + client (message-segments, hydration).
export * from "./moe-chat-text.js";
// Issue #30 — structural, presentation-only cleanup for scraped web source
// markdown. Shared by the server (at-storage, new Firecrawl snapshots) and
// the client (at-render, covers legacy rows with no migration).
export * from "./markdown-source-cleanup.js";
// FIXES 2026-08-09 (2b) — one shared hostname helper for source chip/pane
// labels, replacing four hand-rolled copies that unsafely fell back to the
// raw URL (not a "web" fallback) on parse failure.
export * from "./safe-hostname.js";
// Wave 1 — which kinds of file Moe can read. Shared so the composer, the @-menu and the API's readers agree.
export * from "./file-kind.js";
// Collaboration (K3): people in a workspace, and the email-domain rule the 2-domain limit counts.
export * from "./collab-people.js";
// Smart update — the one URL key for "same source?" (Moe evidence + simple.docs Sources merge).
export * from "./norm-url.js";
// Money M1 (4 Nov): the house format for every amount a piece of work ends with ("13¢", "13¢ · not charged").
export * from "./money.js";
// Moe asks the analyst rather than answers (no citation, a question): the claim check has nothing to check.
export * from "./moe/asks-the-analyst.js";
// Moe bench — trace step kinds, expectations, set schema and result types shared by the API and the bench page.
export * from "./moe/bench.js";
export * from "./moe/bench-docs.js";
export * from "./moe/deck-measures.js";
export * from "./moe/content.js";
export * from "./moe/slides-bench.js";
export * from "./moe/looks-studio.js";
export * from "./moe/key-place.js";
// The turn ledger (H1): one typed record of every action Moe took in a turn, with its real outcome.
export * from "./moe/ledger.js";
export * from "./moe/parity.js";
export * from "./moe/commands.js";
// The live turn box (H6): what one turn read and did, for Check a run and "Make an eval from this turn".
export * from "./moe/turn-box.js";
export * from "./moe/quickwins/index.js";
export * from "./moe/nodes.js";
// Suggestion chips (Home, the workspace's empty panel): the chip shape the API sends and the web shows.
export * from "./moe/suggestion-chips.js";
export * from "./moe/workflow.js";
// Founder alerts: the Bench switches of the founder's emails (apps/api/src/lib/founder-alerts.ts).
export * from "./moe/founder-alerts.js";
// Uploads: one 30 MB limit (Cloud Run refuses requests over 32 MiB) and the plain lines about it.
export * from "./upload-limit.js";
// First-step guides: their ids and what GET /user/guides answers.
export * from "./guides.js";
// Where a sign-up came from: the record's shape and its cleaning, shared by the browser and the API.
export * from "./signup-attribution.js";
// simpleslides (slice 1): a deck made as HTML pages, its stored shape and how a page is framed.
export * from "./simpleslides.js";
// 3.5.16: a long deck's split (the cover, content, section openers and a summary) under the ceiling.
export * from "./deck-split.js";
// A drawn page's parts where the browser put them (the slide renderer's POST /layout), for the deck's .pptx.
export * from "./slide-layout.js";
// F2 (18 Nov): a web source's clean title and publisher, captured once when it is stored (moe_sources).
export * from "./source-label.js";
// simplesheets (phase 1): the words the web reads about a simplesheet.
export * from "./simplesheets.js";
