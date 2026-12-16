/**
 * 3.5.11 Name the deck: a new deck nothing else names is named from its storyline (lib/deck-name.ts), never a
 * placeholder.
 */
import { describe, expect, it } from "vitest";
import { STORYLINE_NAME_CHARS, nameFromSentence, storylineName } from "../deck-name.js";

describe("nameFromSentence", () => {
  it("takes the first clause when it says enough, without a closing full stop", () => {
    expect(
      nameFromSentence("Heat pumps double by 2030 — driven by subsidies and gas prices.")
    ).toBe("Heat pumps double by 2030");
    expect(nameFromSentence("Inference spend overtakes training: the 2027 market.")).toBe(
      "Inference spend overtakes training"
    );
    expect(nameFromSentence("EV sales in India grew 40% in FY25.")).toBe(
      "EV sales in India grew 40% in FY25"
    );
  });

  it("keeps a year range's dash, and a short first clause with the rest", () => {
    expect(nameFromSentence("European heat pumps 2025–2030")).toBe("European heat pumps 2025–2030");
    expect(nameFromSentence("In short: margins fall as volumes rise")).toBe(
      "In short: margins fall as volumes rise"
    );
  });

  it("cuts a long sentence on a word, to a name's length", () => {
    const long =
      "Battery storage installations across Southern Europe accelerate sharply as grid operators pay for flexibility and solar curtailment grows";
    const name = nameFromSentence(long)!;
    expect(name.length).toBeLessThanOrEqual(STORYLINE_NAME_CHARS);
    expect(long.startsWith(name)).toBe(true);
    expect(long[name.length]).toBe(" ");
  });

  it("is null for nothing", () => {
    expect(nameFromSentence("")).toBeNull();
    expect(nameFromSentence("  ")).toBeNull();
    expect(nameFromSentence(undefined)).toBeNull();
  });
});

describe("storylineName", () => {
  it("names the deck from its one sentence, else its first slide's title", () => {
    expect(
      storylineName({
        thesis: "Solar is now the cheapest new power in India.",
        outline: [{ title: "Tariffs fell 80% since 2012" }],
      })
    ).toBe("Solar is now the cheapest new power in India");
    expect(
      storylineName({ outline: [{ title: "" }, { title: "Tariffs fell 80% since 2012" }] })
    ).toBe("Tariffs fell 80% since 2012");
  });

  it("is null when the deck has no storyline yet", () => {
    expect(storylineName(undefined)).toBeNull();
    expect(storylineName({ thesis: " ", outline: [] })).toBeNull();
  });
});
