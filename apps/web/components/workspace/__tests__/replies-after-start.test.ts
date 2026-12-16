import { describe, expect, it } from "vitest";
import { offerStartedIn } from "../replies-after-start";

describe("Reply with chips after the card's Make (walk 11 Nov)", () => {
  const jobs = new Map([["offer-started", "job-1"]]);
  const jobOfOffer = (id: string) => jobs.get(id) ?? null;

  it("go once the card under the same answer has started its job", () => {
    expect(offerStartedIn({ fileOfferIds: ["offer-started"] }, jobOfOffer)).toBe(true);
    // A pointer to an earlier answer's card counts too: the card shown under this answer was started.
    expect(offerStartedIn({ offerPointerIds: ["offer-started"] }, jobOfOffer)).toBe(true);
  });

  it("stay while the card is still open, and under an answer with no card", () => {
    expect(offerStartedIn({ fileOfferIds: ["offer-open"] }, jobOfOffer)).toBe(false);
    expect(offerStartedIn({}, jobOfOffer)).toBe(false);
  });
});
