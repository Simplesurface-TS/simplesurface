#!/usr/bin/env tsx
/**
 * Sprint 39B Phase 1 — caption shape survey (READ-ONLY).
 *
 * Counts caption shape variants on existing canvas blocks so we can
 * pick the Phase 2 parser shape (strict / tolerant / wide-fallback).
 * Phase 2 is a separate sprint — this script does NOT migrate, does
 * NOT write, and does NOT ship the parser.
 *
 * # Storage shape
 *
 * The brief refers to a `canvas_blocks` table; in this repo blocks
 * live as a JSONB array on `canvas_states.blocks`. We unnest the
 * array via `jsonb_array_elements` and filter to image / text blocks
 * with a non-null `caption` field. This is read-only — a SELECT, no
 * locks, no mutations.
 *
 * # Safety gates (defense in depth)
 *
 *   1. Default invocation prints help and exits 1.
 *   2. `--dry-run` runs entirely against an in-process fixture array
 *      (no DB connection at all).
 *   3. `--run` is required to attempt a real DB query, AND the
 *      operator is shown the resolved DATABASE_URL host before any
 *      query fires (visual confirmation against pointing at prod by
 *      accident). `--run` alone without `--dry-run` is the live
 *      path; `--dry-run --run` is treated as dry-run.
 *
 * # Locked design call Q2
 *
 * Free-text captions migrate to `{ text, sourceId: undefined }`,
 * NEVER `sourceId: "legacy"`. This script only INFORMS that gate;
 * it doesn't enforce it. See `.claude/plans/sprint-39b-agent-brief.md`.
 *
 * # PII handling
 *
 * Sample strings are passed through `redactPii()` before being
 * embedded in output. The redaction is best-effort (emails, phones,
 * Capitalised name pairs) — see `caption-classifier.ts` for details.
 * Real survey output should NEVER be committed; only the
 * `survey-captions.example.json` synthetic file is in version
 * control.
 *
 * # Usage
 *
 *   pnpm --filter @simplesurface/api exec tsx \
 *     apps/api/scripts/survey-captions.ts --dry-run
 *
 *   # Live (requires explicit go-ahead, points at whichever DB
 *   # DATABASE_URL resolves to — operator MUST confirm staging/prod):
 *   pnpm --filter @simplesurface/api exec tsx \
 *     apps/api/scripts/survey-captions.ts --run
 */

import { accumulate, emptyHistogram, type Histogram } from "../src/lib/caption-classifier.js";
import { DRY_RUN_FIXTURES } from "../src/lib/caption-survey-fixtures.js";

interface SurveyResult {
  generatedAtIso: string;
  source: "dry-run-fixtures" | "database";
  totalRows: number;
  histogram: Histogram;
  percentages: Record<keyof Histogram, string>;
}

function buildResult(histogram: Histogram, source: SurveyResult["source"]): SurveyResult {
  const totalRows = (Object.keys(histogram) as Array<keyof Histogram>).reduce(
    (acc, key) => acc + histogram[key].count,
    0
  );
  const percentages: Record<keyof Histogram, string> = {
    exact_match: "0.00%",
    pageish: "0.00%",
    fileish: "0.00%",
    free_text: "0.00%",
    empty: "0.00%",
  };
  if (totalRows > 0) {
    for (const key of Object.keys(histogram) as Array<keyof Histogram>) {
      percentages[key] = `${((histogram[key].count / totalRows) * 100).toFixed(2)}%`;
    }
  }
  return {
    generatedAtIso: new Date().toISOString(),
    source,
    totalRows,
    histogram,
    percentages,
  };
}

function runDry(): SurveyResult {
  const histogram = emptyHistogram();
  for (const caption of DRY_RUN_FIXTURES) {
    // Fixtures are synthetic — skip redaction so the dry-run output
    // is human-readable and verifiable against the fixture file.
    accumulate(histogram, caption, { redact: false });
  }
  return buildResult(histogram, "dry-run-fixtures");
}

async function runLive(): Promise<SurveyResult> {
  // Lazy import so dry-run never touches the DB module — keeps the
  // dry-run path side-effect-free even if DATABASE_URL is unset.
  const { adminDb } = await import("../src/db/index.js");
  const { sql } = await import("drizzle-orm");

  // Read-only: unnest the JSONB blocks array, keep image/text blocks
  // with a non-null `caption`, return the caption text. Streaming
  // would be ideal for large datasets; for the survey scale we
  // expect (single-digit thousands of blocks at most) the simple
  // approach is fine and the JSONB filtering pushes work to PG.
  const rows = (await adminDb.execute(sql`
    SELECT block->>'caption' AS caption
    FROM canvas_states,
         LATERAL jsonb_array_elements(blocks) AS block
    WHERE block->>'type' IN ('image', 'text')
      AND block ? 'caption'
      AND block->>'caption' IS NOT NULL
  `)) as unknown as Array<{ caption: string | null }>;

  const histogram = emptyHistogram();
  for (const row of rows) {
    accumulate(histogram, row.caption, { redact: true });
  }
  return buildResult(histogram, "database");
}

function printHelpAndExit(): never {
  process.stderr.write(
    [
      "survey-captions.ts — Sprint 39B Phase 1 caption shape survey",
      "",
      "USAGE:",
      "  tsx apps/api/scripts/survey-captions.ts --dry-run",
      "  tsx apps/api/scripts/survey-captions.ts --run",
      "",
      "FLAGS:",
      "  --dry-run   Classify against in-process synthetic fixtures.",
      "              No DB connection. Always safe.",
      "  --run       REQUIRED to attempt a real DB query. Will print",
      "              the resolved DATABASE_URL host to stderr before",
      "              querying. Operator must confirm target is correct.",
      "",
      "Without one of the above flags the script refuses to run.",
      "",
    ].join("\n")
  );
  process.exit(1);
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run");
  const live = args.has("--run");

  if (!dryRun && !live) {
    printHelpAndExit();
  }

  let result: SurveyResult;
  if (dryRun) {
    // Dry-run wins if both flags are passed — defense in depth.
    result = runDry();
  } else {
    // Visual gate against pointing at prod by accident.
    const url = process.env.DATABASE_URL ?? "";
    let host = "(unset)";
    try {
      host = new URL(url).host || "(socket / no-host)";
    } catch {
      host = "(unparseable)";
    }
    process.stderr.write(`[survey-captions] LIVE run against DATABASE_URL host=${host}\n`);
    result = await runLive();
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main().catch((err) => {
  process.stderr.write(`[survey-captions] error: ${String(err)}\n`);
  process.exit(2);
});
