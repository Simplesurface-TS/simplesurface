// The sink seam (STAGING-LIVE-RUNS-SCOPE-2026-09-25 §2.5 "The seam", item 2): a caller outside
// the CLI watches a live run through RunSink -- EventLog and CallLog call it as they append, so
// the caller sees every event and call in the same order events.jsonl/calls.jsonl get them.
// Uses the same dry-wire pattern as run.test.ts: the real pipeline, the real section-A plan,
// only the network faked.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installDryWire, uninstallDryWire } from "../dry/wire.js";
import { runPipeline } from "../run.js";
import type { RunSink } from "../sink.js";
import type { EventEntry } from "../outputs.js";
import type { CallLogEntry } from "../types.js";

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

describe("probe0 sink: sees every event and call (§2.5 item 2)", () => {
  it("records every event and call, in the same order the files get them", async () => {
    installDryWire();
    const runDir = mkdtempSync(join(tmpdir(), "probe0-sink-test-"));
    try {
      const seenEvents: EventEntry[] = [];
      const seenCalls: CallLogEntry[] = [];
      const sink: RunSink = {
        event: (e) => seenEvents.push(e),
        call: (c) => seenCalls.push(c),
        shouldStop: () => null,
      };
      await runPipeline({ mode: "dry", capUsd: 1.5, runDir, chase: true, sink });
      const fileEvents = readJsonl<EventEntry>(join(runDir, "events.jsonl"));
      const fileCalls = readJsonl<CallLogEntry>(join(runDir, "calls.jsonl"));
      expect(seenEvents.length).toBeGreaterThan(0);
      expect(seenCalls.length).toBeGreaterThan(0);
      expect(seenEvents).toEqual(fileEvents);
      expect(seenCalls).toEqual(fileCalls);
    } finally {
      uninstallDryWire();
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("with no sink, results.json stays byte-for-byte identical to a run with a passive sink", async () => {
    // Same comparison run.test.ts's own "determinism" test makes, and for the same reason:
    // funnel.json/calls.jsonl carry real Date.now() timings (exaReadBatch's `ms`, EventLog's
    // elapsed `ms`), so only results.json -- no timing fields -- is safe to diff byte-for-byte.
    installDryWire();
    const dirA = mkdtempSync(join(tmpdir(), "probe0-sink-test-a-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dirA, chase: true });
    uninstallDryWire();

    installDryWire();
    const dirB = mkdtempSync(join(tmpdir(), "probe0-sink-test-b-"));
    const passiveSink: RunSink = { event: () => {}, call: () => {}, shouldStop: () => null };
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dirB, chase: true, sink: passiveSink });
    uninstallDryWire();

    try {
      expect(readFileSync(join(dirA, "results.json"), "utf8")).toBe(
        readFileSync(join(dirB, "results.json"), "utf8")
      );
    } finally {
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    }
  });
});

describe("probe0 sink: shouldStop (§2.5 item 4)", () => {
  it("a non-null shouldStop stops the run at the next step, with that string as the reason", async () => {
    installDryWire();
    const runDir = mkdtempSync(join(tmpdir(), "probe0-sink-stop-test-"));
    try {
      const sink: RunSink = { event: () => {}, call: () => {}, shouldStop: () => "cancelled" };
      const outcome = await runPipeline({ mode: "dry", capUsd: 1.5, runDir, sink });
      expect(outcome.stoppedReason).toBe("cancelled");
      const events = readJsonl<{ kind: string; detail?: { reason?: string } }>(
        join(runDir, "events.jsonl")
      );
      expect(events.some((e) => e.kind === "stopped" && e.detail?.reason === "cancelled")).toBe(
        true
      );
      const results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as {
        fields: unknown[];
      };
      expect(results.fields.length).toBeGreaterThan(0); // outputs are still written, every plan field present
    } finally {
      uninstallDryWire();
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("shouldStop is asked exactly at the run's own stop checks, and stops it as early as the cap does", async () => {
    installDryWire();
    const runDir = mkdtempSync(join(tmpdir(), "probe0-sink-stop-early-"));
    try {
      let calls = 0;
      const sink: RunSink = {
        event: () => {},
        call: () => {},
        shouldStop: () => {
          calls += 1;
          return "cancelled"; // stop at the very first check, before any search or read
        },
      };
      const outcome = await runPipeline({ mode: "dry", capUsd: 1.5, runDir, sink });
      expect(calls).toBeGreaterThan(0);
      expect(outcome.stoppedReason).toBe("cancelled");
      const callLines = readJsonl<{ kind: string }>(join(runDir, "calls.jsonl"));
      expect(callLines).toHaveLength(0); // stopped before the first target's search
    } finally {
      uninstallDryWire();
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});
