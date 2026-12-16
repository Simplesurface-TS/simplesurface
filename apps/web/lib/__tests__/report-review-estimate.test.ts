import { describe, expect, it } from "vitest";
import { reviewEstimateLine } from "../report-review";

describe("reviewEstimateLine — the review's cost in US dollars", () => {
  it("reads cents under a dollar and dollars from one, never credits", () => {
    expect(reviewEstimateLine({ slides: 12, slidesToResearch: 4, credits: 3, minutes: 2.6 })).toBe(
      "4 of 12 slides to check · about 30¢ · about 3 min"
    );
    const line = reviewEstimateLine({ slides: 40, slidesToResearch: 31, credits: 48, minutes: 9 });
    expect(line).toBe("31 of 40 slides to check · about $4.80 · about 9 min");
    expect(line).not.toMatch(/credit/i);
  });

  it("never reads 0¢ or 0 min for a review that costs something", () => {
    expect(
      reviewEstimateLine({ slides: 1, slidesToResearch: 1, credits: 0.02, minutes: 0.2 })
    ).toBe("1 of 1 slides to check · about <1¢ · about 1 min");
  });
});
