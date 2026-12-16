/**
 * calculate's checks on what the model gives it (wave 1.2 B). Code states a calculation's result from the unit the
 * model declares, so a wrong label makes a wrong figure: "23.28 * 1000" declared in USD billion and asked for in USD
 * million gave "23,280 USD billion = 23,280,000 USD million". Code refuses the slips it can know:
 *
 *   - a scale applied twice: the expression multiplies (or divides) by exactly the ratio "as" converts by;
 *   - a ratio stated as a percentage: a growth or share shape ("58176 / 40426 - 1", "(a - b) / b", "a / b") with
 *     unit "%" and no ×100, which would state 0.4391 as "0.4391%";
 *   - a unit the inputs contradict (wave 1.2 F3): "92500 / 95.15" declared in USD million, where Moe was shown 92,500
 *     in INR crore and 95.15 as INR/USD, so the result is USD crore. With no unit declared, the inputs' unit is used.
 *
 * and warns the model (never the analyst) where it can only suspect:
 *
 *   - a number in the expression that is in no passage Moe read and no earlier calculation ("23280" when the source
 *     says "USD 23.28 Billion");
 *   - a number from a source whose scale word is not the declared unit's ("23.28" from "USD 23.28 Billion", declared
 *     in USD million).
 */
import { formatNumber, valueOf, type CalcNode } from "./calc.js";
import {
  SCALES,
  nameKey,
  readFigures,
  readUnit,
  unitText,
  type Figure,
  type Unit,
} from "./numbers.js";
import type { EvidenceStore } from "./evidence.js";

type Factor = { node: CalcNode; sign: 1 | -1 };

/** The factors of the expression's outermost product, each multiplied (1) or divided by (-1): "a * b / c". */
function factorsOf(n: CalcNode, sign: 1 | -1 = 1): Factor[] {
  if (n.k === "op" && (n.op === "*" || n.op === "/"))
    return [...factorsOf(n.l, sign), ...factorsOf(n.r, n.op === "/" ? (-sign as 1 | -1) : sign)];
  return [{ node: n, sign }];
}

/** A plain number, or a power of plain numbers ("1000", "1e3", "10 ^ 3"): how a scale is written. */
const isLiteral = (n: CalcNode): boolean =>
  n.k === "num" || (n.k === "op" && n.op === "^" && isLiteral(n.l) && isLiteral(n.r));

const near = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;

/**
 * Why the expression may not be converted, when it already applies the change of scale "as" asks for; null when it
 * does not. `factor` is what the conversion multiplies by (from.scale / to.scale: 1,000 for billion to million).
 */
export function scaledTwice(node: CalcNode, factor: number, from: Unit, to: Unit): string | null {
  if (near(factor, 1)) return null;
  const hit = factorsOf(node).some(({ node: f, sign }) => {
    if (!isLiteral(f)) return false;
    const v = valueOf(f);
    return v !== 0 && near(sign === 1 ? v : 1 / v, factor);
  });
  if (!hit) return null;
  const up = factor > 1;
  const ratio = formatNumber(up ? factor : 1 / factor);
  return (
    `the expression already ${up ? "multiplies" : "divides"} by ${ratio}, and "as" converts ${unitText(from)} to ` +
    `${unitText(to)} (${up ? "×" : "÷"} ${ratio}), so the scale would be applied twice. Give the expression's result ` +
    `in ${unitText(from)}, without that factor, and let "as" convert it.`
  );
}

/** True for a unit that is a percentage. */
export const isPercent = (u: Unit): boolean =>
  u.scale === 1 && /^(?:%|per\s?cent|percent)$/i.test(u.name.trim());

const hasRatio = (n: CalcNode): boolean => {
  if (n.k === "op") return n.op === "/" || n.op === "^" || hasRatio(n.l) || hasRatio(n.r);
  if (n.k === "neg" || n.k === "pct") return hasRatio(n.x);
  return n.k === "call" && n.args.some(hasRatio);
};

/**
 * Why a result declared in "%" is refused, when the expression is a ratio with no ×100: a growth ("a / b - 1",
 * "(a / b) ^ (1 / n) - 1"), a change over a base ("(a - b) / b"), or a share of a whole ("a / b", at most 1). Null
 * when it is not.
 */
export function ratioAsPercent(node: CalcNode, value: number, expression: string): string | null {
  const factors = factorsOf(node);
  const hundred = factors.some(
    ({ node: f, sign }) => sign === 1 && isLiteral(f) && near(valueOf(f), 100)
  );
  if (hundred) return null;
  const growth =
    node.k === "op" &&
    node.op === "-" &&
    isLiteral(node.r) &&
    near(valueOf(node.r), 1) &&
    hasRatio(node.l);
  const change = node.k === "op" && node.op === "/" && node.l.k === "op" && node.l.op === "-";
  const share = factors.some((f) => f.sign === -1) && Math.abs(value) <= 1;
  if (!growth && !change && !share) return null;
  const v = formatNumber(value);
  return (
    `"${expression}" is a ratio (${v}), so unit "%" would state it as ${v}%. Leave unit out and code states both ` +
    `forms (${v} and ${formatNumber(value * 100)}%), or multiply by 100 in the expression.`
  );
}

/* ───────────────────────── the numbers in the expression ───────────────────────── */

function numbersIn(n: CalcNode): { v: number; text: string }[] {
  if (n.k === "num") return [{ v: n.v, text: n.text }];
  if (n.k === "op") return [...numbersIn(n.l), ...numbersIn(n.r)];
  if (n.k === "neg" || n.k === "pct") return numbersIn(n.x);
  if (n.k === "call") return n.args.flatMap(numbersIn);
  return [];
}

/** A number that needs no source: a small whole count, a power of ten (a scale, a percentage's 100), a year. */
const needsNoSource = (v: number): boolean =>
  (Number.isInteger(v) && Math.abs(v) < 100) ||
  (v > 0 && near(10 ** Math.round(Math.log10(v)), v)) ||
  (Number.isInteger(v) && v >= 1900 && v <= 2099);

/** What the unit check reads of a figure: a record of the store. */
type Reading = Pick<Figure, "shown" | "unit" | "scale" | "per" | "raw">;

/** A figure Moe was shown: a record of a shown passage ("S14.1") or of an earlier calculation ("C1"). */
const shown = (f: Figure): boolean => f.passage !== undefined || f.how === "calculate";

/** Where a record is, as the model was told it: its passage, else the calculation or source. */
const placeOf = (f: Figure): string => f.passage ?? f.sourceId;

/** Rounding of a number as written: "23.28" is ±0.005, "58176" ±0.5. */
const roundingOf = (digits: string): number =>
  readFigures(digits, { every: true })[0]?.tolerance ?? 0.5;

/** Every scale a figure may be written in, once: the values the index must be asked for a number as written. */
const SCALE_VALUES = [...new Set([1, ...Object.values(SCALES)])];

/** The shown records that have this number as written ("23.28" for "USD 23.28 Billion"), looked up by value. */
function writtenAs(ev: EvidenceStore, v: number, rounding: number): Figure[] {
  const out = new Map<string, Figure>();
  for (const scale of SCALE_VALUES) {
    const slack = Math.max(rounding, Math.abs(v) * 0.05) * scale;
    for (const f of ev.index.find(v * scale, slack))
      if (
        f.scale === scale &&
        shown(f) &&
        Math.abs(v - f.shown) <= Math.max(rounding, f.tolerance / f.scale) + 1e-12
      )
        out.set(f.id, f);
  }
  return [...out.values()];
}

/** Whether a shown record is this number as a whole value (or as a per cent of it), looked up by value. */
function isValue(ev: EvidenceStore, v: number, rounding: number): boolean {
  const slack = Math.max(rounding, Math.abs(v) * 0.05);
  if (
    ev.index
      .find(v, slack)
      .some((f) => shown(f) && Math.abs(v - f.value) <= Math.max(rounding, f.tolerance) + 1e-12)
  )
    return true;
  return ev.index
    .find(v * 100, slack * 100)
    .some(
      (f) =>
        shown(f) &&
        f.unit === "%" &&
        Math.abs(v - f.shown / 100) <= Math.max(rounding, f.tolerance / 100) + 1e-12
    );
}

/**
 * Warnings for the model, one line each (never shown to the analyst): numbers in the expression Moe was never shown,
 * and a declared unit whose scale is not the scale its source gave the number.
 */
export function operandWarnings(node: CalcNode, unit: Unit | null, ev: EvidenceStore): string[] {
  const operands = numbersIn(node).filter((n) => !needsNoSource(n.v));
  if (!operands.length) return [];
  const unseen: string[] = [];
  // Per number: the figures it is, as written (its digits; the scale word may differ).
  const asWritten = operands.map((o) => {
    const rounding = roundingOf(o.text);
    const hits = writtenAs(ev, o.v, rounding);
    if (!hits.length && !isValue(ev, o.v, rounding)) unseen.push(formatNumber(o.v));
    return { o, scaled: hits.filter((f) => f.scale !== 1) };
  });
  const out: string[] = [];
  if (unseen.length)
    out.push(
      `Check: ${listOf([...new Set(unseen)])} ${unseen.length > 1 ? "are" : "is"} in no passage you read and no ` +
        `earlier calculation. Use the source's number as written, with its scale in unit; if the analyst gave it, carry on.`
    );
  if (unit && unit.scale !== 1) {
    const agrees = asWritten.some((a) => a.scaled.some((f) => f.scale === unit.scale));
    const slip = asWritten.find((a) => a.scaled.length);
    if (slip && !agrees) {
      const f = slip.scaled[0]!;
      out.push(
        `Check: ${slip.o.text} is "${f.raw}" in [${placeOf(f)}], but unit says ${unitText(unit)}. Declare the unit at ` +
          `the source's scale.`
      );
    }
  }
  return out;
}

/* ───────────────────────── the result's unit, from its inputs (wave 1.2 F3) ───────────────────────── */

const CODE_OF: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "₹": "INR" };
const SCALE_WORD_OF: Record<number, string> = {
  1e3: "thousand",
  1e5: "lakh",
  1e6: "million",
  1e7: "crore",
  1e9: "billion",
  1e12: "trillion",
};

/** The one reading of a number among `seen` (its unit and scale, where it is), or null when none or they disagree. */
function oneReading(
  v: number,
  seen: { fig: Reading; at: string }[],
  keep: (f: Reading) => boolean
): { fig: Reading; at: string } | null {
  const hits = seen.filter((s) => near(s.fig.shown, v) && keep(s.fig));
  const kinds = new Set(hits.map((s) => `${s.fig.unit}|${s.fig.scale}|${s.fig.per ?? ""}`));
  return kinds.size === 1 ? hits[0]! : null;
}

/**
 * The unit the inputs give a result, when code can know it: "a / b" or "a * b", two plain numbers, where Moe was
 * shown `a` with a currency and scale ("92,500" under "INR crore", "INR 92,500 crore") and `b` as a rate ("95.15
 * INR/USD"). INR crore ÷ INR/USD is USD crore; USD million × INR/USD is INR million. Null otherwise: then the unit is
 * the one Moe declares, as before.
 */
export function inputsUnit(node: CalcNode, ev: EvidenceStore): { unit: Unit; why: string } | null {
  if (node.k !== "op" || (node.op !== "/" && node.op !== "*")) return null;
  if (node.l.k !== "num" || node.r.k !== "num") return null;
  const seen: { fig: Reading; at: string }[] = ev.figures
    .filter(shown)
    .map((fig) => ({ fig, at: placeOf(fig) }));
  const left = oneReading(node.l.v, seen, (f) => f.unit !== null && f.unit !== "%" && !f.per);
  const rate = oneReading(node.r.v, seen, (f) => !!f.per);
  if (!left || !rate) return null;
  const into =
    node.op === "/"
      ? left.fig.unit === rate.fig.unit && rate.fig.per
      : left.fig.unit === rate.fig.per && rate.fig.unit;
  const code = into ? CODE_OF[into] : undefined;
  const scaleWord = left.fig.scale === 1 ? "" : SCALE_WORD_OF[left.fig.scale];
  if (!code || scaleWord === undefined) return null;
  return {
    unit: readUnit(`${code} ${scaleWord}`),
    why:
      `${node.l.text} is ${[CODE_OF[left.fig.unit!] ?? left.fig.unit, scaleWord].filter(Boolean).join(" ")} in ` +
      `[${left.at}] and ${node.r.text} is ${rate.fig.raw} in [${rate.at}]`,
  };
}

/** Why a declared unit is refused: the inputs give another one ("USD million" where they give USD crore). */
export function unitAgainstInputs(
  declared: Unit,
  derived: { unit: Unit; why: string }
): string | null {
  if (
    nameKey(declared.name) === nameKey(derived.unit.name) &&
    declared.scale === derived.unit.scale
  )
    return null;
  const want = unitText(derived.unit);
  return (
    `the inputs give ${want} (${derived.why}), not ${unitText(declared)}. Declare unit "${want}"` +
    (nameKey(declared.name) === nameKey(derived.unit.name)
      ? `, and say as: "${unitText(declared)}" to convert.`
      : ".")
  );
}

const listOf = (items: string[]): string =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
