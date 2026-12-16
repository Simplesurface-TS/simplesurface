// Lap 1 side by side (2026-09-26, latency): targets search, read and call the pointer concurrently
// (at most LAP1_CONCURRENCY at once), no page is read twice, and the run's outputs are the same
// whatever order the calls finish in.
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installDryWire, uninstallDryWire } from "../dry/wire.js";
import { lap1ChooseReads, runPipeline } from "../run.js";
import { LAP1_CONCURRENCY, limiter } from "../pool.js";
import { loadPlanById, loadRegistryById } from "../plan.js";
import type { Funnel } from "../outputs.js";
import type { RunSink } from "../sink.js";

type Row = Record<string, unknown>;
const TIMING = ["startedAt", "ms", "ts", "t", "at", "readMs", "elapsedMs"];
const untimed = (r: Row) =>
  Object.fromEntries(Object.entries(r).filter(([k]) => !TIMING.includes(k)));
const jsonl = (dir: string, file: string): Row[] =>
  readFileSync(join(dir, file), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => untimed(JSON.parse(l) as Row));

/** Which kind of call a dry-wire request is, for the in-flight counters. */
function kindOf(url: string, init: RequestInit | undefined): string {
  if (url.endsWith("/search")) return "search";
  if (url.endsWith("/contents")) return "read";
  const user = (JSON.parse(String(init?.body ?? "{}")) as { user?: string }).user ?? "";
  return /:lap1$/.test(user) ? "pointer" : "other";
}

/** Wraps the dry wire's fetch: each request waits `delay(n)` ms first (n = its order of arrival)
 *  and the most requests of each kind in flight at once is recorded. */
function slowWire(delay: (n: number) => number) {
  const inner = globalThis.fetch;
  const now: Record<string, number> = {};
  const max: Record<string, number> = {};
  let n = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const kind = kindOf(url, init);
    now[kind] = (now[kind] ?? 0) + 1;
    max[kind] = Math.max(max[kind] ?? 0, now[kind]!);
    try {
      await new Promise((r) => setTimeout(r, delay(n++)));
      return await inner(input, init);
    } finally {
      now[kind]! -= 1;
    }
  }) as typeof fetch;
  return max;
}

async function dryRun(delay?: (n: number) => number) {
  const dir = mkdtempSync(join(tmpdir(), "probe0-lap1-parallel-"));
  installDryWire();
  const max: Record<string, number> = delay ? slowWire(delay) : {};
  try {
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dir });
    return {
      max,
      calls: jsonl(dir, "calls.jsonl"),
      events: jsonl(dir, "events.jsonl"),
      replies: jsonl(dir, "replies.jsonl"),
      results: JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as unknown,
      funnel: JSON.parse(readFileSync(join(dir, "funnel.json"), "utf8")) as Funnel,
    };
  } finally {
    uninstallDryWire();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("lap 1 side by side", () => {
  afterEach(() => uninstallDryWire());

  it("runs several targets' searches, reads and pointer calls at once, never more than the limit", async () => {
    const { max } = await dryRun(() => 15);
    for (const kind of ["search", "read", "pointer"]) {
      expect(max[kind], kind).toBeGreaterThan(1);
      expect(max[kind], kind).toBeLessThanOrEqual(LAP1_CONCURRENCY);
    }
  });

  it("reads a page several targets want only once", async () => {
    const { calls, funnel, max } = await dryRun(() => 15);
    expect(max.read).toBeGreaterThan(1); // reads were in flight together
    const lap1 = calls.filter((c) => c.stage === "lap1");
    const readUrls = lap1.filter((c) => c.kind === "exa_read").flatMap((c) => c.urls as string[]);
    expect(readUrls.length).toBeGreaterThan(4);
    expect(new Set(readUrls).size).toBe(readUrls.length);
    // ...though each of these pages came back in several targets' lap-1 search results.
    const inResultsOf = new Map<string, Set<string>>();
    for (const s of funnel.searches.filter((x) => x.stage === "lap1"))
      for (const r of s.results)
        inResultsOf.set(r.url, (inResultsOf.get(r.url) ?? new Set()).add(s.target));
    const shared = readUrls.filter((u) => (inResultsOf.get(u)?.size ?? 0) > 1);
    expect(shared.length).toBeGreaterThan(4);
  });

  it("chooses a later target's reads around the pages an earlier target already took", () => {
    const plan = loadPlanById("section-a");
    const registry = loadRegistryById("section-a");
    const fields = plan.fields.filter((f) => f.targetId === plan.targets[0]!.id);
    const results = ["a", "b", "c", "d"].map((x, i) => ({
      url: `https://example.org/${x}`,
      title: "",
      highlight: "",
      rank: i + 1,
    }));
    const taken = new Set<string>();
    const first = lap1ChooseReads(fields, results, registry, (u) => taken.has(u));
    for (const u of first) taken.add(u);
    const second = lap1ChooseReads(fields, results, registry, (u) => taken.has(u));
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    expect(second.filter((u) => first.includes(u))).toEqual([]);
  });

  it("gives the same calls, events, replies and results whatever order the calls finish in", async () => {
    const baseline = await dryRun();
    // Earlier arrivals wait longest, so later targets finish first.
    const scrambled = await dryRun((n) => Math.max(0, 40 - 3 * n) + ((n * 7) % 5));
    expect(scrambled.calls).toEqual(baseline.calls);
    expect(scrambled.events).toEqual(baseline.events);
    expect(scrambled.replies).toEqual(baseline.replies);
    expect(scrambled.results).toEqual(baseline.results);
  });
});

describe("lap 1 side by side: the whole-run stop", () => {
  it("starts no new target once a stop check says stop; the targets already started finish", async () => {
    const dir = mkdtempSync(join(tmpdir(), "probe0-lap1-stop-"));
    installDryWire();
    slowWire(() => 15);
    let asked = 0;
    const sink: RunSink = {
      event: () => {},
      call: () => {},
      shouldStop: () => (++asked >= 3 ? "cancelled" : null),
    };
    try {
      const outcome = await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dir, sink });
      expect(outcome.stoppedReason).toBe("cancelled");
      const calls = jsonl(dir, "calls.jsonl");
      const targets = new Set(calls.map((c) => String(c.callId).split(":")[0]));
      expect([...targets].sort()).toEqual(["T1", "T2"]); // the third check stopped T3 and on
      expect(calls.some((c) => c.kind === "model")).toBe(false); // no pointer call after the stop
      const stops = jsonl(dir, "events.jsonl").filter((e) => e.kind === "stopped");
      expect(stops).toHaveLength(1);
    } finally {
      uninstallDryWire();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("limiter", () => {
  it("runs at most `limit` tasks at once and returns each task's own result", async () => {
    const run = limiter(2);
    let now = 0;
    let most = 0;
    const out = await Promise.all(
      [30, 10, 20, 5].map((ms, i) =>
        run(async () => {
          now += 1;
          most = Math.max(most, now);
          await new Promise((r) => setTimeout(r, ms));
          now -= 1;
          return i;
        })
      )
    );
    expect(out).toEqual([0, 1, 2, 3]);
    expect(most).toBe(2);
  });

  it("passes a task's error to its own caller and keeps running the rest", async () => {
    const run = limiter(1);
    const failed = run(async () => {
      throw new Error("boom");
    });
    await expect(failed).rejects.toThrow("boom");
    await expect(run(async () => "next")).resolves.toBe("next");
  });
});
