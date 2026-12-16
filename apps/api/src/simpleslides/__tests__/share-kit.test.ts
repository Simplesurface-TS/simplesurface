/**
 * What a share copy's kit carries (share-kit.ts kitForCopy): the facts the deck cites and what its pages print, never
 * the sharer's research. Proved on the battery deck, with the sharer's chat, an uncited source, an uploaded file and a
 * part of their simpledoc added to its kit.
 */
import { describe, expect, it } from "vitest";
import { simpleDeckEditable, type SimpleDeck } from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { kitBytes, rebuildDeck, type SlideKit } from "../deck.js";
import { deckReader } from "../../lib/library/reader.js";
import { deckWithoutKit, kitForCopy } from "../share-kit.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const QUESTION = "Should Northwind Capital buy the Ardent battery portfolio before the board vote?";
const ANSWER = "Confidential storyline: Ardent is undervalued by 31% against our internal model.";
const UNCITED =
  "Unrelated finding the deck never shows: hydrogen electrolysers reached 4.9 GW in 2024.";
const UPLOAD_PASSAGE =
  "Internal memo, not for circulation: the Ardent portfolio cleared 412 MW of interconnection in 2025 after the side letter.";
const DOC_PASSAGE =
  "Our private working notes: the committee's hurdle rate is 14% for storage assets in 2025, per the CFO.";

/** The battery kit as a chat-made deck holds it: the chat, a source no page cites, an upload, a part of a simpledoc. */
const FULL: SlideKit = {
  ...KIT,
  input: {
    ...KIT.input,
    question: QUESTION,
    answer: ANSWER,
    sources: [
      ...KIT.input.sources,
      { id: "S11", title: "Hydrogen outlook", url: "https://example.org/h2", text: UNCITED },
      { id: "F1", title: "ardent-memo.docx", text: UPLOAD_PASSAGE, primary: true },
      {
        id: "A1",
        title: "Working notes",
        url: "document://11111111-2222-3333-4444-555555555555",
        text: DOC_PASSAGE,
        publisher: "",
      },
    ],
  },
};

const facts = readFacts(FULL.input, FULL.look);
const refOf = (sourceId: string, value: number) => {
  const f = [...facts.figures.values()].find((x) => x.sourceId === sourceId && x.value === value);
  if (!f) throw new Error(`no ${value} in ${sourceId}`);
  return f.key;
};

/** The battery deck plus a page citing the upload and the simpledoc part, drawn with the full kit. */
function sharedDeck(): SimpleDeck {
  const mw = refOf("F1", 412);
  const rate = refOf("A1", 14);
  const written = batteryWritten({
    pages: 3,
    extra: [
      {
        id: "s_00000099",
        env: {
          title: "The portfolio's own numbers",
          html: `<p class="ss-lede">The portfolio cleared {${mw}} of interconnection.</p><p>The hurdle rate is {${rate}}.</p>`,
          facts: [
            { ref: mw, label: "Interconnection cleared", quote: UPLOAD_PASSAGE },
            { ref: rate, label: "Hurdle rate", quote: DOC_PASSAGE },
          ],
        },
        sources: ["F1", "A1"],
      },
    ],
  });
  return rebuildDeck({ ...written, kit: { sha: kitBytes(FULL).sha } }, FULL).deck;
}

describe("kitForCopy: a copy carries what the deck prints, never the sharer's research", () => {
  const deck = sharedDeck();
  const reasons: string[] = [];
  const out = kitForCopy(deck, FULL, (r) => reasons.push(r));

  it("makes a kit (the deck can still be changed)", () => {
    expect(reasons).toEqual([]);
    expect(out).not.toBeNull();
    expect(out!.deck.kit?.sha).toBe(kitBytes(out!.kit).sha);
  });

  it("none of the chat, the uncited source, the upload's passage or the simpledoc's words go with it", () => {
    const kitJson = JSON.stringify(out!.kit);
    const deckJson = JSON.stringify(out!.deck);
    for (const secret of [
      QUESTION,
      ANSWER,
      "Northwind",
      UNCITED,
      "hydrogen",
      UPLOAD_PASSAGE,
      "side letter",
      "Internal memo",
      DOC_PASSAGE,
      "committee's hurdle",
      "per the CFO",
      "11111111-2222-3333-4444-555555555555",
      "document://",
    ]) {
      expect(kitJson, secret).not.toContain(secret);
      expect(deckJson, secret).not.toContain(secret);
    }
    expect(out!.kit.input.question).toBeUndefined();
    expect(out!.kit.input.answer).toBeUndefined();
    expect(out!.kit.input.sources.map((s) => s.id)).not.toContain("S11");
    for (const s of out!.kit.input.sources) expect(s.figures).toBeUndefined();
  });

  it("the cited web facts go with it: value, title, address and the passage they were read from", () => {
    const s2 = out!.kit.input.sources.find((s) => s.id === "S2")!;
    expect(s2.url).toBe("https://www.mdpi.com/1996-1073/18/15/4174");
    expect(s2.title).toContain("Battery Energy Storage Systems");
    expect(s2.text).toContain("790 GW by 2030");
  });

  it("a copy that cut before cuts exactly as before (no lead on its figures-only lines)", () => {
    expect(out!.kit.input.sources.find((s) => s.id === "F1")!.text).toBe("412 MW.");
  });

  it("a cited upload keeps its figure and title, not its words", () => {
    const f1 = out!.kit.input.sources.find((s) => s.id === "F1")!;
    expect(f1.title).toBe("ardent-memo.docx");
    expect(f1.text).toContain("412 MW");
    expect(f1.url).toBeUndefined();
    // A part of the sharer's simpledoc: its figure, title and publisher, no words, no file id.
    const a1 = out!.kit.input.sources.find((s) => s.id === "A1")!;
    expect(a1.text).toContain("14%");
    expect(a1.title).toBe("Working notes");
    expect(a1.url).toBeUndefined();
  });

  it("the copy draws every page exactly as the shared deck does", () => {
    const again = rebuildDeck(out!.deck, out!.kit).deck;
    expect(again.slides.map((s) => s.html)).toEqual(deck.slides.map((s) => s.html));
    expect(out!.deck.slides.map((s) => s.html)).toEqual(deck.slides.map((s) => s.html));
  });

  it("no kit for a v1 deck or a deck that names a figure its kit does not hold", () => {
    expect(kitForCopy({ ...deck, v: 1 }, FULL)).toBeNull();
    const stray = JSON.parse(JSON.stringify(deck).replace(/S2:n1\b/, "S2:n99")) as SimpleDeck;
    const why: string[] = [];
    expect(kitForCopy(stray, FULL, (r) => why.push(r))).toBeNull();
    expect(why).toEqual(["the deck names S2:n99, which its kit does not hold"]);
  });

  it("with no kit, the copy keeps its pages and no source's words (every declared quote blanked)", () => {
    const bare = deckWithoutKit(deck);
    expect(bare.kit).toBeUndefined();
    expect(bare.slides.map((s) => s.html)).toEqual(deck.slides.map((s) => s.html));
    const json = JSON.stringify(bare);
    expect(json).not.toContain(UPLOAD_PASSAGE);
    expect(json).not.toContain(DOC_PASSAGE);
  });
});

/**
 * Walk 27 Nov: the Library's housing deck, made from Moe's answer, cites its parts (`P1`…, no address, deck-material.ts
 * answerPartSources). A copy carries such a source as figures-only lines, and a line that starts with a decimal
 * ("3.6 (1997) [1]; …") had it read as a section number: the figure was lost, the copy kept no kit, and a deck with no
 * kit can't be typed into (shared simpleDeckEditable). Publishing copies the deck once (the frozen snapshot), and the
 * reader's "Open your copy" copies that copy.
 */
describe("kitForCopy: a deck citing Moe's answer parts keeps its kit, copy after copy", () => {
  const PART =
    "House prices in England rose from 3.6 times earnings in 1997 to 7.6 times in 2023 [1]. Rents rose 9% in 2024 [2], and the median ratio reached 7.7 in 2024 [1].";
  const LONDON = "In London the ratio was 12.5 in 2024 [1], against 4.9 in the North East [1].";
  const MOE: SlideKit = {
    ...KIT,
    input: {
      ...KIT.input,
      sources: [
        ...KIT.input.sources,
        { id: "P1", title: "Affordability", text: PART, publisher: "" },
        { id: "P2", title: "Regions", text: LONDON, publisher: "" },
      ],
      citations: [
        {
          n: 1,
          title: "House price to workplace-based earnings ratio",
          url: "https://www.ons.gov.uk/x",
        },
        { n: 2, title: "Private rental prices" },
      ],
    },
  };
  const moeFacts = readFacts(MOE.input, MOE.look);
  const ref = (sourceId: string, value: number) =>
    [...moeFacts.figures.values()].find((f) => f.sourceId === sourceId && f.value === value)!.key;

  function moeDeck(): SimpleDeck {
    const written = batteryWritten({
      pages: 3,
      extra: [
        {
          id: "s_00000098",
          env: {
            title: "Prices outpaced earnings",
            html: `<p class="ss-lede">The ratio rose from {${ref("P1", 3.6)}} to {${ref("P1", 7.6)}}, and stood at {${ref("P1", 7.7)}}.</p>`,
            facts: [],
          },
          sources: ["P1"],
        },
        {
          id: "s_00000099",
          env: {
            title: "London is least affordable",
            html: `<p class="ss-lede">London {${ref("P2", 12.5)}} against {${ref("P2", 4.9)}}.</p>`,
            facts: [],
          },
          sources: ["P2"],
        },
      ],
    });
    return rebuildDeck({ ...written, kit: { sha: kitBytes(MOE).sha } }, MOE).deck;
  }
  const deck = moeDeck();
  const why: string[] = [];
  const snapshot = kitForCopy(deck, MOE, (r) => why.push(r));
  const readers = snapshot && kitForCopy(snapshot.deck, snapshot.kit, (r) => why.push(r));

  it("the published snapshot and the reader's copy of it each keep a kit, so the copy can be typed into", () => {
    expect(simpleDeckEditable(deck)).toBe(true);
    expect(why).toEqual([]);
    expect(snapshot).not.toBeNull();
    expect(readers).not.toBeNull();
    expect(simpleDeckEditable(snapshot!.deck)).toBe(true);
    expect(simpleDeckEditable(readers!.deck)).toBe(true);
  });

  it("each draws every page exactly as the deck does (its figures' refs renumbered in the cut kit)", () => {
    const drawn = (d: SimpleDeck) => d.slides.map((s) => s.html.replace(/P\d+:n\d+/g, "ref"));
    expect(drawn(rebuildDeck(snapshot!.deck, snapshot!.kit).deck)).toEqual(drawn(deck));
    expect(drawn(rebuildDeck(readers!.deck, readers!.kit).deck)).toEqual(drawn(deck));
  });

  it("carries the cited figures, never the answer's words", () => {
    for (const out of [snapshot!, readers!]) {
      const json = JSON.stringify(out.kit);
      expect(json).not.toContain("House prices in England rose");
      expect(json).not.toContain("In London the ratio was");
      expect(out.kit.input.sources.find((s) => s.id === "P2")!.text).toBe(
        "Figures: 12.5 (2024) [1]. 4.9 (2024) [1]."
      );
    }
  });
});

/** 27 Nov: a copy keeps each cited citation's published date, so a shared deck drawn again shows the same dates. */
describe("kitForCopy: a copy keeps its citations' dates", () => {
  const PART = "The median ratio reached 7.7 in 2024 [1]. Rents rose 9% in 2024 [2].";
  const DATED: SlideKit = {
    ...KIT,
    input: {
      ...KIT.input,
      sources: [
        ...KIT.input.sources,
        { id: "P1", title: "Affordability", text: PART, publisher: "" },
      ],
      citations: [
        {
          n: 1,
          title: "House price to workplace-based earnings ratio",
          url: "https://www.ons.gov.uk/x",
          date: "2025-03-24",
        },
        { n: 2, title: "Private rental prices", url: "https://www.ons.gov.uk/y", date: "2025" },
        // Not cited by any page: not carried.
        { n: 3, title: "Uncited", url: "https://www.ons.gov.uk/z", date: "2024-01-02" },
      ],
    },
  };
  const f = readFacts(DATED.input, DATED.look);
  const ref = (value: number) =>
    [...f.figures.values()].find((x) => x.sourceId === "P1" && x.value === value)!.key;
  const written = batteryWritten({
    pages: 3,
    extra: [
      {
        id: "s_00000098",
        env: {
          title: "Prices outpaced rents",
          html: `<p class="ss-lede">The ratio stood at {${ref(7.7)}} and rents rose {${ref(9)}}.</p>`,
          facts: [],
        },
        sources: ["P1"],
      },
    ],
  });
  const deck = rebuildDeck({ ...written, kit: { sha: kitBytes(DATED).sha } }, DATED).deck;
  const why: string[] = [];
  const copy = kitForCopy(deck, DATED, (r) => why.push(r));

  it("each cited citation keeps its date; the copy's pages show the same dates", () => {
    expect(why).toEqual([]);
    expect(copy!.kit.input.citations).toEqual([
      expect.objectContaining({ n: 1, date: "2025-03-24" }),
      expect.objectContaining({ n: 2, date: "2025" }),
    ]);
    const drawn = (d: SimpleDeck) => d.slides.map((s) => s.html.replace(/P\d+:n\d+/g, "ref"));
    const again = drawn(rebuildDeck(copy!.deck, copy!.kit).deck);
    expect(again).toEqual(drawn(deck));
    expect(again.join("")).toContain(
      "Sources: 5. House price to workplace-based earnings ratio, 2025. 6. Private rental prices, 2025."
    );
  });
});

/**
 * Staging 27 Nov, after #1327: republishing the Library's housing deck still kept no kit ("the cut kit draws slide …
 * differently", the cover). Shaped like that deck: three things the figures-only lines lost.
 *   - A page in words names its sources by its row's answer part, which no page cites a figure of: the copy dropped the
 *     part, so the page's foot went empty and the cover counted fewer sources.
 *   - A figure whose period only its sentence states ("over the sixteen years to 2015/16"): the line kept no period, so
 *     the page's declared period was "next to no" period in the copy and the figure was dropped from the page.
 *   - Two figures with their own marks on one line: each was read with both marks (another page's source in its foot,
 *     and the Library reader naming both sources for each figure).
 */
describe("kitForCopy: a deck on Moe's answer parts keeps its pages in words, its periods and each figure's own source", () => {
  const RENTS =
    "Median rents in the region rose 92% over the sixteen years to 2015/16, far ahead of pay (52%) and prices (38%) [1]. In the capital the price ratio was 12.5 in 2024 [2].";
  const PLANNING =
    "Planning rules limit the land made available for homes [3]. Land prices have risen faster than house prices [4].";
  const MOE: SlideKit = {
    ...KIT,
    input: {
      ...KIT.input,
      sources: [
        ...KIT.input.sources,
        { id: "P1", title: "Rents", text: RENTS, publisher: "" },
        { id: "P2", title: "Planning", text: PLANNING, publisher: "" },
      ],
      citations: [
        { n: 1, title: "Private rents and earnings", url: "https://example.org/rents" },
        { n: 2, title: "Regional price ratios", url: "https://example.org/ratios" },
        { n: 3, title: "Planning and land supply", url: "https://example.org/planning" },
        { n: 4, title: "Land and house prices", url: "https://example.org/land" },
      ],
    },
  };
  const moeFacts = readFacts(MOE.input, MOE.look);
  const ref = (value: number) =>
    [...moeFacts.figures.values()].find((f) => f.sourceId === "P1" && f.value === value)!.key;
  const SPAN = "sixteen years to 2015/16";

  function moeDeck(): SimpleDeck {
    const written = batteryWritten({
      pages: 3,
      extra: [
        {
          id: "s_00000097",
          env: {
            title: "Rents rose faster than pay",
            html: `<p class="ss-kicker">Over the ${SPAN}</p><p class="ss-lede">Rents rose {${ref(92)}}, pay {${ref(52)}} and prices {${ref(38)}}.</p>`,
            facts: [
              { ref: ref(92), label: "Growth in median rents", period: SPAN, unit: "%" },
              { ref: ref(52), label: "Growth in pay", period: SPAN, unit: "%" },
              { ref: ref(38), label: "Growth in prices", period: SPAN, unit: "%" },
            ],
          },
          sources: ["P1"],
        },
        {
          id: "s_00000098",
          env: {
            title: "The capital is least affordable",
            html: `<p class="ss-lede">Prices in the capital were {${ref(12.5)}} times earnings.</p>`,
            facts: [],
          },
          sources: ["P1"],
        },
        {
          id: "s_00000099",
          env: {
            title: "Planning is the binding constraint",
            html: '<p class="ss-lede">Planning limits the land for homes, and land prices outpace house prices.</p>',
            facts: [],
          },
          sources: ["P2"],
        },
      ],
    });
    return rebuildDeck({ ...written, kit: { sha: kitBytes(MOE).sha } }, MOE).deck;
  }
  const deck = moeDeck();
  const why: string[] = [];
  const snapshot = kitForCopy(deck, MOE, (r) => why.push(r));
  const readers = snapshot && kitForCopy(snapshot.deck, snapshot.kit, (r) => why.push(r));
  const drawn = (d: SimpleDeck) => d.slides.map((s) => s.html.replace(/P\d+:n\d+/g, "ref"));
  const page = (d: SimpleDeck, id: string) => d.slides.find((s) => s.id === id)!.html;

  it("the snapshot and the reader's copy of it each keep a kit", () => {
    expect(why).toEqual([]);
    expect(snapshot).not.toBeNull();
    expect(readers).not.toBeNull();
    expect(simpleDeckEditable(readers!.deck)).toBe(true);
  });

  it("each draws every page as the deck does: the cover's count, the page in words' foot, every figure", () => {
    // The deck as drawn has what the copy must keep.
    expect(page(deck, "s_00000099")).toContain("Planning and land supply");
    for (const v of ["92%", "52%", "38%"]) expect(page(deck, "s_00000097")).toContain(v);
    expect(page(deck, "s_00000098")).not.toContain("Private rents and earnings");
    for (const out of [snapshot!, readers!])
      expect(drawn(rebuildDeck(out.deck, out.kit).deck)).toEqual(drawn(deck));
  });

  it("the Library reader names each figure's own source, as for the deck", () => {
    const sources = (d: SimpleDeck, k: SlideKit) =>
      Object.values(deckReader(d, k).figures).map((f) => [f.value, f.sources.map((s) => s.name)]);
    for (const out of [snapshot!, readers!])
      expect(sources(out.deck, out.kit)).toEqual(sources(deck, MOE));
  });

  it("carries the figures, the pages' own periods and the part's citation marks, never the answer's words", () => {
    for (const out of [snapshot!, readers!]) {
      const json = JSON.stringify(out.kit);
      expect(json).not.toContain("Median rents in the region");
      expect(json).not.toContain("far ahead of pay");
      expect(json).not.toContain("Planning rules limit");
      expect(json).not.toContain("Land prices have risen");
      expect(out.kit.input.sources.find((s) => s.id === "P2")!.text).toBe("[3] [4].");
    }
    expect(snapshot!.kit.input.sources.find((s) => s.id === "P1")!.text).toMatch(
      /^Figures: 92% \(sixteen years to 2015\/16\) \[1\]\. /
    );
  });
});
