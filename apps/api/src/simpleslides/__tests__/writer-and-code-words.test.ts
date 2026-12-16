/**
 * Whose words are whose on a page (G1 moved these here from the 17 Nov defect tests): a noun after a figure is the
 * writer's and code takes out only its own words; a period is written once and a figure in one currency form; a hero's
 * unit wraps whole and the cover's foot sits under its meta rows; talk about the deck is a hint for the reviewer; the
 * facts' full ids never reach a page and a typed source line is the writer's to take out (code no longer deletes it);
 * the card's steps and the prompts' defaults the deck reads. No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, oneCurrency, withoutIds, type Envelope } from "../assemble.js";
import { coverPage, houseCss } from "../frame.js";
import { lookLines, lookReview } from "../look.js";
import { simpleslidesSteps } from "../make.js";
import { simpleslidesExpectedMs } from "../switch.js";
import { lookTimeMs } from "../look.js";
import { checkLines, planPrompt, writePrompt } from "../words.js";

const TEXT =
  "Manufacturers cut nearly 3,000 jobs in 2024. In 2023, 2.31 million heat pumps were sold in Europe. " +
  "The government will provide GBP 100m and an additional 300 planners. It funds GBP 7.39bn for 130,000 homes outside London. " +
  "Lithium carbonate rose from $8,200/ton in January 2021 to $89,500/ton in December 2022, then fell sharply. " +
  "Installed capacity reached 890 GW in 2024.";

function facts(): Facts {
  return readFacts({
    title: "Defects",
    sources: [
      { id: "A1", title: "Market", text: TEXT, publisher: "Agency" },
      {
        id: "P7",
        title: "Planning reform",
        text: "Local supply responds weakly to prices. The reforms will lift housebuilding to 1.5 million homes.",
        publisher: "Treasury",
      },
      { id: "P10", title: "Briefing", text: "The briefing sets out the plan.", publisher: "" },
    ],
  });
}

const refOf = (f: Facts, written: string): string => {
  const hit = [...f.figures.values()].find((x) => x.written === written);
  if (!hit)
    throw new Error(`no ${written}: ${[...f.figures.values()].map((x) => x.written).join(" | ")}`);
  return hit.key;
};

const page = (f: Facts, env: Partial<Envelope>, sources = ["A1"]) =>
  assemblePage(
    { title: "A title", label: "Label", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "A title", sources }
  );

/** What a reader sees: tags out, one space between words. */
const seen = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();

describe("a noun after a figure is the writer's; code takes out only its own words", () => {
  const f = facts();
  it.each([
    [
      "jobs",
      `Manufacturers cut nearly {${"3,000"}} jobs and reviewed investment plans.`,
      "Manufacturers cut nearly 3,000 jobs and reviewed investment plans.",
    ],
    [
      "heat pumps",
      `{${"2.31 million"}} heat pumps were sold.`,
      "2.31 million heat pumps were sold.",
    ],
    [
      "planners",
      `Provide {${"GBP 100m"}} and an additional {${"300"}} planners to strengthen teams.`,
      "Provide GBP 100m and an additional 300 planners to strengthen teams.",
    ],
    [
      "homes",
      `{${"GBP 7.39bn"}} for {${"130,000"}} homes outside London.`,
      "GBP 7.39bn for 130,000 homes outside London.",
    ],
  ])("%s: the noun stays", (_, written, shows) => {
    const html = `<p>${written.replace(/\{([^{}]+)\}/g, (_m, w: string) => `{${refOf(f, w)}}`)}</p>`;
    const p = page(f, { html });
    expect(seen(p.body)).toBe(shows);
    expect(p.failures.filter((x) => x.soft === "units")).toEqual([]);
  });

  it("code's own words typed beside a token still come out once (a unit, a currency, a scale)", () => {
    const p = page(f, {
      html: `<p>Capacity hit {${refOf(f, "890")}} GW, and {${refOf(f, "2.31 million")}} million heat pumps were sold.</p>`,
    });
    expect(seen(p.body)).toBe("Capacity hit 890 GW, and 2.31 million heat pumps were sold.");
  });

  it("WRITE says exactly which words are code's, and that the noun is the writer's", () => {
    const w = writePrompt();
    expect(w).toContain("Write the token only, never a unit");
    expect(w).toContain("Every other word after a figure is yours");
    expect(w).toContain('"cut nearly {A1:n2} jobs"');
    expect(w).toContain("code takes out only its own words, never yours");
  });
});

describe("a period is written once, and a figure in one currency form", () => {
  it("'in January 2021 to $89,500' is a date, then a figure (never the range '2021 to $89,500')", () => {
    const f = facts();
    expect([...f.figures.values()].map((x) => x.written)).toEqual(
      expect.arrayContaining(["$8,200", "$89,500"])
    );
    expect([...f.figures.values()].some((x) => /2021 to/.test(x.written))).toBe(false);
    const p = page(f, {
      html: `<p>Lithium carbonate rose from {${refOf(f, "$8,200")}}/ton in January 2021 to {${refOf(f, "$89,500")}}/ton in December 2022.</p>`,
    });
    expect(p.body.replace(/<[^>]+>/g, "")).toBe(
      // Each figure with the "$" its source wrote (20 Nov: the unit table's symbol, where no other dollar is in the deck).
      "Lithium carbonate rose from $8,200/ton in January 2021 to $89,500/ton in December 2022."
    );
  });

  it("a range keeps one currency form: the code at its start says it", () => {
    expect(oneCurrency("USD 5 to $7 billion")).toBe("USD 5 to 7 billion");
    expect(oneCurrency("USD 5–US$7")).toBe("USD 5–7");
    expect(oneCurrency("USD 5 to €7")).toBe("USD 5 to €7");
    expect(oneCurrency("21%")).toBe("21%");
  });
});

describe("nothing cut off: a hero's unit wraps below its figure; the cover's source line sits under its meta rows", () => {
  const css = houseCss(paletteOf("classic"));
  it("the hero value may wrap; its figure never breaks; its unit moves whole", () => {
    const rule = /\.ss-hero-value\{[^}]*\}/.exec(css)![0];
    expect(rule).not.toContain("nowrap");
    expect(css).toContain(".ss-hero-value .fig{white-space:nowrap}");
    expect(css).toContain(".ss-hero-value .ss-unit{display:inline-block}");
  });

  it("the cover's foot is in the side column's flow, after the meta rows, never laid over them", () => {
    expect(css).toMatch(/\.ss-cover-side \.ss-foot\{position:static/);
    const html = coverPage({
      title: "Deck",
      subtitleHtml: null,
      kicker: "For",
      date: "17 November 2026",
      source: "Sources: A; B.",
      meta: [{ label: "Sources", value: "22 cited" }],
    });
    expect(html.indexOf('class="ss-meta"')).toBeLessThan(html.indexOf('class="ss-foot"'));
  });
});

describe("review notes are instructions, never slide text", () => {
  it("a note about the data or another slide is a hint for the reviewer, never deleted by code", () => {
    const f = facts();
    const note =
      "Do not infer a capacity decline. The source does not date this snapshot or reconcile it with the prior slide's end-2024 baseline.";
    const p = page(f, {
      html: `<div class="ss-panel"><p class="ss-kicker">Cross-slide comparability</p><p>${note}</p></div>`,
    });
    expect(seen(p.body)).toContain("Do not infer a capacity decline.");
    const meta = p.failures.filter((x) => /talks about the deck/.test(x.text));
    expect(meta.length).toBeGreaterThan(0);
    expect(meta.every((x) => x.soft === "hint")).toBe(true);
  });

  it("the look never asks for a note, and the fixer is told the points are not words for the slide", () => {
    expect(lookReview()).toContain("never words for the slide");
    expect(lookReview()).toContain("never by a note");
    expect(lookLines().fix_lead).toContain("The points are for you, not the reader");
    expect(writePrompt()).toContain("The slide talks about its subject only");
  });

  it("LOOK_REVIEW's checklist: clipping, overlap, doubled words, a missing noun, ids and notes, empty areas, a repeated headline", () => {
    const r = lookReview();
    for (const s of [
      "cut off at an edge or clipped",
      "elements that overlap",
      "said twice",
      "missing the noun it counts",
      "internal ids",
      "large empty areas",
      "the same headline figure leading two or more slides",
    ])
      expect(r).toContain(s);
    expect(r).toMatch(/high = [^;]*text clipped or cut off, elements overlapping, words doubled/);
  });
});

describe("the facts' full ids never reach a page; a typed source line is the writer's to take out", () => {
  const f = facts();
  /** A full id of the facts: a paragraph or table ("P7.p1"), a figure ("A1:n4"). */
  const ID = /\b(?:A1|P7|P10)(?:\.[pt]\d+|:n\d+)\b/;
  const outside = (html: string) => seen(html.replace(/data-[a-z]+="[^"]*"/g, ""));

  it("full ids go; a source's bare id and a typed source line stay, and the writer hears of both", () => {
    const p = page(
      f,
      {
        label: "Policy ranking (P7)",
        title: "Planning reform targets supply (P7.p1)",
        html: [
          "<p>Local supply responds weakly to prices (P7.p1).</p>",
          "<p>The reforms act on supply, per the supplied ministerial briefing, P10.</p>",
          "<p>See A1:n4 and P7.t1 for detail.</p>",
          '<p class="ss-note">Source: Supplied planning-reform evidence (P7.p1), citing the December 2024 NPPF.</p>',
        ].join(""),
      },
      ["P7", "P10"]
    );
    for (const s of [p.body, p.titleHtml, p.label]) expect(outside(s)).not.toMatch(ID);
    expect(seen(p.body)).toContain("Local supply responds weakly to prices.");
    // A source's bare id is a word code cannot tell from a road, a grade or a scope (G1): it stays.
    expect(seen(p.body)).toContain("per the supplied ministerial briefing, P10.");
    expect(p.label).toBe("Policy ranking (P7)");
    // The typed source line stays on the page (code no longer deletes it, G1); the writer hears of it.
    expect(seen(p.body)).toContain(
      "Source: Supplied planning-reform evidence, citing the December 2024 NPPF."
    );
    expect(p.failures.some((x) => x.text === checkLines().source_line && x.soft === "words")).toBe(
      true
    );
    expect(checkLines().source_line).not.toMatch(/code took it out/);
    expect(p.failures.some((x) => /the facts' own ids/.test(x.text) && x.soft === "words")).toBe(
      true
    );
  });

  it("a page in words still has code's source line: the sources its row draws on", () => {
    const p = page(f, { html: "<p>Local supply responds weakly to prices.</p>" }, ["P7"]);
    expect(p.refs).toEqual([]);
    expect(p.source).toBe("Source: Treasury.");
  });

  it("a page in words from an answer part (no publisher) names the documents its row's figures cite", () => {
    const g = readFacts({
      title: "Housing",
      sources: [
        {
          id: "P7",
          title: "Planning reform",
          text: "Local supply responds weakly to prices [2]. The OBR expects housebuilding to reach 1.5 million homes [3].",
          publisher: "",
        },
        { id: "P8", title: "Notes", text: "Planning sets the pace of supply.", publisher: "" },
      ],
      citations: [
        {
          n: 2,
          title: "Housing supply and planning evidence review",
          url: "https://example.org/a",
        },
        { n: 3, title: "Economic and fiscal outlook", url: "https://example.org/b" },
      ],
    });
    const p = assemblePage(
      {
        title: "Planning is the constraint",
        label: "Policy",
        html: "<p>Supply responds weakly to prices.</p>",
      },
      { facts: g, palette: paletteOf("classic"), rowTitle: "T", sources: ["P7"] }
    );
    expect(p.source).toBe("Source: Economic and fiscal outlook.");
    // A row whose material holds no figure at all has nothing code can name: the foot stays empty (never the writer's).
    const q = assemblePage(
      { title: "Planning sets the pace", label: "Policy", html: "<p>Supply follows planning.</p>" },
      { facts: g, palette: paletteOf("classic"), rowTitle: "T", sources: ["P8"] }
    );
    expect(q.source).toBe("");
  });

  it("a road, a grade or a scope that looks like an id stays: only a full id goes", () => {
    expect(withoutIds("Traffic on the A1 road rose.", f).text).toBe("Traffic on the A1 road rose.");
    expect(withoutIds("Tokens {A1:n4} stay.", f).text).toBe("Tokens {A1:n4} stay.");
    expect(withoutIds("Supply is weak (P7.p1). ", f)).toEqual({
      text: "Supply is weak. ",
      cut: ["P7.p1"],
    });
    // A Scope 1 deck's "(S1)" when S1 is a source's id, and a bare id cited at a clause's end, are words (G1).
    const s1 = readFacts({
      title: "s",
      sources: [{ id: "S1", title: "x", publisher: "Retailer", text: "Emissions fell 12%." }],
    });
    expect(withoutIds("Scope 1 (S1) emissions fell.", s1)).toEqual({
      text: "Scope 1 (S1) emissions fell.",
      cut: [],
    });
    expect(withoutIds("per the briefing, P10.", f).text).toBe("per the briefing, P10.");
    // A bracketed list that holds a full id goes whole.
    expect(withoutIds("Supply is weak (P7, P10.p2).", f)).toEqual({
      text: "Supply is weak.",
      cut: ["P7, P10.p2"],
    });
  });

  it("WRITE and FACTS: never an id, never a source line", () => {
    expect(writePrompt()).toContain("Never write a source line or an id from the facts");
  });
});

describe("the card names the step and reads the deck's real time", () => {
  it("the steps: reading, planning, building, finishing (no review wording)", () => {
    expect(simpleslidesSteps()).toEqual([
      "Reading the sources",
      "Planning the slides",
      "Building the slides",
      "Finishing the slides",
    ]);
    expect(simpleslidesSteps().join(" ")).not.toMatch(/review|look|check/i);
  });

  it("an 11-slide deck is told 10 to 15 minutes, the finishing step's own time included (live 23 Nov: told 7, took 10 to 15)", () => {
    const told = simpleslidesExpectedMs(11, lookTimeMs()) / 60_000;
    expect(told).toBeGreaterThanOrEqual(10);
    expect(told).toBeLessThanOrEqual(15);
    // The writing alone is a time a slide; the finishing step is the time it is given, whatever the deck's size.
    expect(simpleslidesExpectedMs(11, 0)).toBeLessThan(simpleslidesExpectedMs(11, lookTimeMs()));
    expect(simpleslidesExpectedMs(26, lookTimeMs()) - simpleslidesExpectedMs(26, 0)).toBe(
      lookTimeMs()
    );
  });
});

describe("PLAN: answer first, action titles, one headline figure per slide", () => {
  it("says so", () => {
    const p = planPrompt();
    expect(p).toContain("The first slide after the cover states the answer to the brief");
    expect(p).toContain("Read in order, the claims alone tell the whole argument");
    expect(p).toContain("no two slides share a headline figure");
    expect(p).toContain("When the brief names a decision, frame the deck around it");
  });
});
