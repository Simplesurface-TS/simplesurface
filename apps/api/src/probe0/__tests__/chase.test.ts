// Step 8 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 8, §7 P8b "The chase").
// Every cap and refusal in the brief, on the dry wire (here: direct fetch stubs, the same
// pattern moe-next's own tests and this suite's exa.test.ts/pointer.test.ts use).
import { afterEach, describe, expect, it, vi } from "vitest";
import { runChaseBatch, ROUND_CAP } from "../chase.js";
import { Ledger } from "../ledger.js";
import { PageStore } from "../pages.js";
import { loadPlan, loadRegistry } from "../plan.js";

const plan = loadPlan();
const registry = loadRegistry();
const gasField = plan.fields.find((f) => f.id === "market.energy:gas:Q3 2026")!;

const toolCallResponse = (calls: { id: string; name: string; args: object }[]) =>
  new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: calls.map((c) => ({
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: JSON.stringify(c.args) },
            })),
          },
        },
      ],
      usage: { prompt_tokens: 500, completion_tokens: 50 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
const noToolCallResponse = () =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "done" } }],
      usage: { prompt_tokens: 500, completion_tokens: 10 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
const exaSearchResponse = (urls: string[]) =>
  new Response(
    JSON.stringify({
      results: urls.map((url, i) => ({
        url,
        title: `Result ${i + 1}`,
        highlights: ["a highlight"],
      })),
      costDollars: { total: 0.007 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
const exaContentsResponse = (url: string, text: string) =>
  new Response(
    JSON.stringify({
      results: [{ url, title: "Read page", text }],
      statuses: [{ status: "success" }],
      costDollars: { total: 0.001 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

function scriptedFetch(responses: (() => Response)[]) {
  let i = 0;
  return vi.fn(async (url: string) => {
    if (i >= responses.length)
      throw new Error(`scriptedFetch: exhausted at call ${i + 1} (${url})`);
    return responses[i++]!();
  });
}

describe("probe0 chase: a scripted search -> read -> point run", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("fills the gap and stops with all-done", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      scriptedFetch([
        () =>
          toolCallResponse([
            { id: "c1", name: "search", args: { query: "TTF gas price Q3 2026" } },
          ]),
        () => exaSearchResponse(["https://example.com/gas"]),
        () => toolCallResponse([{ id: "c2", name: "read", args: { ref: "R1" } }]),
        () =>
          exaContentsResponse(
            "https://example.com/gas",
            "European TTF gas prices stood at EUR 34.2 per MWh in Q3 2026."
          ),
        () =>
          toolCallResponse([
            { id: "c3", name: "point", args: { fieldId: gasField.id, candidateId: "n1" } },
          ]),
      ])
    );
    const ledger = new Ledger({ capUsd: 1.0 });
    const result = await runChaseBatch({
      exhibitId: "market.energy",
      gaps: [{ field: gasField, attemptsLeft: 1, nearMisses: [] }],
      queriesAlreadyRun: ["TTF natural gas price quarterly average 2025 2026"],
      runResultUrls: [],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "batch-1",
    });
    expect(result.stopReason).toBe("all-done");
    expect(result.fills).toEqual([{ fieldId: gasField.id, candidateId: "S1-p1#n1" }]); // PageStore's own id (S1), not the URL
    expect(result.rounds).toBe(3);
    expect(result.toolLog.map((t) => t.kind)).toEqual(["search", "read", "point"]);
    expect(result.toolLog[2]!.output).toBe("accepted");
  });
});

describe("probe0 chase: the round cap", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("stops at ROUND_CAP rounds when the model keeps calling tools without finishing", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    // point() makes no fetch of its own, so a round that always rejects (a candidate id that
    // never resolves) exercises the round loop with exactly one fetch per round -- no Exa
    // search/read budget interaction to account for.
    const alwaysRejectedPoint = () =>
      toolCallResponse([
        { id: "c", name: "point", args: { fieldId: gasField.id, candidateId: "nX-never-shown" } },
      ]);
    vi.stubGlobal(
      "fetch",
      scriptedFetch(Array.from({ length: ROUND_CAP }, () => alwaysRejectedPoint))
    );
    const ledger = new Ledger({ capUsd: 1.0 });
    const result = await runChaseBatch({
      exhibitId: "market.energy",
      gaps: [{ field: gasField, attemptsLeft: 2, nearMisses: [] }],
      queriesAlreadyRun: [],
      runResultUrls: [],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "batch-1",
    });
    expect(result.stopReason).toBe("round-cap");
    expect(result.rounds).toBe(ROUND_CAP);
    expect(result.fills).toEqual([]);
  });
});

describe("probe0 chase: search and read caps", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("refuses a search once the batch's search cap (gaps + 1) is used up, with no further Exa call", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    vi.stubEnv("EXA_API_KEY", "k");
    // 1 gap -> search cap = 2. Round 1 makes 3 search calls at once (<= the 6-tool-call cap);
    // the 3rd must be refused by budget alone, with no matching 3rd Exa fetch.
    vi.stubGlobal(
      "fetch",
      scriptedFetch([
        () =>
          toolCallResponse([
            { id: "c1", name: "search", args: { query: "q1" } },
            { id: "c2", name: "search", args: { query: "q2" } },
            { id: "c3", name: "search", args: { query: "q3" } },
          ]),
        () => exaSearchResponse(["https://example.com/1"]),
        () => exaSearchResponse(["https://example.com/2"]),
        () => noToolCallResponse(),
      ])
    );
    const ledger = new Ledger({ capUsd: 1.0 });
    const result = await runChaseBatch({
      exhibitId: "market.energy",
      gaps: [{ field: gasField, attemptsLeft: 1, nearMisses: [] }],
      queriesAlreadyRun: [],
      runResultUrls: [],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "batch-1",
    });
    const searchOutputs = result.toolLog.filter((t) => t.kind === "search").map((t) => t.output);
    expect(searchOutputs).toHaveLength(3);
    expect(searchOutputs[2]).toBe("Search budget used up for this batch.");
  });

  it("refuses a read once the batch's read cap (2 x gaps) is used up, with no further Exa call", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    vi.stubEnv("EXA_API_KEY", "k");
    // 1 gap -> read cap = 2. Round 1 makes 3 read calls at once; the 3rd is refused by budget.
    vi.stubGlobal(
      "fetch",
      scriptedFetch([
        () =>
          toolCallResponse([
            { id: "c1", name: "read", args: { ref: "https://example.com/1" } },
            { id: "c2", name: "read", args: { ref: "https://example.com/2" } },
            { id: "c3", name: "read", args: { ref: "https://example.com/3" } },
          ]),
        () =>
          exaContentsResponse(
            "https://example.com/1",
            "European gas prices stood at EUR 34.2 per MWh."
          ),
        () =>
          exaContentsResponse(
            "https://example.com/2",
            "European gas prices stood at EUR 35.0 per MWh."
          ),
        () => noToolCallResponse(),
      ])
    );
    const ledger = new Ledger({ capUsd: 1.0 });
    const result = await runChaseBatch({
      exhibitId: "market.energy",
      gaps: [{ field: gasField, attemptsLeft: 1, nearMisses: [] }],
      queriesAlreadyRun: [],
      runResultUrls: ["https://example.com/1", "https://example.com/2", "https://example.com/3"],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "batch-1",
    });
    const readOutputs = result.toolLog.filter((t) => t.kind === "read").map((t) => t.output);
    expect(readOutputs).toHaveLength(3);
    expect(readOutputs[2]).toBe("Read budget used up for this batch.");
  });
});

describe("probe0 chase: a refused URL not from this run's results", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("refuses with no fetch when the ref is not an R id, a run URL, or a registry known URL", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    vi.stubEnv("EXA_API_KEY", "k");
    const fetchMock = scriptedFetch([
      () =>
        toolCallResponse([
          { id: "c1", name: "read", args: { ref: "https://evil.example/not-in-this-run" } },
        ]),
      () => noToolCallResponse(),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const ledger = new Ledger({ capUsd: 1.0 });
    const result = await runChaseBatch({
      exhibitId: "market.energy",
      gaps: [{ field: gasField, attemptsLeft: 1, nearMisses: [] }],
      queriesAlreadyRun: [],
      runResultUrls: ["https://example.com/legit"],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "batch-1",
    });
    expect(result.toolLog[0]!.output).toContain("Refused");
    expect(result.toolLog[0]!.output).toContain("evil.example");
    // Exactly 2 fetches: the tool-call round and the no-tool-call round -- never a /contents call.
    expect(fetchMock.mock.calls).toHaveLength(2);
  });
});

describe("probe0 chase: point on a field with no attempts left", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("is refused, and does not consume an attempt or run the check", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      scriptedFetch([
        () =>
          toolCallResponse([
            { id: "c1", name: "point", args: { fieldId: gasField.id, candidateId: "n1" } },
          ]),
        () => noToolCallResponse(),
      ])
    );
    const ledger = new Ledger({ capUsd: 1.0 });
    const result = await runChaseBatch({
      exhibitId: "market.energy",
      gaps: [{ field: gasField, attemptsLeft: 0, nearMisses: [] }], // no attempts left
      queriesAlreadyRun: [],
      runResultUrls: [],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "batch-1",
    });
    expect(result.toolLog[0]!.output).toBe(`Refused: ${gasField.id} has no attempts left.`);
    expect(result.fills).toEqual([]);
  });
});

describe("probe0 chase: the ledger refusing a round", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("stops with ledger-refused and never calls the model when the cap is already exhausted", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    const fetchMock = vi.fn(async () => noToolCallResponse());
    vi.stubGlobal("fetch", fetchMock);
    const ledger = new Ledger({ capUsd: 0.000001 }); // effectively zero: the first reservation always fails
    const result = await runChaseBatch({
      exhibitId: "market.energy",
      gaps: [{ field: gasField, attemptsLeft: 1, nearMisses: [] }],
      queriesAlreadyRun: [],
      runResultUrls: [],
      knownUrls: [],
      pageStore: new PageStore(),
      registry,
      ledger,
      affinity: "batch-1",
    });
    expect(result.stopReason).toBe("ledger-refused");
    expect(result.rounds).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
