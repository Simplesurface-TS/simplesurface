import { describe, expect, it } from "vitest";
import { fileJobRequestSchema, fileOfferSchema } from "./moe-lead.js";

/** Decks S5: a deck's look rides on the offer and the start body; both are optional (one look, no picker). */
describe("a deck's look on the offer and the start body", () => {
  const start = { offerId: "o1", answers: {} };
  it("the start body carries a look, and is the same without one", () => {
    expect(fileJobRequestSchema.parse({ ...start, look: "classic" }).look).toBe("classic");
    expect(fileJobRequestSchema.parse(start).look).toBeUndefined();
    expect(fileJobRequestSchema.safeParse({ ...start, look: "x".repeat(41) }).success).toBe(false);
  });
  it("the offer's shape names a look", () => {
    expect(fileOfferSchema.shape.look.safeParse("classic").success).toBe(true);
    expect(fileOfferSchema.shape.look.safeParse(undefined).success).toBe(true);
  });
});
