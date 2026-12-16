/**
 * Guard: Moe's user-visible prompt surface stays free of internal
 * sprint markers. The skill markdown body is fed verbatim into the
 * LLM system prompt, so any "Sprint 12.5h" / "12.6" leakage there
 * shows up to Moe (and, via paraphrase, to the analyst). Code-side
 * comments are fine — only the on-disk content the registry parses
 * into `systemPromptFragment` is asserted here.
 *
 * The sibling assertion on the workspace-summary fallback string in
 * orchestrator.ts is a literal-source grep — that string lives in
 * source rather than a content file, so we read the .ts file as
 * text and check it for the same pattern within the bounded slice
 * the LLM ever sees.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

// Sprint 42 — `personas/` now lives INSIDE the api workspace
// (`apps/api/src/personas/`). Three `..` from
// `apps/api/src/routes/moe/__tests__` reaches `apps/api/src`, then
// into `personas/`. Pre-Sprint 16 §3.3 this lived under `skills/`;
// the atomic Persona rename moved Moe's prompt fragment to
// `personas/moe-analyst.md` (skill = analyst-facing typed workflow;
// persona = LLM behavioural system-prompt fragment).
const SKILL_PATH = resolve(here, "../../../personas/moe-analyst.md");

const SPRINT_MARKER = /sprint|12\.[0-9]/i;

describe("moe-analyst skill — user-visible prompt surface", () => {
  it("contains no sprint or version markers anywhere in the file", () => {
    const content = readFileSync(SKILL_PATH, "utf8");
    expect(content).not.toMatch(SPRINT_MARKER);
  });
});
