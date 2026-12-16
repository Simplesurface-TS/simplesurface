/** Wave 1.1, point 69: one number reader for Indian and Western writing. */
import { describe, expect, it } from "vitest";
import { parseNumber, readFigures, sameValue, scaleOf, NUMBER } from "../numbers.js";

const one = (t: string) => {
  const f = readFigures(t);
  expect(f).toHaveLength(1);
  return f[0]!;
};

describe("the number reader", () => {
  it("reads Indian and Western grouping as the same number (the PO's point 69 case)", () => {
    expect(one("11,49,307 users").value).toBe(1_149_307);
    expect(one("1,149,307 users").value).toBe(1_149_307);
    expect(sameValue(one("11,49,307"), one("1,149,307"))).toBe(true);
    expect(one("1,00,000").value).toBe(100_000);
    expect(one("12,34,56,789.5").value).toBe(123_456_789.5);
  });

  it("reads a thin or no-break space as grouping, and never a grouping that is neither", () => {
    expect(one("1\u202f149\u202f307").value).toBe(1_149_307);
    expect(one("1\u00a0149\u00a0307").value).toBe(1_149_307);
    expect(parseNumber("11,49,307")).toBe(1_149_307);
    expect(new RegExp(`^(?:${NUMBER})$`).test("10,20,30")).toBe(false);
  });

  it("reads lakh, crore, cr and lakh crore, with currency before or after", () => {
    expect(one("Rs 726 cr")).toMatchObject({ value: 7.26e9, shown: 726, scale: 1e7, unit: "₹" });
    expect(one("₹2 lakh crore").value).toBe(2e12);
    expect(one("5 lakhs").value).toBe(5e5);
    expect(one("7,258.4 INR million")).toMatchObject({ value: 7_258.4e6, unit: "₹", scale: 1e6 });
    expect(one("726 crore rupees")).toMatchObject({ value: 7.26e9, unit: "₹" });
    expect(one("≈Rs 726 cr")).toMatchObject({ qualifier: "about", qualifierText: "≈" });
  });

  it("ends a figure after its scale word and currency", () => {
    const t = "Market ≈Rs 726 cr in 2024";
    const f = one(t);
    expect(t.slice(f.start, f.end)).toBe("Rs 726 cr");
    const u = "Market 7,258.4 INR million today";
    const g = one(u);
    expect(u.slice(g.start, g.end)).toBe("7,258.4 INR million");
  });

  it("matches within the rounding the figure shows", () => {
    expect(sameValue(one("Rs 726 cr"), one("725.8 crore"))).toBe(true);
    expect(sameValue(one("7,258 million"), one("7,258.4 million"))).toBe(true);
    expect(sameValue(one("Rs 726 cr"), one("7,258.4 INR million"))).toBe(true);
    expect(sameValue(one("Rs 730 cr"), one("725.8 crore"))).toBe(false);
    expect(sameValue(one("45%"), one("$45"))).toBe(false);
  });

  it("leaves out years and small counts, unless every number is asked for", () => {
    expect(readFigures("in 2022, 3 firms")).toEqual([]);
    expect(readFigures("in 2022, 3 firms", { every: true }).map((f) => f.shown)).toEqual([2022, 3]);
  });

  it("knows the scale words", () => {
    expect(scaleOf("Crores")).toBe(1e7);
    expect(scaleOf("lakh  crore")).toBe(1e12);
    expect(scaleOf("dozen")).toBeNull();
  });
});

describe("a figure marked approximate (wave 1.2 A2)", () => {
  it("is rounded to its trailing zeros, at most 5% of it; a figure without '~' stays strict", () => {
    expect(one("a record ~58,000 in 2024").tolerance).toBe(500);
    expect(one("around 600,000 homes").tolerance).toBe(30_000);
    expect(one("~10% of sales").tolerance).toBe(0.5);
    expect(one("~2.5 billion").tolerance).toBeCloseTo(0.05e9);
    expect(sameValue(one("~58,000"), one("58,176 units"))).toBe(true);
    expect(sameValue(one("~125,000"), one("125,037 units"))).toBe(true);
    expect(sameValue(one("~10%"), one("14%"))).toBe(false);
    expect(sameValue(one("58,000"), one("58,176 units"))).toBe(false);
  });
});

describe("a rate is one figure (wave 1.2 A4)", () => {
  it("reads '95.15 INR/USD' and 'per dollar' whole, its unit the currency it counts", () => {
    expect(one("| 95.15 INR/USD |")).toMatchObject({
      raw: "95.15 INR/USD",
      value: 95.15,
      unit: "₹",
    });
    expect(one("at 95.15 rupees per dollar.").raw).toBe("95.15 rupees per dollar");
    expect(one("₹95.15/USD").raw).toBe("₹95.15/USD");
    expect(one("15 per cent")).toMatchObject({ raw: "15 per cent", unit: "%" });
    expect(one("$5 per month").raw).toBe("$5");
  });
});
