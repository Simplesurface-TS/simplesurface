import { describe, expect, it } from "vitest";
import { parseOutline } from "../../outline.js";
import { BLUEPRINTS, type ReportType } from "../blueprints/index.js";
import { fromBriefPrompt, shapePrompt } from "../plan-model.js";
import { quotePlan } from "../quote.js";
import {
  cutSections,
  planFromBrief,
  planFromReply,
  replan,
  reshapeByInstruction,
  restoreSections,
  SHAPE_REASON,
  shorter,
  SHORTER_REASON,
} from "../reshape.js";
import { MAX_OPTIONAL, normalizeReply, shapePlan } from "../shape.js";
import {
  mergeInput,
  planInputSchema,
  toPlanRequest,
  type PlanInput,
  type PlanRequest,
  type PlanState,
} from "../types.js";
import { DRAFT_ID, fixedModel, recorded, replayModel } from "./fixtures.js";

const blueprintIds = (t: ReportType) => BLUEPRINTS[t].sections.map((s) => s.id);
const coreIds = (t: ReportType) => BLUEPRINTS[t].sections.filter((s) => s.core).map((s) => s.id);
const optionalIds = (t: ReportType) =>
  BLUEPRINTS[t].sections.filter((s) => !s.core).map((s) => s.id);
const req = (
  brief: string,
  mustHaves: string[] = [],
  type: ReportType = "market"
): PlanRequest => ({
  brief,
  type,
  mustHaves,
});

/** The rules every plan holds to, whatever the model said. */
function expectHoldsToBlueprint(state: PlanState, mustHaves: readonly string[]) {
  const ids = state.outline.sections.map((s) => s.id);
  const order = blueprintIds(state.type);
  expect(ids.every((id) => order.includes(id))).toBe(true);
  expect([...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b))).toEqual(ids);
  for (const core of coreIds(state.type)) {
    expect(ids.includes(core) || state.cut.some((c) => c.sectionId === core)).toBe(true);
  }
  expect(parseOutline(state.outline).sections).toHaveLength(ids.length);
  for (const s of state.outline.sections) {
    const parts = s.covers.split("; ");
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts.length).toBeLessThanOrEqual(5);
    expect(s.tables_wanted.length).toBeLessThanOrEqual(2);
    expect(s.must_include.length).toBeGreaterThanOrEqual(1);
    expect(`${s.title} ${s.covers} ${s.must_include.join(" ")}`).not.toMatch(/[{}]/);
  }
  // Every analyst must-have, verbatim, in exactly one section's must_include and its meta.
  for (const m of mustHaves) {
    const holders = state.outline.sections.filter((s) => s.must_include.includes(m.trim()));
    expect(holders.map((s) => s.id)).toHaveLength(1);
    const meta = state.meta.find((x) => x.id === holders[0]!.id)!;
    expect(meta.mustHaves).toContain(m.trim());
    expect(holders[0]!.must_include.indexOf(m.trim())).toBeLessThan(meta.mustHaves.length);
  }
  expect(state.meta.map((m) => m.id)).toEqual(ids);
}

describe("a plan from a brief (recorded DeepSeek V4 Flash replies)", () => {
  it.each([
    ["market", "market", ["market-size", "competitive-landscape", "policy-regulation"]],
    ["category", "category", ["price-trends", "supplier-landscape"]],
    ["country", "country", ["trade", "investment"]],
  ] as const)(
    "the %s brief: code holds the plan to the %s blueprint and places every must-have",
    async (name, type, mustHaveSections) => {
      const rec = recorded(name);
      const request = toPlanRequest(rec.input!);
      expect(request.type).toBe(type);
      const { state, usd } = await planFromBrief(request, replayModel(name), DRAFT_ID);
      expect(usd).toBe(rec.usd);
      expectHoldsToBlueprint(state, request.mustHaves);
      expect(state.outline.id).toMatch(/-00000000$/);
      const withMust = state.meta.filter((m) => m.mustHaves.length).map((m) => m.id);
      expect(withMust).toEqual(
        [...mustHaveSections].sort(
          (a, b) => blueprintIds(type).indexOf(a) - blueprintIds(type).indexOf(b)
        )
      );
    }
  );

  it("the recorded market plan: the sections, the scope and the analyst's must-have first", async () => {
    const request = toPlanRequest(recorded("market").input!);
    const { state } = await planFromBrief(request, replayModel("market"), DRAFT_ID);
    expect(state.outline.sections.map((s) => s.id)).toEqual([
      "market-size",
      "drivers-constraints",
      "product-segments",
      "end-use-segments",
      "competitive-landscape",
      "policy-regulation",
      "investment",
      "outlook",
    ]);
    expect(state.outline).toMatchObject({
      region: "India",
      period: "FY2020–FY2030",
      currency: "INR",
    });
    expect(state.outline.sections[0]!.must_include[0]).toBe(
      "India electric two-wheeler sales, units, FY2025"
    );
  });

  it("the analyst's scope wins over the model's; open scope is the model's", async () => {
    const rec = recorded("country");
    expect(rec.input!.regions).toEqual([]);
    const { state } = await planFromBrief(
      toPlanRequest(rec.input!),
      replayModel("country"),
      DRAFT_ID
    );
    expect(state.outline.region).toBe("Vietnam"); // the model's
    const forced = toPlanRequest({
      ...rec.input!,
      regions: ["Vietnam", "Thailand"],
      period: "2023–2026",
    });
    const s2 = planFromReply(normalizeReply(rec.reply, forced.mustHaves), forced, DRAFT_ID);
    expect(s2.outline).toMatchObject({ region: "Vietnam, Thailand", period: "2023–2026" });
  });

  it("the prompt shows the family's blueprint only, with the must-haves numbered", () => {
    const p = fromBriefPrompt(req("Vietnam", ["FDI, USD, 2024"], "country"));
    expect(p.user).toContain("sector-size (core)");
    expect(p.user).not.toContain("market-size (core)");
    expect(p.user).toContain("1. FDI, USD, 2024");
  });

  it("caps the optional sections at MAX_OPTIONAL when a reply takes every one", () => {
    const state = shapePlan({
      reply: { optional: optionalIds("market") },
      request: req("A report."),
      outlineId: "t",
    });
    expect(optionalIds("market").length).toBeGreaterThan(MAX_OPTIONAL);
    expect(state.meta.filter((m) => !m.core)).toHaveLength(MAX_OPTIONAL);
    expectHoldsToBlueprint(state, []);
  });
});

describe("code, not the model, keeps the must-haves", () => {
  it("places must-haves the reply left out, by their words, and never twice", () => {
    const mustHaves = [
      "  Ola Electric market share, %, FY2025 ",
      "ola electric market share, %, FY2025",
      "Number of public charging stations",
      "",
    ];
    const state = shapePlan({
      reply: { subject: "electric two-wheelers" },
      request: req("India's electric two-wheeler market.", mustHaves),
      outlineId: "t",
    });
    expectHoldsToBlueprint(state, [
      "Ola Electric market share, %, FY2025",
      "Number of public charging stations",
    ]);
    expect(
      state.meta.find((x) => x.mustHaves.length === 1 && x.id === "competitive-landscape")
    ).toBeTruthy();
  });

  it("a must-have placed in an unknown section, or matching nothing, lands in a real one", () => {
    const r = req("A report.", ["Zorblax quotient"]);
    const state = shapePlan({ reply: { place: ["no-such-section"] }, request: r, outlineId: "t" });
    expectHoldsToBlueprint(state, r.mustHaves);
    expect(state.meta[0]!.mustHaves).toEqual(["Zorblax quotient"]);
  });

  it("a must-have the reply puts in an optional section it did not choose brings that section in", () => {
    const r = req("A report.", ["EV exports, units, FY2025"]);
    const state = shapePlan({
      reply: normalizeReply({ place: ["trade"] }, r.mustHaves),
      request: r,
      outlineId: "t",
    });
    expect(state.outline.sections.map((s) => s.id)).toContain("trade");
    expectHoldsToBlueprint(state, r.mustHaves);
  });

  it("an empty or broken reply still gives a valid plan of the core sections", () => {
    for (const reply of [null, {}, "not json", { optional: "x", place: 7, subject: 3 }]) {
      const state = shapePlan({ reply, request: req("Vietnam's economy."), outlineId: "t" });
      expect(state.outline.sections.map((s) => s.id)).toEqual(coreIds("market"));
      expectHoldsToBlueprint(state, []);
    }
  });

  it("keeps must-haves past the 8-figure line limit rather than drop one", () => {
    const many = Array.from({ length: 10 }, (_, i) => `Market size, INR, FY20${10 + i}`);
    const r = req("A report.", many);
    const state = shapePlan({
      reply: normalizeReply({ place: many.map(() => "market-size") }, many),
      request: r,
      outlineId: "t",
    });
    expect(state.outline.sections[0]!.must_include).toEqual(many);
    expectHoldsToBlueprint(state, many);
  });
});

describe("the composer's inputs", () => {
  const input: PlanInput = planInputSchema.parse({
    brief: "Containerboard for a European buyer.",
    family: "category-watch",
    mustHaves: ["Kraftliner price, EUR per tonne, 2025"],
    regions: ["Europe"],
    currency: "EUR",
  });

  it("maps the family to its type, regions to one region line, null currency to open", () => {
    expect(toPlanRequest(input)).toEqual({
      brief: "Containerboard for a European buyer.",
      type: "category",
      mustHaves: ["Kraftliner price, EUR per tonne, 2025"],
      region: "Europe",
      currency: "EUR",
    });
    const open = toPlanRequest({ ...input, regions: [], currency: null });
    expect(open.region).toBeUndefined();
    expect(open.currency).toBeUndefined();
    expect(() => toPlanRequest({ ...input, family: "annual-ranking" })).toThrow();
  });

  it("an update replaces the fields it sends; null clears the period", () => {
    const next = mergeInput({ ...input, period: "2024–2026" }, { regions: [], period: null });
    expect(next.regions).toEqual([]);
    expect(next.period).toBeUndefined();
    expect(next.brief).toBe(input.brief);
    expect(planInputSchema.safeParse({ ...input, currency: "GBP" }).success).toBe(false);
  });
});

describe("replan: the inputs changed but not the brief (code only)", () => {
  async function marketPlan() {
    const request = toPlanRequest(recorded("market").input!);
    return planFromBrief(request, replayModel("market"), DRAFT_ID);
  }

  it("new must-haves are placed, removed ones leave, the model's placements by text still hold", async () => {
    const { state, modelReply } = await marketPlan();
    const before = toPlanRequest(recorded("market").input!);
    const next = replan(
      modelReply,
      { ...before, mustHaves: [before.mustHaves[1]!, "Number of public charging stations"] },
      DRAFT_ID,
      state
    );
    expectHoldsToBlueprint(next, [before.mustHaves[1]!, "Number of public charging stations"]);
    // "Ola Electric market share" was the model's second must-have; it is still where the model put it.
    expect(next.meta.find((m) => m.id === "competitive-landscape")!.mustHaves).toEqual([
      before.mustHaves[1],
    ]);
    expect(next.outline.sections.flatMap((s) => s.must_include)).not.toContain(before.mustHaves[0]);
  });

  it("a new region re-fills every section's words; your cuts stay, the scan's are dropped", async () => {
    const { state, modelReply } = await marketPlan();
    const withCuts = cutSections(state, [
      { sectionId: "investment", reason: "Cut by you.", by: "you" },
      { sectionId: "end-use-segments", reason: "Thin", by: "scan" },
    ]);
    const request = { ...toPlanRequest(recorded("market").input!), region: "India and Indonesia" };
    const next = replan(modelReply, request, DRAFT_ID, withCuts);
    expect(next.outline.region).toBe("India and Indonesia");
    expect(next.outline.sections[0]!.covers).toContain("India and Indonesia");
    expect(next.cut.map((c) => c.sectionId)).toEqual(["investment"]);
    expect(next.outline.sections.map((s) => s.id)).toContain("end-use-segments");
    expect(next.outline.id).toBe(state.outline.id);
  });

  it("another family keeps what carries over: its core sections, and every must-have", async () => {
    const { modelReply } = await marketPlan();
    const request = { ...toPlanRequest(recorded("market").input!), type: "country" as const };
    const next = replan(modelReply, request, DRAFT_ID, (await marketPlan()).state);
    expect(next.type).toBe("country");
    expectHoldsToBlueprint(next, request.mustHaves);
  });
});

describe("reshape", () => {
  async function marketPlan() {
    const request = toPlanRequest(recorded("market").input!);
    return (await planFromBrief(request, replayModel("market"), DRAFT_ID)).state;
  }

  it("shorter drops optional sections first, aims at about 60%, and never a must-have", async () => {
    const before = await marketPlan();
    const n = before.outline.sections.length;
    const after = shorter(before);
    expect(after.outline.sections.length).toBe(Math.round(n * 0.6));
    const gone = after.cut.map((c) => c.sectionId);
    const metaOf = (id: string) => before.meta.find((m) => m.id === id)!;
    expect(gone.every((id) => metaOf(id).mustHaves.length === 0)).toBe(true);
    const keptOptional = after.meta.filter((m) => !m.core && m.mustHaves.length === 0);
    if (gone.some((id) => metaOf(id).core)) expect(keptOptional).toEqual([]);
    expect(after.cut.every((c) => c.reason === SHORTER_REASON && c.by === "you")).toBe(true);
    for (const m of before.meta.flatMap((x) => x.mustHaves)) {
      expect(after.outline.sections.some((s) => s.must_include.includes(m))).toBe(true);
    }
  });

  it("shorter of a plan that is all must-haves cuts nothing", () => {
    const must = coreIds("market").map((id) => `Figure for ${id}`);
    const state = shapePlan({
      reply: normalizeReply({ place: coreIds("market") }, must),
      request: req("A report.", must),
      outlineId: "t",
    });
    expect(shorter(state)).toBe(state);
  });

  it("restore puts cut sections back in blueprint order", async () => {
    const before = await marketPlan();
    const after = shorter(before);
    const back = restoreSections(
      after,
      after.cut.map((c) => c.sectionId)
    );
    expect(back.outline.sections.map((s) => s.id)).toEqual(
      before.outline.sections.map((s) => s.id)
    );
    expect(back.cut).toEqual([]);
    expect(back.meta).toEqual(before.meta);
  });

  it("cutting never takes a section that carries a must-have", async () => {
    const before = await marketPlan();
    const all = before.outline.sections.map((s) => ({
      sectionId: s.id,
      reason: "x",
      by: "you" as const,
    }));
    const after = cutSections(before, all);
    expect(after.meta.every((m) => m.mustHaves.length > 0)).toBe(true);
  });

  it("'Change the shape' (recorded reply): the change applies, the dropped go to cut, must-haves stay", async () => {
    const request = toPlanRequest(recorded("market").input!);
    const before = await marketPlan();
    const rec = recorded("shape-market");
    expect(shapePrompt(request, before, rec.instruction!).user).toContain(rec.instruction!);
    const { state: after, usd } = await reshapeByInstruction(
      request,
      before,
      rec.instruction!,
      replayModel("shape-market")
    );
    expect(usd).toBe(rec.usd);
    expect(after.outline.id).toBe(before.outline.id);
    const ids = after.outline.sections.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(["prices", "distribution"]));
    // The reply dropped policy-regulation, but it carries a must-have, so it stays.
    expect(ids).toContain("policy-regulation");
    expect(after.cut.map((c) => [c.sectionId, c.reason])).toEqual([
      ["end-use-segments", SHAPE_REASON],
      ["investment", SHAPE_REASON],
    ]);
    expectHoldsToBlueprint(after, request.mustHaves);

    const back = await reshapeByInstruction(
      request,
      after,
      "Put investment back",
      fixedModel({ optional: ["prices", "distribution", "investment"] })
    );
    expect(back.state.outline.sections.map((s) => s.id)).toContain("investment");
    expect(back.state.cut.map((c) => c.sectionId)).toEqual(["end-use-segments"]);
  });
});

describe("quote", () => {
  const plan = (sections: number): PlanState => ({
    type: "market",
    subject: "x",
    outline: {
      id: "x",
      title: "x",
      brief: "x",
      sections: Array.from({ length: sections }, (_, i) => ({
        id: `s${i}`,
        title: "t",
        covers: "a; b",
        tables_wanted: i % 2 ? ["a table"] : [],
        must_include: ["m"],
      })),
    },
    meta: Array.from({ length: sections }, (_, i) => ({
      id: `s${i}`,
      core: true,
      mustHaves: i === 0 ? ["one"] : [],
      sources: i % 3 ? ["trade_press"] : ["official_statistics", "trade_press"],
    })),
    cut: [],
  });

  it("prices sections at $0.08 / $0.12 / $0.25 each and leaves credits null", () => {
    expect(quotePlan(plan(12))).toEqual({
      sections: 12,
      tables: 6,
      mustHaves: 1,
      minutes: { low: 1, high: 2 },
      usd: { low: 0.96, expected: 1.44, high: 3 },
      credits: null,
      sourceMix: [
        { kind: "trade_press", label: "Trade press", sections: 12 },
        { kind: "official_statistics", label: "Official statistics", sections: 4 },
      ],
      mayHitCap: false,
    });
  });

  it("works the time out in rounds of 6 sections, 35–55 s each", () => {
    expect(quotePlan(plan(3)).minutes).toEqual({ low: 1, high: 1 }); // one round: 35–55 s
    expect(quotePlan(plan(12)).minutes).toEqual({ low: 1, high: 2 }); // two rounds: 70–110 s
    expect(quotePlan(plan(25)).minutes).toEqual({ low: 3, high: 5 }); // five rounds: 175–275 s
    expect(quotePlan(plan(25)).mayHitCap).toBe(true); // 25 × $0.25 = $6.25 > $5
  });
});
