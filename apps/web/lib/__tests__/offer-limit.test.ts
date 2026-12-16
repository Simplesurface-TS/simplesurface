/**
 * "40 is the most in one set, so this offer is for 40." is true only while the card shows 40 slides: the 4 Nov walk
 * removed a row and the line stayed. It is shown from the count the card stands for now, as the sign-off is.
 */
import { describe, expect, it } from "vitest";
import type { FileOffer } from "@simplesurface/shared";
import { limitShown, type OfferEntry } from "@/lib/file-jobs-store";

const LINE = "40 is the most in one set, so this offer is for 40.";

const entry = (rows: number, kept?: number): OfferEntry => {
  const outline = Array.from({ length: rows }, (_, i) => ({
    id: `r${i + 1}`,
    title: `Row ${i + 1}`,
    from: { answers: [1] },
    fromLabel: "From: the answer “The market”",
  }));
  return {
    offer: {
      offerId: "00000000-0000-4000-8000-0000000000a1",
      format: "pptx",
      outline,
      limit: { text: LINE, slides: 40 },
    } as unknown as FileOffer,
    answers: {},
    ...(kept === undefined
      ? {}
      : { outline: outline.slice(0, kept).map((r) => ({ id: r.id, title: r.title })) }),
  };
};

describe("the offer's limit line", () => {
  it("shows while the card stands for the 40 slides it was cut to", () => {
    expect(limitShown(entry(39))).toBe(LINE);
  });

  it("goes once a row is removed", () => {
    expect(limitShown(entry(39, 38))).toBeNull();
  });

  it("an offer with no limit shows none", () => {
    expect(limitShown({ offer: null, answers: {} })).toBeNull();
  });
});
