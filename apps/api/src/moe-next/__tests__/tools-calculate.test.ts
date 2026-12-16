/** Wave 1.1, point 26: calculate owns units and scale; code states the result from its parts. */
import { describe, expect, it } from "vitest";
import { runTool, type ToolCtx } from "../tools.js";
import { addPassage, newEvidence, resolveCitation, webSource } from "../evidence.js";
import { convertUnit, readUnit } from "../numbers.js";
import { extractClaims } from "../cite.js";

/** A turn's tools; `passages` are what Moe read, on one page (S1.1, S1.2 ...). */
function ctx(...passages: string[]): ToolCtx & { steps: string[] } {
  const steps: string[] = [];
  const ev = newEvidence();
  if (passages.length) {
    const page = webSource(ev, {
      url: "https://www.mordorintelligence.com/india",
      title: "Mordor",
    });
    for (const t of passages) addPassage(ev, page, t);
  }
  return {
    ev,
    spend: () => {},
    budget: { searches: 4, reads: 4 },
    used: { searches: 0, reads: 0 },
    activity: (a) => steps.push(a.text),
    steps,
  };
}
const calc = async (c: ToolCtx, args: Record<string, string>) =>
  (await runTool("calculate", JSON.stringify(args), c)).text;

describe("the scale table", () => {
  it("reads a unit's name and scale", () => {
    expect(readUnit("INR million")).toEqual({ name: "INR", scale: 1e6, scaleWord: "million" });
    expect(readUnit("crores")).toEqual({ name: "", scale: 1e7, scaleWord: "crore" });
    expect(readUnit("tonnes")).toEqual({ name: "tonnes", scale: 1, scaleWord: null });
  });

  it("converts between scales and refuses a change of currency", () => {
    const to = convertUnit(7258.4, readUnit("INR million"), readUnit("INR crore"));
    expect("value" in to && to.value).toBeCloseTo(725.84);
    const lakh = convertUnit(1, readUnit("USD billion"), readUnit("lakh"));
    expect("value" in lakh && lakh.value).toBe(10_000);
    expect("value" in lakh && lakh.unit.name).toBe("USD");
    // "Rs" and "INR" are the same currency.
    expect("value" in convertUnit(1, readUnit("Rs crore"), readUnit("INR million"))).toBe(true);
    expect(convertUnit(1, readUnit("INR million"), readUnit("USD million"))).toHaveProperty(
      "refused"
    );
  });
});

describe("calculate", () => {
  it("builds the step, the [C] passage and the model's line from expression, result, unit and as", async () => {
    const c = ctx("The market was USD 87.45 million in 2024.");
    const line = await calc(c, {
      expression: "87.45 * 83",
      label: "Mordor size in rupees",
      unit: "INR million",
      as: "INR crore",
    });
    expect(c.steps).toEqual([
      "Worked out Mordor size in rupees · 7,258.4 INR million = 725.8 INR crore",
    ]);
    expect(line).toBe(
      "[C1] 87.45 * 83 = 7,258.4 INR million = 725.8 INR crore, Mordor size in rupees"
    );
    expect(resolveCitation(c.ev, "C1")!.passages[0]!.text).toBe(
      "87.45 * 83 = 7,258.4 INR million = 725.8 INR crore"
    );
  });

  it("a claim citing the calculation in either unit is backed by it; the 10x slip is not", async () => {
    const c = ctx();
    await calc(c, { expression: "87.45 * 83", label: "x", unit: "INR million", as: "INR crore" });
    const missing = (t: string) => extractClaims(t, c.ev)[0]!.missingNumbers;
    expect(missing("The market is about Rs 726 crore [C1].")).toEqual([]);
    expect(missing("The market is Rs 7,258 million [C1].")).toEqual([]);
    expect(missing("The market is Rs 7,258.4 crore [C1].")).toEqual(["Rs 7,258.4 crore"]);
  });

  it("with no unit, behaves as before, the label after the arithmetic", async () => {
    const c = ctx("Sales were 1.2 million in 2023 and 1.3 million in 2024.");
    const line = await calc(c, { expression: "1.3 / 1.2 - 1", label: "growth 2023–2024" });
    expect(c.steps).toEqual(["Worked out growth 2023–2024 · 8.33%"]);
    expect(line).toBe("[C1] 1.3 / 1.2 - 1 = 0.0833 (8.33%), growth 2023–2024");
  });

  it("refuses a currency change and a conversion with no unit, and records nothing", async () => {
    const c = ctx();
    expect(
      await calc(c, { expression: "100", label: "x", unit: "INR million", as: "USD million" })
    ).toMatch(/only the scale may change/);
    expect(await calc(c, { expression: "100", label: "x", as: "INR crore" })).toMatch(
      /say the unit its result is in/
    );
    expect(c.steps).toEqual([]);
    expect(c.ev.sources).toEqual([]);
  });
});

/**
 * Wave 1.2 B: the slips code can know. The cold chain step read "23,280 USD billion = 23,280,000 USD million" and
 * the heat pump step "0.4391%": a label code trusted. Refusals record nothing; warnings go to the model only.
 */
describe("calculate refuses unit slips it can know", () => {
  const MORDOR = "Base Year Market Size (2025) | USD 23.28 Billion";
  const ET = "The rupee closed at 95.15 against the US dollar.";
  const calcs = (c: ToolCtx) => c.ev.sources.filter((s) => s.kind === "calc");

  it("refuses a scale applied twice: 23.28 * 1000 in USD billion asked for in USD million", async () => {
    const c = ctx(MORDOR);
    const line = await calc(c, {
      expression: "23.28 * 1000",
      label: "India cold chain logistics market 2025",
      unit: "USD billion",
      as: "USD million",
    });
    expect(line).toBe(
      'Could not calculate "23.28 * 1000": the expression already multiplies by 1,000, and "as" converts USD billion to USD million (× 1,000), so the scale would be applied twice. Give the expression\'s result in USD billion, without that factor, and let "as" convert it.'
    );
    expect(c.steps).toEqual([]);
    expect(calcs(c)).toEqual([]);
    // The other way round: already divided by the ratio "as" divides by.
    expect(
      await calc(c, {
        expression: "23280 / 1000",
        label: "x",
        unit: "USD million",
        as: "USD billion",
      })
    ).toMatch(/already divides by 1,000/);
    // Given in USD billion, "as" does the scale once.
    expect(
      await calc(c, { expression: "23.28", label: "x", unit: "USD billion", as: "USD million" })
    ).toBe("[C1] 23.28 = 23.28 USD billion = 23,280 USD million, x");
  });

  it("refuses a growth or share ratio declared in %, with no ×100", async () => {
    const c = ctx("MCS certified 40,426 installations in 2023 and 58,176 in 2024.");
    for (const expression of [
      "58176 / 40426 - 1",
      "(58176 - 40426) / 40426",
      "40426 / 58176",
      "(58176 / 40426) ^ (1 / 1) - 1",
    ])
      expect(await calc(c, { expression, label: "growth", unit: "%" })).toMatch(
        /^Could not calculate: ".*" is a ratio \(.*\), so unit "%" would state it as .*%\. Leave unit out/
      );
    expect(
      await calc(c, { expression: "58176 / 40426 - 1", label: "growth", unit: "%" })
    ).toContain("both forms (0.4391 and 43.91%)");
    expect(calcs(c)).toEqual([]);
    // With ×100 it is a percentage; with no unit code states both forms.
    expect(
      await calc(c, { expression: "(58176 / 40426 - 1) * 100", label: "growth", unit: "%" })
    ).toBe("[C1] (58176 / 40426 - 1) * 100 = 43.91%, growth");
    expect(await calc(c, { expression: "58176 / 40426 - 1", label: "growth" })).toBe(
      "[C2] 58176 / 40426 - 1 = 0.4391 (43.91%), growth"
    );
    // A percentage halved is not a ratio.
    expect(await calc(c, { expression: "12.5 / 2", label: "half", unit: "%" })).toMatch(/^\[C3\]/);
  });

  it("warns the model of a number it was never shown, and still records the result", async () => {
    const c = ctx(MORDOR);
    const line = await calc(c, {
      expression: "23280",
      label: "India cold chain logistics market 2025",
      unit: "USD billion",
      as: "USD million",
    });
    expect(line.split("\n")).toEqual([
      "[C1] 23280 = 23,280 USD billion = 23,280,000 USD million, India cold chain logistics market 2025",
      "Check: 23,280 is in no passage you read and no earlier calculation. Use the source's number as written, with its scale in unit; if the analyst gave it, carry on.",
    ]);
    // The analyst's step never shows the warning.
    expect(c.steps).toEqual([
      "Worked out India cold chain logistics market 2025 · 23,280 USD billion = 23,280,000 USD million",
    ]);
  });

  it("warns when a number's source gives another scale than the unit declared", async () => {
    const c = ctx(MORDOR);
    const line = await calc(c, { expression: "23.28", label: "x", unit: "USD million" });
    expect(line.split("\n")[1]).toBe(
      'Check: 23.28 is "USD 23.28 Billion" in [S1.1], but unit says USD million. Declare the unit at the source\'s scale.'
    );
  });

  it("passes the rupee conversion as Moe ran it: 23.28 * 95.15, INR billion as INR crore", async () => {
    const c = ctx(MORDOR, ET);
    const line = await calc(c, {
      expression: "23.28 * 95.15",
      label: "India cold chain logistics market 2025 in rupees",
      unit: "INR billion",
      as: "INR crore",
    });
    expect(line).toBe(
      "[C1] 23.28 * 95.15 = 2,215.1 INR billion = 221,509.2 INR crore, India cold chain logistics market 2025 in rupees"
    );
    // An earlier result is a number Moe was shown; counts, powers of ten and years need no source.
    expect(
      await calc(c, { expression: "221509.2 / 12", label: "a month", unit: "INR crore" })
    ).not.toContain("Check");
    expect(await calc(c, { expression: "2215.1 * 100 / 2025", label: "y" })).not.toContain("Check");
  });
});

/**
 * Wave 1.2 F3: run 54799dc8 recorded "972.1 USD million" for 92,500 INR crore ÷ 95.15 INR/USD (it is 972.1 USD
 * crore). Where Moe was shown both inputs with their units, code knows the result's unit and refuses another one.
 */
describe("calculate takes the result's unit from its inputs where it can (wave 1.2 F3)", () => {
  const TABLE =
    "| Figure | INR crore |\n|---|---|\n| Cold chain logistics segment (2024) | 92,500 |";
  const RATE = "Converted at today's rate of 95.15 INR/USD (15 Oct 2026).";
  const withTable = () => {
    const c = ctx(RATE);
    const page = webSource(c.ev, { url: "https://www.itln.in/cold-chain", title: "itln" });
    addPassage(c.ev, page, TABLE, { keepLines: true });
    return c;
  };
  const expression = "92500 / 95.15";
  const label = "Cold chain logistics segment in USD";

  it("refuses USD million for INR crore ÷ INR/USD, and records nothing", async () => {
    const c = withTable();
    expect(await calc(c, { expression, label, unit: "USD million" })).toBe(
      'Could not calculate "92500 / 95.15": the inputs give USD crore (92500 is INR crore in [S2.1] and 95.15 is 95.15 INR/USD in [S1.1]), not USD million. Declare unit "USD crore", and say as: "USD million" to convert.'
    );
    expect(c.steps).toEqual([]);
    expect(c.ev.sources.filter((s) => s.kind === "calc")).toEqual([]);
  });

  it("passes in USD crore, converted to USD million; with no unit declared, the inputs' unit is used", async () => {
    expect(
      await calc(withTable(), { expression, label, unit: "USD crore", as: "USD million" })
    ).toBe(
      "[C1] 92500 / 95.15 = 972.1 USD crore = 9,721.5 USD million, Cold chain logistics segment in USD"
    );
    expect(await calc(withTable(), { expression, label, as: "USD million" })).toBe(
      "[C1] 92500 / 95.15 = 972.1 USD crore = 9,721.5 USD million, Cold chain logistics segment in USD"
    );
  });

  it("reads the inputs from prose too, and multiplies USD into INR", async () => {
    const c = ctx("The segment was INR 92,500 crore in 2024.", RATE);
    expect(await calc(c, { expression, label, unit: "USD million" })).toMatch(
      /^Could not calculate .*the inputs give USD crore/
    );
    const usd = ctx("The market was USD 23.28 billion in 2025.", RATE);
    expect(
      await calc(usd, { expression: "23.28 * 95.15", label: "x", unit: "INR billion" })
    ).toMatch(/^\[C1\] 23.28 \* 95.15 = 2,215.1 INR billion/);
    expect(
      await calc(usd, { expression: "23.28 * 95.15", label: "x", unit: "USD billion" })
    ).toMatch(/the inputs give INR billion .*Declare unit "INR billion"\.$/);
  });

  it("leaves today's behaviour when an input is not found with its unit", async () => {
    // The rate written without "INR/USD" (the Economic Times: "closed at 95.15 against the US dollar").
    const c = ctx(
      "The segment was INR 92,500 crore in 2024.",
      "The rupee closed at 95.15 against the US dollar."
    );
    expect(await calc(c, { expression, label, unit: "USD million" })).toMatch(
      /^\[C1\] 92500 \/ 95.15 = 972.1 USD million/
    );
    // A longer expression is never derived.
    expect(
      await calc(withTable(), { expression: "92500 / 95.15 * 1", label, unit: "USD million" })
    ).toMatch(/^\[C\d\]/);
  });
});

describe("calculate leaves figure records (wave 1 batch 1, C2)", () => {
  it("records the result, the converted form and the operands found by lookup", async () => {
    const c = ctx("The market was USD 87.45 million in 2024.", "The rate was 83 INR per USD.");
    await calc(c, {
      expression: "87.45 * 83",
      label: "Mordor size in rupees",
      unit: "INR million",
      as: "INR crore",
    });
    const result = c.ev.figures.find((f) => f.id === "C1")!;
    expect(result).toMatchObject({
      how: "calculate",
      sourceId: "C1",
      value: 7258.4e6,
      unit: "₹",
      scale: 1e6,
    });
    expect(result.derived!.expression).toBe("87.45 * 83");
    expect(result.derived!.operands).toHaveLength(2);
    expect(result.derived!.operands.every((id) => id.startsWith("S1.") && id.includes("#"))).toBe(
      true
    );
    const converted = c.ev.figures.find((f) => f.id === "C1:converted")!;
    expect(converted).toMatchObject({ value: 725.8e7, unit: "₹", scale: 1e7 });
    expect(c.ev.index.find(7258.4e6, 1e7).map((f) => f.id)).toEqual(
      expect.arrayContaining(["C1", "C1:converted"])
    );
  });

  it("records the percentage form of a ratio", async () => {
    const c = ctx("Sales were 58176 units in 2025 and 40426 in 2024.");
    await calc(c, { expression: "58176 / 40426 - 1", label: "growth" });
    const pct = c.ev.figures.find((f) => f.id === "C1:percent")!;
    expect(pct).toMatchObject({ unit: "%", how: "calculate" });
    expect(pct.value).toBeCloseTo(43.9, 0);
    expect(c.ev.figures.find((f) => f.id === "C1")!.derived!.operands).toHaveLength(2);
  });

  it("a later calculation finds an earlier one as an operand", async () => {
    const c = ctx("The market was USD 87.45 million in 2024.");
    await calc(c, { expression: "87.45 * 83", label: "rupees", unit: "INR million" });
    await calc(c, { expression: "7,258.35 / 10", label: "tenth", unit: "INR million" });
    expect(c.ev.figures.find((f) => f.id === "C2")!.derived!.operands).toContain("C1");
  });
});
