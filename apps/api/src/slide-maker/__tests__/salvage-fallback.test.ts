/**
 * The fallback slide shows its row's evidence once (salvage.ts fallbackSlides), from the real records:
 *
 *   - round 2 casual dd07 (run 1d94c0e5, job 5b46ad24): five slides failed through every fix round and all five drew the
 *     same three sentences of the answer, never its table of figures;
 *   - the walk of 10 Nov (job 8d3eb7eb, slide 6): a row whose material holds one sentence printed its headline again as
 *     the first card.
 */
import { describe, expect, it } from "vitest";
import { checkSlide } from "../checks.js";
import { mendSlide } from "../mend.js";
import { readFacts, type Facts } from "../facts.js";
import {
  fallbackSlides,
  lineKey,
  salvageSlide,
  type DeckShown,
  type Rechecked,
} from "../salvage.js";

const place = { section: "", page: 2, summary: false };
const recheck =
  (facts: Facts) =>
  (raw: unknown): Rechecked => {
    const r = checkSlide(raw, facts, place);
    return { raw, failures: r.failures, drawn: !!r.check?.layout };
  };

/** What a reader sees in a slide's body: points, notes, takeaways, so-what (not the table's cells). */
function bodyLines(raw: unknown): string[] {
  const s = raw as {
    blocks?: { items?: { text: string }[] }[];
    notes?: string[];
    takeaways?: { text: string }[];
    sowhat?: string;
  };
  return [
    ...(s.blocks ?? []).flatMap((b) => (b.items ?? []).map((i) => i.text)),
    ...(s.notes ?? []),
    ...(s.takeaways ?? []).map((t) => t.text),
    ...(s.sowhat ? [s.sowhat] : []),
  ].filter(Boolean);
}

/** The text a laid-out page prints. */
function printed(raw: unknown, facts: Facts): string {
  const layout = checkSlide(raw, facts, place).check?.layout;
  return JSON.stringify(layout?.elements ?? []);
}

describe("the fallback shows its row's evidence once (job 5b46ad24, c-dd07)", () => {
  // The answer as the job's prompts printed it (A1): one table of figures and three sentences around it.
  const facts = readFacts({
    title: "Private AI investment by country, 2024–2025",
    citations: [
      { n: 1, title: "AI Index 2025" },
      { n: 2, title: "AI Index 2026" },
    ],
    sources: [
      {
        id: "A1",
        title: "Private AI investment by country, 2024 vs 2025 (US$ billions)",
        text: [
          "## Private AI investment by country, 2024 vs 2025 (US$ billions)",
          "",
          "| Country | 2024 | 2025 | Source |",
          "| --- | --- | --- | --- |",
          "| United States | 109.1 | nearly 285.9 | [1, 2] |",
          "| China | 9.3 | 12.4 | [1, 2] |",
          "| United Kingdom | 4.5 | 5.9 | [1, 2] |",
          "| Australia | — | 2.03 | [2] |",
          "| South Korea | — | 1.78 | [2] |",
          "| Belgium | — | 1.20 | [2] |",
          "",
          "The 2024 column is from the AI Index 2025, as cited in a secondary source [1].",
          "",
          "So China's true total AI spending is far higher than the $12.4 billion shown [2].",
          "",
          "The US figure is the story: nearly $285.9 billion in 2025, up 160.2% from 2024, and 23.1× the next country (China) [2].",
        ].join("\n"),
      },
    ],
  });
  const table = facts.items.find((i) => /\.t1$/.test(i.id))!.id;
  const [p1, p2, p3] = facts.items.filter((i) => /\.p\d+$/.test(i.id)).map((i) => i.id);
  // The five rows as the planner gave them (job 5b46ad24 seq 4): every row from the table, two with a sentence.
  const rows = [
    {
      headline: "US private AI investment rose in 2025",
      from: [table, p3!],
      focus: "United States",
    },
    {
      headline: "The US now invests far more than China and the UK",
      from: [table, p3!],
      focus: "United States",
    },
    {
      headline: "The US–China gap widened from 2024 to 2025",
      from: [table, p3!],
      focus: "United States",
    },
    {
      headline: "Beyond the top three, every country invested less",
      from: [table],
      focus: "Australia",
    },
    {
      headline: "China's private figures understate its true AI spending",
      from: [p2!, table],
      focus: "China",
    },
  ];
  const run = () => {
    const shown: DeckShown = {
      lines: new Set(rows.map((r) => lineKey(r.headline))),
      tables: new Set(),
      others: new Set(),
    };
    return rows.map((planned) =>
      salvageSlide(
        { raw: null, failures: ["the sources don't give it in US$ billions"], drawn: false },
        facts,
        {
          planned,
          items: facts.items,
          shown: {
            ...shown,
            others: new Set(rows.filter((r) => r !== planned).flatMap((r) => r.from)),
          },
          check: recheck(facts),
        }
      )
    );
  };

  it("the first slide shows the table as the ordinary table block, with its source, not the commentary", () => {
    const [first] = run();
    const s = first!.raw as {
      blocks: { type: string; columns: string[]; rows: { label: string }[]; focus_row?: string }[];
      from: string[];
    };
    expect(first!.drawn).toBe(true);
    expect(first!.failures).toEqual([]);
    expect(s.blocks[0]!.type).toBe("table");
    // The citation marks' column is marks, not words: it is left out.
    expect(s.blocks[0]!.columns).toEqual(["Country", "2024", "2025"]);
    expect(s.blocks[0]!.rows.map((r) => r.label)).toContain("Belgium");
    expect(s.blocks[0]!.focus_row).toBe("United States");
    expect(s.from).toContain(table);
    expect(printed(first!.raw, facts)).toMatch(/AI Index 2026/);
    expect(bodyLines(first!.raw)).toEqual([]);
  });

  it("the table is drawn once, no slide prints its headline again, and every sentence keeps its own slide", () => {
    const slides = run();
    const tables = slides.filter((r) =>
      (r.raw as { blocks: { type: string }[] }).blocks.some((b) => b.type === "table")
    );
    // PR 1075 review: the same table was drawn on four slides; a table already shown is not shown again.
    expect(tables).toHaveLength(1);
    const seen = new Map<string, number>();
    slides.forEach((r, i) => {
      expect(r.drawn).toBe(true);
      const headline = (r.raw as { headline: string }).headline;
      for (const line of bodyLines(r.raw)) {
        expect(lineKey(line)).not.toBe(lineKey(headline));
        if (!seen.has(lineKey(line))) seen.set(lineKey(line), i);
      }
    });
    // All three sentences are shown, and no sentence is on two slides while the material lasts (slides 1 and 2).
    expect(seen.size).toBe(3);
    expect(bodyLines(slides[1]!.raw)).toHaveLength(2);
    // The last row was planned from the China sentence: it keeps it, as its one card, though rows 3 and 4 ran out.
    const last = slides[4]!.raw as { blocks: { type: string; items: { text: string }[] }[] };
    expect(last.blocks[0]!.items.map((x) => x.text)).toEqual([
      expect.stringMatching(/^So China's true total AI spending/),
    ]);
  });

  it("a table whose cell types a figure no fact holds is never a form: the slide shows sentences", () => {
    const typed = readFacts({
      title: "t",
      sources: [
        {
          id: "A1",
          title: "Generation",
          text: `## Change in generation

| Source | Change |
| --- | --- |
| Solar | 636 TWh |
| Coal | fell by 63 |

Solar generation grew 636 TWh in 2025, a record. Wind generation grew more slowly than solar that year. Coal generation fell for the first time in years.`,
        },
      ],
    });
    const forms = fallbackSlides(
      { headline: "Solar led the change", from: [] },
      typed.items,
      typed
    );
    expect(forms.some((f) => f.table)).toBe(false);
    expect((forms[0]!.slide.blocks as { type: string }[])[0]!.type).toBe("points");
  });

  it("when every form fails (a headline they share), the slide keeps a sentence form, never the table", () => {
    const failing = (raw: unknown): Rechecked => ({
      ...recheck(facts)(raw),
      failures: ["The headline fails"],
    });
    const r = salvageSlide({ raw: null, failures: ["x"], drawn: false }, facts, {
      planned: rows[0]!,
      items: facts.items,
      check: failing,
    });
    expect(r.drawn).toBe(true);
    expect((r.raw as { blocks: { type: string }[] }).blocks[0]!.type).toBe("points");
  });
});

describe("a table's strings never carry a figure the checks fail (PR 1075 review)", () => {
  it('a header with a typed figure (job 6653fbfc slide 11, "S&P 500") is not drawn, so no id is printed', () => {
    const facts = readFacts({
      title: "After the midterms",
      citations: [{ n: 1, title: "LPL Research" }],
      sources: [
        {
          id: "P10",
          title: "History",
          text: `## History says don't overreact

| Outcome | Avg. one-year S&P 500 gain (%) |
| --- | --- |
| All midterms | 13.7 [1] |
| Divided government | 15.0 [1] |
| Single-party control | 11.5 [1] |

Stocks have tended to rise in the year after a midterm election [1]. The pattern held under divided government as well as single-party control [1].`,
        },
      ],
    });
    const forms = fallbackSlides(
      { headline: "History says don't overreact", from: facts.items.map((i) => i.id) },
      facts.items,
      facts
    );
    expect(forms.some((f) => f.table)).toBe(false);
    for (const f of forms) expect(printed(f.slide, facts)).not.toMatch(/\{?[A-Z]\d+:n\d+\}?/);
  });

  it("a figure written with its unit becomes one ref: the cell prints it once", () => {
    const facts = readFacts({
      title: "Revenue",
      citations: [{ n: 1, title: "Company filings" }],
      sources: [
        {
          id: "A1",
          title: "Revenue",
          text: `## Revenue by firm

| Firm | Revenue |
| --- | --- |
| Alpha | $1.2 bn [1] |
| Beta | $3.4 bn [1] |
`,
        },
      ],
    });
    const [first] = fallbackSlides(
      { headline: "Beta leads on revenue", from: [] },
      facts.items,
      facts
    );
    const t = (
      first!.slide.blocks as { type: string; rows: { cells: Record<string, string>[] }[] }[]
    )[0]!;
    expect(t.type).toBe("table");
    expect(t.rows.flatMap((r) => r.cells)).toEqual([
      { ref: expect.any(String) },
      { ref: expect.any(String) },
    ]);
    // The cells as the page prints them: the figure once, never "$1.2 $1.2 bn" (the old pattern took only "bn").
    const layout = checkSlide(first!.slide, facts, place).check!.layout!;
    const cells = layout.elements.flatMap((e) =>
      e.kind === "table"
        ? e.rows.flatMap((r) =>
            r.cells.map((c) => c.lines.map((l) => l.runs.map((x) => x.text).join("")).join(" "))
          )
        : []
    );
    const alpha = cells.find((c) => /1[.]2/.test(c))!;
    expect(alpha.match(/1[.]2/g)).toHaveLength(1);
  });
});

describe("a row whose material gives one sentence (walk 10 Nov, job 8d3eb7eb slide 6)", () => {
  const facts = readFacts({
    title: "India's Cold-Chain Logistics Market",
    sources: [
      {
        id: "R4",
        title: "4. Infrastructure gaps and reefer transport",
        text: "## 4. Infrastructure gaps and reefer transport\n\nThe shortfall shows up in post-harvest losses estimated at over $13 billion (over ₹1.52 trillion) a year [24].",
      },
    ],
  });
  const headline =
    "India's cold-storage capacity falls far short of perishable production, with post-harvest losses a year";

  it("shows that sentence as its one card, never the headline again, and the page is drawn", () => {
    const r = salvageSlide({ raw: null, failures: ["no slide came back"], drawn: false }, facts, {
      planned: { headline, from: ["R4.p1"] },
      items: facts.items,
      check: recheck(facts),
    });
    const s = r.raw as {
      headline: string;
      blocks: { items: { heading: string; text: string }[] }[];
    };
    expect(r.drawn).toBe(true);
    expect(r.failures).toEqual([]);
    expect(s.blocks[0]!.items).toHaveLength(1);
    expect(s.blocks[0]!.items[0]!.text).toMatch(/^The shortfall shows up in post-harvest losses/);
    expect(s.blocks[0]!.items[0]!.heading).toBe("");
    expect(bodyLines(s).map(lineKey)).not.toContain(lineKey(s.headline));
  });
});

describe("the so-what is kept over a few words (tester trace 10 Nov, job 1cd99503 slide 6)", () => {
  const facts = readFacts({
    title: "November 2026 US midterms: What changes for Indian stocks",
    sources: [],
  });
  // The fill's slide 6 as recorded: four takeaways and a so-what, 71 words against the panel's 70.
  const slide = {
    skeleton: "panel",
    headline: "Indian IT is squeezed as global IT spending heads higher",
    takeaways: [
      {
        lead: "Different revenue pool",
        text: "Global technology spending is not US outsourcing revenue available to Indian firms.",
      },
      {
        lead: "Separate forecasts",
        text: "The July forecasts are earlier estimates, not components to combine with the October headline.",
      },
      {
        lead: "Visa uncertainty",
        text: "Proposed visa costs are not a settled, universally applicable new charge.",
      },
      {
        lead: "Currency limits",
        text: "A cheaper rupee cannot be assumed to offset weaker demand or higher visa costs.",
      },
    ],
    sowhat: "Global spending growth does not guarantee stronger earnings for Indian IT.",
    blocks: [
      {
        type: "points",
        items: [
          { heading: "Spending", text: "Worldwide IT spending is forecast to keep growing." },
          { heading: "Services", text: "Services spending grows more slowly than systems." },
        ],
      },
    ],
    from: [],
  };

  it("the last takeaway goes, whole, and the so-what stays", () => {
    expect(checkSlide(slide, facts, place).failures).toEqual([
      "Takeaways and so-what have 71 words (at most 70)",
    ]);
    const m = mendSlide(slide, facts, place)!;
    const s = m.slide as typeof slide;
    expect(s.sowhat).toBe(slide.sowhat);
    expect(s.takeaways.map((t) => t.lead)).toEqual([
      "Different revenue pool",
      "Separate forecasts",
      "Visa uncertainty",
    ]);
    expect(s.takeaways.map((t) => t.text)).toEqual(slide.takeaways.slice(0, 3).map((t) => t.text));
    expect(checkSlide(s, facts, place).ok).toBe(true);
  });
});
