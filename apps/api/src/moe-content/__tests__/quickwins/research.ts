/** The research area's quick-win outputs (see harness.ts): the research loop, its tools, its checks. */
import type { AreaHarness } from "./harness.js";
import { composeResearch } from "./research-probe.js";
import { composeLlm } from "./llm-probe.js";

export const harness: AreaHarness = {
  area: "research",
  compose: async () => ({ ...(await composeResearch()), ...(await composeLlm()) }),
  // Read where no fixture reaches: a wait or a time limit inside a call, or a PDF read (a guarded fetch of its own).
  readAtSite: {
    // F2: read when a batch of sources is stored (db/moe-sources.ts upsertMoeSources → sourceWords();
    // source-label.test drives the cleaning).
    "rule:sources.GENERIC_TITLE": {
      file: "moe-content/sources.ts",
      reads: ["genericTitle: genericTitle()"],
    },
    "rule:sources.LEAD_LABEL": {
      file: "moe-content/sources.ts",
      reads: ["leadLabel: leadLabel()"],
    },
    "rule:sources.BOILERPLATE": {
      file: "moe-content/sources.ts",
      reads: ["boilerplate: boilerplate()"],
    },
    "rule:sources.SECOND_LANGUAGE_WORDS": {
      file: "moe-content/sources.ts",
      reads: ["secondLanguage: secondLanguage()"],
    },
    "rule:sources.SECOND_LEVEL_LABELS": {
      file: "moe-content/sources.ts",
      reads: ["secondLevel: secondLevel()"],
    },
    // C2: read where the board is written and where the canvas tool's description is built (canvas.test and
    // canvas-placement.test drive both).
    "setting:canvas.board_blocks": {
      file: "routes/moe/canvas-placement.ts",
      reads: ["input.maxShown ?? boardBlocks()"],
    },
    "setting:canvas.board_text_chars": {
      file: "routes/moe/canvas-placement.ts",
      reads: ["text: blockText(b, boardTextChars()),"],
    },
    "skill:canvas/SKILL.md": {
      file: "moe-next/canvas.ts",
      reads: ['parseSkill(canvasSkill(), "canvas")'],
    },
    // Emitted by the orchestrator's fallback (review finding 3); openai-fallback.test drives it end to end.
    "copy:fallback.LINE": {
      file: "routes/moe/orchestrator.ts",
      reads: ["label: fallbackLine(), round, fact: true"],
    },
    "setting:vision.timeout_ms": { file: "moe-next/vision.ts", reads: ["timeoutMs: timeoutMs()"] },
    // The check's time limit on its checker (indepth-turn-time.test drives it).
    "setting:check.judge_timeout_ms": {
      file: "moe-next/check.ts",
      reads: ["judgeTimeoutMs()", "signal: late.signal"],
    },
    "setting:llm.network_retry_ms": {
      file: "moe-next/llm.ts",
      reads: ["const retryMs = networkRetryMs();", "pause(retryMs * netFailures"],
    },
    // The first-token deadlines, read where the hosts are tried (llm-stream-failover.test drives them).
    "setting:llm.first_token_ms": {
      file: "moe-next/llm.ts",
      reads: [": firstTokenRunMs();", "streams(host, o) ? firstTokenMs(o) : Infinity"],
    },
    "setting:llm.first_token_build_ms": {
      file: "moe-next/llm.ts",
      reads: ["? firstTokenBuildMs()", "streams(host, o) ? firstTokenMs(o) : Infinity"],
    },
    // R1: a research round's wait on a silent host, passed on its chat() call (run-host-failover.test drives it).
    "setting:llm.first_byte_round_ms": {
      file: "moe-next/run.ts",
      reads: [
        "const roundFirstByteMs = firstByteRoundMs();",
        "failoverFirstByteMs: roundFirstByteMs,",
      ],
    },
    "setting:read.page_passages": {
      file: "moe-next/tools.ts",
      reads: ['asked && "passages" in asked ? asked.passages : page.passages', "pagePassages()"],
    },
    // What a read says on a page with no page numbers, and on a simpledoc (tools-read.test, answer-sourcing.test).
    "prompt:tools.READ_RESULTS": {
      file: "moe-next/tools.ts",
      reads: [
        "READ_RESULTS().nothing_read",
        "READ_RESULTS().wall_read",
        "READ_RESULTS().pages_note",
        "READ_RESULTS().draft_note",
      ],
    },
    "setting:exa.retries": {
      file: "lib/search-providers/exa.ts",
      reads: ["const tries = retries();", "attempt < tries"],
    },
    "setting:exa.retry_backoff_ms": {
      file: "lib/search-providers/exa.ts",
      reads: ["const backoffMs = retryBackoffMs();", "backoffMs * (attempt + 1)"],
    },
    "setting:exa.timeout_ms": {
      file: "lib/search-providers/exa.ts",
      reads: ["timeoutMs = postTimeoutMs()"],
    },
    "setting:exa.read_timeout_ms": {
      file: "lib/search-providers/exa.ts",
      reads: ["    readTimeoutMs()"],
    },
    "setting:exa.full_read_timeout_ms": {
      file: "lib/search-providers/exa.ts",
      reads: ["timeoutMs = fullReadTimeoutMs()"],
    },
  },
};
