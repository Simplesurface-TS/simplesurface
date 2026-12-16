/**
 * The deck's material reader (decks S2): each outline row's named answers and simpledoc parts, read by code only.
 * Answers and simpledoc parts alike go through the filing's figure check against the ledgers of the sources they cite,
 * then keep only their cited content; citations stay true across both; a row with nothing usable behind it is flagged.
 */
import { describe, expect, it } from "vitest";
import {
  addMaterial,
  cardStored,
  citedOnly,
  deckMaterial,
  keepAwaitedParts,
  partKey,
  resolvePartKey,
  readsMaterial,
  referenceLists,
  type DeckSources,
} from "../deck-material.js";
import { calcRecords } from "../../moe-next/filing/figure-check.js";
import { factsFromBriefing, readFacts } from "../../slide-maker/facts.js";
import { layoutContext } from "../../slide-maker/checks.js";
import { chartFromTable } from "../../slide-maker/table-chart.js";
import { fallbackSlide } from "../../slide-maker/salvage.js";
import { briefingOf } from "../briefing.js";
import { documentUrl } from "../../moe-next/evidence.js";
import { DECK_CHAT, DECK_SOURCES, chatOf, snapshotOf } from "./helpers.js";

const sources = (over: Partial<DeckSources> = {}): DeckSources => ({
  messages: DECK_CHAT,
  sessionSources: DECK_SOURCES,
  report: snapshotOf(),
  ...over,
});

describe("deckMaterial", () => {
  it("reads each row's answers (A<n>) and simpledoc parts (R<k>), and nothing else", () => {
    const read = deckMaterial(
      sources(),
      [
        { title: "The market", from: { answers: [1] } },
        { title: "Prices", from: { answers: [2], parts: ["Pricing"] } },
        { title: "What to do", from: { answers: [3] } },
      ],
      "Coffee pods"
    );
    expect(read.rows.map((r) => r.sources)).toEqual([["A1"], ["A2", "R1"], ["A3"]]);
    expect(read.rows.every((r) => r.flag === null)).toBe(true);
    expect(read.facts.sources.map((s) => s.id)).toEqual(["A1", "A2", "A3", "R1"]);
    expect(read.facts.title).toBe("Coffee pods");
    // No web page (S…) and no upload (F…) is ever slide material.
    expect(read.facts.sources.some((s) => /^[SF]\d/.test(s.id))).toBe(false);
    const a1 = read.facts.sources.find((s) => s.id === "A1")!;
    expect(a1.title).toBe("The market");
    expect(a1.text).toContain("€1.9B");
    expect(read.rows[0]!.fromLabel).toBe("From: the answer “The market”");
    expect(read.rows[1]!.fromLabel).toBe("From: the answer “Prices” · simpledoc part “Pricing”");
  });

  it("walk 5 Nov: rows drawing on one answer with a heading per slide each name their own part of it", () => {
    const messages = chatOf([
      {
        q: "Outline the cold-chain deck",
        a: [
          {
            type: "text",
            text: "## Slide 2 — Market size and growth\n\nThe cold-chain market keeps growing fast across the country.\n\n## Slide 3 — Who runs the market\n\nA few organised players lead a fragmented market.\n\n## Slide 4 — Capacity gaps\n\nCold storage falls short of what the harvest needs.",
          },
        ],
      },
    ]);
    const read = deckMaterial(
      sources({ messages, report: null }),
      [
        { title: "The market keeps growing fast", from: { answers: [1] } },
        { title: "A few organised players lead the market", from: { answers: [1] } },
        { title: "Cold storage falls short of the harvest", from: { answers: [1] } },
        { title: "Recommendations for investors", from: { answers: [1] } },
      ],
      "Cold chain"
    );
    expect(read.rows.map((r) => r.fromLabel)).toEqual([
      "From: the answer “Slide 2 — Market size and growth”",
      "From: the answer “Slide 3 — Who runs the market”",
      "From: the answer “Slide 4 — Capacity gaps”",
      // Nothing in the title matches a part: the answer's first heading, as before.
      "From: the answer “Slide 2 — Market size and growth”",
    ]);
  });

  describe("walk 5 Nov, slide 2: a row names the part of an answer it draws on", () => {
    // A search-then-offer turn: Moe's lines around its answer, then its parts under their headings.
    const LEAD =
      "I've gathered the key facts. Here's what I found, and the deck outline is on the card below.";
    const turn = () =>
      chatOf([
        {
          q: "Make me a 5-slide deck on the German coffee pod market.",
          a: [
            {
              type: "text",
              text: `${LEAD}\n\n## Market size\n\nThe German coffee pod market reached €1.9B in 2025`,
            },
            { type: "cite", sourceIds: ["s1"] },
            { type: "text", text: ".\n\n## Brands\n\nPrivate label holds 21% of pod sales" },
            { type: "cite", sourceIds: ["s1"] },
            { type: "text", text: "." },
          ],
        },
      ]);

    it("only the named part is the row's material: never the rest of the answer or the lines around it", () => {
      const read = deckMaterial(
        sources({ messages: turn(), report: null }),
        [
          {
            title: "The market reached €1.9B",
            from: { answerParts: [{ answer: 1, part: "Market size" }] },
          },
          {
            title: "Private label holds a fifth",
            from: { answerParts: [{ answer: 1, part: "brands" }] },
          },
        ],
        "Coffee pods"
      );
      expect(read.rows.map((r) => r.sources)).toEqual([["P1"], ["P2"]]);
      expect(read.rows.map((r) => r.flag)).toEqual([null, null]);
      expect(read.rows[0]!.fromLabel).toBe("From: answer 1’s “Market size”");
      const [market, brands] = read.facts.sources;
      expect(read.facts.sources.map((s) => s.id)).toEqual(["P1", "P2"]);
      expect(market!.title).toBe("Market size");
      expect(market!.text).toContain("The German coffee pod market reached €1.9B in 2025 [1].");
      expect(market!.text).not.toContain("Private label");
      expect(brands!.text).toContain("Private label holds 21% of pod sales [1].");
      for (const s of read.facts.sources) {
        expect(s.text).not.toContain("gathered the key facts");
        expect(s.text).not.toContain("card below");
      }
      // Citations stay the answers' own.
      expect(read.facts.citations!.map((c) => c.url)).toEqual(["https://example.com/euromonitor"]);
    });

    describe("a part named by the label before its dash", () => {
      const answer = (headings: [string, string][]) =>
        chatOf([
          {
            q: "Size the Indian corporate legal market",
            a: headings.flatMap(([h, body], i) => [
              { type: "text" as const, text: `${i ? ".\n\n" : ""}## ${h}\n\n${body}` },
              { type: "cite" as const, sourceIds: ["s1"] },
              ...(i === headings.length - 1 ? [{ type: "text" as const, text: "." }] : []),
            ]),
          },
        ]);
      const read = (headings: [string, string][], part: string) =>
        deckMaterial(
          sources({ messages: answer(headings), report: null }),
          [{ title: "Size", from: { answerParts: [{ answer: 1, part }] } }],
          "Legal"
        );
      const GROWING = "1. Market size — India's corporate legal market is large and growing fast";
      const PLAYERS = "2. Key players — Five firms hold most of the work";

      it("'Market size' reaches the part headed '1. Market size — India's corporate…'", () => {
        const r = read(
          [
            [GROWING, "The market reached €1.9B in 2025"],
            [PLAYERS, "Five firms lead"],
          ],
          "Market size"
        );
        expect(r.rows[0]!.sources).toEqual(["P1"]);
        expect(r.rows[0]!.flag).toBeNull();
        expect(r.facts.sources[0]!.text).toContain("€1.9B");
        expect(r.facts.sources[0]!.text).not.toContain("Five firms");
      });

      it("a colon or a hyphen splits the label too", () => {
        for (const h of ["Market size: large and growing", "Market size - large and growing"]) {
          const r = read(
            [
              [h, "The market reached €1.9B in 2025"],
              [PLAYERS, "x"],
            ],
            "Market size"
          );
          expect(r.rows[0]!.sources).toEqual(["P1"]);
        }
      });

      it("two headings sharing the label are not matched: the row is flagged", () => {
        const r = read(
          [
            ["Market size — India", "India held 21% of pod sales"],
            ["Market size — Germany", "Germany reached €1.9B in 2025"],
          ],
          "Market size"
        );
        expect(r.rows[0]!.sources).toEqual([]);
        expect(r.rows[0]!.flag).toContain("Nothing to draw on yet");
      });

      it("an exact heading wins over a longer one that begins with the label", () => {
        const r = read(
          [
            ["Market size — India", "India held 21% of pod sales"],
            ["Market size", "The whole market reached €1.9B in 2025"],
          ],
          "Market size"
        );
        expect(r.facts.sources).toHaveLength(1);
        expect(r.facts.sources[0]!.text).toContain("€1.9B");
        expect(r.facts.sources[0]!.text).not.toContain("India held");
      });

      it("the full heading still works", () => {
        const r = read(
          [
            [GROWING, "The market reached €1.9B in 2025"],
            [PLAYERS, "Five firms lead"],
          ],
          "Market size — India's corporate legal market is large and growing fast"
        );
        expect(r.rows[0]!.sources).toEqual(["P1"]);
        expect(r.facts.sources[0]!.text).toContain("€1.9B");
      });

      it("resolvePartKey: exact first; a label only when exactly one heading has it", () => {
        const keys = ["market size — india", "key players"];
        expect(resolvePartKey("Market size", keys)).toBe("market size — india");
        expect(resolvePartKey("Key players", keys)).toBe("key players");
        expect(resolvePartKey("Market", keys)).toBeNull();
        expect(resolvePartKey("Market size", [...keys, "market size: germany"])).toBeNull();
        expect(resolvePartKey("Market size", ["market size", "market size — india"])).toBe(
          "market size"
        );
      });

      it("keepAwaitedParts finds the part Moe wrote beside the call by its label, as Start does", () => {
        const beside = `## 1. Market size — India is large

It reached €1.9B [S1.1].`;
        const closing = "The outline is on the card below.";
        const kept = keepAwaitedParts(closing, ["Market size"], [beside]);
        expect(kept.kept).toEqual(["Market size"]);
        expect(kept.answer).toContain("€1.9B");
        // An answer that already holds the part by its label keeps nothing.
        expect(keepAwaitedParts(beside, ["Market size"], [beside]).kept).toEqual([]);
      });
    });

    it("a heading the answer does not have is a flag, never another part", () => {
      const read = deckMaterial(
        sources({ messages: turn(), report: null }),
        [{ title: "Prices", from: { answerParts: [{ answer: 1, part: "Prices" }] } }],
        "Coffee pods"
      );
      expect(read.rows[0]!.sources).toEqual([]);
      expect(read.rows[0]!.flag).toBe(
        "Nothing to draw on yet for answer 1’s “Prices”: remove it, or ask Moe to write it."
      );
      expect(read.unresolved).toEqual([]);
      expect(read.facts.sources).toEqual([]);
    });

    it("the answer being written: its part waits, and is read once the answer is stored", () => {
      const ask = turn().slice(0, 1);
      const rows = [
        { title: "The market", from: { answerParts: [{ answer: 1, part: "Market size" }] } },
      ];
      const during = deckMaterial(
        sources({ messages: ask, report: null, answerToCome: 1 }),
        rows,
        "Coffee pods"
      );
      expect(during.rows[0]).toMatchObject({
        fromLabel: "From: this answer’s “Market size”",
        flag: null,
        sources: [],
      });
      expect(during.toCome).toBe(1);
      const after = deckMaterial(sources({ messages: turn(), report: null }), rows, "Coffee pods");
      expect(after.rows[0]).toMatchObject({ sources: ["P1"], flag: null });
    });

    it("a row naming the whole answer draws on the whole answer's cited content: never the lines around it", () => {
      const read = deckMaterial(
        sources({ messages: turn(), report: null }),
        [{ title: "The market", from: { answers: [1] } }],
        "Coffee pods"
      );
      expect(read.rows[0]!.sources).toEqual(["A1"]);
      const text = read.facts.sources[0]!.text;
      expect(text).toContain("The German coffee pod market reached €1.9B in 2025 [1].");
      expect(text).toContain("Private label holds 21% of pod sales [1].");
      // Walk 5 Nov b: Moe's uncited lines are not material, wherever they sit (supersedes "the Bench's to leave out").
      expect(text).not.toContain("gathered the key facts");
      expect(text).not.toContain("card below");
    });
  });

  it("keeps citations true: the answers' sources first, the simpledoc's moved past them", () => {
    const read = deckMaterial(
      sources(),
      [{ title: "Prices", from: { answers: [1, 2], parts: ["Pricing"] } }],
      "Coffee pods"
    );
    const cites = read.facts.citations!;
    // Two answer sources (s1, s2), then the simpledoc's two Sources at 3 and 4.
    expect(cites.map((c) => c.n)).toEqual([1, 2, 3, 4]);
    expect(
      cites
        .slice(0, 2)
        .map((c) => c.url)
        .sort()
    ).toEqual(["https://example.com/euromonitor", "https://example.com/prices"]);
    expect(cites.slice(2).map((c) => c.title)).toEqual([
      "Euromonitor: coffee pods in Germany 2025",
      "Retail price check, May 2025",
    ]);
    const part = read.facts.sources.find((s) => s.id === "R1")!;
    expect(part.text).toContain("€2.49 for ten [3]");
    expect(part.text).toContain("€4.20 for the leading brand [4]");
    expect(part.text).not.toMatch(/\[1\]|\[2\]/);
  });

  it("drops a figure the cited source does not bear out, with its sentence, and keeps cited table rows", () => {
    const messages = chatOf([
      {
        q: "How big is the market?",
        a: [
          {
            type: "text",
            text: "## The market\n\nThe German coffee pod market reached €1.9B in 2025",
          },
          { type: "cite", sourceIds: ["s1"] },
          { type: "text", text: ". Margins hit 87% last year" },
          { type: "cite", sourceIds: ["s1"] },
          { type: "text", text: ".\n\nShares by brand" },
          { type: "cite", sourceIds: ["s1"] },
          {
            type: "text",
            text: ":\n\n| Brand | Share 2025 |\n| --- | --- |\n| Nespresso | 38% |\n| Private label | 21% |\n",
          },
        ],
      },
    ]);
    const read = deckMaterial(
      sources({ messages, report: null }),
      [{ title: "The market", from: { answers: [1] } }],
      "Coffee pods"
    );
    const text = read.facts.sources[0]!.text;
    expect(text).toContain("The German coffee pod market reached €1.9B in 2025 [1].");
    expect(text).not.toContain("87%");
    expect(text).not.toContain("Margins hit");
    expect(text).toContain("| Nespresso | 38% |");
    expect(text).toContain("| Private label | 21% |");
  });

  it("flags a row whose answer or part is not there; a usable row, or one in words that names nothing, is never flagged", () => {
    const read = deckMaterial(
      sources(),
      [
        { title: "The market", from: { answers: [1] } },
        { title: "Decisions for the first 90 days", from: { parts: ["90-day decisions"] } },
        { title: "The board's question", from: { answers: [7] } },
        { title: "Suppliers", from: { parts: ["2 · Suppliers"] } },
        { title: "Nothing", from: {} },
        { title: "Half there", from: { answers: [2, 8] } },
      ],
      "Coffee pods"
    );
    expect(read.rows.map((r) => r.flag)).toEqual([
      null,
      "Nothing to draw on yet for simpledoc part “90-day decisions”: remove it, or ask Moe to write it.",
      "Nothing to draw on yet for answer 7: remove it, or ask Moe to write it.",
      "Nothing to draw on yet for simpledoc part “2 · Suppliers”: remove it, or ask Moe to write it.",
      // A row that names nothing is a slide in words ("What we'd do next"): written from its title, no figures.
      null,
      "Nothing to draw on yet for answer 8: remove it, or ask Moe to write it.",
    ]);
    expect(read.rows[4]!.sources).toEqual([]);
    expect(read.rows[5]!.sources).toEqual(["A2"]);
    expect(read.rows[4]!.fromLabel).toBe("Nothing named yet");
    // A name of nothing that exists is unresolved (at the offer: no card); an empty part is only a flag, and a row
    // naming nothing is neither.
    expect(read.unresolved).toEqual([
      { of: "part", slide: 3, part: "90-day decisions" },
      { of: "answer", slide: 4, n: 7 },
      { of: "answer", slide: 7, n: 8 },
    ]);
  });

  it("a row in words names nothing and draws on nothing: no flag, no facts, so its slide can carry no figure", () => {
    const read = deckMaterial(
      sources(),
      [
        { title: "The market", from: { answers: [1] } },
        { title: "What we'd do next", from: {}, message: "sequence" },
      ],
      "Coffee pods"
    );
    expect(read.rows[1]).toMatchObject({ flag: null, sources: [], fromLabel: "Nothing named yet" });
    // Only what a row draws on is material: the words row adds no source, so the guard has no figure it could place.
    expect(read.facts.sources.map((s) => s.id)).toEqual(["A1"]);
    // A change card's new slide that names nothing still waits for Moe to write it.
    const change = deckMaterial(
      sources(),
      [{ title: "New slide", from: {} }],
      "Coffee pods",
      "change"
    );
    expect(change.rows[0]!.flag).toBe(
      "Nothing to draw on yet: Moe writes what this slide shows first."
    );
  });

  it("a row with no title is unresolved; the lists name every answer by its heading and every part, empty ones too", () => {
    const read = deckMaterial(
      sources(),
      [
        { title: "The market", from: { answers: [1] } },
        { title: "", from: { answers: [2] } },
      ],
      "Coffee pods"
    );
    expect(read.unresolved).toEqual([{ of: "untitled", slide: 3 }]);
    expect(referenceLists(sources())).toEqual({
      answers: [
        { n: 1, label: "The market" },
        { n: 2, label: "Prices" },
        { n: 3, label: expect.any(String) },
      ],
      answerCount: 3,
      parts: ["1 · Market size", "2 · Suppliers", "3 · Pricing"],
    });
    expect(referenceLists(sources({ report: null })).parts).toBeNull();
  });

  it("a part named by its number or quotes still matches; with no simpledoc, a part is flagged", () => {
    const outline = [{ title: "Prices", from: { parts: ["3 · “Pricing”"] } }];
    expect(deckMaterial(sources(), outline, "t").rows[0]!.flag).toBeNull();
    expect(deckMaterial(sources(), outline, "t").unresolved).toEqual([]);
    const none = deckMaterial(sources({ report: null }), outline, "t");
    expect(none.rows[0]!.flag).toMatch(/^Nothing to draw on yet for simpledoc part/);
    expect(none.unresolved).toEqual([{ of: "part", slide: 2, part: "3 · “Pricing”" }]);
  });
});

describe("partKey: a part title as matched", () => {
  it("drops a slide label, a number, quotes and case, and nothing else", () => {
    const x = partKey("India's cold-chain market is large and growing");
    for (const t of [
      "Slide 2 — India's cold-chain market is large and growing",
      "slide 2: India's cold-chain market is large and growing",
      "SLIDE 12 – India's cold-chain market is large and growing",
      "Slide 2. India's cold-chain market is large and growing",
      "Slide 2 - India’s cold-chain market is large and growing",
      "Slide 2) **India's cold-chain market is large and growing**",
      "  Slide 2·India's cold-chain market is large and growing",
      "2 · India's cold-chain market is large and growing",
      "3. India's cold-chain market is large and growing",
    ])
      expect(partKey(t), t).toBe(x);
  });

  it("keeps a title that only starts with the word slide", () => {
    expect(partKey("Slides that sell")).toBe("slides that sell");
    expect(partKey("Slide design")).toBe("slide design");
    expect(partKey("Slide 2")).toBe("slide 2");
    expect(partKey("Slide two — X")).toBe("slide two — x");
    expect(partKey("Slide 2 X")).toBe("slide 2 x");
    expect(partKey("The Slide 2 — X")).toBe("the slide 2 — x");
  });
});

describe("walk 5 Nov b, Check 1: only an answer's cited content is slide material", () => {
  // Answer 1 of the walk, as Moe wrote it: the card's narration, no research, no citation.
  const NARRATION = [
    "The card is up — five content slides plus a cover, one per angle.",
    "Sign it off (or adjust the order/titles) and I'll research the numbers behind each slide.",
  ];
  const narrated = () =>
    chatOf([
      {
        q: "Make me a 5-slide deck on the Indian cold-chain logistics market.",
        a: [{ type: "text", text: NARRATION.join(" ") }],
      },
    ]);
  const ROWS = [
    "India's cold-chain market is large and growing fast — size and forecast CAGR",
    "A handful of players lead Indian cold-chain logistics",
    "Cold-chain capacity falls well short of demand and is unevenly spread across states",
  ].map((title) => ({ title, from: { answers: [1] } }));

  it("an answer with nothing cited flags every row that names it: Make slides waits, Moe is asked to write it", () => {
    const read = deckMaterial(sources({ messages: narrated(), report: null }), ROWS, "Cold chain");
    for (const r of read.rows) {
      expect(r.sources).toEqual([]);
      expect(r.flag).toBe(
        "Nothing to draw on yet for answer 1: remove it, or ask Moe to write it."
      );
    }
    expect(read.facts.sources).toEqual([]);
    // It names an answer that exists: a flag on the card, never a reference to fix.
    expect(read.unresolved).toEqual([]);
  });

  it("a change that names that answer is flagged the same way, before Start", () => {
    const change = { slide: 2, change: "Use the answer's figures", from: { answers: [1] } };
    const read = addMaterial(
      sources({ messages: narrated(), report: null }),
      [change],
      "Cold chain"
    );
    expect(read.rows.get(0)!.flag).toBe(
      "Nothing to draw on yet for answer 1: Moe writes it first."
    );
    expect(read.chars.get(0)).toBe(0);
  });

  it("a new slide that names that answer is flagged before Start, never declined after it", () => {
    // d3's add: an answer whose lines carry no citation has nothing a slide may draw on (citedOnly, #1024).
    const add = {
      kind: "add" as const,
      slide: 5,
      change: "Add one more slide with the top players in the market.",
      from: { answers: [1] },
    };
    const read = addMaterial(sources({ messages: narrated(), report: null }), [add], "Cold chain");
    expect(read.rows.get(0)!.sources).toEqual([]);
    expect(read.rows.get(0)!.flag).toBe(
      "Nothing to draw on yet for answer 1: Moe writes it first."
    );
    expect(read.facts.sources).toEqual([]);
  });

  it("narration around a cited finding stays out; the finding is the row's material", () => {
    const messages = chatOf([
      {
        q: "Make me a deck on the German coffee pod market.",
        a: [
          {
            type: "text",
            text: `${NARRATION[0]} The German coffee pod market reached €1.9B in 2025`,
          },
          { type: "cite", sourceIds: ["s1"] },
          { type: "text", text: `. ${NARRATION[1]}` },
        ],
      },
    ]);
    const read = deckMaterial(
      sources({ messages, report: null }),
      [{ title: "The market", from: { answers: [1] } }],
      "Coffee pods"
    );
    expect(read.rows[0]!.flag).toBeNull();
    expect(read.facts.sources[0]!.text).toBe(
      "The German coffee pod market reached €1.9B in 2025 [1]."
    );
  });

  it("a fallback slide drawn from that material carries no narration", () => {
    const messages = chatOf([
      {
        q: "Make me a deck on the German coffee pod market.",
        a: [
          {
            type: "text",
            text: `${NARRATION.join(" ")}\n\n## Market\n\nPrivate label holds 21% of pod sales`,
          },
          { type: "cite", sourceIds: ["s1"] },
          { type: "text", text: `. Nespresso holds 38% of pod sales` },
          { type: "cite", sourceIds: ["s1"] },
          { type: "text", text: `. ${NARRATION[1]}` },
        ],
      },
    ]);
    const read = deckMaterial(
      sources({ messages, report: null }),
      [{ title: "Private label is gaining on the leader", from: { answers: [1] } }],
      "Coffee pods"
    );
    const facts = readFacts(read.facts);
    const s = fallbackSlide(
      { headline: "Private label is gaining on the leader", from: [] },
      facts.items,
      facts
    ) as { blocks: { items: { text: string }[] }[] };
    const points = s.blocks[0]!.items.map((i) => i.text);
    expect(points.length).toBe(2);
    for (const p of points) {
      expect(p).toMatch(/pod sales\.$/);
      for (const line of NARRATION) expect(p).not.toContain(line.slice(0, 20));
    }
  });

  it("citedOnly: a cited table stays whole, an uncited one goes with its header; a calculated figure counts", () => {
    const md = [
      "## Shares",
      "",
      "Shares by brand [1]:",
      "",
      "| Brand | Share |",
      "| --- | --- |",
      "| Nespresso | 38% |",
      "",
      "Here is how I'd lay the slides out:",
      "",
      "| Slide | Point |",
      "| --- | --- |",
      "| 2 | The market |",
      "",
      "That puts the pods at about €1.6B of the total. Let me know what to change.",
    ].join("\n");
    // Moe's calculation: the uncited sentence stating its result is material, as the figure check accepts it.
    const kept = citedOnly(md, calcRecords("€1.9B × 84% = €1.6B"));
    expect(kept).toContain("That puts the pods at about €1.6B of the total.");
    expect(citedOnly(md)).not.toContain("€1.6B");
    expect(kept).toContain("Shares by brand [1]:");
    expect(kept).toContain("| Nespresso | 38% |");
    expect(kept).not.toContain("| Slide | Point |");
    expect(kept).not.toContain("| 2 | The market |");
    expect(kept).not.toContain("lay the slides out");
    expect(kept).not.toContain("Let me know");
    expect(kept.split("\n").filter((l) => /^\s*\|?\s*-{2,}/.test(l))).toHaveLength(1);
    // A citation written after the full stop is its sentence's.
    expect(citedOnly("Three firms lead the market. [1] Want a table of them?")).toBe(
      "Three firms lead the market [1]."
    );
  });

  it("a change naming only a part of an answer reads material too", () => {
    expect(
      readsMaterial({
        slide: 2,
        change: "Use the brands part",
        from: { answerParts: [{ answer: 1, part: "Brands" }] },
      })
    ).toBe(true);
    expect(readsMaterial({ slide: 2, change: "Shorten the takeaway" })).toBe(false);
  });
});

describe("Phase 1 S2: a simpledoc part passes the same gate as an answer", () => {
  // A simpledoc as an analyst may leave it: Moe's filed, cited text, a sentence typed with no source, a figure edited
  // away from its source (the page says €2.49), a part with no source at all, and a Source the chat never read.
  const DOC = `# Coffee pods, Germany

For the category director.

## 1 · Market size

The German coffee pod market reached €1.9B in 2025 [1]. Private label holds 21% of pod sales, up from 17% in 2023.

| Brand | Share 2025 |
| --- | --- |
| Nespresso | 38% [1] |
| Private label | 21% [1] |

## 2 · Our view

We think the market keeps growing. Pods sell 40 million units a year.

## 3 · Pricing

Discounters sell private-label pods at €2.39 for ten [2]. The leading brand sells at €4.20 for ten [2].

## 4 · Outside view

Analysts expect 6% growth a year to 2030 [3]. Margins are thin.

## Sources

1. [Euromonitor: coffee pods in Germany 2025](https://example.com/euromonitor)
2. [Retail price check, May 2025](https://www.example.com/prices/)
3. [An analyst's note](https://example.com/analyst-note)
`;
  const doc = (over: Partial<DeckSources> = {}) => sources({ report: snapshotOf(DOC), ...over });
  const part = (title: string, src = doc()) =>
    deckMaterial(src, [{ title, from: { parts: [title] } }], "Coffee pods");
  const textOf = (read: ReturnType<typeof deckMaterial>) => read.facts.sources[0]?.text ?? "";

  it("an uncited sentence in a part goes; its cited sentence stays", () => {
    const read = part("Market size");
    expect(read.rows[0]).toMatchObject({ sources: ["R1"], flag: null });
    // The answers named none: the simpledoc's Sources keep their own numbers.
    expect(textOf(read)).toContain("The German coffee pod market reached €1.9B in 2025 [1].");
    expect(textOf(read)).not.toContain("up from 17%");
    expect(textOf(read)).not.toContain("Private label holds");
  });

  it("a figure edited away from its cited source's ledger goes; the page is found by its URL however it is written", () => {
    const text = textOf(part("Pricing"));
    expect(text).not.toContain("€2.39");
    expect(text).toContain("The leading brand sells at €4.20 for ten [2].");
    // With no source at that page in this chat the figure is not checked: it stays, as an answer's would.
    const unread = part("Pricing", doc({ sessionSources: DECK_SOURCES.slice(0, 1) }));
    expect(textOf(unread)).toContain("€2.39 for ten [2]");
  });

  it("a cited figure stays, and its slide's source line names the simpledoc's Source", () => {
    const read = part("Market size");
    const facts = readFacts(read.facts);
    const market = [...facts.figures.values()].find((f) => f.written === "€1.9B")!;
    expect(market.cites).toEqual([1]);
    const line = layoutContext(facts, { section: "", page: 2, summary: false }).sourceFor([
      market.key,
    ]);
    expect(line).toContain("Euromonitor");
  });

  it("a part whose sources have no ledger keeps its cited figures: only the cited-only rule applies", () => {
    const read = part("Outside view");
    expect(read.rows[0]!.flag).toBeNull();
    expect(textOf(read)).toContain("Analysts expect 6% growth a year to 2030 [3].");
    expect(textOf(read)).not.toContain("Margins are thin");
  });

  it("a cited table stays whole, and code charts it", () => {
    const read = part("Market size");
    expect(textOf(read)).toContain("| Nespresso | 38% [1] |");
    expect(textOf(read)).toContain("| Private label | 21% [1] |");
    const facts = readFacts(read.facts);
    const table = facts.items.find((i) => i.id === "R1.t1")!;
    // make.ts charts a table in code only when a cell is cited.
    expect(table.refs.some((r) => facts.figures.get(r)?.cites.length)).toBe(true);
    const chart = chartFromTable(facts, "R1.t1");
    expect(chart.ok).toBe(true);
  });

  it("a part the gate leaves empty is flagged with that reason, on the outline card and the change card", () => {
    const read = part("Our view");
    expect(read.rows[0]!.sources).toEqual([]);
    expect(read.rows[0]!.flag).toBe(
      "No sources behind simpledoc part “Our view” yet, so none of it can reach a slide: remove it, or ask Moe to source it."
    );
    expect(read.facts.sources).toEqual([]);
    // An empty part ("To come") and a missing one still say they are not there.
    const both = deckMaterial(
      doc(),
      [{ title: "Two", from: { parts: ["Our view", "90-day decisions"] } }],
      "Coffee pods"
    );
    expect(both.rows[0]!.flag).toBe(
      "Nothing to draw on yet for simpledoc part “90-day decisions”: remove it, or ask Moe to write it. No sources behind simpledoc part “Our view” yet, so none of it can reach a slide: remove it, or ask Moe to source it."
    );
    const add = addMaterial(
      doc(),
      [{ kind: "add", slide: 3, change: "Our view on growth", from: { parts: ["Our view"] } }],
      "Coffee pods"
    );
    expect(add.rows.get(0)!.flag).toBe(
      "No sources behind simpledoc part “Our view” yet, so none of it can reach a slide: Moe sources it first."
    );
    // A new slide naming a sourced part reads only its cited content.
    const sourced = addMaterial(
      doc(),
      [{ kind: "add", slide: 3, change: "The market", from: { parts: ["Market size"] } }],
      "Coffee pods"
    );
    expect(sourced.rows.get(0)!.flag).toBeNull();
    expect(sourced.facts.sources[0]!.text).not.toContain("up from 17%");
  });

  it("a figure that is one of the chat's calculations counts in a part, with no answer named", () => {
    const messages = chatOf([
      {
        q: "How much of the market is pods?",
        a: [
          { type: "text", text: "Pods are about €1.6B of the market." },
          { type: "run_summary", summary: { calcs: ["€1.9B × 84% = €1.6B"] } },
        ],
      },
    ]);
    const md = DOC.replace(
      "Margins are thin.",
      "That puts the pods at about €1.6B of the total. Margins are thin."
    );
    const read = deckMaterial(
      sources({ messages, report: snapshotOf(md) }),
      [{ title: "Outside view", from: { parts: ["Outside view"] } }],
      "Coffee pods"
    );
    expect(textOf(read)).toContain("That puts the pods at about €1.6B of the total.");
    expect(textOf(read)).not.toContain("Margins are thin");
  });

  it("a fenced chart block in a part yields no figure refs, before the gate or after it", () => {
    const md = DOC.replace(
      "| Private label | 21% [1] |\n",
      '| Private label | 21% [1] |\n\n```chart\n{"tableId":null,"kind":"bar","title":"Shares 2025","labelCol":0,"valueCols":[1]}\n```\n'
    );
    const snap = snapshotOf(md);
    const brief = briefingOf(snap, { skipEmptyParts: true });
    const raw = factsFromBriefing({ ...brief, parts: brief.parts.slice(0, 1) });
    expect(raw.sources[0]!.text).toContain("```chart");
    const before = readFacts(raw);
    const fromFence = [...before.figures.values()].filter((f) =>
      /tableId|valueCols/.test(f.sentence)
    );
    expect(fromFence).toEqual([]);
    const after = part("Market size", doc({ report: snap }));
    expect(textOf(after)).not.toContain("```");
    expect(textOf(after)).not.toContain("tableId");
    expect(textOf(after)).toContain("| Nespresso | 38% [1] |");
    // A part of nothing but an uncited sentence and its chart has nothing sourced in it: flagged, not "words".
    const bare = snapshotOf(
      DOC.replace(
        "Pods sell 40 million units a year.",
        'Pods sell 40 million units a year.\n\n```chart\n{"tableId":null,"kind":"bar","title":"Units","labelCol":0,"valueCols":[1]}\n```'
      )
    );
    expect(part("Our view", doc({ report: bare })).rows[0]!.flag).toMatch(/^No sources behind/);
  });

  it("a chart block's own id is not read as a figure (the test above failed in about 1 run in 38: a random id read as 1m, 367)", () => {
    // The simpledoc gives every chart a random id of letters and digits, written into its fence's JSON.
    for (const cid of ["1m0l1gbphh", "367y6zeuf5", "3598ea6a4b"]) {
      const md = DOC.replace(
        "| Private label | 21% [1] |\n",
        `| Private label | 21% [1] |\n\n\`\`\`chart\n{"cid":"${cid}","tableId":null,"kind":"bar","title":"Shares 2025","labelCol":0,"valueCols":[1]}\n\`\`\`\n`
      );
      const brief = briefingOf(snapshotOf(md), { skipEmptyParts: true });
      expect(brief.parts[0]!.markdown).toContain(cid);
      const raw = factsFromBriefing({ ...brief, parts: brief.parts.slice(0, 1) });
      expect(raw.sources[0]!.text).toContain("```chart");
      expect(raw.sources[0]!.text).not.toContain(cid);
      const fromFence = [...readFacts(raw).figures.values()].filter((f) =>
        /tableId|valueCols/.test(f.sentence)
      );
      expect(fromFence).toEqual([]);
    }
  });

  it("pin (Phase 1 §2.10): a new slide naming a part of the answer still being written waits, and is flagged once stored without it", () => {
    const add = {
      kind: "add" as const,
      slide: 3,
      change: "The brands",
      from: { answerParts: [{ answer: 4, part: "Brands" }] },
    };
    const during = addMaterial(sources({ report: null, answerToCome: 4 }), [add], "Coffee pods");
    expect(during.rows.get(0)).toMatchObject({
      fromLabel: "From: this answer’s “Brands”",
      flag: null,
      sources: [],
    });
    expect(during.toCome).toBe(4);
    expect(during.chars.has(0)).toBe(false);
    // The turn ended with an answer that has no part headed "Brands": Start's read flags it.
    const stored = [
      ...DECK_CHAT,
      ...chatOf([
        { q: "And the brands?", a: [{ type: "text", text: "## Prices\n\nNo change." }] },
      ]).map((m) => ({ ...m, sequenceNum: m.sequenceNum + DECK_CHAT.length })),
    ];
    const after = addMaterial(sources({ messages: stored, report: null }), [add], "Coffee pods");
    expect(after.rows.get(0)!.flag).toBe(
      "Nothing to draw on yet for answer 4’s “Brands”: Moe writes it first."
    );
    expect(after.toCome).toBeNull();
  });
});

describe("cardStored", () => {
  it("is false while the turn that offered the card has not stored it, true once it has", () => {
    const before = chatOf([{ q: "Make slides", a: [] }]).slice(0, 1);
    expect(cardStored(before, "of1")).toBe(false);
    const after = chatOf([
      {
        q: "Make slides",
        a: [
          { type: "text", text: "Done." },
          { type: "file_offer", offerId: "of1" },
        ],
      },
    ]);
    expect(cardStored(after, "of1")).toBe(true);
    expect(cardStored(after, "of2")).toBe(false);
  });
});

/** 27 Nov: six decks made on live showed no source's date, and an upload named by its file name. */
describe("a deck's sources carry their dates and real titles", () => {
  const fetchedAt = new Date("2026-11-27T10:00:00Z");

  it("answer citations carry their row's date through sourceIds; an undated or crawl-dated row carries none", () => {
    const rows = [
      { ...DECK_SOURCES[0]!, publishedAt: new Date("2025-03-12T08:00:00Z"), fetchedAt },
      // Published "today": the crawl's date, not the page's.
      { ...DECK_SOURCES[1]!, publishedAt: new Date("2026-11-27T02:00:00Z"), fetchedAt },
    ];
    const read = deckMaterial(
      sources({ sessionSources: rows, report: null }),
      [{ title: "Prices", from: { answers: [1, 2] } }],
      "Coffee pods"
    );
    const byUrl = new Map(read.facts.citations!.map((c) => [c.url, c]));
    expect(byUrl.get("https://example.com/euromonitor")!.date).toBe("2025-03-12");
    expect(byUrl.get("https://example.com/prices")).not.toHaveProperty("date");
    // A deck from rows with no dates is read exactly as before.
    const before = deckMaterial(
      sources({ report: null }),
      [{ title: "Prices", from: { answers: [1, 2] } }],
      "Coffee pods"
    );
    expect(before.facts.citations!.every((c) => !("date" in c))).toBe(true);
  });

  it("a simpledoc's Source takes the date of the session row at its address", () => {
    const rows = [
      ...DECK_SOURCES,
      // The same page, its address written another way (normUrl), with a date.
      {
        sourceId: "s9",
        url: "https://www.example.com/Euromonitor/",
        title: "Euromonitor",
        publishedAt: new Date("2025-03-12T08:00:00Z"),
        fetchedAt,
      },
    ];
    const read = deckMaterial(
      sources({ sessionSources: rows }),
      [{ title: "Prices", from: { parts: ["Pricing"] } }],
      "Coffee pods"
    );
    const cites = read.facts.citations!;
    expect(cites.find((c) => c.title.startsWith("Euromonitor"))?.date).toBe("2025-03-12");
    expect(cites.find((c) => c.title.startsWith("Retail price"))).not.toHaveProperty("date");
  });

  const DOC = "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const UPLOAD = "agents_data_world_final_v3.pdf";
  const filesRead = (bodyText: string, name = UPLOAD) =>
    deckMaterial(
      sources({
        report: null,
        messages: chatOf([
          {
            q: "What does the paper say?",
            a: [
              { type: "text", text: "## The data world\n\nAgents need 4.2 billion records a day" },
              { type: "cite", sourceIds: ["d1"] },
              { type: "text", text: "." },
            ],
          },
        ]),
        sessionSources: [
          { sourceId: "d1", url: documentUrl(DOC), title: name, bodyText, readStatus: "full" },
        ],
        files: [{ documentId: DOC, name }],
      }),
      [
        { title: "The data world", from: { files: [name] } },
        { title: "What agents need", from: { answers: [1] } },
      ],
      "Agents"
    );

  it("an upload whose text opens '# Agents Need a Scalable Data World' is titled that way, not by its file name", () => {
    const read = filesRead(
      "# Agents Need a Scalable Data World\n\nAgents need 4.2 billion records a day."
    );
    const f1 = read.facts.sources.find((s) => s.id === "F1")!;
    expect(f1).toMatchObject({
      title: "Agents Need a Scalable Data World",
      publisher: "Agents Need a Scalable Data World",
      primary: true,
    });
    // An answer citing the same file names it the same way.
    expect(read.facts.citations!.map((c) => c.title)).toEqual([
      "Agents Need a Scalable Data World",
    ]);
  });

  it("an upload with no heading (a PDF's stored pages) keeps its name; a name's year stays after a heading", () => {
    const pdf = filesRead("Page 1: Agents need 4.2 billion records a day.");
    expect(pdf.facts.sources.find((s) => s.id === "F1")!.title).toBe(UPLOAD);
    expect(pdf.facts.citations![0]!.title).toBe(UPLOAD);
    // Too short, or not a document's name, keeps the name too.
    const draft = filesRead("# Draft\n\nAgents need 4.2 billion records a day.");
    expect(draft.facts.sources.find((s) => s.id === "F1")!.title).toBe(UPLOAD);
    const named = filesRead(
      "## Pump it down: why heat pump sales dropped\n\nAgents need 4.2 billion records a day.",
      "Pump it down_why sales dropped_EHPA 2025.pdf"
    );
    expect(named.facts.sources.find((s) => s.id === "F1")!.title).toBe(
      "Pump it down: why heat pump sales dropped (2025)"
    );
  });

  it("a heading that is no title (a contents page, a marking, one leading with a date) keeps the file's name", () => {
    const titleOf = (heading: string) =>
      filesRead(`${heading}\n\nAgents need 4.2 billion records a day.`).facts.sources.find(
        (s) => s.id === "F1"
      )!.title;
    for (const h of [
      "# Table of Contents",
      "## Contents of this report",
      "# Confidential: board pack for March",
      "# Draft agents data paper v3",
      "# 12 March 2025 board update on agents",
      "# 2025-03-12 notes on the data world",
      "# March 2025: agents need data",
      "# 3rd Nov board update on agents",
    ])
      expect(titleOf(h), h).toBe(UPLOAD);
    // A title with a year or a month word later in it is still a title.
    expect(titleOf("# Agents Need a Scalable Data World in 2025")).toBe(
      "Agents Need a Scalable Data World in 2025"
    );
    expect(titleOf("# Mayflower agents and the data world")).toBe(
      "Mayflower agents and the data world"
    );
  });
});
