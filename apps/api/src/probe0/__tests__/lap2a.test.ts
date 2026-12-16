// Step 8 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 8, §7 P8a).
import { afterEach, describe, expect, it, vi } from "vitest";
import { runLap2a } from "../lap2a.js";
import { PageStore } from "../pages.js";
import { Ledger } from "../ledger.js";
import { loadPlan, loadRegistry } from "../plan.js";

const plan = loadPlan();
const registry = loadRegistry();
const gasTarget = plan.targets.find((t) => t.id === "T9")!;
const gasFields = plan.fields.filter((f) => f.targetId === "T9");
const mkLedger = (capUsd = 1.0) => new Ledger({ capUsd });

const exaOk = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const modelOk = (results: unknown) =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ results }) } }],
      usage: { prompt_tokens: 300, completion_tokens: 20 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

describe("probe0 lap2a", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("reads up to 2 unread results per gap, skipping URLs already in the page store", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    const store = new PageStore();
    store.add({
      url: "https://a.example/already-read",
      title: "Already read",
      host: "a.example",
      text: "old content",
      via: "lap1",
      readMs: 1,
    });

    let contentsBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.includes("/contents")) {
          contentsBody = JSON.parse(init.body as string);
          return exaOk({
            results: [
              {
                url: "https://a.example/new-1",
                title: "New 1",
                text: "TTF gas prices averaged EUR 34.2 per MWh.",
              },
            ],
            statuses: [{ status: "success" }],
            costDollars: { total: 0.001 },
          });
        }
        return modelOk([]);
      })
    );

    const out = await runLap2a({
      target: gasTarget,
      gapFields: [{ field: gasFields[0]!, reason: "no pick" }], // 1 gap -> read budget 2
      pageStore: store,
      searchResults: [
        { url: "https://a.example/already-read" }, // already in the store -> skipped
        { url: "https://a.example/new-1" },
        { url: "https://a.example/new-2" },
        { url: "https://a.example/new-3" }, // beyond the 2-per-gap budget -> not read
      ],
      registry,
      rejected: [],
      ledger: mkLedger(),
    });

    expect(contentsBody.urls).toEqual(["https://a.example/new-1", "https://a.example/new-2"]);
    expect(out.readUrls).toEqual(["https://a.example/new-1", "https://a.example/new-2"]);
    expect(out.newSources.map((s) => s.url)).toEqual(["https://a.example/new-1"]); // only one had a successful read
  });

  it("marks rejected candidates and stages picks as lap2a", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    const store = new PageStore();
    store.add({
      url: "https://a.example/existing",
      title: "Existing",
      host: "a.example",
      // Dated and in Europe, so rank.ts (per field, acceptable candidates only) shows it for Q2 2025.
      text: "In Europe, TTF gas prices averaged EUR 34.2 per MWh in Q2 2025.",
      via: "lap1",
      readMs: 1,
    });

    let seenPrompt = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.includes("/contents"))
          return exaOk({ results: [], statuses: [], costDollars: { total: 0 } });
        const body = JSON.parse(init.body as string) as { messages: { content: string }[] };
        seenPrompt = body.messages[1]!.content;
        return modelOk([{ fieldId: gasFields[0]!.id, pick: "n1" }]);
      })
    );

    const out = await runLap2a({
      target: gasTarget,
      gapFields: [{ field: gasFields[0]!, reason: "no pick" }],
      pageStore: store,
      searchResults: [],
      registry,
      rejected: [{ candidateId: "S1-p1#n1", reason: "unit mismatch" }],
      ledger: mkLedger(),
    });

    expect(seenPrompt).toContain("[already rejected: unit mismatch]");
    expect(out.picks[0]!.stage).toBe("lap2a");
  });

  it("a refused reservation (tiny cap) makes zero network requests for the read, and reports readLedgerRefused", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    const fetchMock = vi.fn(async () =>
      exaOk({ results: [], statuses: [], costDollars: { total: 0 } })
    );
    vi.stubGlobal("fetch", fetchMock);
    // One acceptable passage already in the store, so the pointer call is attempted (and refused).
    const store = new PageStore();
    store.add({
      url: "https://a.example/existing",
      title: "Existing",
      host: "a.example",
      text: "In Europe, TTF gas prices averaged EUR 34.2 per MWh in Q2 2025.",
      via: "lap1",
      readMs: 1,
    });
    const out = await runLap2a({
      target: gasTarget,
      gapFields: [{ field: gasFields[0]!, reason: "no pick" }],
      pageStore: store,
      searchResults: [{ url: "https://a.example/new-1" }],
      registry,
      rejected: [],
      ledger: mkLedger(0.0001), // far below even one read's reservation
    });
    expect(out.readLedgerRefused).toBeTruthy();
    expect(out.readUrls).toEqual([]);
    expect(out.newSources).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled(); // the read was refused, and the pointer call (also tiny-cap) too
    expect(out.pointerLedgerRefused).toBeTruthy();
  });
});
