/**
 * fix-charter-r5: three of the four Charter defects of the 6 Dec walks, held.
 *   1. The rail printed the Bench's study question ("What is the answer, and what do you want from me?"), planner
 *      guidance and no words of the deck's: it names the page's section (or its label), on screen and in the PPTX.
 *   2. A foot's source line took a third line, which its two-line foot hid ("…calculated from these"): one long name
 *      is shortened until the line holds.
 *   4. The cover's agenda listed a section no page is about ("Competitive landscape" in a churn deck): a section the
 *      planner did not name is the example's, not the deck's, and is never listed.
 * The deck type is switched by `planned` below: the default type does not have the planner name sections.
 * No database, no browser, no model.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { SimpleDeck } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { rebuildDeck, withKitLook } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { allSections } from "../bench/catalogue.js";
import { lookRecord } from "../bench/looks.js";
import { footFor, footOf } from "../assemble.js";
import { FOOT_LINES, footSourceWidthOf } from "../frame.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

/** Whether the run's deck type has the planner name its rows' sections (the seeded default does not). */
let planned = false;
vi.mock("../bench/catalogue.js", async (orig) => {
  const real = await orig<typeof import("../bench/catalogue.js")>();
  return {
    ...real,
    resolveDeckType: (id: string | null | undefined) => {
      const d = real.resolveDeckType(id);
      return d ? { ...d, plan_sections: planned } : d;
    },
  };
});

const CHARTER = { ...KIT, look: "charter" };
const nul = async () => null;
const htmlOnly = {
  layout: nul as unknown as DeckPptxOptions["layout"],
  render: nul as unknown as DeckPptxOptions["render"],
  measure: nul as unknown as DeckPptxOptions["measure"],
};
const runsOf = (xml: string) => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]!.trim());
const labelOf = (html: string) =>
  /<span class="ss-lab"><span class="ss-n">\d+<\/span>([^<]*)</.exec(html)?.[1] ?? "";
const markOf = (html: string) =>
  /<span class="ss-rail-n">([^<]*)<\/span><p class="ss-rail-q">([^<]*)<\/p>/.exec(html)?.slice(1);
const contentsOf = (html: string) =>
  [
    ...(/<ol class="ss-contents[^"]*">(.*?)<\/ol>/.exec(html)?.[1] ?? "").matchAll(
      /<li>([^<]*)<\/li>/g
    ),
  ].map((m) => m[1]);

/** The battery deck with its five pages in two sections (`a` then `b`), as rows a planner or code gave them. */
function sectioned(a: string, b: string): SimpleDeck {
  const plain = batteryWritten();
  if (plain.plan?.v !== 2) throw new Error("not a plan v2");
  const rows = { ...plain.plan.rows };
  plain.slides
    .slice(1)
    .forEach((s, i) => (rows[s.id] = { ...rows[s.id]!, section: i < 2 ? a : b }));
  return { ...plain, plan: { ...plain.plan, rows } };
}

async function pptxSlides(deck: SimpleDeck): Promise<string[]> {
  const parts = unzipSync(new Uint8Array(await deckPptx(deck, { ...htmlOnly, kit: CHARTER })));
  return deck.slides.map((_s, i) => strFromU8(parts[`ppt/slides/slide${i + 1}.xml`]!));
}

beforeEach(() => {
  planned = false;
});

describe("the rail names the page's section, never the Bench's question (1)", () => {
  it("a planner's sections: each rail page headed by its section's numeral and name, on screen and in the PPTX", async () => {
    planned = true;
    const [a, b] = allSections();
    const { deck } = rebuildDeck(sectioned(a!.id, b!.id), CHARTER);
    const marks = deck.slides.slice(1, 6).map((s) => markOf(s.html));
    expect(marks).toEqual([
      ["I", a!.name],
      ["I", a!.name],
      ["II", b!.name],
      ["II", b!.name],
      ["II", b!.name],
    ]);
    const xml = await pptxSlides(deck);
    expect(runsOf(xml[1]!)).toContain(a!.name);
    expect(runsOf(xml[3]!)).toContain(b!.name);
    for (const [i, s] of deck.slides.entries()) {
      expect(s.html).not.toContain(a!.question);
      expect(s.html).not.toContain(b!.question);
      expect(xml[i]!).not.toContain(a!.question);
      expect(xml[i]!).not.toContain(b!.question);
    }
  });

  it("no question is printed anywhere in a deck, whichever sections its rows carry", () => {
    const questions = allSections().map((s) => s.question);
    for (const p of [false, true]) {
      planned = p;
      const [a, , c] = allSections();
      const { deck } = rebuildDeck(sectioned(a!.id, c!.id), CHARTER);
      for (const s of deck.slides) for (const q of questions) expect(s.html).not.toContain(q);
    }
  });

  it("the planner's sections in Roman figures in the PPTX too; a rail Style that sets no numeral keeps two digits", async () => {
    planned = true;
    const [a, b] = allSections();
    const { deck } = rebuildDeck(sectioned(a!.id, b!.id), CHARTER);
    const xml = await pptxSlides(deck);
    expect(runsOf(xml[1]!)).toContain("I");
    expect(runsOf(xml[3]!)).toContain("II");
    const rec = lookRecord("charter")!;
    const digits = { ...rec, kit: { ...rec.kit, rail_numeral: undefined } };
    const plain = rebuildDeck(sectioned(a!.id, b!.id), {
      ...KIT,
      look: "charter-digits",
      lookRecord: digits,
    }).deck;
    expect(plain.slides[1]!.html).toContain('<span class="ss-rail-n">01</span>');
  });

  it("sections code took from the examples: no section heads a rail, and every page keeps its rail on its label", () => {
    const [a, b] = allSections();
    const { deck } = rebuildDeck(sectioned(a!.id, b!.id), CHARTER);
    for (const s of deck.slides.slice(1, 6)) {
      expect(s.html).toContain("ss-form-rail");
      expect(s.html).not.toContain("ss-rail-mark");
      expect(labelOf(s.html)).not.toBe("");
    }
    // Seven labels: no list on the rail, and still no page falls back to the house frame.
    const base = batteryWritten();
    const plain = batteryWritten({
      extra: base.slides.slice(1, 3).map((s, i) => ({
        id: `s_000000${30 + i}`,
        env: s.env!,
        sources: [...s.row!.sources],
      })),
    });
    const seven = {
      ...plain,
      slides: plain.slides.map((s, i) =>
        s.env ? { ...s, env: { ...s.env, label: `Part ${"ABCDEFGHIJ"[i]}` } } : s
      ),
    };
    const drawn = rebuildDeck(seven, CHARTER).deck;
    expect(drawn.slides.length).toBeGreaterThanOrEqual(8);
    for (const s of drawn.slides.slice(1, 8)) {
      expect(s.html).toContain("ss-form-rail");
      expect(s.html).not.toContain("ss-nav");
    }
  });
});

describe("the cover's agenda lists the deck's own sections (4)", () => {
  it("lists a planner's sections, and never a section code took from an example", () => {
    const landscape = allSections().find((s) => s.id === "landscape")!;
    const [a] = allSections();
    // The churn walk: the pages' rows carry the landscape section because a page adapted the ranked-bars example.
    planned = false;
    const borrowed = rebuildDeck(sectioned(a!.id, landscape.id), CHARTER).deck;
    const listed = contentsOf(borrowed.slides[0]!.html);
    expect(listed).not.toContain(landscape.name);
    expect(listed).not.toContain(a!.name);
    expect(listed).toEqual(borrowed.slides.slice(1, 6).map((s) => labelOf(s.html)));
    // The same rows from a planner that names its sections: they are the deck's.
    planned = true;
    const named = rebuildDeck(sectioned(a!.id, landscape.id), CHARTER).deck;
    expect(contentsOf(named.slides[0]!.html)).toEqual([a!.name, landscape.name]);
    // The rail's list is the cover's, either way.
    const nav = (html: string) =>
      [...html.matchAll(/<span class="ss-nav-i[^"]*">([^<]+)</g)].map((m) => m[1]);
    expect(nav(borrowed.slides[1]!.html)).toEqual(listed);
    expect(nav(named.slides[1]!.html)).toEqual([a!.name, landscape.name]);
  });
});

describe("a foot's source line holds in its lines (2)", () => {
  const long =
    "Battery Energy Storage Systems: Energy Market Review, Challenges, and Opportunities in Frequency Control and Grid Balancing in Great Britain 2025, with an annex on the National Energy System Operator balancing mechanism data and the capacity market auction results for every delivery year";
  const rail = { width: footSourceWidthOf({ frame: "rail", side: "left" }), lines: FOOT_LINES };

  it("one long name and the calculated-figures line: the name is shortened, the line kept whole to its end", () => {
    const f = withKitLook(CHARTER, () => footOf([long], true, rail));
    expect(f.lines).toBeLessThanOrEqual(FOOT_LINES);
    expect(f.line).toMatch(/^Source: Battery Energy Storage Systems.*…/);
    expect(f.line).toMatch(/calculated from these figures\.$/);
    // Two names: one named, the other "+1 more", and the one shortened as it must be.
    const two = withKitLook(CHARTER, () => footOf([long, `${long} (second edition)`], true, rail));
    expect(two.lines).toBeLessThanOrEqual(FOOT_LINES);
    expect(two.line).toContain("+1 more");
  });

  it("a short line is as before, and a numbered foot holds too", () => {
    expect(withKitLook(CHARTER, () => footOf(["Ofgem"], true, rail)).line).toMatch(
      /^Source: Ofgem\. /
    );
    const ref = { key: "k", name: long, date: "2025-03-01" } as never;
    const f = withKitLook(CHARTER, () => footFor([ref], true, new Map([["k", 1]]), rail));
    expect(f.lines).toBeLessThanOrEqual(FOOT_LINES);
  });
});
