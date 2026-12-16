// Replay wire tests (2026-09-24 reply-room fix, batch 3; replay/wire.ts has the full rationale).
// A saved run's funnel.json + pages/index.json + pages/<id>.txt, built as a small fixture here
// rather than depending on any specific real saved run folder, so this test is self-contained.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installReplayWire,
  isReplayWireInstalled,
  uninstallReplayWire,
  REPLAY_DUMMY_KEY,
} from "../replay/wire.js";
import type { Funnel } from "../outputs.js";
import type { Source } from "../types.js";

function makeSource(over: Partial<Source> = {}): Source {
  return {
    id: "S1",
    url: "https://example.test/page-1",
    title: "Page One",
    host: "example.test",
    tier: 3,
    format: "html",
    exaPublished: "2026-01-01",
    textDate: null,
    pageDate: "2026-01-01",
    pageDateFrom: "exa",
    chars: 100,
    readInFull: true,
    convention: "dot-decimal",
    contentSha256: "",
    via: "lap1",
    readMs: 10,
    fetchedAt: new Date().toISOString(),
    ...over,
  };
}

function makeSavedRun(
  dir: string,
  opts: { sources?: Source[]; searches?: Funnel["searches"]; texts?: Record<string, string> } = {}
): void {
  const sources = opts.sources ?? [makeSource()];
  const searches: Funnel["searches"] = opts.searches ?? [
    {
      query: "widget demand 2025",
      target: "T1",
      stage: "lap1",
      results: [{ url: sources[0]!.url, rank: 1 }],
    },
  ];
  const funnel: Funnel = {
    searches,
    reads: [],
    calls: [],
    fields: [],
    stageCounts: { lap1Gaps: 0, twoAFills: 0, chaseFills: 0, gapsLeft: 0 },
    ledgerRefusalsByKind: {},
  };
  writeFileSync(join(dir, "funnel.json"), JSON.stringify(funnel));
  mkdirSync(join(dir, "pages"), { recursive: true });
  writeFileSync(join(dir, "pages", "index.json"), JSON.stringify(sources));
  const texts = opts.texts ?? { S1: "Widget demand was 42.0 million units in 2025." };
  for (const [id, text] of Object.entries(texts))
    writeFileSync(join(dir, "pages", `${id}.txt`), text);
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe("probe0 replay wire", () => {
  let dir: string | null = null;
  afterEach(() => {
    uninstallReplayWire();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("is idempotent and reports its own install state", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    expect(isReplayWireInstalled()).toBe(false);
    installReplayWire(dir, { mode: "dry" });
    expect(isReplayWireInstalled()).toBe(true);
    installReplayWire(dir, { mode: "dry" }); // second call is a no-op
    expect(isReplayWireInstalled()).toBe(true);
  });

  it("sets a dummy EXA_API_KEY regardless of mode, and dummy Fireworks/Together keys only in dry mode", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    vi.stubEnv("FIREWORKS_API_KEY", "real-fw-key");
    vi.stubEnv("TOGETHER_API_KEY", "real-fw-key");
    vi.stubEnv("TOGETHER_API_KEY", "real-tg-key");
    installReplayWire(dir, { mode: "live" });
    expect(process.env.EXA_API_KEY).toBe(REPLAY_DUMMY_KEY);
    expect(process.env.FIREWORKS_API_KEY).toBe("real-fw-key"); // untouched in live mode
    expect(process.env.TOGETHER_API_KEY).toBe("real-tg-key");
    uninstallReplayWire();

    installReplayWire(dir, { mode: "dry" });
    expect(process.env.EXA_API_KEY).toBe(REPLAY_DUMMY_KEY);
    expect(process.env.FIREWORKS_API_KEY).toBe(REPLAY_DUMMY_KEY);
    expect(process.env.TOGETHER_API_KEY).toBe(REPLAY_DUMMY_KEY);
  });

  it("throws for any host other than the three allowed hosts", async () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    installReplayWire(dir, { mode: "dry" });
    await expect(fetch("https://example.com/anything")).rejects.toThrow(
      /network disabled in replay mode/
    );
  });

  it("/search returns the saved run's results for an identical query, with title/highlight filled from the saved page", async () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    installReplayWire(dir, { mode: "dry" });
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      body: JSON.stringify({ query: "widget demand 2025" }),
    });
    const body = await readJson(res);
    expect(body.costDollars).toEqual({ total: 0 });
    const results = body.results as { url: string; title: string; highlights: string[] }[];
    expect(results).toHaveLength(1);
    expect(results[0]!.url).toBe("https://example.test/page-1");
    expect(results[0]!.title).toBe("Page One");
    expect(results[0]!.highlights[0]).toContain("42.0 million units");
  });

  it("/search returns zero results for a query not in the saved run", async () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    installReplayWire(dir, { mode: "dry" });
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      body: JSON.stringify({ query: "a query never run in the saved run" }),
    });
    const body = await readJson(res);
    expect(body.results).toEqual([]);
  });

  it("/contents returns the saved text for a saved URL, and a NOT_FOUND status for one never read", async () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    installReplayWire(dir, { mode: "dry" });
    const res = await fetch("https://api.exa.ai/contents", {
      method: "POST",
      body: JSON.stringify({
        urls: ["https://example.test/page-1", "https://example.test/never-read"],
      }),
    });
    const body = await readJson(res);
    expect(body.costDollars).toEqual({ total: 0 });
    const results = body.results as { url: string; text: string }[];
    expect(results).toHaveLength(1); // only the found one -- matches exa.ts's own "results may omit failed ones"
    expect(results[0]!.text).toContain("42.0 million units");
    const statuses = body.statuses as { status: string; error?: { tag: string } }[];
    expect(statuses).toEqual([
      { status: "success" },
      { status: "error", error: { tag: "NOT_FOUND" } },
    ]);
  });

  it("hard guard: an api.exa.ai request NEVER reaches the real fetch, in either mode", async () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    const capturedRealFetch = vi.fn(
      async () => new Response("should never be called", { status: 599 })
    );
    vi.stubGlobal("fetch", capturedRealFetch);

    installReplayWire(dir, { mode: "live" }); // captures capturedRealFetch as "the real fetch"
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      body: JSON.stringify({ query: "widget demand 2025" }),
    });
    expect(res.status).toBe(200);
    expect(capturedRealFetch).not.toHaveBeenCalled();
  });

  it("live mode passes a model-host request straight through to the real fetch", async () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    const capturedRealFetch = vi.fn(
      async () => new Response(JSON.stringify({ ok: "real" }), { status: 200 })
    );
    vi.stubGlobal("fetch", capturedRealFetch);

    installReplayWire(dir, { mode: "live" });
    const res = await fetch("https://api.fireworks.ai/inference/v1/chat/completions", {
      method: "POST",
      body: "{}",
    });
    expect(await readJson(res)).toEqual({ ok: "real" });
    expect(capturedRealFetch).toHaveBeenCalledTimes(1);
  });

  it("dry mode routes a model-host request to the scripted dry model handler instead of the real fetch", async () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    const capturedRealFetch = vi.fn(
      async () => new Response("should never be called", { status: 599 })
    );
    vi.stubGlobal("fetch", capturedRealFetch);

    installReplayWire(dir, { mode: "dry" });
    const res = await fetch("https://api.fireworks.ai/inference/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        messages: [
          { role: "system", content: "x" },
          { role: "user", content: "y" },
        ],
      }),
    });
    expect(res.status).toBe(200);
    expect(capturedRealFetch).not.toHaveBeenCalled();
  });

  it("restores the real fetch and prior key values on uninstall", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replay-test-"));
    makeSavedRun(dir);
    const realFetch = globalThis.fetch;
    installReplayWire(dir, { mode: "dry" });
    expect(globalThis.fetch).not.toBe(realFetch);
    uninstallReplayWire();
    expect(globalThis.fetch).toBe(realFetch);
    expect(isReplayWireInstalled()).toBe(false);
  });
});
