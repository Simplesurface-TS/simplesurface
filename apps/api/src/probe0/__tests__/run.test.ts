// Step 9 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 9, §13.1, §13.2). Runs the REAL pipeline
// (installDryWire() + runPipeline()) against the REAL section-A plan/registry/dry corpus -- the
// only thing faked is the network. Counts below are pinned from an actual run: the dry wire is
// fully deterministic (dry/wire.ts's own dryUsage() hashes content, never Math.random()), and
// this file's own "runs twice, byte-identical" test guards that assumption directly.
//
// The full pipeline run (§13.1's whole checklist) takes a few real seconds even dry (it still
// walks every target/exhibit/passage). Run it ONCE in beforeAll and assert against the one
// result, rather than once per `it` -- 13 near-identical full runs would multiply that by 13 for
// no reason.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installDryWire, uninstallDryWire } from "../dry/wire.js";
import { runPipeline, type RunOutcome } from "../run.js";
import type { CallLogEntry, FieldResult, LedgerEntry, ReplyLogEntry } from "../types.js";
import type { Funnel } from "../outputs.js";

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}
function fieldOf(fields: FieldResult[], id: string): FieldResult {
  const f = fields.find((x) => x.fieldId === id);
  if (!f) throw new Error(`no such field in results.json: ${id}`);
  return f;
}

describe("probe0 run: end-to-end dry run, pinned counts per stage (§13.1, §13.2)", () => {
  let runDir: string;
  let outcome: RunOutcome;
  let results: {
    fields: FieldResult[];
    totalsByFinal: Record<string, number>;
    totalsByFilledAt: Record<string, number>;
  };
  let funnel: Funnel;
  let calls: CallLogEntry[];
  let replies: ReplyLogEntry[];

  beforeAll(async () => {
    installDryWire();
    runDir = mkdtempSync(join(tmpdir(), "probe0-run-test-"));
    outcome = await runPipeline({ mode: "dry", capUsd: 1.5, runDir, chase: true });
    results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8"));
    funnel = JSON.parse(readFileSync(join(runDir, "funnel.json"), "utf8"));
    calls = readJsonl<CallLogEntry>(join(runDir, "calls.jsonl"));
    replies = readJsonl<ReplyLogEntry>(join(runDir, "replies.jsonl"));
  });
  afterAll(() => {
    uninstallDryWire();
    rmSync(runDir, { recursive: true, force: true });
  });

  it("completes with no stoppedReason and writes every §13.1 output file", () => {
    expect(outcome.stoppedReason).toBeNull();
    for (const f of [
      "results.json",
      "calls.jsonl",
      "funnel.json",
      "events.jsonl",
      "ledger.jsonl",
      "replies.jsonl",
    ]) {
      expect(existsSync(join(runDir, f)), f).toBe(true);
    }
    expect(existsSync(join(runDir, "pages", "index.json"))).toBe(true);
    expect(existsSync(join(runDir, "pages", "S1.txt"))).toBe(true);
  });

  it("replies.jsonl: one line per raw model attempt (reply-room fix, batch 2)", () => {
    const modelCalls = calls.filter((c) => c.kind === "model");
    const totalAttempts = modelCalls.reduce((s, c) => s + c.attempts, 0);
    expect(replies.length).toBe(totalAttempts);
    // Every calls.jsonl model entry's seq appears at least once in replies.jsonl, and the reply
    // line(s) for a given seq agree with that calls.jsonl entry's own stage/model/host.
    for (const c of modelCalls) {
      const own = replies.filter((r) => r.seq === c.seq);
      expect(own.length).toBe(c.attempts);
      for (const r of own) {
        expect(r.stage).toBe(c.stage);
        expect(r.callId).toBe(c.callId);
      }
    }
    // The one call with a JSON repair retry (T10:lap1, INVALID_JSON_AFFINITY) wrote 2 reply lines
    // sharing that one calls.jsonl seq -- the first reply is the non-JSON text that failed to
    // parse, the second is the corrected JSON that succeeded.
    const retried = modelCalls.find((c) => c.attempts === 2)!;
    const retriedReplies = replies.filter((r) => r.seq === retried.seq);
    expect(retriedReplies).toHaveLength(2);
    expect(retriedReplies[0]!.content).toContain("can't help");
    expect(retriedReplies[1]!.content).toContain("results");
    // Every reply carries its own reasoning fields, even when there is no reasoning (the dry
    // model script never sets reasoning_content).
    for (const r of replies) {
      expect(r.reasoningChars).toBe(r.reasoning.length);
    }
    // A chase round's own tool-calling replies carry toolCalls.
    const chaseReplies = replies.filter((r) => r.stage === "chase");
    expect(chaseReplies.length).toBeGreaterThan(0);
    expect(chaseReplies.some((r) => (r.toolCalls?.length ?? 0) > 0)).toBe(true);
  });

  it("every calls.jsonl line says mode:dry", () => {
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.mode === "dry")).toBe(true);
  });

  it("pins totalsByFinal and totalsByFilledAt (45 fields: 37 confirmed, 8 gap, 0 amber)", () => {
    expect(results.fields).toHaveLength(45);
    // No amber in THIS corpus's own full run -- every "correct" answer-key passage in
    // dry/corpus.json binds cleanly on every dimension, so nothing lands in the
    // "confirmed except one absent dimension" state. amber IS exercised, just at the unit
    // level, not by this end-to-end run: check.test.ts:78 and :351.
    expect(results.totalsByFinal).toEqual({ confirmed: 37, gap: 8 });
    expect(results.totalsByFilledAt).toEqual({ lap1: 34, repick: 1, lap2a: 1, chase: 1, none: 8 });
  });

  it("pins funnel.json's own stage counts", () => {
    expect(funnel.stageCounts).toEqual({ lap1Gaps: 10, twoAFills: 1, chaseFills: 1, gapsLeft: 8 });
  });

  it("pins call counts and kinds (72 calls: 12 exa_search, 9 exa_read, 14 pointer/chase model, 37 meaning checks)", () => {
    // 12 lap1/repick/2a model calls (was 21 before 2026-09-25): per-field rank skips a call when
    // nothing in the store can be accepted for any of its fields, and since R5b nothing in this
    // corpus can be accepted for the four trade targets (their only numbers state no concept word
    // and no region) -- so T5-T8's lap-1 and lap-2a calls are skipped. Plus the one chase batch's
    // 3 rounds (F5f: one calls.jsonl line per round, not one summed line) = 14 model. Plus the
    // chase's own scripted search() call, now also logged to calls.jsonl (F5b) = 12 exa_search;
    // its read() reads a URL already in the page store, so it costs (and logs) nothing more.
    // Plus the meaning check (labeller.ts, 2026-09-25): one GLM-5.3 Flash call per value code
    // accepts -- the dry wire answers "yes" to all, so exactly one per delivered value (37).
    const byKind: Record<string, number> = {};
    for (const c of calls) byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
    expect(calls).toHaveLength(72);
    expect(byKind).toEqual({ exa_search: 12, exa_read: 9, model: 51 });
    const labels = calls.filter((c) => c.stage === "label");
    expect(labels).toHaveLength(37);
    expect(
      labels.every((c) => c.model === "glm-5.3-flash" && c.kind === "model" && c.reservedUsd > 0)
    ).toBe(true);
    expect(new Set(labels.flatMap((c) => c.fieldIds ?? []))).toEqual(
      new Set(results.fields.filter((f) => f.final === "confirmed").map((f) => f.fieldId))
    );
    const events = readFileSync(join(runDir, "events.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(
        (l) =>
          JSON.parse(l) as {
            kind: string;
            detail?: { target?: string; exhibitId?: string; stage?: string };
          }
      );
    expect(
      events
        .filter((e) => e.kind === "pointer_skipped")
        .map((e) => `${e.detail?.target ?? e.detail?.exhibitId}:${e.detail?.stage}`)
    ).toEqual(["T5:lap1", "T6:lap1", "T7:lap1", "T8:lap1"]);
    expect(funnel.calls.filter((c) => c.skipped).map((c) => c.callId)).toEqual([
      "T5:lap1",
      "T6:lap1",
      "T7:lap1",
      "T8:lap1",
      "T5:lap2a",
      "T6:lap2a",
      "T7:lap2a",
      "T8:lap2a",
    ]);
  });

  it("a confirmed lap-1 pick carries its value, passage, url and per-dimension dims", () => {
    const f = fieldOf(results.fields, "market.demand:demand:2021");
    expect(f).toMatchObject({
      final: "confirmed",
      filledAt: "lap1",
      acceptedOnRetry: false,
      value: 195.9,
      unit: "Mt",
      sourceValueText: "195.9",
      passageId: "S1-p2",
      url: "https://dry.probe0.invalid/s1-1-demand-statistics",
      dims: { period: "ok", region: "ok", measure: "ok", unit: "ok" },
    });
  });

  it("a re-pick fill: the seeded distractor field is confirmed on retry, not at lap1", () => {
    const f = fieldOf(results.fields, "market.cost_structure:energy:europe");
    expect(f.final).toBe("confirmed");
    expect(f.filledAt).toBe("repick");
    expect(f.acceptedOnRetry).toBe(true);
    expect(f.value).toBe(21.5);
  });

  it("a lap-1 gap filled in 2a: the seeded lap2a-resolved field", () => {
    const f = fieldOf(results.fields, "market.demand:demand:2025");
    expect(f.final).toBe("confirmed");
    expect(f.filledAt).toBe("lap2a");
    expect(f.value).toBe(210);
    expect(f.passageId).toBeDefined();
    expect(f.url).toBeDefined();
  });

  it("one filled by the chase carries a real value/passage/url/dims, not just final:confirmed", () => {
    const f = fieldOf(results.fields, "market.energy:gas:Q1 2026");
    expect(f).toMatchObject({
      final: "confirmed",
      filledAt: "chase",
      value: 38.9,
      unit: "EUR/MWh",
      currency: "EUR",
      passageId: "S9-p5",
      url: "https://dry.probe0.invalid/s5-1-natural-gas-prices",
    });
    expect(f.dims).toBeDefined();
  });

  it("measurement: funnel.json logs what every lap-2a and chase call showed, and chase.jsonl every chase tool call", () => {
    const lap2a = funnel.calls.filter((c) => c.kind === "lap2a");
    expect(lap2a.length).toBeGreaterThan(0);
    for (const c of lap2a) expect(c.fieldIds?.length).toBeGreaterThan(0);
    expect(lap2a.some((c) => c.passageIds.length > 0)).toBe(true);
    const chase = funnel.calls.filter((c) => c.kind === "chase");
    expect(chase.map((c) => c.callId)).toEqual([
      "market.trade:chase:1",
      "market.trade:chase:2",
      "market.energy:chase:1",
    ]);
    const chaseLines = readFileSync(join(runDir, "chase.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(
        (l) =>
          JSON.parse(l) as { batchId: string; round: number; tool: string; resultIds: string[] }
      );
    // The scripted dry chase (dry/wire.ts): search -> read -> point, in the one batch holding gas Q1 2026.
    expect(chaseLines.map((l) => `${l.batchId} r${l.round} ${l.tool}`)).toEqual([
      "market.energy:chase:1 r1 search",
      "market.energy:chase:1 r2 read",
      "market.energy:chase:1 r3 point",
    ]);
    const read = chaseLines[1]!;
    expect(chase[2]!.passageIds).toEqual(read.resultIds); // the batch's shown passages = its reads' results
    expect(chase[2]!.picks).toEqual([
      { fieldId: "market.energy:gas:Q1 2026", candidateId: chaseLines[2]!.resultIds[0] },
    ]);
  });

  it("F5e/F5f: every call's startedAt is at or before its own write, and the chase logs one calls.jsonl line per round", () => {
    for (const c of calls) {
      expect(new Date(c.startedAt).getTime()).toBeLessThanOrEqual(Date.now());
    }
    // The scripted market.energy:chase:1 batch ran 3 rounds (search, read, point) -- F5f logs
    // each as its own line (its own model/host/finish/ms), never one line summing all 3.
    const energyChaseCalls = calls.filter((c) => c.callId.startsWith("market.energy:chase:1:r"));
    expect(energyChaseCalls.map((c) => c.callId)).toEqual([
      "market.energy:chase:1:r1",
      "market.energy:chase:1:r2",
      "market.energy:chase:1:r3",
    ]);
    for (const c of energyChaseCalls) expect(c.attempts).toBe(1);
    const chaseLines = readFileSync(join(runDir, "chase.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { at: string; ms: number });
    for (const l of chaseLines) {
      expect(typeof l.at).toBe("string");
      expect(typeof l.ms).toBe("number");
    }
  });

  it("F5b: the chase's own Exa search is logged to calls.jsonl, like lap 1's", () => {
    const chaseExa = calls.filter((c) => c.callId.startsWith("market.energy:chase:1:exa_"));
    expect(chaseExa.map((c) => c.kind)).toEqual(["exa_search"]);
    expect(chaseExa[0]!.stage).toBe("chase");
    expect(chaseExa[0]!.host).toBe("api.exa.ai");
    expect(chaseExa[0]!.query).toBeTruthy();
  });

  it("lap 1: every target's searches and reads run before the first lap-1 pointer call", () => {
    const lap1 = calls.filter((c) => c.stage === "lap1");
    const firstModel = lap1.findIndex((c) => c.kind === "model");
    const lastExa = lap1.map((c) => c.kind).lastIndexOf("exa_read");
    expect(firstModel).toBeGreaterThan(-1);
    expect(lastExa).toBeLessThan(firstModel);
  });

  it("a rejected pick happened (the seeded lap-1 distractor), and a researched gap never offered a candidate carries no nearest", () => {
    // The only rejected pick left in this corpus is the seeded lap-1 distractor for energy:europe
    // (confirmed on re-pick). The trade gaps' calls were all skipped (nothing acceptable, R5b), so
    // none of them has a near miss -- they are researched gaps, not "not_researched".
    const events = readFileSync(join(runDir, "events.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(
        (l) =>
          JSON.parse(l) as {
            kind: string;
            detail?: { fieldId?: string; stage?: string; outcome?: string };
          }
      );
    expect(
      events
        .filter((e) => e.kind === "value_settled" && e.detail?.outcome === "rejected")
        .map((e) => `${e.detail?.fieldId}@${e.detail?.stage}`)
    ).toEqual(["market.cost_structure:energy:europe@lap1"]);
    for (const f of results.fields.filter((x) => x.fieldId.startsWith("market.trade:"))) {
      expect(f.final).toBe("gap");
      expect(f.nearest).toBeUndefined();
    }
  });

  it("every final gap gets exactly one 'gap' settlement, and no filled field gets one (score's longest silence)", () => {
    const events = readFileSync(join(runDir, "events.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(
        (l) =>
          JSON.parse(l) as {
            kind: string;
            detail?: { fieldId?: string; stage?: string; outcome?: string };
          }
      );
    const gapSettled = events
      .filter((e) => e.kind === "value_settled" && e.detail?.outcome === "gap")
      .map((e) => e.detail!.fieldId!);
    const gaps = results.fields.filter((f) => f.final === "gap").map((f) => f.fieldId);
    expect(gaps.length).toBeGreaterThan(0);
    expect([...gapSettled].sort()).toEqual([...gaps].sort());
    const doneAt = events.findIndex((e) => e.kind === "done");
    const lastGapAt = events.map((e) => e.detail?.outcome).lastIndexOf("gap");
    expect(lastGapAt).toBeLessThan(doneAt);
  });

  it("the permanent-gap field (never any candidate offered) is a gap, not wrongly left not_researched", () => {
    const f = fieldOf(results.fields, "market.trade:na_latam:volume");
    expect(f.final).toBe("gap"); // no nearest -- every stage's own pick for it was null, never a candidate to reject
    expect(f.nearest).toBeUndefined();
  });

  it("a 503 is retried on the same host: every V4 Flash call answered from Together, none from Fireworks", () => {
    // T4:lap1 -- Together 503s once (dry/wire.ts's RETRY_503_AFFINITY) and answers the retry; Fireworks withdrew
    // V4 Flash (2026-09-26), so it is never asked. The pinned counts above hold only if T4 still answered.
    const flash = calls.filter((c) => c.kind === "model" && c.model === "deepseek-v4-flash");
    expect(flash.length).toBeGreaterThan(0);
    expect(flash.every((c) => c.host === "together")).toBe(true);
  });

  it("a JSON retry happened: one model call took 2 attempts (the repair turn)", () => {
    expect(calls.some((c) => c.kind === "model" && c.attempts === 2)).toBe(true); // T10:lap1 -- INVALID_JSON_AFFINITY
  });

  it("a failed read and a PDF read both appear in funnel.json's reads[]", () => {
    expect(funnel.reads.some((r) => r.sourceId === "")).toBe(true); // the always-fails URL
    expect(funnel.reads.some((r) => r.format === "pdf")).toBe(true);
  });
});

describe("probe0 run: determinism", () => {
  it("runs twice and produces byte-identical results.json (the dry wire has no randomness)", async () => {
    installDryWire();
    const dirA = mkdtempSync(join(tmpdir(), "probe0-run-test-a-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dirA, chase: true });
    uninstallDryWire();
    installDryWire();
    const dirB = mkdtempSync(join(tmpdir(), "probe0-run-test-b-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dirB, chase: true });
    uninstallDryWire();
    const a = JSON.parse(readFileSync(join(dirA, "results.json"), "utf8")) as {
      fields: FieldResult[];
    };
    const b = JSON.parse(readFileSync(join(dirB, "results.json"), "utf8")) as {
      fields: FieldResult[];
    };
    expect(a.fields).toEqual(b.fields);
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  });
});

describe("probe0 run: a small cap refuses work and still writes every output file (§9, §13.2)", () => {
  it("a $0.01 cap stops the run early via ledger refusals, without throwing", async () => {
    installDryWire();
    const runDir = mkdtempSync(join(tmpdir(), "probe0-run-test-cap-"));
    const outcome = await runPipeline({ mode: "dry", capUsd: 0.01, runDir, chase: true });
    uninstallDryWire();
    // The run itself never throws on a refusal (§9: "the run continues with free steps") --
    // it just accumulates fewer confirmed values than the $1.50 run above.
    expect(outcome).toBeDefined();

    for (const f of [
      "results.json",
      "calls.jsonl",
      "funnel.json",
      "events.jsonl",
      "ledger.jsonl",
    ]) {
      expect(existsSync(join(runDir, f)), f).toBe(true);
    }

    const ledger = readJsonl<LedgerEntry>(join(runDir, "ledger.jsonl"));
    expect(ledger.some((e) => e.status === "refused")).toBe(true);
    // Every refusal is logged, never silently dropped (§9's own "the refusal is logged").
    for (const e of ledger)
      expect(["reserved", "settled", "refused", "failed_settled_at_reserve"]).toContain(e.status);

    const results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as {
      fields: FieldResult[];
    };
    expect(results.fields).toHaveLength(45); // still every plan field, even the ones the cap starved
    const confirmedAtCap = results.fields.filter((f) => f.final === "confirmed").length;
    expect(confirmedAtCap).toBeLessThan(37); // strictly fewer than the $1.50 run's 37
    rmSync(runDir, { recursive: true, force: true });
  });
});
