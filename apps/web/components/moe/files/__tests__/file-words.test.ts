import { describe, expect, it } from "vitest";
import { offerQuestionLine } from "../file-words";

describe("offerQuestionLine", () => {
  it("writes the reader line from the id, whatever label the offer stored", () => {
    for (const label of ["Who reads it", "For", "Who will read them?"]) {
      expect(
        offerQuestionLine({ id: "reader", label, options: ["Our lenders"], picked: "Our lenders" })
      ).toBe("For Our lenders");
    }
  });

  it("a real choice has no line, the reader included", () => {
    expect(
      offerQuestionLine({ id: "reader", label: "Who reads it", options: ["A", "B"], picked: "A" })
    ).toBeNull();
    expect(
      offerQuestionLine({ id: "look", label: "Look", options: ["Clean", "Bold"], picked: "Clean" })
    ).toBeNull();
  });

  it("any other one-option question reads label: option", () => {
    expect(
      offerQuestionLine({ id: "look", label: "Look", options: ["Clean"], picked: "Clean" })
    ).toBe("Look: Clean");
  });
});
