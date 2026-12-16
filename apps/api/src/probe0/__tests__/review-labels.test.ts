import { describe, expect, it } from "vitest";
import { describeField } from "../audit.js";
import { loadPlan, loadRegistry } from "../plan.js";

// The review page's field label names every currency the field accepts, so a gas value taken in
// USD/MMBtu (accepted, and stored in its own unit since F1) does not read as a mismatch against
// a label that only says EUR/MWh.
describe("review page field labels", () => {
  const plan = loadPlan();
  const byId = (id: string) => plan.fields.find((f) => f.id === id)!;

  it("names one unit per accepted currency", () => {
    expect(describeField(byId("market.energy:gas:Q2 2025"), loadRegistry())).toMatch(
      /, EUR\/MWh or USD\/MMBtu$/
    );
    expect(describeField(byId("market.energy:occ:Q2 2025"), loadRegistry())).toMatch(
      /, EUR\/t or USD\/t$/
    );
  });

  it("keeps a single unit when the field has no currency", () => {
    expect(describeField(byId("market.demand:demand:2021"), loadRegistry())).toBe(
      "Global containerboard demand, 2021, Mt"
    );
  });
});
