// 2026-09-25 fix batch 6 (the chase): a system line saying only point() counts; the last round
// offers point() only; read() renders passages like the pointer prompt (title/host/date, each
// cell's column header, a table's caption); R2 -- amber is accepted as at lap 1 and lap 2a.
// Fixtures: short inline excerpts of real pages from the 2026-09-24 live run.
import { afterEach, describe, expect, it, vi } from "vitest";
import { runChaseBatch, ROUND_CAP, CHASE_SYSTEM } from "../chase.js";
import { PageStore } from "../pages.js";
import { Ledger } from "../ledger.js";
import { loadPlan, loadRegistry } from "../plan.js";

const plan = loadPlan();
const registry = loadRegistry();
const field = (id: string) => plan.fields.find((f) => f.id === id)!;

type Body = {
  messages: { role: string; content: string | null }[];
  tools?: { function: { name: string } }[];
};
const toolCall = (name: string, args: object) =>
  new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: [
              {
                id: `c-${name}`,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 500, completion_tokens: 50 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
const contents = (url: string, title: string, text: string) =>
  new Response(
    JSON.stringify({
      results: [{ url, title, text }],
      statuses: [{ status: "success" }],
      costDollars: { total: 0.001 },
    }),
    { status: 200 }
  );

/** Scripted model replies in order; every model request body is kept, Exa /contents answered from `pages`. */
function stubFetch(
  modelReplies: (() => Response)[],
  pages: Record<string, { title: string; text: string }> = {}
) {
  const bodies: Body[] = [];
  const exaCalls: string[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("api.exa.ai")) {
        exaCalls.push(url);
        const u = (JSON.parse(init.body as string) as { urls: string[] }).urls[0]!;
        return contents(u, pages[u]!.title, pages[u]!.text);
      }
      bodies.push(JSON.parse(init.body as string) as Body);
      if (i >= modelReplies.length) throw new Error("model script exhausted");
      return modelReplies[i++]!();
    })
  );
  return { bodies, exaCalls };
}

const S8_URL = "https://www.kenresearch.com/industry-reports/global-packaging-paper-market";
const S8_TITLE = "Global Packaging Paper Market Share, Companies & Trends Report 2025-2032";
const S8_TEXT = [
  "Market Breakdown Historical Data (2020-2024) • Base Data (2025) • Forecast Data (2026-2032)",
  "",
  "| Year | Market Size (USD Mn) | YoY Growth (%) | Containerboard Volume (Mn Tonnes) | Sack & Other Kraft Volume (Mn Tonnes) | Blended ASP (USD/Tonne) | Period |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| 2022 | $128,800 Mn | +5.5% | 204.4 | 12.1 | $#% | Forecast |",
].join("\n");
const S84_URL = "https://energy.ec.europa.eu/data-and-analysis/market-analysis_en";
const S84_TEXT =
  "## Gas market - recent developments\n\nThe gas market reports for Q3 and Q4 2025, with an annual overview for 2025, highlights the steady decline in wholesale gas prices falling to 33 €/MWh in Q3-2025, a decrease of 6 % compared to the previous quarter.";

const base = (gapIds: string[], urls: string[]) => ({
  exhibitId: "x",
  gaps: gapIds.map((id) => ({ field: field(id), attemptsLeft: 2, nearMisses: [] })),
  queriesAlreadyRun: [],
  runResultUrls: urls,
  knownUrls: [],
  pageStore: new PageStore(),
  registry,
  ledger: new Ledger({ capUsd: 1 }),
  affinity: "t",
});

describe("probe0 chase: instructions and the point-only last round", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends the system line first, and offers only point() in the last round -- a search there is refused unrun", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    vi.stubEnv("EXA_API_KEY", "k");
    const dud = () =>
      toolCall("point", { fieldId: "market.demand:demand:2022", candidateId: "nX" });
    const { bodies, exaCalls } = stubFetch([
      dud,
      dud,
      dud,
      () => toolCall("search", { query: "containerboard demand" }),
    ]);
    const result = await runChaseBatch(base(["market.demand:demand:2022"], []));
    expect(bodies[0]!.messages[0]).toEqual({ role: "system", content: CHASE_SYSTEM });
    expect(CHASE_SYSTEM).toContain("Only point(fieldId, candidateId) counts");
    expect(bodies.map((b) => (b.tools ?? []).map((t) => t.function.name).join(","))).toEqual([
      "search,read,point",
      "search,read,point",
      "search,read,point",
      "point",
    ]);
    expect(result.rounds).toBe(ROUND_CAP);
    expect(result.toolLog[3]).toMatchObject({
      round: 4,
      kind: "search",
      output: "Refused: only point() is available in the last round.",
    });
    expect(exaCalls).toEqual([]); // never executed
  });
});

describe("probe0 chase: read() output renders like the pointer prompt", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("S8's 2022 row comes with the page title, the table caption and each tag's own column header", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    vi.stubEnv("EXA_API_KEY", "k");
    stubFetch(
      [
        () => toolCall("read", { ref: S8_URL }),
        () => toolCall("point", { fieldId: "market.demand:demand:2022", candidateId: "n3" }),
      ],
      {
        [S8_URL]: { title: S8_TITLE, text: S8_TEXT },
      }
    );
    const result = await runChaseBatch(base(["market.demand:demand:2022"], [S8_URL]));
    const out = result.toolLog[0]!.output;
    expect(out).toContain(`${S8_TITLE} -- www.kenresearch.com -- date unknown`);
    expect(out).toContain("table caption: Market Breakdown Historical Data (2020-2024)");
    expect(out).toMatch(/<n\d+>204\.4<\/n\d+> \[Containerboard Volume \(Mn Tonnes\)\]/);
    expect(out).toContain("<<<PAGE");
    // n3 is the 204.4 tag (tags run left to right); amber (no demand cue word) is accepted -- R2
    expect(result.toolLog[1]!.output).toMatch(/^accepted \(amber: /);
    expect(result.fills).toEqual([
      { fieldId: "market.demand:demand:2022", candidateId: expect.stringMatching(/#n3$/) },
    ]);
    expect(result.stopReason).toBe("all-done");
  });
});

describe("probe0 chase: R2 -- amber is accepted", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("S84-p3's '33 €/MWh in Q3-2025' (amber: no region word anywhere, not even the page title) fills gas Q3 2025", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "k");
    vi.stubEnv("TOGETHER_API_KEY", "k");
    vi.stubEnv("EXA_API_KEY", "k");
    // F5c (2026-09-25): the title used to be "... European Commission", relied on for region, and
    // the fixture's own amber cause was "'gas prices' is not the cue 'gas price'" (measure) -- F5c
    // fixed that cue match, so this candidate now confirms on measure. A neutral title keeps this
    // test's own point (R2: an amber pick is still accepted) alive on a real, unrelated cause.
    stubFetch(
      [
        () => toolCall("read", { ref: S84_URL }),
        () => toolCall("point", { fieldId: "market.energy:gas:Q3 2025", candidateId: "n1" }),
      ],
      {
        [S84_URL]: { title: "Market analysis - recent developments", text: S84_TEXT },
      }
    );
    const result = await runChaseBatch(base(["market.energy:gas:Q3 2025"], [S84_URL]));
    expect(result.toolLog[0]!.output).toContain("<n1>33</n1>");
    expect(result.toolLog[1]!.output).toMatch(/^accepted \(amber: region/);
    expect(result.fills).toHaveLength(1);
  });
});
