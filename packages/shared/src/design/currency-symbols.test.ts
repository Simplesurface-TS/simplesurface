/**
 * 20 Nov: slides read "GBP 7,500" and "GBP 205m" where the sources wrote "£7,500" and "£205m". A figure its source
 * wrote with a major currency's symbol is drawn with it, through the unit table (`rule:units`); a symbol two
 * currencies of one book share keeps the codes.
 */
import { afterEach, describe, expect, it } from "vitest";
import { numberBook, resolveNum, scopeOf, type EngineNumberIn } from "./index.js";
import {
  UNITS_DEFAULT,
  UNITS_KEY,
  __clearBenchTablesForTests,
  currencySymbols,
  unitOf,
  useBenchTable,
} from "../figures/index.js";

afterEach(() => __clearBenchTablesForTests());

const n = (id: string, written: string, value = 1): EngineNumberIn => ({
  fieldId: `s:${id}`,
  value,
  written,
});
const shown = (...written: string[]) => {
  const book = numberBook([{ sectionId: "s", numbers: written.map((w, i) => n(`n${i + 1}`, w)) }]);
  return written.map((_, i) => book.get(`s:n${i + 1}`)!.shown);
};

describe("a currency its source wrote with a symbol is drawn with it", () => {
  it("draws the 19 Nov figures as their sources wrote them", () => {
    expect(shown("£7,500", "£205m")).toEqual(["£7,500", "£205m"]);
    expect(shown("$4.2 billion", "€300 million", "₹7,258 crore")).toEqual([
      "$4.2 billion",
      "€300 million",
      "₹7,258 crore",
    ]);
    // A figure the cell reader takes no measure from ("+") is still its source's spelling.
    expect(shown("₹1,000+ crore", "₹1,600 crore")).toEqual(["₹1,000+ crore", "₹1,600 crore"]);
    // "US$" is the dollar's symbol with its country: one deck, one spelling of the symbol.
    expect(shown("US$780 million")).toEqual(["$780 million"]);
  });

  it("keeps a code its source wrote: code never swaps a source's spelling", () => {
    expect(shown("GBP 7,500", "USD 106.08 billion", "Rs. 500")).toEqual([
      "GBP 7,500",
      "USD 106.08 billion",
      "INR 500",
    ]);
    // A symbol and a code for one currency in one book: each as its source wrote it.
    expect(shown("£7,500", "GBP 205m")).toEqual(["£7,500", "GBP 205m"]);
  });

  it("keeps the codes where a symbol would not say which currency", () => {
    // "$" beside Canadian or Australian dollars.
    expect(shown("$4.2 billion", "CAD 1.1 billion")).toEqual([
      "USD 4.2 billion",
      "CAD 1.1 billion",
    ]);
    expect(shown("US$780 million", "AUD 90 million")).toEqual([
      "USD 780 million",
      "AUD 90 million",
    ]);
    // A different symbol is not in doubt.
    expect(shown("$4.2 billion", "£7,500", "CAD 5")).toEqual([
      "USD 4.2 billion",
      "£7,500",
      "CAD 5",
    ]);
  });

  it("a worked-out sum is written like its first input, symbol included", () => {
    const book = numberBook([
      { sectionId: "s", numbers: [n("n1", "£7,500", 7500), n("n2", "£2,500", 2500)] },
    ]);
    const sum = resolveNum({ calc: "sum", of: ["n1", "n2"] }, scopeOf(book, "s"));
    expect(sum.ok && sum.value.text).toBe("£10,000");
    expect(sum.ok && sum.value.measure).toMatchObject({ currency: "GBP" });
  });

  it("reads which currencies have a symbol from the unit table", () => {
    expect(unitOf("GBP")?.symbol).toBe("£");
    expect(unitOf("SEK") ?? null).toBeNull();
    expect([...currencySymbols(["GBP", "USD", "SEK"])]).toEqual([
      ["GBP", "£"],
      ["USD", "$"],
    ]);
    expect([...currencySymbols(["JPY", "CNY"])]).toEqual([]);
    // A bare "¥" a source wrote names no one currency: the yen keeps its code beside it.
    expect([...currencySymbols(["JPY", "¥"])]).toEqual([]);
    expect([...currencySymbols(["JPY"])]).toEqual([["JPY", "¥"]]);
    // The Bench takes the pound's symbol away: the code again.
    useBenchTable(UNITS_KEY, () => ({
      units: UNITS_DEFAULT.units.map(({ symbol: _symbol, ...u }) => u),
    }));
    expect(shown("£7,500")).toEqual(["GBP 7,500"]);
  });
});
