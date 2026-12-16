import { describe, expect, it } from "vitest";
import { buildRepickPrompt, promptReason } from "../pointer.js";
import { loadPlan } from "../plan.js";

// The meaning check's own words never reach a picker prompt: a misreading in its reason
// ("generics alone are 10.2 %", when 10,2 % was the off-patent brands) once steered the
// re-pick onto the very number it misread, and the check then passed its own suggestion.
describe("promptReason", () => {
  it("keeps the fact of a meaning-check verdict and drops its words", () => {
    expect(promptReason("meaning check: generics alone are 10.2 %")).toBe(
      "meaning check: not what the field measures"
    );
    expect(promptReason("meaning check unclear: scope unstated")).toBe(
      "meaning check unclear: not what the field measures"
    );
  });

  it("leaves code's own reasons as they are", () => {
    expect(promptReason("period: 2022 named, 2023 wanted")).toBe("period: 2022 named, 2023 wanted");
  });

  it("the re-pick prompt never carries the check's words", () => {
    const field = loadPlan().fields[0]!;
    const { user } = buildRepickPrompt(
      [{ field, reason: "meaning check: generics alone are 10.2 %" }],
      [],
      []
    );
    expect(user).not.toContain("10.2");
    expect(user).toContain("meaning check: not what the field measures");
  });
});
