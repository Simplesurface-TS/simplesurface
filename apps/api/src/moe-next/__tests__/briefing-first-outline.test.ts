/**
 * Live walk 28 Nov, step C4: an open first outline's card in the briefing says the turn that researches it brings the
 * card back with make_file before it answers. Only a first outline's card says it; every other card is as before.
 */
import { describe, expect, it } from "vitest";
import { isOutlineSignOff, OUTLINE_SIGN_OFF } from "@simplesurface/shared";
import { openFirstOutline, openOffersBlock, type BriefingInput } from "../briefing.js";
import { openOfferLine } from "../../routes/moe/briefing.js";

const ID = "00000000-0000-4000-8000-000000000008";
const detail = (hints: Record<string, unknown>) => ({
  documentTitle: "European residential heat pump market to 2030",
  outline: [
    { id: "r1", title: "Europe's market is growing fast", from: {}, fromLabel: "" },
    { id: "r2", title: "Sales fell 23% in 2024", from: {}, fromLabel: "" },
  ],
  hints,
});
const input = (d: unknown): BriefingInput =>
  ({
    files: [],
    report: null,
    lastAddedTo: null,
    lastFiledAt: null,
    openOffers: [openOfferLine({ id: ID, format: "pptx", detail: d })],
  }) as unknown as BriefingInput;

describe("an open first outline in the briefing", () => {
  it("says the researching turn offers the card again, and is found by its id", () => {
    const d = detail({ firstOutline: true, reader: "Investors" });
    const block = openOffersBlock(input(d))!;
    expect(block).toContain("This is the first outline, not researched yet.");
    expect(block).toContain(`“${OUTLINE_SIGN_OFF}”`);
    expect(block).toMatch(/offer the card again in that same turn/);
    expect(openFirstOutline(input(d).openOffers)).toBe(ID);
  });

  it("a researched card, or a change card, says nothing of it", () => {
    for (const d of [
      detail({ reader: "Investors" }),
      detail({ firstOutline: true, edit: { fileId: ID, changes: [{ slide: 2, change: "x" }] } }),
    ]) {
      expect(openOffersBlock(input(d))!).not.toContain("first outline");
      expect(openFirstOutline(input(d).openOffers)).toBeNull();
    }
    expect(openFirstOutline(undefined)).toBeNull();
  });
});

describe("the sign-off message", () => {
  it("is the link's words, as sent or typed: any case, punctuation and quotes", () => {
    for (const m of [
      `${OUTLINE_SIGN_OFF}.`,
      "looks right, research it",
      "  Looks right research it!  ",
      "“Looks right, research it”",
    ])
      expect(isOutlineSignOff(m)).toBe(true);
  });

  it("is never found inside a longer message", () => {
    for (const m of [
      "Looks right, research it, but drop slide 3",
      "It looks right. Research it?" + " Also add the UK.",
      "",
    ])
      expect(isOutlineSignOff(m)).toBe(false);
  });
});
