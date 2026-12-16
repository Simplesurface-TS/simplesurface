// Source trust groups through the pipeline (CEO ruling 2026-09-25): every stored value carries its
// source group from every stage, a seller's is flagged for a method, and after a lap settles the
// series rules re-choose among the accepted candidates. The fixture is the 2026-09-25 run's demand
// series, cut down: Ken Research's table (S8), industryresearch.biz's 2023 sentence (S7) and
// Statista's 2024 sentence (S21).
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import {
  applyPick,
  fieldResultOf,
  newFieldState,
  noteShown,
  settleSeries,
  type FieldState,
} from "../run.js";
import { EventLog } from "../outputs.js";
import { buildReviewHtml, type AuditItem } from "../review-html.js";
import type { Source } from "../types.js";
import type { RankInput } from "../rank.js";

const plan = loadPlan();
const registry = loadRegistry();
const demand = plan.fields.filter((f) => f.id.startsWith("market.demand:demand:"));

function page(id: string, url: string, title: string, text: string): RankInput[] {
  const source: Source = {
    id,
    url,
    title,
    host: new URL(url).hostname,
    tier: 4,
    format: "html",
    exaPublished: null,
    textDate: null,
    pageDate: "2026-08-17T12:51:18.000Z",
    pageDateFrom: "exa",
    chars: text.length,
    readInFull: true,
    convention: "dot-decimal",
    contentSha256: "",
    via: "lap1",
    readMs: 0,
    fetchedAt: "2026-09-25T00:00:00Z",
  };
  return cutPage(id, text).map((passage) => ({
    passage,
    source,
    candidates: assembleCandidates(passage, "dot-decimal", registry, { title }),
  }));
}

const KEN = page(
  "S8",
  "https://www.kenresearch.com/industry-reports/global-packaging-paper-market",
  "Global Packaging Paper Market Report 2025-2032",
  [
    "Global containerboard demand by year",
    "",
    "| Year | Containerboard Volume (Mn Tonnes) |",
    "| --- | --- |",
    ...[
      ["2021", "198.4"],
      ["2022", "204.4"],
      ["2023", "200.4"],
      ["2024", "205.0"],
      ["2025", "210.3"],
    ].map(([y, v]) => `| ${y} | ${v} |`),
  ].join("\n")
);
const IRB = page(
  "S7",
  "https://www.industryresearch.biz/market-reports/containerboard-market-100550",
  "Containerboard Market",
  "Global containerboard consumption stood at 185 million tons in 2023."
);
const STATISTA = page(
  "S21",
  "https://www.statista.com/statistics/1090439/global-containerboard-demand/",
  "Global containerboard demand",
  "Global containerboard demand reached 205 million tons in 2024."
);
const ALL = [...KEN, ...IRB, ...STATISTA];

const idOf = (inputs: RankInput[], raw: string) =>
  inputs.flatMap((i) => i.candidates).find((c) => c.raw === raw)!.id;
const state = (year: string) => newFieldState(demand.find((f) => f.period === year)!);

describe("every stored value carries its source group", () => {
  it("from every stage that stores one: lap 1, re-pick, lap 2a and the chase", () => {
    for (const stage of ["lap1", "repick", "lap2a", "chase"] as const) {
      const fs = state("2021");
      expect(applyPick(fs, idOf(KEN, "198.4"), ALL, registry, stage)).toBe(true);
      expect(fieldResultOf(fs)).toMatchObject({
        filledAt: stage,
        value: 198.4,
        sourceGroup: "seller",
        needsMethod: true,
      });
    }
  });

  it("flags only a report seller's value for a method", () => {
    const fs = state("2024");
    applyPick(fs, idOf(STATISTA, "205"), ALL, registry, "lap2a");
    const r = fieldResultOf(fs);
    expect(r.sourceGroup).toBe("trusted");
    expect(r.needsMethod).toBeUndefined();
  });

  it("a gap carries no group", () => {
    const fs = state("2026");
    fs.final = "gap";
    expect(fieldResultOf(fs).sourceGroup).toBeUndefined();
  });
});

describe("noteShown: the accepted candidates a call showed each field", () => {
  it("keeps only what check.ts accepts for the field, once each, with its page and group", () => {
    const fs = state("2023");
    noteShown([fs], ALL, registry);
    noteShown([fs], ALL, registry);
    expect(fs.accepted.map((a) => `${a.candidateId} ${a.group}`)).toEqual([
      `${idOf(KEN, "200.4")} seller`,
      `${idOf(IRB, "185")} seller`,
    ]);
  });
});

describe("settleSeries: after a lap settles", () => {
  async function settleDemand(): Promise<{ states: FieldState[]; events: EventLog }> {
    // The model's picks as delivered on 2026-09-25: Ken for 2021, 2022 and 2025, industryresearch.biz
    // for 2023, Statista for 2024; every field was shown all three pages.
    const picks: Record<string, [RankInput[], string]> = {
      "2021": [KEN, "198.4"],
      "2022": [KEN, "204.4"],
      "2023": [IRB, "185"],
      "2024": [STATISTA, "205"],
      "2025": [KEN, "210.3"],
    };
    const states = demand.map((f) => newFieldState(f));
    for (const fs of states) {
      noteShown([fs], ALL, registry);
      const pick = picks[fs.field.period];
      if (pick) applyPick(fs, idOf(pick[0], pick[1]), ALL, registry, "lap2a");
    }
    const events = new EventLog();
    await settleSeries(states, ALL, registry, events, "lap2a");
    return { states, events };
  }

  it("reads 2023 from Ken's table like the rest of the series, and keeps Statista's trusted 2024", async () => {
    const { states } = await settleDemand();
    const byYear = Object.fromEntries(states.map((fs) => [fs.field.period, fieldResultOf(fs)]));
    expect(byYear["2023"]).toMatchObject({
      final: "amber",
      filledAt: "lap2a",
      value: 200.4,
      sourceValueText: "200.4",
      sourceGroup: "seller",
      needsMethod: true,
      url: KEN[0]!.source.url,
    });
    expect(byYear["2024"]).toMatchObject({
      value: 205,
      sourceGroup: "trusted",
      url: STATISTA[0]!.source.url,
    });
    expect(byYear["2024"]!.needsMethod).toBeUndefined();
    expect(["2021", "2022", "2025"].map((y) => byYear[y]!.value)).toEqual([198.4, 204.4, 210.3]);
    expect(byYear["2026"]!.final).toBe("not_researched"); // never fills a field that holds no value
  });

  it("logs each move with its rule, the value it replaced and both groups", async () => {
    const { events } = await settleDemand();
    expect(events.entries.filter((e) => e.kind === "value_rechosen").map((e) => e.detail)).toEqual([
      {
        fieldId: "market.demand:demand:2023",
        stage: "lap2a",
        rule: "series",
        from: idOf(IRB, "185"),
        fromGroup: "seller",
        to: idOf(KEN, "200.4"),
        toGroup: "seller",
      },
    ]);
  });
});

describe("the review page names the group in plain words", () => {
  const item = (fieldId: string, sourceGroup: AuditItem["sourceGroup"]): AuditItem => ({
    fieldId,
    fieldLabel: fieldId,
    final: "amber",
    sourceValueText: "1",
    value: 1,
    unit: "Mt",
    sourceGroup,
  });
  it("shows each group's words on its value's card", () => {
    const html = buildReviewHtml([
      item("market.demand:demand:2021", "official"),
      item("market.demand:demand:2022", "trusted"),
      item("market.demand:demand:2023", "seller"),
      item("market.demand:demand:2024", "unknown"),
    ]);
    for (const words of [
      "Official source",
      "Trusted analyst",
      "Report seller: estimate, needs a check",
      "Other source",
    ])
      expect(html).toContain(words);
    expect(html).toContain('class="source-group group-seller"');
  });
  it("shows nothing for a value without a group", () => {
    expect(buildReviewHtml([item("market.demand:demand:2021", undefined)])).not.toContain(
      'class="source-group'
    );
  });
});
