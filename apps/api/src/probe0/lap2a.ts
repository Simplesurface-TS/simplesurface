// P8a lap 2a (PROBE-0-BRIEF-2026-09-24.md §7 "P8a. Lap 2a (no loop)", §12 step 8).
//
// For each target with lap-1 gaps: read up to 2 more unread results per gap from that target's
// own lap-1 search results (no new searches), cut/mark/bind them into the page store, re-rank
// every passage already in the page store for the gap fields, then one V4 Flash pointer call
// "as P5, with already-rejected candidates marked" (runLap1Pointer's rejected/stage options,
// built in step 7 for exactly this reuse). Both the read and the pointer call reserve on the
// ledger BEFORE sending (§7, §9) -- fixed after batch C's review: settling only after the fact
// cannot stop a call that would cross the cap.
import type { PlanField, Target, Source } from "./types.js";
import type { Registry } from "./plan.js";
import type { CallResult } from "../moe-next/llm.js";
import { exaReadBatch } from "./exa.js";
import type { PageStore } from "./pages.js";
import { inputsOfPage } from "./inputs.js";
import { rankPassages, type RankInput } from "./rank.js";
import {
  runLap1Pointer,
  type PointerReasoning,
  type RejectedMark,
  type PointerCallResult,
} from "./pointer.js";
import { RESERVE_EXA_READ_USD_PER_URL, type Ledger } from "./ledger.js";

export type Lap2aSearchResult = { url: string };

export type Lap2aInput = {
  target: Target;
  gapFields: { field: PlanField; reason: string }[];
  pageStore: PageStore;
  /** The target's own lap-1 search results (§7 P8a: "no new searches"). */
  searchResults: Lap2aSearchResult[];
  registry: Registry;
  rejected: RejectedMark[];
  ledger: Ledger;
  /** `--pointer-reasoning` (pointer.ts); off when not given. */
  reasoning?: PointerReasoning;
};

export type Lap2aOutput = {
  picks: PointerCallResult["picks"];
  pointerCalls: CallResult[];
  readUrls: string[]; // [] when the read was refused or there was nothing to read
  readCostUsd: number;
  readMs: number;
  newSources: Source[];
  readLedgerRefused: string | null;
  pointerLedgerRefused: string | null;
  /** The passage ids the pointer call was shown ([] when the call was skipped) -- funnel.json. */
  shownPassageIds: string[];
};

/** Re-cuts and re-binds every page currently in the store -- the store only keeps raw text
 *  (pages.ts), not passages, so "re-rank every passage" (§7 P8a) means redoing this each call. */
function rankableInputs(pageStore: PageStore, registry: Registry): RankInput[] {
  const inputs: RankInput[] = [];
  for (const source of pageStore.all) {
    const text = pageStore.text(source.url);
    if (text === undefined) continue;
    inputs.push(...inputsOfPage(source, text, registry));
  }
  return inputs;
}

export async function runLap2a(input: Lap2aInput): Promise<Lap2aOutput> {
  const { target, gapFields, pageStore, searchResults, registry, rejected, ledger } = input;

  const gapCount = gapFields.length;
  const unread = searchResults.filter((r) => !pageStore.has(r.url));
  const readBudget = 2 * gapCount; // "up to 2 more unread results per gap" (§7 P8a)
  const wantToRead = unread.slice(0, readBudget).map((r) => r.url);

  const newSources: Source[] = [];
  let readCostUsd = 0;
  let readMs = 0;
  let readUrls: string[] = [];
  let readLedgerRefused: string | null = null;
  if (wantToRead.length > 0) {
    const reservedUsd = RESERVE_EXA_READ_USD_PER_URL * wantToRead.length;
    const reservation = ledger.reserve("exa_read", "lap2a", `${target.id}:lap2a-read`, reservedUsd);
    if (!reservation.ok) {
      readLedgerRefused = reservation.reason;
    } else {
      readUrls = wantToRead;
      const batch = await exaReadBatch(wantToRead);
      ledger.settle(reservation.entry.seq, batch.costUsd);
      readCostUsd = batch.costUsd;
      readMs = batch.ms;
      for (const r of batch.results) {
        if (!r.ok) continue;
        const host = (() => {
          try {
            return new URL(r.url).host;
          } catch {
            return "";
          }
        })();
        const source = pageStore.add({
          url: r.url,
          title: r.title ?? "",
          host,
          text: r.text,
          exaPublished: r.publishedDate ?? null,
          via: "lap2a",
          readMs: batch.ms,
        });
        newSources.push(source);
      }
    }
  }

  const fields = gapFields.map((g) => g.field);
  const ranked = rankPassages(rankableInputs(pageStore, registry), fields, registry, 12);
  // Nothing in the store could be accepted for any gap field (rank.ts): no call, every field a
  // null pick at no cost -- the same outcome the model could at best have produced.
  const pointerResult: PointerCallResult =
    ranked.length === 0
      ? {
          picks: fields.map((f) => ({
            callId: `${target.id}:lap2a`,
            stage: "lap2a",
            model: "none (skipped)",
            fieldId: f.id,
            candidateId: null,
            alsoSeen: [],
            note: "no acceptable candidate in the page store",
            valid: true,
          })),
          calls: [],
          ledgerRefused: null,
        }
      : await runLap1Pointer(target, fields, ranked, ledger, {
          rejected,
          stage: "lap2a",
          reasoning: input.reasoning ?? "off",
        });

  return {
    picks: pointerResult.picks,
    pointerCalls: pointerResult.calls,
    readUrls,
    readCostUsd,
    readMs,
    newSources,
    readLedgerRefused,
    pointerLedgerRefused: pointerResult.ledgerRefused,
    shownPassageIds: ranked.map((r) => r.passage.id),
  };
}
