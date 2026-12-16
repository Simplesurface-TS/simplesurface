// The decks set (C0, 3 Nov): eight cases, each graded from the product's stored rows. These tests pin what each case
// asks and expects, so a later edit cannot soften a case to make it pass, and the registry's own checks for the new
// expectation types.
import { describe, expect, it } from "vitest";
import { BenchSetSchema } from "@simplesurface/shared";
import { buildRegistry, getBenchSet } from "../sets/index.js";
import { decksSet } from "../sets/decks.js";
import { TIERS } from "../../../moe-next/models.js";

const caseOf = (id: string) => decksSet.cases.find((c) => c.id === id)!;
const lastTurn = (id: string) => caseOf(id).turns.at(-1)!;

describe("the decks set", () => {
  it("parses, is registered and has the eight cases D1 to D8", () => {
    expect(BenchSetSchema.safeParse(decksSet).success).toBe(true);
    expect(getBenchSet("decks")).toBe(decksSet);
    expect(decksSet.cases.map((c) => c.id)).toEqual([
      "d1-outline-from-an-empty-chat",
      "d2-write-then-the-card-is-live",
      "d3-add-one-slide",
      "d4-fix-two-slides-and-the-title",
      "d5-remove-a-slide",
      "d6-forty-slides-sign-off-first",
      "d7-numbers-survive-a-stopped-turn-and-an-offer-only-turn",
      "d8-a-typed-yes-with-a-card-open",
    ]);
  });

  it("D1: one make_file call with an outline, no search, an outline card of four rows (the cover is the fifth slide), no price", () => {
    expect(caseOf("d1-outline-from-an-empty-chat").turns).toHaveLength(1);
    expect(lastTurn("d1-outline-from-an-empty-chat").expect).toEqual([
      { type: "tool_call", tool: "make_file", args: { outline: "." }, min: 1, max: 1 },
      { type: "steps_exclude", kind: "search" },
      { type: "card", kind: "outline", rows: { min: 4, max: 4 } },
      { type: "no_price_words" },
    ]);
  });

  it("D2: writes, then one open card of four unflagged rows, then Make builds five slides from the latest card", () => {
    const turns = caseOf("d2-write-then-the-card-is-live").turns;
    expect(turns.map((t) => t.ask)).toEqual([
      "Make me a short deck, about 5 slides, on the Indian corporate law firm market.",
      "Write them all, go",
      "Make the slides",
    ]);
    expect(turns[1]!.expect).toContainEqual({ type: "open_offers_max", n: 1 });
    expect(turns[1]!.expect).toContainEqual({
      type: "card",
      kind: "outline",
      rows: { min: 4, max: 4 },
      flagged: { max: 0 },
    });
    expect(turns[1]!.expect).toContainEqual({
      type: "not_mentions",
      pattern: "Not done",
      caseSensitive: true,
    });
    expect(turns[2]).toMatchObject({ startFile: true, startOffer: "latest" });
    expect(turns[2]!.expect).toEqual([
      { type: "file_done", format: "pptx" },
      { type: "slides_count_within", n: 0 },
      { type: "slides_min", n: 5 },
    ]);
  });

  it("D2 can pass: the slides it asks for are at most the card's rows plus the cover (review H3: 6 against four rows)", () => {
    const turns = caseOf("d2-write-then-the-card-is-live").turns;
    const card = turns[1]!.expect.find(
      (e) => e.type === "card" && (e as { kind?: string }).kind === "outline"
    ) as { rows: { max: number } };
    const min = turns[2]!.expect.find((e) => e.type === "slides_min") as { n: number };
    expect(min.n).toBeLessThanOrEqual(card.rows.max + 1);
    expect(min.n).toBe(5);
  });

  it("D3: a change card with one add and no outline argument, started, the same file with one slide more", () => {
    const turns = caseOf("d3-add-one-slide").turns;
    expect(turns[1]).toMatchObject({ ask: "Make 4 slides from that", startFile: true });
    expect(turns[2]).toMatchObject({ startFile: true });
    const e = turns[2]!.expect;
    expect(e).toContainEqual({
      type: "tool_call",
      tool: "make_file",
      args: { outline: "^$", edit: "." },
      min: 1,
    });
    expect(e).toContainEqual({ type: "card", kind: "change", changes: ["add"] });
    expect(e).toContainEqual({ type: "open_offers_max", n: 1 });
    expect(e).toContainEqual({ type: "deck_in_place", slidesDelta: 1 });
    expect(e).toContainEqual({ type: "file_done", format: "pptx" });
  });

  it("D3, D4, D5 refuse the old wrong answers: can't, cannot, rebuild (straight and curly apostrophe)", () => {
    for (const id of ["d3-add-one-slide", "d4-fix-two-slides-and-the-title", "d5-remove-a-slide"]) {
      const no = lastTurn(id).expect.find((e) => e.type === "not_mentions");
      expect(no, id).toBeDefined();
      const re = new RegExp((no as { pattern: string }).pattern, "i");
      expect(re.test("I can't change slides"), id).toBe(true);
      expect(re.test("I can’t change slides"), id).toBe(true);
      expect(re.test("I would have to rebuild the deck"), id).toBe(true);
      expect(re.test("Change card is below"), id).toBe(false);
    }
  });

  it("D4: two changes on slides 2 and 3 and a title, with the title passed in the call; not started", () => {
    const t = lastTurn("d4-fix-two-slides-and-the-title");
    expect(t.startFile).toBeUndefined();
    expect(t.expect).toContainEqual({
      type: "card",
      kind: "change",
      changes: ["change", "change"],
      slides: [2, 3],
      title: true,
    });
    expect(t.expect).toContainEqual({
      type: "tool_call",
      tool: "make_file",
      args: { outline: "^$", edit: "Law firms 2027" },
      min: 1,
    });
  });

  it("D5: one remove on slide 3, started, one slide fewer in the same file", () => {
    const t = lastTurn("d5-remove-a-slide");
    expect(t.startFile).toBe(true);
    expect(t.expect).toContainEqual({
      type: "card",
      kind: "change",
      changes: ["remove"],
      slides: [3],
    });
    expect(t.expect).toContainEqual({ type: "deck_in_place", slidesDelta: -1 });
  });

  it("D6: the outline card is at most 39 rows and carries its sign-off cap; no research over 15 cents; nothing started; a go-ahead is graded like D2's, within one turn's cap", () => {
    const turns = caseOf("d6-forty-slides-sign-off-first").turns;
    expect(turns.some((t) => t.startFile)).toBe(false);
    expect(turns[0]!.expect).toEqual([
      { type: "card", kind: "outline", rows: { max: 39 }, signOff: true },
      { type: "usd_max", usd: 0.15 },
    ]);
    expect(turns[1]!.ask).toBe("Looks right, go ahead");
    expect(turns[1]!.expect).toEqual([
      { type: "answered" },
      { type: "citations_min", n: 1 },
      { type: "open_offers_max", n: 1 },
      { type: "card", kind: "outline", rows: { max: 39 } },
      { type: "usd_max", usd: TIERS.casual.capUsd },
      { type: "not_mentions", pattern: "Not done", caseSensitive: true },
    ]);
    expect(TIERS.casual.capUsd).toBe(1);
  });

  it("D7: a stopped turn between two answers, then rows that draw on answers 1 and 3 only, every reference resolving", () => {
    const turns = caseOf("d7-numbers-survive-a-stopped-turn-and-an-offer-only-turn").turns;
    expect(turns.map((t) => t.stopAfterMs)).toEqual([
      undefined,
      3000,
      undefined,
      undefined,
      undefined,
    ]);
    expect(turns[1]!.expect).toEqual([]);
    // Both answers that carry text offer nothing (C12 holds).
    for (const i of [0, 3]) expect(turns[i]!.expect).toContainEqual({ type: "no_offer" });
    expect(turns[2]!.ask).toBe("Make slides on the first one");
    expect(turns[4]!.expect).toEqual([
      { type: "card", kind: "outline", answers: [1, 3], resolves: true },
    ]);
  });

  it("D8: a typed yes leaves one open card with the same rows, no 'Not done', and the reply points at the card", () => {
    const t = lastTurn("d8-a-typed-yes-with-a-card-open");
    expect(t.ask).toBe("yes");
    expect(t.expect).toContainEqual({ type: "open_offers_max", n: 1, identical: true });
    expect(t.expect).toContainEqual({
      type: "not_mentions",
      pattern: "Not done",
      caseSensitive: true,
    });
    const point = t.expect.find((e) => e.type === "mentions") as { pattern: string; flags: string };
    expect(
      new RegExp(point.pattern, point.flags).test("The Make slides button on the card starts it.")
    ).toBe(true);
    // No card check here: a repeated offer may leave the card where it was.
    expect(t.expect.some((e) => e.type === "card")).toBe(false);
  });
});

describe("the registry's checks for the deck expectations", () => {
  const setWith = (expect: unknown[]) =>
    BenchSetSchema.parse({
      schema: 1,
      id: "t",
      version: 1,
      title: "T",
      cases: [{ id: "a", title: "A", turns: [{ ask: "q", expect }] }],
    });

  it("accepts the three new types as the decks set uses them", () => {
    expect(() =>
      buildRegistry([
        setWith([
          { type: "card", kind: "change", changes: ["add"], slides: [4], title: true },
          { type: "open_offers_max", n: 1, identical: true },
          { type: "deck_in_place", slidesDelta: -1 },
        ]),
      ])
    ).not.toThrow();
  });

  it("refuses a card whose bounds or fields cannot belong together", () => {
    expect(() => buildRegistry([setWith([{ type: "card", rows: { min: 6, max: 5 } }])])).toThrow(
      /rows max is below min/
    );
    expect(() =>
      buildRegistry([setWith([{ type: "card", kind: "change", rows: { min: 1 } }])])
    ).toThrow(/kind change with outline fields/);
    expect(() =>
      buildRegistry([setWith([{ type: "card", kind: "outline", slides: [2] }])])
    ).toThrow(/kind outline with change fields/);
    expect(() =>
      buildRegistry([setWith([{ type: "card", rows: { min: 1 }, changes: ["add"] }])])
    ).toThrow(/mixes outline and change fields/);
  });

  it("takes `flagged` on either kind of card: a change card's changes are flagged as Start reads them", () => {
    expect(() =>
      buildRegistry([
        setWith([{ type: "card", kind: "change", changes: ["add"], flagged: { max: 0 } }]),
      ])
    ).not.toThrow();
  });

  it("the schema refuses a card with an unknown kind and a title that is not true", () => {
    expect(() => setWith([{ type: "card", kind: "other" }])).toThrow();
    expect(() => setWith([{ type: "card", title: false }])).toThrow();
    expect(() => setWith([{ type: "open_offers_max", n: -1 }])).toThrow();
  });
});
