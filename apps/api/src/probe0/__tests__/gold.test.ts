// gold.ts: a run scored against a checked audit of an earlier run of the same plan (section B ids).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeGold, sameNumber, valueFromQuote, type GoldLine } from "../gold.js";
import { loadPlanById } from "../plan.js";
import type { FieldResult } from "../types.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "probe0-gold-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(name: string, fields: FieldResult[]): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "audit"), { recursive: true });
  writeFileSync(join(dir, "results.json"), JSON.stringify({ planId: "section-b", fields }));
  return dir;
}
const val = (
  fieldId: string,
  value: number,
  unit: string,
  final: "confirmed" | "amber" = "amber"
): FieldResult => ({
  fieldId,
  final,
  filledAt: "lap1",
  acceptedOnRetry: false,
  attemptsUsed: 0,
  value,
  unit,
});
const gap = (fieldId: string): FieldResult => ({
  fieldId,
  final: "gap",
  filledAt: null,
  acceptedOnRetry: false,
  attemptsUsed: 0,
});

const BAL = "market.trade:balance:2024";
const HH = "market.financing:households:2024";
const EXP = "market.trade:exports:2024";
const IMP = "market.trade:imports:2025";
const SALES = "market.sales:sales:2019";
const B25 = "market.trade:balance:2025";

function audited(): string {
  const dir = run("audited", [
    val(EXP, 37.7, "EUR bn", "confirmed"),
    val(BAL, -98.8, "EUR bn", "confirmed"),
    val(HH, 7.8, "%"),
    gap(IMP),
    gap(SALES),
    val(B25, -88.9, "EUR bn", "confirmed"),
  ]);
  const lines: GoldLine[] = [
    { fieldId: EXP, verdict: "right" },
    {
      fieldId: BAL,
      verdict: "wrong",
      rightNumber: {
        pageFile: "S56.txt",
        text: "l’excédent commercial se situe 4,3 Mds € en 2024",
      },
    },
    {
      fieldId: HH,
      verdict: "wrong",
      rightNumber: { pageFile: "S8.txt", text: "Ménages 4 333 12,5 Ensemble 34 540 100,0" },
      rightValue: 12.5,
    },
    {
      fieldId: IMP,
      verdict: "not_in_passage",
      rightNumber: { pageFile: "S15.txt", text: "Pharmacie 4,4% -8,7% 14,4% 38,4" },
    },
    {
      fieldId: SALES,
      verdict: "not_in_passage",
      rightNumber: { pageFile: "S28.txt", text: "2019 | 19 142 | 21 033 | 29 920" },
    },
    { fieldId: B25, verdict: "wrong", rightNumber: "none" },
  ];
  writeFileSync(
    join(dir, "audit", "audit.jsonl"),
    lines.map((l) => JSON.stringify(l)).join("\n") + "\n"
  );
  return join(dir, "audit", "audit.jsonl");
}

describe("gold", () => {
  it("scores the audited run itself: right, wrong, wrong accepted as confirmed", () => {
    const audit = audited();
    const g = computeGold(join(root, "audited"), audit);
    expect(g.precision).toEqual({ right: 1, delivered: 4 });
    // exports (audited value), balance (quote), households (rightValue), imports (quote), sales (unclear quote)
    expect(g.coverage).toEqual({ right: 1, withRightValue: 5 });
    expect(g.wrongAcceptedAsConfirmed).toBe(2); // balance 2024 and 2025, both confirmed
    const row = (id: string) => g.rows.find((r) => r.fieldId === id)!;
    expect(row(BAL).gold).toEqual({ value: 4.3, unit: "EUR bn" });
    expect(row(IMP)).toMatchObject({ outcome: "missed", gold: { value: 38.4 } });
    expect(row(SALES).outcome).toBe("missed");
    expect(row(SALES).why).toMatch(/add rightValue/);
    expect(row(B25).outcome).toBe("wrong");
  });

  it("scores a replay against the earlier audit: new right values, unjudged values, rounding", () => {
    const audit = audited();
    const replay = run("replay", [
      val(EXP, 37.7, "EUR bn"),
      val(BAL, 4.3, "EUR bn", "confirmed"),
      val(HH, 12.5, "%"),
      val(IMP, 38, "EUR bn"),
      val(SALES, 21.033, "EUR bn"),
      val(B25, 5.1, "EUR bn"),
    ]);
    const g = computeGold(replay, audit);
    const out = Object.fromEntries(
      g.rows.filter((r) => r.delivered).map((r) => [r.fieldId, r.outcome])
    );
    expect(out).toEqual({
      [EXP]: "right",
      [BAL]: "right",
      [HH]: "right",
      [IMP]: "right",
      [SALES]: "unjudged",
      [B25]: "unjudged",
    });
    expect(g.precision).toEqual({ right: 4, delivered: 6 });
    expect(g.wrongAcceptedAsConfirmed).toBe(0);
  });

  it("a value in another unit is not the right value", () => {
    const audit = audited();
    const g = computeGold(run("units", [val(EXP, 37.7, "EUR m")]), audit);
    expect(g.rows.find((r) => r.fieldId === EXP)!.outcome).toBe("wrong");
  });

  it("refuses an audit of another plan", () => {
    const audit = audited();
    const dir = run("other", []);
    writeFileSync(join(dir, "results.json"), JSON.stringify({ planId: "section-a", fields: [] }));
    expect(() => computeGold(dir, audit)).toThrow(/plan section-a/);
  });
});

describe("gold helpers", () => {
  it("sameNumber allows the rounding of the less precise number only", () => {
    expect(sameNumber(29.9, 29.92)).toBe(true);
    expect(sameNumber(42, 42.4)).toBe(true);
    expect(sameNumber(12.5, 12.6)).toBe(false);
    expect(sameNumber(-98.8, 4.3)).toBe(false);
  });
  it("valueFromQuote takes the one number of the field's kind", () => {
    const fields = new Map(loadPlanById("section-b").fields.map((f) => [f.id, f]));
    expect(
      valueFromQuote("Pharmacie -2,7% 1,3% 8,7% 41,0", fields.get("market.trade:exports:2025")!)
    ).toEqual({ value: 41 });
    expect(
      valueFromQuote(
        "une forte croissance (13,9 %) entre 2022 et 2023, pour atteindre 10 561 millions",
        fields.get("market.segments:hospital:change_2023")!
      )
    ).toEqual({ value: 13.9 });
    expect(
      valueFromQuote(
        "L’État en prend en charge 0,5 % et les organismes complémentaires 10,9 %",
        fields.get("market.financing:complementary:2024")!
      )
    ).toHaveProperty("unclear");
  });
});
