// Replay end-to-end test (2026-09-24 reply-room fix, batch 3). Runs the REAL pipeline twice: once
// normally (dry) to produce a saved run, then again with replay/wire.ts installed against that
// saved run's own folder -- proving run.ts's own replayOf wiring (skips the chase, tags Exa calls
// "replay" at $0, records replayOf) against real output files, not a mocked runPipeline().
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installDryWire, uninstallDryWire } from "../dry/wire.js";
import { installReplayWire, uninstallReplayWire } from "../replay/wire.js";
import { runPipeline } from "../run.js";
import type { CallLogEntry, FieldResult, ReplyLogEntry } from "../types.js";
import type { Funnel } from "../outputs.js";

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

describe("probe0 run --replay: end-to-end against a real saved run", () => {
  let savedRunDir: string;
  let replayRunDir: string;
  let replayCalls: CallLogEntry[];
  let replayReplies: ReplyLogEntry[];
  let replayFunnel: Funnel;
  let replayResults: { fields: FieldResult[]; replayOf?: string };

  beforeAll(async () => {
    // Step 1: an ordinary dry run, the "saved run" replay will read pages from.
    installDryWire();
    savedRunDir = mkdtempSync(join(tmpdir(), "probe0-replay-saved-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: savedRunDir, chase: true });
    uninstallDryWire();

    // Step 2: replay it (--dry: the no-spend smoke test path) into a fresh folder.
    installReplayWire(savedRunDir, { mode: "dry" });
    replayRunDir = mkdtempSync(join(tmpdir(), "probe0-replay-out-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: replayRunDir, replayOf: savedRunDir });
    uninstallReplayWire();

    replayCalls = readJsonl<CallLogEntry>(join(replayRunDir, "calls.jsonl"));
    replayReplies = readJsonl<ReplyLogEntry>(join(replayRunDir, "replies.jsonl"));
    replayFunnel = JSON.parse(readFileSync(join(replayRunDir, "funnel.json"), "utf8"));
    replayResults = JSON.parse(readFileSync(join(replayRunDir, "results.json"), "utf8"));
  });

  afterAll(() => {
    rmSync(savedRunDir, { recursive: true, force: true });
    rmSync(replayRunDir, { recursive: true, force: true });
  });

  it("writes every output file, same as an ordinary run", () => {
    for (const f of [
      "results.json",
      "calls.jsonl",
      "funnel.json",
      "events.jsonl",
      "ledger.jsonl",
      "replies.jsonl",
    ]) {
      expect(existsSync(join(replayRunDir, f)), f).toBe(true);
    }
  });

  it("records replayOf in both results.json and funnel.json, pointing at the saved run", () => {
    expect(replayResults.replayOf).toBe(savedRunDir);
    expect(replayFunnel.replayOf).toBe(savedRunDir);
  });

  it("the chase does not run: funnel.json says so, and no chase-stage calls exist", () => {
    expect(replayFunnel.chase).toBe("not run (replay)");
    expect(replayCalls.some((c) => c.stage === "chase")).toBe(false);
  });

  it("every replayed Exa call costs $0 and says usdSource: replay", () => {
    const exaCalls = replayCalls.filter((c) => c.kind === "exa_search" || c.kind === "exa_read");
    expect(exaCalls.length).toBeGreaterThan(0);
    for (const c of exaCalls) {
      expect(c.usdSource).toBe("replay");
      expect(c.usd).toBe(0);
    }
  });

  it("model calls (lap1/repick/lap2a) still ran and cost the usual way", () => {
    const modelCalls = replayCalls.filter((c) => c.kind === "model");
    expect(modelCalls.length).toBeGreaterThan(0);
    expect(modelCalls.every((c) => c.usdSource === "tokens_x_models.ts")).toBe(true);
    expect(new Set(modelCalls.map((c) => c.stage))).not.toContain("chase");
  });

  it("replies.jsonl was written for the replay run too, one line per model attempt", () => {
    const modelCalls = replayCalls.filter((c) => c.kind === "model");
    const totalAttempts = modelCalls.reduce((s, c) => s + c.attempts, 0);
    expect(replayReplies.length).toBe(totalAttempts);
  });

  it("fields still confirmed by lap1 in the saved run are confirmed the same way on replay (the same pages, replayed)", () => {
    const saved = JSON.parse(readFileSync(join(savedRunDir, "results.json"), "utf8")) as {
      fields: FieldResult[];
    };
    const savedLap1 = saved.fields.filter((f) => f.filledAt === "lap1");
    expect(savedLap1.length).toBeGreaterThan(0);
    for (const f of savedLap1) {
      const replayed = replayResults.fields.find((x) => x.fieldId === f.fieldId)!;
      expect(replayed.final).toBe("confirmed");
      expect(replayed.filledAt).toBe("lap1");
      expect(replayed.value).toBe(f.value);
    }
  });

  it("a field the saved run only filled via the chase is left a gap on replay (chase does not run)", () => {
    const saved = JSON.parse(readFileSync(join(savedRunDir, "results.json"), "utf8")) as {
      fields: FieldResult[];
    };
    const chaseFilled = saved.fields.find((f) => f.filledAt === "chase")!;
    expect(chaseFilled).toBeDefined();
    const replayed = replayResults.fields.find((x) => x.fieldId === chaseFilled.fieldId)!;
    expect(replayed.final).toBe("gap");
  });

  it("F3: lap 1 runs the SAVED run's own queries and reads, target by target -- same pages, same page ids", () => {
    // The saved run decided these on Exa highlights it never kept; the replay must not re-decide
    // them on stand-in highlights (the 2026-09-24 paid replay read different pages at lap 1).
    const lap1 = (calls: CallLogEntry[]) =>
      calls
        .filter((c) => c.stage === "lap1" && (c.kind === "exa_search" || c.kind === "exa_read"))
        .map((c) => `${c.callId} ${c.query ?? ""}${(c.urls ?? []).join(",")}`);
    const savedCalls = readJsonl<CallLogEntry>(join(savedRunDir, "calls.jsonl"));
    expect(lap1(replayCalls)).toEqual(lap1(savedCalls));
    const pageIds = (dir: string) =>
      (
        JSON.parse(readFileSync(join(dir, "pages", "index.json"), "utf8")) as {
          id: string;
          url: string;
          via: string;
        }[]
      )
        .filter((s) => s.via === "lap1")
        .map((s) => `${s.id} ${s.url}`);
    expect(pageIds(replayRunDir)).toEqual(pageIds(savedRunDir));
  });
});
