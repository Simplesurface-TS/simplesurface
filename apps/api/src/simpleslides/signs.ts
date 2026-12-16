/**
 * A figure's sign on a chart code draws (19 Nov staging: a bar chart of growth figures drew Germany −48% and Czech −64%
 * as empty bars, and France −39% with no minus at all). A figure is never shown without its sign:
 *
 *   signed     a value's label carries the sign its value has, and only that: any sign mark the text writes before its
 *              numeral (a hyphen, an en dash, a minus or a plus, before or after a currency symbol or code) is taken
 *              out, and one real minus ("−") is written when the value is below zero (a growth code worked out prints
 *              its size, numbers.ts calcText, as prose says "fell 39%"; "-$300 million" prints "−$300 million").
 *   failures   a chart kind that cannot show a value below zero (a part of a whole, a waterfall's total) or a range whose
 *              ends code cannot sign is not drawn wrongly: it fails, so the writer picks a chart that can show it. The
 *              reasons are keys of the Bench's WRITE_CHECKS (words.ts), with what fills them.
 *
 * Pure; code's own drawing (bars.ts, lines.ts, and the design library's blocks through assemble.ts drawChart).
 */
import type { BlockData, Resolved } from "@simplesurface/shared/design";

const MINUS = "−";

/**
 * The end of the text before a numeral: a sign mark, then a currency (a symbol or a three-letter code), then a sign mark,
 * each optional ("-$", "$-", "USD -", "−€", "+").
 */
const LEAD = /([-−–+]\s*)?((?:\p{Sc}|[A-Z]{3})\s*)?([-−–+]\s*)?$/u;

/** A label's text with the sign its value has: every sign mark before the numeral out, one "−" in when below zero. */
export function signed(text: string, value: number): string {
  const at = text.search(/\d/);
  if (at < 0) return text;
  const head = text.slice(0, at);
  const m = LEAD.exec(head)!;
  const before = head.slice(0, m.index);
  const currency = m[2] ?? "";
  const minus = value < 0 ? MINUS : "";
  // The minus where the text wrote its sign: before the currency when it was written there, else at the numeral.
  const lead = m[1] && currency ? `${minus}${currency}` : `${currency}${minus}`;
  return `${before}${lead}${text.slice(at)}`;
}

/** A number as an axis prints it, with a real minus ("−20", never "-20"). */
export const realMinus = (text: string): string => text.replace(/^-(?=\d)/, MINUS);

/** A reason a chart cannot show its signs: a key of the Bench's WRITE_CHECKS and what fills it (with `where`). */
interface SignFailure {
  key:
    | "sign_stacked"
    | "sign_donut"
    | "sign_waterfall_total"
    | "sign_waterfall_up"
    | "sign_waterfall_walk"
    | "sign_bubble"
    | "sign_combo"
    | "sign_range";
  vars: Record<string, string>;
}

/**
 * Why a chart cannot show its figures' signs as drawn (empty: it can). Column, paired columns, bar rows and lines draw
 * below zero; these do not:
 *
 *   stacked    a part below zero has no place in a stack of parts (stacked bars or stacked areas).
 *   donut      a slice below zero has no angle.
 *   waterfall  a total below zero, or a walk that goes below zero, has no bar from the baseline; a step whose value is
 *              below zero said to go "up" would draw the opposite of its figure.
 *   scatter    a point's size below zero has no area (its x and y may be below zero: the axes cross wherever).
 *   combo      its columns stand on zero (the line may go below it: its axis is its own).
 *   bar_ranked a range whose ends straddle or sit below zero: the reader writes its high end unsigned (figures read.ts),
 *              so code cannot prove where it ends.
 */
export function signFailures(d: BlockData, isRange: (v: Resolved) => boolean): SignFailure[] {
  const below = (v: Resolved | null | undefined) => !!v && v.value < 0;
  const out: SignFailure[] = [];
  switch (d.type) {
    case "stacked":
    case "area": {
      const v = d.series.flatMap((s) => s.values).find(below);
      if (v) out.push({ key: "sign_stacked", vars: { text: v.text } });
      break;
    }
    case "donut": {
      const p = d.parts.find((x) => below(x.value));
      if (p) out.push({ key: "sign_donut", vars: { label: p.label, text: p.value.text } });
      break;
    }
    case "waterfall": {
      for (const t of [d.start, ...(d.end ? [d.end] : [])])
        if (below(t.value))
          out.push({ key: "sign_waterfall_total", vars: { label: t.label, text: t.value.text } });
      const wrong = d.steps.find((s) => s.direction === "up" && below(s.value));
      if (wrong)
        out.push({
          key: "sign_waterfall_up",
          vars: { label: wrong.label, text: wrong.value.text },
        });
      let level = d.start.value.value;
      for (const s of d.steps) {
        level += (s.direction === "up" ? 1 : -1) * Math.abs(s.value.value);
        if (level < 0) {
          out.push({ key: "sign_waterfall_walk", vars: { label: s.label } });
          break;
        }
      }
      break;
    }
    case "scatter": {
      const p = d.items.find((i) => below(i.size));
      if (p) out.push({ key: "sign_bubble", vars: { label: p.label, text: p.size!.text } });
      break;
    }
    case "combo": {
      for (const s of d.bars) {
        const i = s.values.findIndex(below);
        if (i >= 0) {
          out.push({
            key: "sign_combo",
            vars: { label: d.labels[i] ?? "", text: s.values[i]!.text },
          });
          break;
        }
      }
      break;
    }
    case "bar_ranked": {
      const r = d.items.find((i) => isRange(i.value) && i.value.value < 0);
      if (r) out.push({ key: "sign_range", vars: { label: r.label, text: r.value.text } });
      break;
    }
    default:
      break;
  }
  return out;
}
