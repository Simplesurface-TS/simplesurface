import { describe, expect, it } from "vitest";
import { deckOutlineRowSchema, fileJobRequestSchema, fileOfferSchema } from "./moe-lead.js";

/** Phase 1 S1: the new outline-row, offer and Start fields are all optional; stored shapes without them parse as before. */
describe("Phase 1 optional plan fields", () => {
  const row = { id: "r1", title: "T", from: { answers: [1] }, fromLabel: "From: answer 1" };

  it("a stored row without the new fields parses unchanged", () => {
    expect(deckOutlineRowSchema.parse(row)).toEqual(row);
  });
  it("a row may carry message, files, material and note", () => {
    const full = {
      ...row,
      from: { answers: [1], files: ["report.pdf"] },
      message: "ranking",
      material: { figures: 4, tables: 1, series: 1 },
      note: "The material has figures; the title names none.",
    };
    expect(deckOutlineRowSchema.parse(full)).toEqual(full);
  });
  it("rejects an unknown message, a negative count, an empty file name", () => {
    expect(deckOutlineRowSchema.safeParse({ ...row, message: "poetry" }).success).toBe(false);
    expect(
      deckOutlineRowSchema.safeParse({ ...row, material: { figures: -1, tables: 0, series: 0 } })
        .success
    ).toBe(false);
    expect(deckOutlineRowSchema.safeParse({ ...row, from: { files: [""] } }).success).toBe(false);
  });
  it("the offer and the Start body carry an optional thesis", () => {
    expect(fileOfferSchema.shape.thesis.safeParse(undefined).success).toBe(true);
    expect(fileOfferSchema.shape.thesis.safeParse("One answer").success).toBe(true);
    expect(fileOfferSchema.shape.thesis.safeParse("x".repeat(301)).success).toBe(false);
    const start = { offerId: "o1", answers: {} };
    expect(fileJobRequestSchema.parse(start).thesis).toBeUndefined();
    expect(fileJobRequestSchema.parse({ ...start, thesis: "One answer" }).thesis).toBe(
      "One answer"
    );
  });
});
