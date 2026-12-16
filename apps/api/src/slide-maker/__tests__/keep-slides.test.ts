/**
 * Slides kept (staging job 73a09254: 11 asked, 5 made). The report was "UK heat pump installer market"; its own text is
 * the fixture (fixtures/heatpump-73a0.json: the facts snapshot and the plan the job saved). Six of ten planned slides
 * were left out for reasons code could mend or take out: a calculation written in a headline came back as
 * "{growth {R1:n14} R1:n1}" (an id on the slide), a period the sources do not state next to a figure, a panel left
 * with one takeaway, a record with no period under a lead sentence that gives the year, a points item with no heading.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkSlide } from "../checks.js";
import { comparisonDoubts, verifyFacts } from "../claims.js";
import { readFacts, type FactsInput } from "../facts.js";
import { dropUnsupported, mendSlide, stripInternalRefs } from "../mend.js";

const FIXTURE = JSON.parse(
  readFileSync(new URL("./fixtures/heatpump-73a0.json", import.meta.url), "utf8")
) as { facts: FactsInput; plan: { slides: { slide: unknown }[] } };
const facts = () => readFacts(FIXTURE.facts);
const place = { section: "Market size and growth", page: null, summary: false };
const points = (headline: string, from: string[]) => ({
  skeleton: "full",
  headline,
  blocks: [
    {
      type: "points",
      title: "What the report says",
      items: [
        {
          icon: "target",
          heading: "Scale",
          text: "The installed base is small beside the target.",
        },
        { icon: "lightbulb", heading: "Pace", text: "Growth has to continue for years." },
      ],
    },
  ],
  from,
});

describe("a calculation written in words is one token, never wrapped again", () => {
  it.each([
    [
      "share",
      "Installer services are about {share R1:n12 R1:n10} of the installed value.",
      ["R1.p2"],
    ],
    ["sum", "Both counts add to {sum R2:n14 R2:n15} in all.", ["R2.p3"]],
  ])("{%s …} survives the strip and the checks unchanged", (_name, headline, from) => {
    const slide = points(headline, from);
    const out = stripInternalRefs(slide);
    expect(out.did).toBe(false);
    expect(out.slide).toEqual(slide);
    expect(checkSlide(out.slide, facts(), place).failures).toEqual([]);
  });

  it("{growth …} is left as written too", () => {
    const slide = points("Sales jumped {growth R1:n14 R1:n15} in a year.", ["R1.p3"]);
    const out = stripInternalRefs(slide);
    expect(out.did).toBe(false);
    expect(out.slide).toEqual(slide);
  });

  it("a bare ref beside a calculation still becomes its figure", () => {
    const out = stripInternalRefs(
      points("Sales hit R1:n1, up {growth R1:n14 R1:n1} on 2024.", ["R1.p1", "R1.p3"])
    );
    expect((out.slide as { headline: string }).headline).toBe(
      "Sales hit {R1:n1}, up {growth R1:n14 R1:n1} on 2024."
    );
  });
});

/** The installer-base slide the job planned: three tiles, the first declared for 2025 (the source gives no period). */
const installerBase = (labelOfFirst: string) => ({
  skeleton: "panel",
  headline: "The market can grow only if installer capacity expands alongside demand.",
  takeaways: [
    { lead: "Gap", text: "Certified installers fall far short of the {R2:n16} needed by 2028." },
    { lead: "Base", text: "The installer base is the main constraint on growth." },
  ],
  blocks: [
    {
      type: "kpi_tiles",
      title: "Installer base",
      tiles: [
        { value: { ref: "R2:n14" }, label: labelOfFirst },
        { value: { ref: "R2:n15" }, label: "Certified installers" },
        { value: { ref: "R2:n16" }, label: "Installers needed by 2028" },
      ],
    },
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
});

describe("a period the sources do not state is taken off the fact; the figure stays", () => {
  const slide = installerBase("MCS-certified installation companies");

  it("is rejected today for its period alone", () => {
    expect(checkSlide(slide, facts(), place).failures).toEqual([
      "The fact for R2:n14 (1,100) is rejected: the sources give it next to no 2025",
    ]);
  });

  it("keeps the 1,100 and drops only the period", () => {
    const saved = dropUnsupported(slide, facts(), place);
    expect(saved?.did).toEqual(["a period the sources do not state taken off its fact"]);
    const out = saved!.slide as typeof slide;
    expect(out.blocks[0]!.tiles).toHaveLength(3);
    expect(out.facts[0]).not.toHaveProperty("period");
    expect(out.facts[2]).toHaveProperty("period", "2028");
    expect(checkSlide(out, facts(), place).failures).toEqual([]);
  });

  it("a period still printed beside the figure is the label check's: that tile goes, as before", () => {
    const printed = installerBase("MCS-certified installation companies 2025");
    const saved = dropUnsupported(printed, facts(), place);
    expect(saved?.did).toContain("figures without a supported fact taken off");
    const out = saved!.slide as typeof printed;
    expect(out.blocks[0]!.tiles.map((t) => t.value.ref)).toEqual(["R2:n15", "R2:n16"]);
  });
});

describe("a panel left with fewer than two takeaways is drawn full width", () => {
  /** The installer slide with its count read as a per cent: the fact is rejected, so code takes the tile and takeaway off. */
  const withBadCount = () => {
    const s = installerBase("MCS-certified installation companies");
    const { period: _period, ...count } = s.facts[0]!;
    (s.facts as unknown[])[0] = { ...count, unit: "%" };
    s.takeaways = [
      { lead: "Companies", text: "Roughly {R2:n14} companies are certified." },
      { lead: "Gap", text: "Certified installers fall far short of the {R2:n16} needed by 2028." },
    ];
    return s;
  };

  it("the unsupported tile and its takeaway go, and the two figures left are drawn on a full slide", () => {
    const slide = withBadCount();
    expect(checkSlide(slide, facts(), place).failures[0]).toMatch(
      /rejected: the sources don't give it in %/
    );
    const saved = dropUnsupported(slide, facts(), place);
    expect(saved).not.toBeNull();
    const out = saved!.slide as typeof slide & { takeaways?: unknown };
    expect(out.skeleton).toBe("full");
    expect(out).not.toHaveProperty("takeaways");
    expect(out.blocks[0]!.tiles.map((t) => t.value.ref)).toEqual(["R2:n15", "R2:n16"]);
    expect(saved!.did).toContain("a panel left with one takeaway drawn full width");
    expect(checkSlide(out, facts(), place).failures).toEqual([]);
  });
});

/** A slide with one figure on it, declared as the model would (a headline with no year of its own). */
const oneFigure = (ref: string, label: string, period: string | null, from: string) => ({
  ...points(`The report puts it at {${ref}}.`, [from]),
  // The quote gives the figure (claims.ts quoteGives): its record's own sentence.
  facts: [{ ref, label, ...(period ? { period } : {}), quote: facts().figures.get(ref)!.sentence }],
});

describe("a record with no period takes the year its paragraph's lead sentence states", () => {
  // R1.p1: "The UK installed a record number of heat pumps in 2025. The government puts sales at 125,000 units, a 27%
  // rise on 2024 …" – the ledger gives 125,000 no period.
  it("the ledger leaves 125,000 without a period; the lead sentence gives 2025", () => {
    const f = facts().figures.get("R1:n1")!;
    expect(f.written).toBe("125,000");
    expect(f.period).toBe("2025");
    expect(f.leadYears).toEqual(["2025"]);
  });

  it("125,000 declared for 2025 stands", () => {
    const out = verifyFacts(oneFigure("R1:n1", "Heat pump sales", "2025", "R1.p1"), facts());
    expect(out.failures).toEqual([]);
  });

  it("125,000 declared for another year is rejected", () => {
    const out = verifyFacts(oneFigure("R1:n1", "Heat pump sales", "2023", "R1.p1"), facts());
    expect(out.failures).toEqual([
      "The fact for R1:n1 (125,000) is rejected: the sources give it next to no 2023",
    ]);
  });

  it("a sentence's own year, which belongs to another figure, does not stop it", () => {
    // "… a 27% rise on 2024" is the 27%'s; the 2024 it names is that figure's period
    expect(facts().figures.get("R1:n2")!.period).toBe("2024");
  });

  it("a growth worked out from it has both periods (2024 → 2025) and passes the checks", () => {
    const slide = points("Sales jumped {growth R1:n14 R1:n1} in 2025.", ["R1.p1", "R1.p3"]);
    expect(checkSlide(slide, facts(), place).failures).toEqual([]);
  });

  it("two years stated before it: either is accepted, a third is not, and it has no period of its own", () => {
    const f = readFacts({
      title: "T",
      sources: [
        {
          id: "R1",
          title: "1 · Sales",
          text: "In 2024 the market grew. Sales fell in 2025. Installs reached 5,000 units.",
        },
      ],
    });
    const fig = [...f.figures.values()].find((x) => x.written === "5,000")!;
    expect(fig.period).toBeNull();
    expect(fig.leadYears.sort()).toEqual(["2024", "2025"]);
    const slide = (period: string) => ({
      ...points(`Installs reached {${fig.key}}.`, ["R1.p1"]),
      facts: [{ ref: fig.key, label: "Installs", period, quote: "Installs reached 5,000 units" }],
    });
    expect(verifyFacts(slide("2024"), f).failures).toEqual([]);
    expect(verifyFacts(slide("2025"), f).failures).toEqual([]);
    expect(verifyFacts(slide("2023"), f).failures).toHaveLength(1);
  });

  it("only the paragraph's sentences count, never another paragraph's", () => {
    const f = readFacts({
      title: "T",
      sources: [
        {
          id: "R1",
          title: "1 · Sales",
          text: "The market grew in 2025.\n\nInstalls reached 5,000 units.",
        },
      ],
    });
    const fig = [...f.figures.values()].find((x) => x.written === "5,000")!;
    expect(fig.leadYears).toEqual([]);
  });
});

describe("a link's address is no evidence of a period", () => {
  // R2:n13 (38.1%): its sentence's link is …/files/2023-07/BUS%20Annual%20Report%20-%202022-23.pdf
  it("38.1% declared for 2023 (only the address says 2023) is rejected", () => {
    const f = facts().figures.get("R2:n13")!;
    expect(f.sentence).toContain("2023-07");
    const out = verifyFacts(oneFigure("R2:n13", "Top 30 share", "2023", "R2.p2"), facts());
    expect(out.failures).toEqual([
      "The fact for R2:n13 (38.1%) is rejected: the sources give it next to no 2023",
    ]);
  });

  it("38.1% with no period still stands", () => {
    const out = verifyFacts(oneFigure("R2:n13", "Top 30 share", null, "R2.p2"), facts());
    expect(out.failures).toEqual([]);
  });
});

describe("a point with no heading goes when two or more remain", () => {
  const octopus = (items: Record<string, string>[]) => ({
    skeleton: "full",
    headline:
      "Octopus Energy leads with {R2:n1} units built, ahead of British Gas and new entrant Aira.",
    blocks: [{ type: "points", title: "Leading installers", items }],
    from: ["R2.p1"],
  });
  const noHeading = { icon: "target", text: "Octopus Energy: {R2:n1} Cosy units" };
  const gas = {
    icon: "target",
    heading: "British Gas",
    text: "Over {R2:n3} installed by January 2023",
  };
  const aira = { icon: "lightbulb", heading: "Aira", text: "A Swedish entrant since late 2023." };

  it("fails the schema as the model wrote it", () => {
    expect(checkSlide(octopus([noHeading, gas, aira]), facts(), place).failures).toEqual([
      expect.stringMatching(/items\.0\.heading: Required/),
    ]);
  });

  it("the item with no heading is taken off and the slide passes", () => {
    const mended = mendSlide(octopus([noHeading, gas, aira]), facts(), place);
    expect(mended?.did).toEqual(["a point with no heading taken off"]);
    const out = mended!.slide as ReturnType<typeof octopus>;
    expect(out.blocks[0]!.items.map((i) => i.heading)).toEqual(["British Gas", "Aira"]);
    expect(checkSlide(out, facts(), place).failures).toEqual([]);
  });

  it("with only one left it is not mended (a points block takes 2 to 6)", () => {
    expect(mendSlide(octopus([noHeading, gas]), facts(), place)).toBeNull();
  });
});

describe("a comparison word the figures do not bear out is a doubt, not a failure", () => {
  // The kept slide of the job: "Applications grew less than the 27% rise in heat pump sales" – applications grew 36%.
  const kept = FIXTURE.plan.slides
    .map((x) => x.slide as { headline: string })
    .find((x) => x.headline.startsWith("Boiler Upgrade Scheme applications rose"))!;

  it("the staging slide: 36% is not less than 27%", () => {
    const f = facts();
    expect(checkSlide(kept, f, place).failures).toEqual([]);
    expect(comparisonDoubts(kept, f)).toEqual([
      {
        text: "Applications grew less than the 27% rise in heat pump sales in 2025.",
        why: "36% is not less than 27%",
      },
    ]);
  });

  const withWords = (text: string) => ({
    ...points("Applications rose {R1:n16} in 2025.", ["R1.p3"]),
    blocks: [
      {
        type: "points",
        title: "Applications",
        items: [
          { icon: "target", heading: "Applications, 2025", text: "{R1:n16}" },
          { icon: "lightbulb", heading: "Against sales", text },
        ],
      },
    ],
    facts: [
      { ref: "R1:n16", label: "Growth in applications", period: "2025", quote: "rose 36% in 2025" },
    ],
  });
  const doubts = (text: string) => comparisonDoubts(withWords(text), facts()).map((d) => d.why);

  it("the slide's own figure names the subject before another slide's (a label sharing 'applications')", () => {
    const f = facts();
    f.declared.set("R2:n13", {
      ref: "R2:n13",
      label: "Share of BUS applications held by top 30 installers",
      quote: "",
    });
    expect(comparisonDoubts(kept, f)).toHaveLength(1);
  });

  it("agrees: applications grew more than the 27% rise", () => {
    expect(doubts("Applications grew more than the {R1:n15} rise in sales.")).toEqual([]);
  });

  it("two figures in the sentence are compared in the order written", () => {
    expect(doubts("Applications, up {R1:n16}, outpaced the {R1:n15} rise in sales.")).toEqual([]);
    expect(doubts("Sales rose {R1:n15}, faster than the {R1:n16} in applications.")).toEqual([
      "27% is not more than 36%",
    ]);
    expect(doubts("Sales rose {R1:n15}, less than the {R1:n16} in applications.")).toEqual([]);
  });

  it("a quantity is no comparison: 'passed more than 60,000'", () => {
    expect(doubts("Installations passed more than {R1:n4} in the year.")).toEqual([]);
  });

  it("figures of different kinds are not compared", () => {
    expect(doubts("Applications grew less than the {R1:n3} sold in sales.")).toEqual([]);
  });
});
