/**
 * lib/deck-line.ts: which line a new deck card joins, and which open cards it leaves open (walk 26 Nov, defect 8). A
 * chat with one line behaves exactly as before: the newest open card is followed and every earlier one is replaced.
 */
import { describe, expect, it } from "vitest";
import {
  FIRST_LINE,
  lineKeep,
  lineOf,
  linePlace,
  overlap,
  subjectWords,
  type LineCard,
} from "../deck-line.js";

const card = (
  id: string,
  title: string | undefined,
  rows: string[],
  more: Partial<LineCard["detail"]> = {}
): LineCard => ({
  id,
  detail: {
    ...(title ? { title } : {}),
    outline: rows.map((t) => ({ title: t })),
    hints: { outline: rows.map((t) => ({ title: t, from: {} })) },
    ...more,
  },
});

const HEAT = card("heat", "UK residential heat pumps", ["Installs doubled", "Costs fell"]);

describe("subjectWords and overlap", () => {
  it("keeps the words that name a subject, plurals folded", () => {
    expect([...subjectWords("UK residential heat pumps")]).toEqual(["residential", "heat", "pump"]);
    expect([...subjectWords("The deck about slides")]).toEqual([]);
  });

  it("two decks on different subjects share nothing; the same subject shares its words", () => {
    expect(overlap(HEAT, { title: "Grid-scale battery storage", outline: [] })).toBe(0);
    expect(overlap(HEAT, { title: "Heat pumps for homes", outline: [] })).toBe(2);
    // A slide title the same counts even with no deck title to compare.
    expect(overlap(HEAT, { outline: [{ title: "Costs fell", from: {} }] })).toBe(1);
    // Nothing to compare: can't be told apart.
    expect(overlap(HEAT, { outline: [{ title: "Other", from: {} }] })).toBeNull();
  });
});

describe("linePlace", () => {
  it("no open card: no line to follow", () => {
    expect(linePlace([], { outline: [] })).toEqual({ apart: false });
  });

  it("one line: the newest open card, whatever the new card says (as before), unless it is a new deck apart", () => {
    const older = card("old", "UK residential heat pumps", ["A"]);
    const newer = card("new", "UK residential heat pumps", ["B"]);
    expect(linePlace([newer, older], { title: "Heat pumps", outline: [] }).follows?.id).toBe("new");
    // A researched card (not a first outline) on another subject still follows: the sign-off flow.
    expect(linePlace([HEAT], { title: "Battery storage", outline: [] })).toEqual({
      follows: HEAT,
      apart: false,
    });
  });

  it("review of #1310: only Moe's `another` makes a deck apart, never what a new outline says", () => {
    // A correction ("no, make it about battery storage instead"): a first outline sharing nothing with the open card
    // still follows it, so it replaces that card as before.
    expect(
      linePlace([HEAT], { title: "Battery storage", firstOutline: true, outline: [] })
    ).toEqual({ follows: HEAT, apart: false });
    expect(
      linePlace([HEAT], { title: "Heat pumps again", firstOutline: true, outline: [] }).apart
    ).toBe(false);
    expect(linePlace([HEAT], { firstOutline: true, outline: [] }).apart).toBe(false);
  });

  it("Moe's `another` always starts a line; a change card always follows the newest, as before", () => {
    expect(linePlace([HEAT], { another: true, title: "Heat pumps", outline: [] })).toEqual({
      apart: true,
    });
    const edit = { edit: { fileId: "f", changes: [] } };
    expect(linePlace([HEAT], edit).follows).toBe(HEAT);
  });

  it("decks apart: the open card of the same subject is followed, not the newest", () => {
    const heat = { ...HEAT, detail: { ...HEAT.detail, deckLine: "heat" } };
    const battery = card("bat", "Grid-scale battery storage", ["Batteries"], { deckLine: "bat" });
    expect(linePlace([battery, heat], { title: "UK heat pumps", outline: [] }).follows?.id).toBe(
      "heat"
    );
    expect(
      linePlace([battery, heat], { title: "Battery storage costs", outline: [] }).follows?.id
    ).toBe("bat");
    // Nothing matches: the newest, as before.
    expect(linePlace([battery, heat], { title: "Wind", outline: [] }).follows?.id).toBe("bat");
  });
});

describe("lineKeep", () => {
  it("one line: nothing stays open and no line is stored (as before)", () => {
    expect(lineKeep([HEAT], { follows: HEAT, apart: false }, "n", false)).toEqual({
      line: FIRST_LINE,
      keep: [],
    });
  });

  it("a deck apart keeps every open card and starts its own line", () => {
    expect(lineKeep([HEAT], { apart: true }, "n", false)).toEqual({ line: "n", keep: ["heat"] });
  });

  it("decks apart: a card replaces its own line only; a change card leaves every new-deck card open", () => {
    const heat = { ...HEAT, detail: { ...HEAT.detail, deckLine: "heat" } };
    const battery = card("bat", "Battery", ["B"], { deckLine: "bat" });
    const change = card("chg", undefined, [], {
      deckLine: "bat",
      hints: { edit: { fileId: "f", changes: [] } },
    });
    expect(lineKeep([battery, heat], { follows: heat, apart: false }, "n", false)).toEqual({
      line: "heat",
      keep: ["bat"],
    });
    expect(lineKeep([change, battery, heat], { follows: change, apart: false }, "n", true)).toEqual(
      { line: "bat", keep: ["bat", "heat"] }
    );
    expect(lineOf(heat)).toBe("heat");
    expect(lineOf(HEAT)).toBe(FIRST_LINE);
  });
});
