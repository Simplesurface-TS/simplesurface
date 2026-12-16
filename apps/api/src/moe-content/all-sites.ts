/**
 * Every module that defines a content-store key (design §3: "all-sites.ts imports every site module for tests only").
 * Routes never import this file, which keeps moe-content out of a cycle with the route files; at runtime every site
 * module loads before listen anyway. Builder B owns this list: a new site module goes here, and the reach test
 * (__tests__/reach.test.ts) fails until every v1 key is defined by one of them.
 */
import "../moe-next/chat-kit.js";
import "../document-agents/skills.js";
import "../moe-next/agent.js";
import "../moe-next/briefing.js";
import "../moe-next/check.js";
import "../moe-next/run.js";
import "../moe-next/voice.js";
// The suggestion chips' wording and numbers (Home, the workspace): chat.next_questions.
import "../moe-next/suggestions.js";
import "../moe-next/tools.js";
import "../moe-next/canvas.js";
// H3: the reach lines (MOE_REACH's template parts) and the search-down line.
import "../moe-next/situation.js";
import "../moe-next/search-down.js";
import "../moe-next/put-in-report.js";
import "../document-agents/make-file.js";
import "../document-agents/row-material.js";
import "../moe-next/update/prompts.js";
import "../file-maker/loop.js";
import "../file-maker/formats.js";
import "../file-maker/skills/xlsx.js";
import "../slide-maker/prompts.js";
import "../moe-next/models.js";
import "../lib/file-jobs.js";
import "../routes/moe/harness-turn.js";
// H2: what Moe did in earlier turns (prompt:history.*).
import "../moe-next/history-did.js";
import "../routes/moe/orchestrator.js";
// --- content/quickwins: every site module of the editability quick wins (one block, so merges stay easy) ---
import "../routes/moe/refusals.js";
import "../routes/moe/briefing.js";
import "../moe-next/plan.js";
import "../moe-next/vision.js";
import "../moe-next/fallback.js";
import "../moe-next/llm.js";
import "../lib/search-providers/exa.js";
import "../moe-next/page-check.js";
import "../routes/moe/canvas-placement.js";
import "../moe-next/cite.js";
import "../moe-next/doubts.js";
import "../moe-next/check-claims.js";
import "../moe-next/answer-hygiene.js";
import "../moe-next/asks.js";
import "../routes/moe/put-in-report.js";
import "../routes/moe/file.js";
import "../moe-next/update/engine.js";
import "../moe-next/update/material.js";
import "../moe-next/update/guards.js";
import "../moe-next/filing/lead.js";
import "../moe-next/filing/figure-check.js";
import "../moe-next/filing/leave-out.js";
import "../moe-next/filing/engine.js";
import "../moe-next/filing/undo.js";
import "../document-agents/pptx.js";
// simplesheets phase 0: the engine switch, the Ties sheet's words, and the reader's notes on formula results.
import "../sheets/switch.js";
import "../file-maker/sheets.js";
import "../moe-next/readers/data.js";
// simplesheets phase 1: a simplesheet's rules, checks' words, Sources sheet and switch.
import "../sheets/words.js";
import "../file-maker/simplesheet.js";
import "../sheets/tool.js";
import "../sheets/undo.js";
// simplesheets in the web: the marker, Keep / Undo under the answer, the versions list's file word.
import "../sheets/web-lines.js";
import "../slide-maker/make.js";
// simpleslides (slice 1): the switch, its allowance, and every word of the HTML deck path.
import "../simpleslides/switch.js";
import "../simpleslides/words.js";
// simpleslides step B: the plan's settings.
import "../simpleslides/plan.js";
// simpleslides step D: the look's prompt, lines and settings.
import "../simpleslides/look.js";
// simpleslides (17 Nov): the editor's prompt and settings.
import "../simpleslides/edit.js";
// 28 Nov: the figure check after Make (its result-line words) and the writer's origin line.
import "../simpleslides/figure-source-check.js";
// simpleslides editing (phase 0): the lines a deck changed after it was made says.
import "../simpleslides/change-lines.js";
// simpleslides: a deck changed by asking (the writer's turn and the job's lines).
import "../simpleslides/change.js";
// simpleslides G1 (18 Nov): what code cannot prove is a hint for the reviewer; its triggers and thresholds.
import "../simpleslides/hints.js";
// simpleslides G2 (18 Nov): the catalogue (pieces, examples, sections, deck types, the kit) and its save checks.
import "../simpleslides/bench/catalogue.js";
import "../simpleslides/bench/checks.js";
// C6: the design check (what it looks for; what Moe reads about it).
import "../slide-maker/visual-review.js";
import "../slide-maker/design-check.js";
import "../document-agents/offer.js";
import "../routes/moe/files.js";
import "../file-maker/material.js";
import "../lib/tier-fallback.js";
import "../file-maker/outcome.js";
import "../slide-maker/checks.js";
// Phase 0 (5 Nov): the cut-offs behind the deck score rows 3, 7 and 8.
import "../slide-maker/score-thresholds.js";
import "../slide-maker/message-blocks.js";
import "../slide-maker/claims.js";
import "../slide-maker/mend.js";
import "../document-agents/docx.js";
// Moe draws pictures (22 Oct): the image tool and its drawer.
import "../moe-next/image.js";
import "../routes/moe/image-placement.js";
// --- deep-research (L3): the gather tool (also reached through moe-next/tools.ts), the recipe, the checks ---
import "../deep-research/gather.js";
import "../deep-research/content.js";
import "../deep-research/checks/index.js";
import "../deep-research/workflow.js";
import "../deep-research/checks/number-grade.js";
import "../deep-research/checks/citation.js";
import "../free-form/not-found.js";
// --- feat/workflows: the workflow runtime's settings and copy (one block, so merges stay easy) ---
import "../workflows/keys.js";
// --- K1 (29 Oct): collaboration's switch and lines ---
import "./collab.js";
// --- H6 (30 Oct): the live turn box's switch ---
import "../moe-next/turn-box.js";
// --- Money M1 (4 Nov): the words around every amount ---
import "./money.js";
// --- Phase 0 slice D (5 Nov), Phase 1 S7: the titles judges' prompts (prompt:bench.DECK_TITLES_JUDGE, prompt:bench.OUTLINE_TITLES_JUDGE) ---
import "../evals/bench/judge.js";
// --- Phase 0 slice E (5 Nov): the deck look judge's prompt (prompt:bench.DECK_LOOK_JUDGE) ---
import "../evals/bench/look-judge.js";
// F2 (18 Nov): the shared number reader's tables, and the source word lists a stored source's title is cleaned with.
import "./numbers.js";
import "./sources.js";
// Founder alerts (23 Nov): the switches of the founder's emails (setting:founder_alerts.*).
import "../lib/founder-alerts.js";
