/**
 * Looks (S5): reading the looks the API and an offer give, with the fallbacks used until every stream has landed.
 */
import { describe, expect, it } from "vitest";
import type { FileOffer } from "@simplesurface/shared";
import {
  CLASSIC_LOOK,
  filterLooks,
  lookName,
  lookTags,
  offerLookSuggested,
  offerLooks,
  orderLooks,
  readLooks,
  type LookSummary,
} from "../looks";

const look = (id: string, over: Partial<LookSummary> = {}): LookSummary => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  when: "",
  tags: [],
  swatches: [],
  ...over,
});

describe("readLooks", () => {
  it("reads LookSummary[] and the older { looks: [{ id, name }] } alike, filling what is missing", () => {
    expect(readLooks([{ id: "a", name: "A", when: "w", tags: ["t"], swatches: ["#fff"] }])).toEqual(
      [{ id: "a", name: "A", when: "w", tags: ["t"], swatches: ["#fff"] }]
    );
    expect(readLooks({ looks: [{ id: "classic", name: "Classic" }] })).toEqual([CLASSIC_LOOK]);
  });

  it("drops what is not a look, repeats, and any swatch that isn't a plain colour", () => {
    expect(
      readLooks([
        null,
        { id: "", name: "x" },
        { id: "a", name: "A", swatches: ["#123456", "url(javascript:x)", "rgb(1, 2, 3)", 7] },
        { id: "a", name: "Again" },
      ])
    ).toEqual([look("a", { name: "A", swatches: ["#123456", "rgb(1, 2, 3)"] })]);
    expect(readLooks("nope")).toEqual([]);
    expect(readLooks(undefined)).toEqual([]);
  });

  it("keeps a draft marked", () => {
    expect(readLooks([{ id: "d", name: "D", draft: true }])[0]!.draft).toBe(true);
  });
});

describe("an offer's looks", () => {
  it("an offer with no looks stands for Classic alone; one with looks gives them and Moe's pick", () => {
    expect(offerLooks({} as FileOffer)).toEqual([CLASSIC_LOOK]);
    const o = { looks: [{ id: "a", name: "A" }], lookSuggested: "a" } as unknown as FileOffer;
    expect(offerLooks(o).map((l) => l.id)).toEqual(["a"]);
    expect(offerLookSuggested(o)).toBe("a");
    expect(offerLookSuggested({} as FileOffer)).toBeUndefined();
  });
});

describe("the gallery's order and filter", () => {
  const all = [
    look("classic", { tags: ["calm"], when: "Most decks" }),
    look("ledger", { tags: ["finance", "calm"], when: "Numbers first" }),
    look("monsoon", { tags: ["bold"], when: "Warm colours" }),
  ];

  it("Moe's pick first, then the current look, then the rest as listed", () => {
    expect(orderLooks(all, { current: "ledger", suggested: "monsoon" }).map((l) => l.id)).toEqual([
      "monsoon",
      "ledger",
      "classic",
    ]);
    expect(orderLooks(all, {}).map((l) => l.id)).toEqual(["classic", "ledger", "monsoon"]);
  });

  it("search matches every word in the name, the when line or a tag; a tag narrows", () => {
    expect(filterLooks(all, "numbers", null).map((l) => l.id)).toEqual(["ledger"]);
    expect(filterLooks(all, "warm bold", null).map((l) => l.id)).toEqual(["monsoon"]);
    expect(filterLooks(all, "", "calm").map((l) => l.id)).toEqual(["classic", "ledger"]);
    expect(filterLooks(all, "most", "finance")).toEqual([]);
    expect(lookTags(all)).toEqual(["calm", "finance", "bold"]);
  });

  it("a look's name, or its id made readable when it isn't listed", () => {
    expect(lookName(all, "ledger")).toBe("Ledger");
    expect(lookName(all, "bold-serif")).toBe("Bold serif");
  });
});
