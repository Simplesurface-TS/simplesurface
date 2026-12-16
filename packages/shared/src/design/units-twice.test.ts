import { describe, expect, it } from "vitest";
import { doubledUnits, numberBook, plainOf, Resolver, scopeOf } from "./index.js";

const book = numberBook([
  {
    sectionId: "s",
    numbers: [
      { fieldId: "s:n1", value: 86.2, written: "86.2%" },
      { fieldId: "s:n2", value: 4.2e9, written: "$4.2 billion" },
      { fieldId: "s:n3", value: 17e6, written: "17 million" },
      { fieldId: "s:n4", value: 5e9, written: "₹500 crore" },
      { fieldId: "s:n5", value: 2e9, written: "INR 200 crore" },
    ],
  },
]);
const text = (raw: string) => {
  const r = new Resolver({ section: "s", scope: scopeOf(book, "s"), tables: [] });
  return plainOf(r.text(raw, "Headline"));
};

describe("a ref's own unit is never printed twice (proof s7: 86.2%%)", () => {
  it("drops the unit the words repeat after or before a ref", () => {
    expect(text("Sales share reached {n1}% in 2024")).toBe("Sales share reached 86.2% in 2024");
    expect(text("reached {n1} per cent")).toBe("reached 86.2%");
    // The figure is drawn with the "$" its source wrote: one currency, said once, as a symbol or as its code.
    expect(text("worth ${n2} now")).toBe("worth $4.2 billion now");
    expect(text("worth USD {n2} now")).toBe("worth $4.2 billion now");
    expect(text("sold {n3} million cars")).toBe("sold 17 million cars");
    // A unit that is the words' own stays.
    expect(text("{n3} cars, or {n1} of sales")).toBe("17 million cars, or 86.2% of sales");
  });

  it("a word that only ends like a currency marker keeps its letters", () => {
    // "Rs" and "INR" are markers only as words of their own: "investors" lost its "rs" before a rupee figure.
    expect(text("Raised from investors {n4}")).toBe("Raised from investors ₹500 crore");
    expect(text("Paid to farmers {n5}")).toBe("Paid to farmers INR 200 crore");
    expect(text("Raised Rs {n4}")).toBe("Raised ₹500 crore");
    expect(text("Raised INR {n4}")).toBe("Raised ₹500 crore");
  });

  it("the doubled-unit check finds what is left", () => {
    expect(doubledUnits("reads 86.2%% and $$4 and 3 million million")).toEqual([
      "%%",
      "$$",
      "million million",
    ]);
    expect(doubledUnits("86.2% and $4 million")).toEqual([]);
  });
});
