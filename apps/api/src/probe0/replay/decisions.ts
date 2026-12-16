// Replay fidelity (F3, 2026-09-25). A replay re-runs the pipeline on a saved run's own pages, but
// two lap-1 decisions depend on data a saved run never kept: the Exa HIGHLIGHT of each search
// result. Which results get read (§7 P3 scores each result on its highlight) and whether template
// B is searched at all (§5's rule counts highlights with a number and a cue word) were decided on
// highlights the live run saw -- replay/wire.ts can only stand in the saved page's own text for
// them, so a replay re-deciding them read different pages (the 2026-09-24 paid replay read live's
// lap-2a Statista pages at lap 1 and never read the Ken Research page, live S8).
//
// So a replay REPLAYS those two decisions from the saved run's calls.jsonl -- the queries each
// target ran and the URLs its lap-1 read fetched -- and everything downstream (lap-2a reads, rank,
// pointer, check) is the pipeline's own. Lap-2a reads need no pinning: they are "the target's own
// unread search results in order" (§7 P8a), which depends on no highlight.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CallLogEntry } from "../types.js";

export type SavedLap1Decisions = { queries: string[]; reads: string[] };

/** targetId -> the queries its lap-1 search ran (in order) and the URLs its lap-1 read fetched. */
export function loadSavedLap1Decisions(savedRunDir: string): Map<string, SavedLap1Decisions> {
  const path = join(savedRunDir, "calls.jsonl");
  if (!existsSync(path))
    throw new Error(
      `replay: no calls.jsonl in ${savedRunDir} (needed to replay its lap-1 search/read decisions)`
    );
  const out = new Map<string, SavedLap1Decisions>();
  const entry = (target: string) => {
    if (!out.has(target)) out.set(target, { queries: [], reads: [] });
    return out.get(target)!;
  };
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  for (const line of lines) {
    const c = JSON.parse(line) as CallLogEntry;
    if (c.stage !== "lap1") continue;
    const search = /^(T\d+):search:\d+$/.exec(c.callId);
    if (c.kind === "exa_search" && search && c.query) entry(search[1]!).queries.push(c.query);
    const read = /^(T\d+):read$/.exec(c.callId);
    if (c.kind === "exa_read" && read && c.urls) entry(read[1]!).reads.push(...c.urls);
  }
  return out;
}
