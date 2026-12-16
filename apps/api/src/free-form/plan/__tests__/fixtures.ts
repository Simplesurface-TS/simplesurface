// Recorded replies (2026-09-27): the planner's (DeepSeek V4 Flash via Together) reply to three
// briefs, one per family, and one "Change the shape"; and two real quick passes (Exa /search) over
// the country and category plans. Tests replay them.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PlanModel } from "../plan-model.js";
import type { ScanSearch } from "../scan.js";
import type { PlanInput } from "../types.js";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

type RecordedReply = { input?: PlanInput; instruction?: string; usd: number; reply: unknown };

export function recorded(name: string): RecordedReply {
  return JSON.parse(readFileSync(join(DIR, `flash-${name}.reply.json`), "utf8")) as RecordedReply;
}

/** A planner that answers with one recorded reply, and counts its calls. */
export function replayModel(name: string): PlanModel & { calls: number } {
  const r = recorded(name);
  const model = (async () => {
    model.calls++;
    return { data: structuredClone(r.reply), usd: r.usd, ms: 1, model: "recorded" };
  }) as unknown as PlanModel & { calls: number };
  model.calls = 0;
  return model;
}

/** A planner that answers with the reply given. */
export const fixedModel =
  (data: unknown, usd = 0.01): PlanModel =>
  async () => ({ data: structuredClone(data), usd, ms: 1, model: "fixed" });

type RecordedCall = {
  query: string;
  results: { url: string; title: string; highlight: string }[];
  costUsd: number;
};

/** Exa as recorded for a plan: each query answered with its recorded results. */
export function replaySearch(name: string): ScanSearch & { queries: string[] } {
  const calls = (
    JSON.parse(readFileSync(join(DIR, `scan-${name}.exa.json`), "utf8")) as {
      calls: RecordedCall[];
    }
  ).calls;
  const search = (async (q) => {
    search.queries.push(q.query);
    const c = calls.find((x) => x.query === q.query);
    if (!c) throw new Error(`no recorded search for "${q.query}"`);
    return { results: c.results, costUsd: c.costUsd };
  }) as ScanSearch & { queries: string[] };
  search.queries = [];
  return search;
}

export const DRAFT_ID = "00000000-0000-4000-8000-000000000002";
