/**
 * Staging job 73a09254, replayed for free: 11 pages asked, 5 made (the cover and 4 of the 10 planned slides).
 *
 * The facts and the four kept slides are the job's own (fixtures/heatpump-73a0.json). The six left out are rebuilt from
 * what the job recorded: each one's headline and the first reason it failed ("the sources give 125,000 next to no
 * 2025", "The slide prints internal ids", "does not match the schema (blocks.0.items.0.heading: Required)"), the way
 * proof-replay.test.ts rebuilds the 14 Oct slides; the model's own replies were not kept. The same plan is made again
 * through makeSlides with a model that answers from this record (replay.ts), so every step of the maker runs. On the code
 * before these fixes (dd661881) the same record gives 4 of 10 and the same six first reasons, word for word.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FactsInput } from "../facts.js";
import { makeSlides } from "../make.js";
import { replayModel, type RecordedReply } from "../replay.js";

type Obj = Record<string, unknown>;
const FIXTURE = JSON.parse(
  readFileSync(new URL("./fixtures/heatpump-73a0.json", import.meta.url), "utf8")
) as {
  facts: FactsInput;
  plan: {
    slides: { section: string; planned: Obj; slide: Obj }[];
    dropped: { headline: string; why: string }[];
  };
};

const points = (
  headline: string,
  from: string[],
  items: { heading?: string; text: string }[] = [
    { heading: "Scale", text: "The installed base is small beside the 2028 target." },
    { heading: "Pace", text: "Growth has to continue for years." },
  ]
) => ({
  skeleton: "full",
  headline,
  blocks: [
    {
      type: "points",
      title: "What the report says",
      items: items.map((i, k) => ({ icon: k ? "lightbulb" : "target", ...i })),
    },
  ],
  from,
});
const panel = (o: {
  headline: string;
  takeaways: { lead: string; text: string }[];
  title: string;
  tiles: { ref: string; label: string }[];
  from: string[];
  facts: Obj[];
}) => ({
  skeleton: "panel",
  headline: o.headline,
  takeaways: o.takeaways,
  blocks: [
    {
      type: "kpi_tiles",
      title: o.title,
      tiles: o.tiles.map((t) => ({ value: { ref: t.ref }, label: t.label })),
    },
  ],
  from: o.from,
  facts: o.facts,
});

/** The six planned slides the job left out, as the model would have written them from the recorded evidence. */
const LEFT_OUT = {
  // "the sources give 125,000 next to no 2025": the 125,000 declared for 2025; its paragraph's lead sentence gives 2025
  installs: panel({
    headline:
      "UK heat pump installs hit a record {R1:n1} in 2025, yet the market stays far below the 2028 target.",
    takeaways: [
      { lead: "Target", text: "The 2028 target is {R1:n17} a year." },
      { lead: "MCS", text: "MCS-certified installations passed {R1:n4} in 2025." },
    ],
    title: "Installs against target",
    tiles: [
      { ref: "R1:n1", label: "Heat pump sales 2025" },
      { ref: "R1:n17", label: "Annual target for 2028" },
    ],
    from: ["R1.p1", "R1.p4"],
    facts: [
      {
        ref: "R1:n1",
        label: "Heat pump sales 2025",
        period: "2025",
        unit: "units",
        quote: "The government puts sales at 125,000 units",
      },
      {
        ref: "R1:n17",
        label: "Annual target for 2028",
        period: "2028",
        quote: "600,000-a-year target for 2028",
      },
      {
        ref: "R1:n4",
        label: "MCS-certified installations",
        period: "2025",
        quote: "MCS-certified installations alone passed over 60,000 in 2025",
      },
    ],
  }),
  // "prints internal ids": a growth worked out in the headline, its refs wrapped again by the strip
  jumped: panel({
    headline: "UK heat pump sales jumped {growth R1:n14 R1:n1} in 2025 to a record {R1:n1} units.",
    takeaways: [
      { lead: "Record year", text: "Sales reached {R1:n1} units." },
      { lead: "Prior year", text: "Sales were {R1:n14} units in 2024." },
    ],
    title: "Heat pump sales",
    tiles: [
      { ref: "R1:n14", label: "Sales 2024" },
      { ref: "R1:n1", label: "Sales 2025" },
    ],
    from: ["R1.p1", "R1.p3"],
    facts: [
      {
        ref: "R1:n14",
        label: "Sales 2024",
        period: "2024",
        quote: "Sales jumped 63% in 2024 to 98,468 units",
      },
      {
        ref: "R1:n1",
        label: "Sales 2025",
        period: "2025",
        quote: "The government puts sales at 125,000 units",
      },
    ],
  }),
  // "prints internal ids": a share of the installer-services value in the headline
  value: points(
    "Installer-services value is roughly {R1:n12}, about {share R1:n12 R1:n10} of the total installed value.",
    ["R1.p2"]
  ),
  // "prints internal ids": a share of the 2028 target
  target: points(
    "At {R1:n1} installs, the market is only about {share R1:n1 R1:n17} of the 2028 target.",
    ["R1.p1", "R1.p4"]
  ),
  // "does not match the schema (blocks.0.items.0.heading: Required)": the first point has no heading
  octopus: points(
    "Octopus Energy leads with {R2:n1} units built, ahead of British Gas and new entrant Aira.",
    ["R2.p1"],
    [
      { text: "Octopus Energy: {R2:n1} Cosy units" },
      { heading: "British Gas", text: "Over {R2:n3} installed by January 2023" },
      { heading: "Aira", text: "A Swedish entrant since late 2023." },
    ]
  ),
  // "the sources give 1,100 next to no 2025": the 1,100 declared for 2025, its tile labelled with the year
  base: panel({
    headline: "The market can grow only if installer capacity expands alongside demand.",
    takeaways: [
      { lead: "Gap", text: "Certified installers fall far short of the {R2:n16} needed by 2028." },
      { lead: "Companies", text: "Roughly {R2:n14} companies are certified." },
    ],
    title: "Installer base",
    tiles: [
      { ref: "R2:n14", label: "MCS-certified installation companies 2025" },
      { ref: "R2:n15", label: "Certified installers" },
      { ref: "R2:n16", label: "Installers needed by 2028" },
    ],
    from: ["R2.p3"],
    facts: [
      {
        ref: "R2:n14",
        label: "MCS-certified installation companies",
        period: "2025",
        quote: "roughly 1,100 MCS-certified heat pump installation companies",
      },
      { ref: "R2:n15", label: "Certified installers", quote: "about 5,000 certified installers" },
      {
        ref: "R2:n16",
        label: "Installers needed by 2028",
        period: "2028",
        quote: "an estimated 41,000 needed by 2028",
      },
    ],
  }),
};

type Planned = { name: string; section: string; planned: Obj; slide: unknown };
const headlineOf = (p: Planned) => (p.planned as { headline: string }).headline;
const left = (name: keyof typeof LEFT_OUT, section: string, block: string): Planned => {
  const slide = LEFT_OUT[name];
  return {
    name,
    section,
    planned: {
      skeleton: slide.skeleton,
      blocks: [block],
      headline: slide.headline,
      from: slide.from,
    },
    slide,
  };
};
const keptAt = (i: number): Planned => {
  const k = FIXTURE.plan.slides[i]!;
  return { name: `kept ${i + 1}`, section: k.section, planned: k.planned, slide: k.slide };
};

/** The job's ten planned slides, by section. (The job's own order is not recorded for the six left out.) */
const PLAN: Planned[] = [
  left("installs", "Market size and growth", "kpi_tiles"),
  left("jumped", "Market size and growth", "kpi_tiles"),
  left("value", "Market size and growth", "points"),
  left("target", "Market size and growth", "points"),
  keptAt(0),
  left("octopus", "Leading installers", "points"),
  keptAt(1),
  left("base", "Leading installers", "kpi_tiles"),
  keptAt(2),
  keptAt(3),
];

/** The job's ten planned slides as the outline the analyst would now agree first (decks S3): one row each, in order. */
const OUTLINE = PLAN.map((p) => ({
  title: headlineOf(p),
  sources: FIXTURE.facts.sources.map((s) => s.id),
}));

function record(plan: readonly Planned[]): RecordedReply[] {
  return [
    {
      key: "plan 1",
      data: { plan: plan.map((p) => p.planned) },
      text: "{}",
      usd: 0,
    },
    ...plan.map((p, i) => ({ key: `slide ${i + 1} fill`, data: p.slide, text: "{}", usd: 0 })),
  ];
}

describe("the staging job 73a09254, replayed", () => {
  it("the job's own record: 4 of the 10 planned slides were kept, six left out for these reasons", () => {
    expect(FIXTURE.plan.slides).toHaveLength(4);
    expect(FIXTURE.plan.dropped.map((d) => d.why)).toEqual([
      "the sources give 125,000 next to no 2025",
      "The slide prints internal ids: take them out",
      "The slide prints internal ids: take them out",
      "The slide prints internal ids: take them out",
      "The slide does not match the schema (blocks.0.items.0.heading: Required)",
      "the sources give 1,100 next to no 2025",
    ]);
  });

  it("makes the plan again: all ten planned slides are made (the job kept four), the one figure that fails is named", async () => {
    // The record has the model's first reply only; a repair has none, so the maker works with what it has.
    const r = await makeSlides(
      FIXTURE.facts,
      { outline: OUTLINE, date: "16 October 2026" },
      { model: replayModel(record(PLAN)), signal: new AbortController().signal }
    );
    const kept = new Set(r.plan.slides.map((s) => (s.planned as { headline: string }).headline));
    console.log(
      [
        `[replay 73a0] ${r.plan.slides.length} of ${PLAN.length} planned slides kept; ${r.pages.length} pages of 11 asked`,
        ...PLAN.map(
          (p, i) =>
            `  ${i + 1}. ${kept.has(headlineOf(p)) ? "KEPT   " : "DROPPED"} ${p.name}: ${headlineOf(p)}`
        ),
        `  dropped: ${JSON.stringify(r.plan.dropped)}`,
        `  doubts: ${JSON.stringify(r.log?.doubts)}`,
      ].join("\n")
    );
    // All ten are made. The fourth, "125,000 … about {share} of the 2028 target", worked out a share of a 2025 figure in a
    // 2028 one, which the sources cannot bear. The share sits in the claim itself ("At 125,000 installs" is all a clause
    // cut would leave), and the record has no rewrite reply: the slide stays, as a text slide of its row's own sentences
    // under a whole headline, never one with a hole where the figure was (decks S3).
    expect(r.plan.slides).toHaveLength(10);
    expect(r.pages).toHaveLength(11);
    expect(r.plan.dropped).toEqual([
      {
        headline:
          "At 125,000 installs, the market is only about {share 125,000 600,000} of the 2028 target.",
        why: "Headline: share of 125,000, 600,000: different periods (2025 and 2028)",
        cause: "typed_figure",
        element: "slide",
        how: "sentences",
        // Slide 5 of 11: the cover, then the fourth row of the outline is page 5.
        slide: 5,
      },
    ]);
    const fourth = r.plan.slides[3]!.slide as { headline: string };
    expect(fourth.headline).not.toMatch(/share|600,000/);
    expect(fourth.headline).not.toMatch(/\b(?:about|of|the|at)\s*$/i);
    // A figure removed for its source is silent on the card (CEO, 22 Oct). The staging job said "6 planned slides were
    // left out because their facts do not support them as planned", for six different causes.
    expect(r.plan.countNote ?? "").not.toMatch(/figure|typed|facts|support|check|dropped/i);
    // The kept slide that says applications grew "less than" a 27% rise, when they grew 36%, is logged, not failed.
    expect(r.log?.doubts).toEqual([
      expect.objectContaining({ slide: 11, why: "36% is not less than 27%" }),
    ]);
  });
});
