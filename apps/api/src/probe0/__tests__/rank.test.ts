// Step 7 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 7, §7 P5 "the top 12 by rank.ts").
import { describe, expect, it } from "vitest";
import { rankPassages, scorePassage, mayFit, acceptedCandidates } from "../rank.js";
import { assembleCandidates } from "../bind.js";
import { cutPage } from "../cut.js";
import { checkCandidate } from "../check.js";
import { loadPlan, loadRegistry } from "../plan.js";
import type { Passage, Source } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();
const demandFields = plan.fields.filter((f) => f.targetId === "T1");

let seq = 0;
function mkSource(over: Partial<Source> = {}): Source {
  seq++;
  return {
    id: `S${seq}`,
    url: `https://example.com/${seq}`,
    title: "Test source",
    host: "example.com",
    tier: 3,
    format: "html",
    exaPublished: null,
    textDate: null,
    pageDate: null,
    pageDateFrom: "none",
    chars: 0,
    readInFull: true,
    convention: "unknown",
    contentSha256: "",
    via: "lap1",
    readMs: 0,
    fetchedAt: new Date().toISOString(),
    ...over,
  };
}

function mkPassage(id: string, text: string, over: Partial<Passage> = {}): Passage {
  return {
    id,
    sourceId: id,
    kind: "sentence",
    text,
    start: 0,
    end: text.length,
    locator: "p1",
    ...over,
  };
}

describe("probe0 rank: scorePassage", () => {
  it("a relevant, on-topic, tier-1 passage scores higher than an irrelevant one", () => {
    const good = mkPassage("Sgood-p1", "Global containerboard demand reached 42.1 Mt in 2024.");
    const goodSource = mkSource({ tier: 1 });
    const goodCandidates = assembleCandidates(good, "unknown", registry);

    const bad = mkPassage(
      "Sbad-p1",
      "The company reported unrelated news about its logo redesign."
    );
    const badSource = mkSource({ tier: 4 });
    const badCandidates = assembleCandidates(bad, "unknown", registry);

    const goodScore = scorePassage(
      { passage: good, source: goodSource, candidates: goodCandidates },
      demandFields,
      registry
    );
    const badScore = scorePassage(
      { passage: bad, source: badSource, candidates: badCandidates },
      demandFields,
      registry
    );
    expect(goodScore).toBeGreaterThan(badScore);
  });

  it("a confusable word with no concept cue lowers the score (-3)", () => {
    const confusable = mkPassage("Sconf-p1", "Containerboard production reached 42.1 Mt in 2024.");
    // "production" is demand's confusable; no cue word ("demand"/"consumption") appears.
    const source = mkSource();
    const candidates = assembleCandidates(confusable, "unknown", registry);
    const score = scorePassage({ passage: confusable, source, candidates }, demandFields, registry);

    const neutral = mkPassage("Sneut-p1", "Global containerboard demand reached 42.1 Mt in 2024.");
    const neutralCandidates = assembleCandidates(neutral, "unknown", registry);
    const neutralScore = scorePassage(
      { passage: neutral, source: mkSource(), candidates: neutralCandidates },
      demandFields,
      registry
    );
    expect(score).toBeLessThan(neutralScore);
  });

  it("tier 1 scores higher than tier 4 for otherwise-identical passages", () => {
    const text = "Global containerboard demand reached 42.1 Mt in 2024.";
    const p1 = mkPassage("St1-p1", text);
    const p4 = mkPassage("St4-p1", text);
    const s1 = mkSource({ tier: 1 });
    const s4 = mkSource({ tier: 4 });
    const c1 = assembleCandidates(p1, "unknown", registry);
    const c4 = assembleCandidates(p4, "unknown", registry);
    const score1 = scorePassage(
      { passage: p1, source: s1, candidates: c1 },
      demandFields,
      registry
    );
    const score4 = scorePassage(
      { passage: p4, source: s4, candidates: c4 },
      demandFields,
      registry
    );
    expect(score1).toBe(score4 + 2); // tier 1 +2 vs tier 4 +0, §7 P3's scale
  });
});

const input = (id: string, text: string, over: Partial<Source> = {}) => {
  const passage = mkPassage(id, text);
  return {
    passage,
    source: mkSource(over),
    candidates: assembleCandidates(passage, "unknown", registry),
  };
};
const yearLine = (y: number, v: string) => `Global containerboard demand reached ${v} Mt in ${y}.`;

describe("probe0 rank: rankPassages (per field, 2026-09-25)", () => {
  it("shows only passages holding a candidate check.ts would accept for some field -- never filler", () => {
    const inputs = Array.from({ length: 20 }, (_, i) =>
      input(
        `S${i}-p1`,
        i === 0 ? yearLine(2024, "42.1") : "Unrelated filler text about something else."
      )
    );
    const ranked = rankPassages(inputs, demandFields, registry, 12);
    expect(ranked.map((r) => r.passage.id)).toEqual(["S0-p1"]);
  });

  it("returns [] when nothing can be accepted (the caller then skips the model call)", () => {
    const inputs = ["Sa", "Sb"].map((id) => input(`${id}-p1`, "Unrelated filler text."));
    expect(rankPassages(inputs, demandFields, registry, 12)).toEqual([]);
  });

  it("fields take turns: one year's many passages cannot crowd out another year's only one", () => {
    const inputs = [
      input("S2024a-p1", yearLine(2024, "205")),
      input("S2024b-p1", yearLine(2024, "205.0")),
      input("S2024c-p1", yearLine(2024, "204.9")),
      input("S2025-p1", yearLine(2025, "210.3")),
    ];
    const ranked = rankPassages(inputs, demandFields, registry, 2);
    expect(ranked.map((r) => r.passage.id)).toEqual(["S2024a-p1", "S2025-p1"]);
  });

  it("a row stating exactly one year beats a passage that half-fits every year (the S8 lesson)", () => {
    const generic = input(
      "Sgeneric-p1",
      "Global containerboard demand is measured in Mt and grew steadily."
    ); // no dated value
    const row = input("Srow-p1", yearLine(2022, "204.4"));
    expect(
      rankPassages([generic, row], demandFields, registry, 12).map((r) => r.passage.id)
    ).toEqual(["Srow-p1"]);
  });

  it("within one field: more ok dimensions first, then tier, then input order", () => {
    const noRegion = input("Snoreg-p1", "Containerboard demand reached 205 Mt in 2024.", {
      tier: 1,
    }); // region absent -> amber
    const full = input("Sfull-p1", yearLine(2024, "205"), { tier: 4 });
    const fullTier1 = input("Sfull1-p1", yearLine(2024, "205"), { tier: 1 });
    const only2024 = demandFields.filter((f) => f.period === "2024");
    expect(
      rankPassages([noRegion, full, fullTier1], only2024, registry, 3).map((r) => r.passage.id)
    ).toEqual(["Sfull1-p1", "Sfull-p1", "Snoreg-p1"]);
  });
});

describe("probe0 rank: source trust groups come first (CEO ruling 2026-09-25)", () => {
  const only2024 = demandFields.filter((f) => f.period === "2024");
  const seller = { host: "www.kenresearch.com", tier: 1 as const };
  const official = { host: "www.fastmarkets.com", tier: 4 as const };

  it("prefers official, then trusted, then unknown, then seller, whatever the input order", () => {
    const inputs = [
      input("Sseller-p1", yearLine(2024, "205"), seller),
      input("Sother-p1", yearLine(2024, "205"), { host: "www.letsrecycle.com" }),
      input("Strusted-p1", yearLine(2024, "205"), { host: "www.statista.com" }),
      input("Sofficial-p1", yearLine(2024, "205"), official),
    ];
    expect(rankPassages(inputs, only2024, registry, 4).map((r) => r.passage.id)).toEqual([
      "Sofficial-p1",
      "Strusted-p1",
      "Sother-p1",
      "Sseller-p1",
    ]);
  });

  it("puts the group before every existing tie-break: more ok dimensions and a better tier lose to a better group", () => {
    const sellerFull = input("Sken-p1", yearLine(2024, "205"), seller); // region bound, tier 1
    const officialNoRegion = input(
      "Sfm-p1",
      "Containerboard demand reached 205 Mt in 2024.",
      official
    ); // region absent -> amber, tier 4
    expect(
      rankPassages([sellerFull, officialNoRegion], only2024, registry, 2).map((r) => r.passage.id)
    ).toEqual(["Sfm-p1", "Sken-p1"]);
  });

  it("still shows a seller's passage when it is all there is -- sellers are delivered, only ranked last", () => {
    expect(
      rankPassages([input("Sken-p1", yearLine(2024, "205"), seller)], only2024, registry, 12).map(
        (r) => r.passage.id
      )
    ).toEqual(["Sken-p1"]);
  });
});

describe("rank.ts acceptedCandidates", () => {
  it("lists every candidate check.ts accepts for the field, in input order, and nothing it rejects", () => {
    const only2024 = demandFields.filter((f) => f.period === "2024");
    const inputs = [
      input("Sa-p1", "Global containerboard demand reached 205 Mt in 2024 and 210.3 Mt in 2025."),
      input("Sb-p1", yearLine(2024, "204.9")),
    ];
    const got = acceptedCandidates(only2024[0]!, inputs, registry).map(
      ({ candidate, result }) => `${candidate.id}=${candidate.value}:${result.outcome}`
    );
    expect(got).toEqual(["Sa-p1#n1=205:confirmed", "Sb-p1#n1=204.9:confirmed"]);
  });
});

describe("rank.ts mayFit: a pure speed prefilter -- it never drops a candidate check.ts accepts", () => {
  // Every field x every candidate over a varied corpus (years, quarters, other periods, forecasts,
  // ranges, bounds, no unit, no period, table rows, prices, shares): whenever check.ts does not
  // reject, mayFit must have let it through.
  const corpus = [
    "Global containerboard demand reached 188.3 million tonnes in 2022, up from 185.1 Mt in 2021.",
    "European containerboard production was 31.2 Mt in 2023 and is forecast to reach 33 Mt in 2026e.",
    "| Region | 2022 | 2023 |\n|---|---|---|\n| Europe | 31.2 Mt | 30.4 Mt |\n| Global | 188.3 Mt | 186.0 Mt |",
    "TTF gas price averaged EUR 40.5/MWh in Q3 2025, and the Henry Hub gas price was USD 3.1/MMBtu in Q3 2025.",
    "OCC prices in Europe rose to EUR 145/t in Q2 2025, typically 25–30 percent above 2020 levels.",
    "| Quarter | OCC price |\n|---|---|\n| Q4 2025 | EUR 150/t |\n| Q1 2026 | EUR 155/t |",
    "In 2025, energy accounted for 21% of containerboard production cost in Europe; fibre was 35%.",
    "Demand was under 100 Mt in H1 2023, and more than 4% of it was exported in 2023.",
    "Containerboard exports from the EU to Asia were 820 kt in 2025, up 4% on 2024.",
    "Global containerboard demand was 191.0 Mt in 2024 and 194.2 Mt in 2025.",
    "Global containerboard demand is measured in Mt and grew steadily.",
  ];
  it("every accepted (confirmed or amber) candidate passes mayFit", () => {
    const source: Source = {
      id: "S1",
      url: "https://example.com/c",
      title: "Containerboard market 2024",
      host: "example.com",
      tier: 3,
      format: "html",
      exaPublished: null,
      textDate: null,
      pageDate: null,
      pageDateFrom: "none",
      chars: 0,
      readInFull: true,
      convention: "dot-decimal",
      contentSha256: "",
      via: "lap1",
      readMs: 0,
      fetchedAt: "2026-09-25T00:00:00Z",
    };
    let accepted = 0;
    for (const text of corpus) {
      for (const p of cutPage("S1", text)) {
        for (const c of assembleCandidates(p, "dot-decimal", registry, { title: source.title })) {
          for (const field of plan.fields) {
            const r = checkCandidate(field, c, c.bind, p, source, registry, p.text);
            if (r.outcome === "rejected") continue;
            accepted++;
            expect(mayFit(field, c), `${field.id} <- '${c.raw}' in "${p.text.slice(0, 60)}"`).toBe(
              true
            );
          }
        }
      }
    }
    expect(accepted).toBeGreaterThan(10); // the corpus really exercises accepted pairs
  });
});
