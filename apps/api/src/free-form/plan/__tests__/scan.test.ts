import { describe, expect, it } from "vitest";
import { cutSections, planFromBrief, restoreSections } from "../reshape.js";
import { ScanCache, scanPlan, scoreSection, type ScanSearch, type SectionScan } from "../scan.js";
import { toPlanRequest } from "../types.js";
import { DRAFT_ID, recorded, replayModel, replaySearch } from "./fixtures.js";

async function plan(name: "category" | "country") {
  const request = toPlanRequest(recorded(name).input!);
  return (await planFromBrief(request, replayModel(name), DRAFT_ID)).state;
}

const scanCuts = (cuts: { sectionId: string; reason: string }[]) =>
  cuts.map((c) => ({ ...c, by: "scan" as const }));

describe("the quick pass over recorded Exa replies", () => {
  // Skipped in the public repository: it replays recorded third-party pages that are not redistributed.
  it.skip("Vietnam electronics: cuts the thin optional section, keeps and marks the thin core one", async () => {
    const state = await plan("country");
    const search = replaySearch("country");
    const seen: SectionScan[] = [];
    const scan = await scanPlan(state, search, { onSection: (s) => void seen.push(s) });

    const verdict = Object.fromEntries(scan.sections.map((s) => [s.sectionId, s.verdict]));
    expect(verdict).toEqual({
      economy: "thin",
      "sector-size": "holds",
      "policy-regulation": "holds",
      trade: "holds",
      investment: "holds",
      "key-players": "holds",
      "business-environment": "holds",
      risks: "thin",
      outlook: "holds",
    });
    expect(scan.cuts.map((c) => c.sectionId)).toEqual(["risks"]);
    expect(scan.cuts[0]!.reason).toBe(
      "Thin: 7 of 19 pages are about the subject, and 0 of 3 figures were mentioned."
    );
    expect(scan.sections.find((s) => s.sectionId === "economy")!.kept).toBe("core");
    expect(seen).toHaveLength(state.outline.sections.length); // each section reported as it finished

    // 1–2 searches a section; the cost is Exa's own.
    for (const s of scan.sections) expect([1, 2]).toContain(s.searches);
    expect(scan.searches).toBe(search.queries.length);
    expect(scan.usd).toBe(0.091);

    for (const s of scan.sections) expect(s.topDomains.length).toBeLessThanOrEqual(3);
    const trade = scan.sections.find((s) => s.sectionId === "trade")!;
    expect(trade.mustHaves.find((m) => m.fromAnalyst)).toMatchObject({
      text: "Vietnam electronics exports, USD, 2024",
      hit: true,
    });

    // The cuts go to the plan's cut list, restorable in one step.
    const after = cutSections(state, scanCuts(scan.cuts));
    expect(after.outline.sections.map((s) => s.id)).not.toContain("risks");
    expect(after.cut.map((c) => [c.sectionId, c.by])).toEqual([["risks", "scan"]]);
    expect(restoreSections(after, ["risks"]).outline.sections.map((s) => s.id)).toContain("risks");
  });

  // Skipped in the public repository: it replays recorded third-party pages that are not redistributed.
  it.skip("containerboard: a thin section with a must-have is kept and marked, never cut", async () => {
    const scan = await scanPlan(await plan("category"), replaySearch("category"));
    expect(scan.cuts.map((c) => c.sectionId)).toEqual(["price-outlook", "supply-risks"]);
    expect(scan.sections.find((s) => s.sectionId === "price-trends")).toMatchObject({
      verdict: "thin",
      kept: "must-have",
    });
    expect(scan.sections.find((s) => s.sectionId === "sourcing-strategy")).toMatchObject({
      verdict: "thin",
      kept: "core",
    });
  });

  // Skipped in the public repository: it replays recorded third-party pages that are not redistributed.
  it.skip("a second scan of the same plan searches nothing; a changed region searches again", async () => {
    const state = await plan("country");
    const cache = new ScanCache();
    const first = replaySearch("country");
    await scanPlan(state, first, { cache });
    const again = replaySearch("country");
    const starts: string[] = [];
    const second = await scanPlan(state, again, { cache, onStart: (id) => void starts.push(id) });
    expect(again.queries).toEqual([]);
    expect(second.usd).toBe(0);
    expect(starts).toEqual([]); // cached sections report their result only
    const moved = { ...state, outline: { ...state.outline, region: "Thailand" } };
    const third = replaySearch("country");
    await scanPlan(moved, third, { cache }).catch(() => undefined);
    expect(third.queries.length).toBeGreaterThan(0);
  });

  it("never cuts a section carrying an analyst must-have: it is kept and marked", async () => {
    const state = await plan("country");
    const nothing: ScanSearch = async () => ({ results: [], costUsd: 0.007 });
    const scan = await scanPlan(state, nothing);
    expect(scan.sections.every((s) => s.verdict === "nothing")).toBe(true);
    const marked = scan.sections.filter((s) => s.kept === "must-have").map((s) => s.sectionId);
    expect(marked.sort()).toEqual(["investment", "trade"]);
    const cut = new Set(scan.cuts.map((c) => c.sectionId));
    for (const m of state.meta) expect(cut.has(m.id)).toBe(!m.core && m.mustHaves.length === 0);
    expect(scan.cuts[0]!.reason).toMatch(/^Nothing found/);
  });

  it("a failed search leaves its section failed and never cuts it", async () => {
    const state = await plan("country");
    const failing: ScanSearch = async () => {
      throw new Error("Exa 503");
    };
    const scan = await scanPlan(state, failing);
    expect(scan.sections.every((s) => s.verdict === "failed" && s.error)).toBe(true);
    expect(scan.cuts).toEqual([]);
  });
});

describe("scoreSection (counting only)", () => {
  const section = {
    id: "prices",
    title: "Prices",
    covers: "a; b",
    tables_wanted: [],
    must_include: ["Kraftliner price, EUR per tonne, 2025", "Testliner price, EUR per tonne, 2025"],
  };
  const page = (url: string, highlight: string) => ({ url, title: "", highlight });

  it("counts pages on the subject, figures mentioned near a number, and top domains", () => {
    const r = scoreSection(
      section,
      "European containerboard",
      [],
      [
        page(
          "https://www.fastmarkets.com/a",
          "European containerboard: kraftliner price rose to 700 per tonne"
        ),
        page("https://fastmarkets.com/b", "Containerboard kraftliner price index 2025"),
        page("https://example.org/c", "Containerboard demand grew"),
        page("https://other.org/d", "Testliner price in Asia was 500"),
      ]
    );
    expect(r.pagesOnSubject).toBe(3);
    expect(r.mustHaves.map((m) => m.hit)).toEqual([true, false]); // testliner only off-subject
    expect(r.topDomains).toEqual(["fastmarkets.com", "example.org"]);
    expect(r.verdict).toBe("holds");
  });

  it("no pages on the subject is nothing; a few is thin", () => {
    expect(
      scoreSection(section, "containerboard", [], [page("https://x.org", "cars")]).verdict
    ).toBe("nothing");
    expect(
      scoreSection(section, "containerboard", [], [page("https://x.org", "containerboard mills")])
        .verdict
    ).toBe("thin");
  });
});
