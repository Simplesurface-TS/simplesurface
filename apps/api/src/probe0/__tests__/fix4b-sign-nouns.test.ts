// Fix 4b (CTPO 2026-09-25, from the 09-24 run's open items): sign nouns in English and French --
// "a decline/drop/fall/rise/increase/growth of X%", "une baisse/hausse/progression/diminution de X %"
// -- and the verb "baissent", from the language layer (lang.ts), never from bind.ts itself.
import { describe, expect, it } from "vitest";
import { loadPlanById, loadRegistryById } from "../plan.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { EN, FR } from "../lang.js";
import type { Passage, Source } from "../types.js";

const plan = loadPlanById("section-b");
const registry = loadRegistryById("section-b");
const retail2025 = plan.fields.find((f) => f.id === "market.segments:retail:change_2025")!;
const source: Source = {
  id: "S1",
  url: "https://example.fr/1",
  title: "",
  host: "example.fr",
  tier: 3,
  format: "html",
  exaPublished: null,
  textDate: null,
  pageDate: null,
  pageDateFrom: "none",
  chars: 0,
  readInFull: true,
  convention: "unknown",
  contentSha256: "",
  via: "lap1",
  readMs: 0,
  fetchedAt: "",
};

/** The one percentage candidate of `text`, bound and checked for the 2025 retail change field. */
function check(text: string) {
  const passage: Passage = {
    id: "S1-p1",
    sourceId: "S1",
    kind: "sentence",
    text,
    start: 0,
    end: text.length,
    locator: "paragraph 1",
  };
  const c = assembleCandidates(
    passage,
    text.includes(",8") ? "comma-decimal" : "dot-decimal",
    registry
  ).find((x) => x.bind.unit.token === "%")!;
  const r = checkCandidate(retail2025, c, c.bind, passage, source, registry, text);
  return {
    sign: c.bind.sign.state === "bound" ? c.bind.sign.dir : 0,
    measure: c.bind.measure.subType,
    outcome: r.outcome,
    value: r.convertedValue,
  };
}

describe("fix 4b: English sign nouns", () => {
  it.each([
    ["a decline of", -1, -1.8],
    ["a drop of", -1, -1.8],
    ["a fall of", -1, -1.8],
    ["a rise of", 1, 1.8],
    ["an increase of", 1, 1.8],
  ])("'%s 1.8%%' is a growth rate with its direction", (noun, sign, value) => {
    expect(check(`Sales of retail pharmacies in France showed ${noun} 1.8% in 2025.`)).toEqual({
      sign,
      measure: "growth",
      outcome: "confirmed",
      value,
    });
  });

  it("'growth of' is a growth rate with no direction of its own: its number keeps its written sign", () => {
    expect(check("Sales of retail pharmacies in France showed growth of 1.8% in 2025.")).toEqual({
      sign: 0,
      measure: "growth",
      outcome: "confirmed",
      value: 1.8,
    });
    expect(check("Sales of retail pharmacies in France showed growth of -1.8% in 2025.")).toEqual({
      sign: 0,
      measure: "growth",
      outcome: "confirmed",
      value: -1.8,
    });
  });

  it("binds only to the number the noun is joined to", () => {
    // "decline" is not joined to 1.8 here: the 1.8% is the increase.
    expect(
      check(
        "The decline in sales of retail pharmacies in France was offset by a 1.8% increase in 2025."
      )
    ).toMatchObject({ sign: 0, value: 1.8 });
  });

  it("agrees with a number's own sign, and disagrees with an opposite one", () => {
    expect(
      check("Sales of retail pharmacies in France showed a decline of -1.8% in 2025.")
    ).toMatchObject({ sign: -1, outcome: "confirmed", value: -1.8 });
    expect(
      check("Sales of retail pharmacies in France showed a rise of -1.8% in 2025.").outcome
    ).toBe("rejected");
  });
});

describe("fix 4b: French sign nouns and 'baissent'", () => {
  it.each([
    ["enregistre une baisse de", -1, -1.8],
    ["connaît une diminution de", -1, -1.8],
    ["enregistre une hausse de", 1, 1.8],
    ["affiche une progression de", 1, 1.8],
    ["baissent de", -1, -1.8],
  ])("'%s 1,8 %%' is a growth rate with its direction", (words, sign, value) => {
    expect(
      check(`En 2025, les ventes des pharmacies d'officine en France ${words} 1,8 %.`)
    ).toEqual({ sign, measure: "growth", outcome: "confirmed", value });
  });

  it("'baissent' is the verb baisser, not a level: every form of it is a down word", () => {
    const down = new RegExp(FR.signDown.source, "iu"); // the pack's own is global (stateful .test)
    for (const form of ["baisse", "baissent", "baissait", "baissaient", "baissé", "baissées"])
      expect(down.test(form), form).toBe(true);
    expect(down.test("baissier")).toBe(false); // "bearish" is not a fall
  });
});

describe("fix 4b: the words live in the language packs", () => {
  it("English and French each carry their own sign-noun patterns; French's nouns are its sign words", () => {
    expect(EN.signNounBefore!.down.test("a decline of ")).toBe(true);
    expect(EN.signNounBefore!.up.test("an increase of ")).toBe(true);
    expect(EN.signNounBefore!.up.test("growth of ")).toBe(false);
    expect(EN.growthBefore.test("growth of ")).toBe(true);
    expect(new RegExp(FR.signUp.source, "iu").test("une hausse")).toBe(true);
    expect(new RegExp(FR.signDown.source, "iu").test("une diminution")).toBe(true);
  });
});
