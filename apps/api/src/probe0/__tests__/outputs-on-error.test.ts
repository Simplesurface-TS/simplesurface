// §2.5 item 5 "Outputs always written": a stage that throws no longer loses the run.
// runPipeline now wraps its own lap1/repick/lap2a/chase stages in a try/catch, so results.json,
// funnel.json and the "done" event are still written -- the example the spec itself gives is a
// lap-1 Exa search/read that still fails after exa.ts's own retry (postJSON, run.ts:278/319 in
// the old, now-stale line numbers): before this fix that throw came straight out of runPipeline
// and no output file was ever written at all.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installDryWire, registerDryHandler, uninstallDryWire } from "../dry/wire.js";
import { runPipeline } from "../run.js";
import type { FieldResult } from "../types.js";

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

describe("probe0 run: a thrown lap-1 error still writes every output file (§2.5 item 5)", () => {
  it("a lap-1 Exa failure that survives its retry writes results.json (every field not_researched) and names the error in the done event and the outcome", async () => {
    installDryWire();
    // Every Exa call (search and read alike) now fails outright -- exa.ts's postJSON retries
    // once (retries: 1) on a network failure, then throws, exactly as a real outage would.
    registerDryHandler("api.exa.ai", async () => {
      throw new Error("dry: network down");
    });
    const runDir = mkdtempSync(join(tmpdir(), "probe0-error-test-"));
    try {
      const outcome = await runPipeline({ mode: "dry", capUsd: 1.5, runDir, chase: true });
      expect(outcome.stoppedReason).toBe("error");

      for (const f of ["results.json", "funnel.json", "events.jsonl", "ledger.jsonl"]) {
        expect(existsSync(join(runDir, f)), f).toBe(true);
      }

      const results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as {
        fields: FieldResult[];
      };
      expect(results.fields).toHaveLength(45); // every plan field, even ones never put in front of a call
      // None was ever attempted (the very first target's own search already threw), so every field
      // stays "not_researched": a gap means "looked, not found", which would not be true here.
      expect(results.fields.every((f) => f.final === "not_researched")).toBe(true);
      expect(outcome.error).toContain("dry: network down");

      const events = readJsonl<{
        kind: string;
        detail?: { error?: string; stoppedReason?: string };
      }>(join(runDir, "events.jsonl"));
      const done = events.find((e) => e.kind === "done");
      expect(done?.detail?.stoppedReason).toBe("error");
      expect(done?.detail?.error).toContain("dry: network down");
    } finally {
      uninstallDryWire();
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});
