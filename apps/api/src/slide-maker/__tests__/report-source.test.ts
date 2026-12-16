/**
 * Proof run 13 Oct (D): slides from the report said "Source: 4 · Europe", the card said "from the answer", the
 * untraced list named figures the report states.
 */
import { describe, expect, it } from "vitest";
import { outcomeLine } from "../../document-agents/pptx.js";
import { readFacts } from "../facts.js";
import { fakeModel, slidesXml, makeDeck } from "./fake-model.js";

const DATE = "13 October 2026";
const REPORT = {
  title: "Electric cars 2025",
  question: "For the investment committee.",
  sources: [
    {
      id: "R1",
      title: "4 · Europe",
      publisher: "Electric cars 2025",
      text:
        "## 4 · Europe\n\nEurope's electric car sales share stalled around 20% in 2024, with sales of 3.2 million [1].\n\n" +
        "| Country | 2023 | 2024 |\n| --- | --- | --- |\n| Germany | 18.4% | 13.5% |\n| Norway | 82.4% | 88.9% |\n| France | 16.8% | 16.9% |\n\n" +
        "Source: Electric car use by country [2].\n\nThe market will need about 600,000 new chargers by 2030.",
    },
  ],
  citations: [
    {
      n: 1,
      title: "Global EV Outlook 2025 – IEA",
      url: "https://www.iea.org/reports/global-ev-outlook-2025",
    },
    {
      n: 2,
      title: "Electric car use by country — Wikipedia",
      url: "https://en.wikipedia.org/wiki/Electric_car_use_by_country",
    },
  ],
};

describe("slides from the report cite the report's own sources", () => {
  it("each figure carries its citation: a sentence's mark, or the Source line under a table", () => {
    const facts = readFacts(REPORT);
    const by = (w: string) => [...facts.figures.values()].find((f) => f.written === w)!;
    expect(by("20%").cites).toEqual([1]);
    expect(by("88.9%").cites).toEqual([2]);
    expect(facts.citations.get(1)).toBe("Global EV Outlook 2025 – IEA");
  });

  it("the slide's source line names IEA or Wikipedia, never the report's part", async () => {
    const fake = fakeModel();
    const r = await makeDeck(
      REPORT,
      { pages: 3, date: DATE },
      { model: fake.model, signal: new AbortController().signal }
    );
    const text = [...slidesXml(r.pptx).values()].join(" ");
    // The source's title, as a reader knows it, never a bare domain.
    expect(text).toMatch(
      /Sources?: (Global EV Outlook 2025 – IEA|Electric car use by country — Wikipedia)/
    );
    expect(text).not.toMatch(/Sources?: (iea\.org|en\.wikipedia\.org)/);
    expect(text).not.toContain("4 · Europe");
  });
});

describe("the card says where the figures came from", () => {
  it("from the report for slides of the report", () => {
    const plan = {
      version: 1 as const,
      title: "t",
      reader: null,
      question: null,
      date: DATE,
      asked: 3,
      sections: [],
      slides: [
        {
          section: "s",
          summary: false,
          planned: { skeleton: "full" as const, blocks: [], headline: "h", from: [] },
          slide: {},
        },
      ],
      countNote: null,
      dropped: [],
      untraced: [{ figure: "15%", page: 2 }],
      problems: [],
    };
    // Kept on the plan (ours), never on the card (CEO, 22 Oct).
    expect(outcomeLine(plan, 0, "report")).not.toMatch(/no source/);
  });

  it("a figure the slide typed that the report states is not called untraced", async () => {
    const fake = fakeModel({ typeFigureOn: [1], persistent: true });
    const r = await makeDeck(
      {
        ...REPORT,
        sources: [
          {
            ...REPORT.sources[0]!,
            text:
              REPORT.sources[0]!.text +
              "\n\nOrders were USD 9.9 billion in 2024, up from USD 7.1 billion and USD 5.2 billion before.",
          },
        ],
      },
      { pages: 3, date: DATE },
      { model: fake.model, signal: new AbortController().signal }
    );
    expect(r.plan.untraced.map((u) => u.figure)).not.toContain("USD 9.9 billion");
  });
});
