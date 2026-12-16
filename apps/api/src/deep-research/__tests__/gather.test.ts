// The gather tool, with Exa's test wire (no network) and a recorded search writer: several searches, every page read
// once and kept whole for the number check, passages picked by highlights, shared words or embeddings, one search of
// budget per Exa search.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_SNAPSHOT,
  withContentScope,
  __clearDeriveMemoForTests,
} from "../../moe-content/store.js";
import { newEvidence } from "../../moe-next/evidence.js";
import { runTool, toolSpecs, type Activity, type ToolCtx } from "../../moe-next/tools.js";
import { gather, pickByEmbedding } from "../gather.js";

/** Prose enough for the page check (a real page is long; a short one reads as thin). */
const BODY =
  "\n\n" +
  "Makers added models and charging spread across cities, so buyers had more to choose from each year. ".repeat(
    8
  );

type WireResult = { url: string; title?: string; highlights?: string[]; text?: string };
const PAGES: Record<string, WireResult[]> = {
  "e2w sales india": [
    {
      url: "https://a.example/sales",
      title: "E2W sales FY2025",
      highlights: ["Sales were 11,50,790 units in FY2025."],
      text:
        "Intro paragraph about the market.\n\nSales were 11,50,790 units in FY2025. Up 21% on the year.\n\nOther notes." +
        BODY,
    },
    {
      url: "https://b.example/wall",
      title: "Sign in",
      text: "",
    },
  ],
  "e2w market share by maker": [
    {
      url: "https://c.example/share",
      title: "Shares",
      highlights: ["Ola held 30% of sales."],
      text: "Ola held 30% of sales.\n\nTVS held 21%." + BODY,
    },
    // Found again by the second search: read once.
    {
      url: "https://a.example/sales",
      title: "E2W sales FY2025",
      text: "Sales were 11,50,790 units in FY2025.",
    },
  ],
};
const searched: string[] = [];

beforeEach(() => {
  searched.length = 0;
  globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = {
    search: async (query: string) => {
      searched.push(query);
      return { results: PAGES[query] ?? [], costUsd: 0.007 };
    },
  };
});
afterEach(() => {
  globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = undefined;
  __clearDeriveMemoForTests();
});

function ctx(searches = 8): ToolCtx & { lines: Omit<Activity, "at">[]; usd: number[] } {
  const lines: Omit<Activity, "at">[] = [];
  const usd: number[] = [];
  return {
    ev: newEvidence(),
    spend: (u) => void usd.push(u),
    budget: { searches, reads: 4 },
    used: { searches: 0, reads: 0 },
    activity: (a) => void lines.push(a),
    lines,
    usd,
  };
}

const writer = vi.fn(async () => ({
  queries: ["e2w market share by maker"],
  usd: 0.001,
  ms: 1,
}));

describe("gather", () => {
  it("runs the first search and the written ones, reads every new page once, keeps it whole", async () => {
    const c = ctx();
    const out = await gather({ query: "e2w sales india", focus: "unit sales FY2025" }, c, {
      writeQueries: writer,
    });
    expect(searched).toEqual(["e2w sales india", "e2w market share by maker"]);
    expect(writer).toHaveBeenCalledWith(
      expect.objectContaining({ query: "e2w sales india", count: 3, tier: "casual" })
    );
    expect(c.used.searches).toBe(2);
    // Two pages kept whole (the wall is left out, the repeat read once).
    const kept = Object.keys(c.ev.pages);
    expect(kept).toHaveLength(2);
    expect(c.ev.pages[kept[0]!]!.text).toContain("Intro paragraph");
    expect(out).toMatch(/^Read 2 new pages for "e2w sales india"/);
    expect(out).toContain("1 pages came back empty or behind a wall");
    // The paragraph holding the highlight (short ones joined, as the read tool does) is the passage shown, with an id.
    expect(out).toMatch(
      /\[S1\.1\] [^\n]*Sales were 11,50,790 units in FY2025\. Up 21% on the year\./
    );
    expect(c.usd[0]).toBeCloseTo(0.015);
    expect(c.lines[0]).toMatchObject({
      kind: "search",
      text: "Searched the web · 2 pages read",
      line: "gather.read",
      count: 2,
    });
  });

  it("never reads a page twice across calls, and spends one search of budget per Exa search", async () => {
    const c = ctx(2);
    await gather({ query: "e2w sales india" }, c, { writeQueries: writer });
    expect(c.used.searches).toBe(2);
    const again = await gather({ query: "e2w sales india" }, c, { writeQueries: writer });
    expect(again).toContain("search budget");
    const c2 = ctx();
    c2.ev = c.ev;
    const third = await gather({ query: "e2w sales india" }, c2, {
      writeQueries: async () => ({ queries: [], usd: 0, ms: 0 }),
    });
    expect(third).toContain("Already read for this question: S1");
  });

  it("several gathers at once never pass the helper's search budget together", async () => {
    const c = ctx(3);
    const greedy = async (o: { count: number }) => ({
      queries: Array.from({ length: o.count }, () => "e2w market share by maker"),
      usd: 0,
      ms: 0,
    });
    await Promise.all([
      gather({ query: "e2w sales india" }, c, { writeQueries: greedy }),
      gather({ query: "e2w sales india" }, c, { writeQueries: greedy }),
      gather({ query: "e2w sales india" }, c, { writeQueries: greedy }),
    ]);
    expect(c.used.searches).toBe(3);
    expect(searched).toHaveLength(3);
  });

  it("asks the writer for no more than the budget leaves, and goes on when it fails", async () => {
    const c = ctx(1);
    const w = vi.fn(async () => ({ queries: ["x"], usd: 0, ms: 0 }));
    await gather({ query: "e2w sales india" }, c, { writeQueries: w });
    expect(w).not.toHaveBeenCalled();
    const c2 = ctx();
    const out = await gather({ query: "e2w sales india" }, c2, {
      writeQueries: async () => ({ queries: [], usd: 0, ms: 0, error: "down" }),
    });
    expect(out).toContain("Read 1 new pages");
  });

  it("picks by shared words in pick mode 1 and by embeddings in mode 2, with highlights as the fallback", async () => {
    const scope = (mode: number) => ({
      snap: EMPTY_SNAPSHOT,
      drafts: new Map<string, unknown>([
        ["setting:gather.pick_mode", mode],
        ["setting:gather.passages_per_page", 1],
        ["setting:gather.searches", 1],
      ]),
      draftOf: "t",
    });
    const words = await withContentScope(scope(1), () =>
      gather({ query: "e2w sales india", focus: "market intro" }, ctx())
    );
    expect(words).toContain("Intro paragraph about the market.");
    // The query and the "Other notes." paragraph point the same way; every other paragraph points elsewhere.
    const embed = vi.fn(async (texts: string[]) => ({
      vectors: texts.map((t, i) => (i === 0 || /Other notes/.test(t) ? [1, 0] : [0, 1])),
      usd: 0.0001,
    }));
    const byEmbedding = await withContentScope(scope(2), () =>
      gather({ query: "e2w sales india" }, ctx(), { embed })
    );
    expect(embed).toHaveBeenCalledTimes(1);
    expect(byEmbedding).toContain("Other notes.");
    const failing = await withContentScope(scope(2), () =>
      gather({ query: "e2w sales india" }, ctx(), {
        embed: async () => {
          throw new Error("down");
        },
      })
    );
    expect(failing).toContain("Sales were 11,50,790 units");
  });

  it("is a tool runTool knows, with its own spec, and is never in Moe's own list", async () => {
    expect(toolSpecs(["gather"])[0]!.function.name).toBe("gather");
    const out = (await runTool("gather", JSON.stringify({ query: "nothing here" }), ctx())).text;
    expect(out).toContain('No results for "nothing here"');
    const { MOE } = await import("../../moe-next/agent.js");
    expect(MOE.tools).not.toContain("gather");
  });
});

describe("pickByEmbedding", () => {
  it("keeps each page's closest paragraphs in reading order, from one embedding call", async () => {
    const embed = async (texts: string[]) => ({
      vectors: texts.map((t) => [
        t.includes("b") || t === "q" ? 1 : 0,
        t.includes("b") || t === "q" ? 0 : 1,
      ]),
      usd: 0,
    });
    const r = await pickByEmbedding(
      [{ paras: ["a", "b", "c"] }, { paras: ["bb", "x"] }],
      "q",
      1,
      embed
    );
    expect(r.picked).toEqual([["b"], ["bb"]]);
  });
});
