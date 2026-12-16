// Plans by id (2026-09-25): data/<id>.plan.json + data/<id>.registry.json, `--plan <id>` on every
// command (default section-a), and section B's plan and registry resolving with no topic code.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLAN_ID,
  knownPlanIds,
  listPlans,
  loadPlan,
  loadPlanById,
  loadRegistryById,
  planIdForRun,
} from "../plan.js";
import { conceptOf, conceptWordsFor, unitFamilyFor, vocabOf } from "../vocab.js";
import { parseArgs } from "../cli.js";
import { describeField } from "../audit.js";

describe("plans by id", () => {
  it("knows section-a (the default) and every other plan in data/", () => {
    expect(DEFAULT_PLAN_ID).toBe("section-a");
    expect(knownPlanIds()).toEqual([
      "br-soy",
      "id-e2w",
      "in-bank-ai",
      "pet-food",
      "sa-datacentre",
      "section-a",
      "section-b",
      "section-c",
      "uk-qsr",
    ]);
    expect(loadPlanById()).toEqual(loadPlan());
  });

  it("lists every known plan with a short title", () => {
    expect(listPlans()).toEqual([
      { id: "br-soy", title: "Brazil soybean exports (official data, Portuguese sources)" },
      { id: "id-e2w", title: "Indonesia electric two-wheelers (copy of the India report)" },
      { id: "in-bank-ai", title: "AI adoption in Indian banking (commentary, lenient sources)" },
      { id: "pet-food", title: "Global pet food market (from scratch, consultant)" },
      { id: "sa-datacentre", title: "Saudi Arabia data centre market (from scratch, strict)" },
      { id: "section-a", title: "Containerboard market" },
      { id: "section-b", title: "France medicines market" },
      { id: "section-c", title: "India electric two-wheelers" },
      { id: "uk-qsr", title: "UK quick-service restaurants (market-overview template)" },
    ]);
  });

  it("refuses an unknown or path-like id", () => {
    expect(() => loadPlanById("section-z")).toThrow(
      /unknown plan 'section-z'.*section-a, section-b, section-c/
    );
    expect(() => loadRegistryById("../data/section-a")).toThrow(/unknown plan/);
  });

  it("reads a run folder's recorded plan, and refuses a --plan that disagrees", () => {
    const dir = mkdtempSync(join(tmpdir(), "probe0-planid-"));
    try {
      expect(planIdForRun(dir)).toBe("section-a"); // no results.json: a run from before plans had ids
      writeFileSync(join(dir, "results.json"), JSON.stringify({ planId: "section-b", fields: [] }));
      expect(planIdForRun(dir)).toBe("section-b");
      expect(planIdForRun(dir, "section-b")).toBe("section-b");
      expect(() => planIdForRun(dir, "section-a")).toThrow(/was run with plan section-b/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses --plan on every command, and refuses a missing id", () => {
    expect(parseArgs(["plan-cost", "--plan", "section-b"]).planId).toBe("section-b");
    expect(parseArgs(["run", "--dry", "--plan", "section-b"]).planId).toBe("section-b");
    expect(parseArgs(["score", "C:\\runs\\x", "--plan", "section-b"])).toMatchObject({
      planId: "section-b",
      rest: ["C:\\runs\\x"],
    });
    expect(parseArgs(["audit-pack", "C:\\runs\\x"]).planId).toBeNull();
    expect(() => parseArgs(["run", "--plan"])).toThrow(/--plan needs a plan id/);
    expect(() => parseArgs(["run", "--plan", "--dry"])).toThrow(/--plan needs a plan id/);
  });
});

describe("section B: French pharmaceutical market", () => {
  const plan = loadPlanById("section-b");
  const registry = loadRegistryById("section-b");

  it("has 45 fields in 5 exhibits and 10 targets, every field in exactly one target", () => {
    const byExhibit: Record<string, number> = {};
    for (const f of plan.fields) byExhibit[f.exhibitId] = (byExhibit[f.exhibitId] ?? 0) + 1;
    expect(byExhibit).toEqual({
      "market.sales": 7,
      "market.segments": 12,
      "market.financing": 11,
      "market.generics": 7,
      "market.trade": 8,
    });
    expect(plan.targets).toHaveLength(10);
    expect(plan.targets.flatMap((t) => t.fieldIds).sort()).toEqual(
      plan.fields.map((f) => f.id).sort()
    );
  });

  it("reads English and French", () => {
    expect(vocabOf(registry).packs.map((p) => p.id)).toEqual(["en", "fr"]);
  });

  it("resolves every field's concept, cue words, unit family and region in its own registry", () => {
    for (const f of plan.fields) {
      expect(conceptOf(f.concept, registry), f.id).not.toBeNull();
      expect(conceptWordsFor(f, registry).cue.length, f.id).toBeGreaterThan(0);
      expect(unitFamilyFor(f, registry)?.kind, f.id).toBe(
        f.measure === "level" ? "amount" : "percent"
      );
      expect(registry.regions[f.region], f.id).toBeDefined();
    }
    // A component field needs its component: that is what tells a target's fields apart (IDENT).
    const withComponent = plan.fields.filter((f) => conceptOf(f.concept, registry)?.component);
    expect(withComponent.length).toBe(45 - 7 - 1); // all but market_sales (7) and retail_consumption (1)
  });

  it("keeps its tier-2 publishers and names no publisher outside its queries", () => {
    expect(registry.sourceTiers["2"]!.hostPatterns).toEqual([
      "leem.org",
      "efpia.eu",
      "ordre.pharmacien.fr",
    ]);
    expect(registry.knownUrls).toEqual([]);
  });

  it("describes its fields in plain words for the audit page", () => {
    const byId = (id: string) => plan.fields.find((f) => f.id === id)!;
    expect(describeField(byId("market.sales:sales:2025"), registry)).toBe(
      "France medicines market sales at ex-factory prices, 2025, EUR bn"
    );
    expect(describeField(byId("market.segments:retail:change_2024"), registry)).toBe(
      "France retail (ville) medicines sales, change from a year earlier, 2024, %"
    );
  });
});
