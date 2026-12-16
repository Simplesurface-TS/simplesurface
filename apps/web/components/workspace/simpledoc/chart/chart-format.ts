/** Number text for chart axes, labels and tooltips: "$1.5B", "12%", "340M", "-3.4". */

const CURRENCY_FIRST = /^([$€£₹¥])(.*)$/;

/** Up to three significant digits, no trailing zeros ("1.50" -> "1.5", "16.12" -> "16.1"). */
function sig3(n: number): string {
  const abs = Math.abs(n);
  if (abs === 0) return "0";
  const s = abs >= 100 ? String(Math.round(abs)) : String(Number(abs.toPrecision(3)));
  return s;
}

/** A value with its unit: a leading currency symbol goes in front, "%" and words go after. */
export function formatChartValue(value: number, unit: string | null): string {
  const abs = Math.abs(value);
  let body: string;
  if (abs >= 1e12) body = `${sig3(abs / 1e12)}T`;
  else if (abs >= 1e9) body = `${sig3(abs / 1e9)}B`;
  else if (abs >= 1e6) body = `${sig3(abs / 1e6)}M`;
  else if (abs >= 1e4) body = `${sig3(abs / 1e3)}K`;
  else
    body = new Intl.NumberFormat("en-US", { maximumFractionDigits: abs < 100 ? 2 : 0 }).format(abs);
  let prefix = "";
  let suffix = "";
  if (unit) {
    const cur = CURRENCY_FIRST.exec(unit);
    if (cur) {
      prefix = cur[1]!;
      suffix = cur[2]!;
    } else suffix = unit === "%" ? "%" : ` ${unit}`;
  }
  return `${value < 0 ? "-" : ""}${prefix}${body}${suffix}`;
}
