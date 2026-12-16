// Fix 4a (CTPO 2026-09-25, from the 09-24 run's open items): bullet lists and line-broken lists
// split into separate sentences for binding, so one item's "last 15 months" does not make every
// number in the list part-year (S5-p11).
import { describe, expect, it } from "vitest";
import { cutPage, sentenceSpanAt } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { loadRegistry } from "../plan.js";

const registry = loadRegistry();
const spanText = (text: string, needle: string) => {
  const sp = sentenceSpanAt(text, text.indexOf(needle));
  return text.slice(sp.start, sp.end).trim();
};

// S5.txt lines 81-87 of the 2026-09-24 live run, as saved (trailing spaces included).
const S5_BULLETS = [
  "##### Today’s market dynamics",
  "",
  "• 2.1% US box volume decline in 1Q 2025 on YOY basis ",
  "• Smurfit Westrock 1Q mill shut ",
  "• Trump tariffs, inflation and uncertainty blamed for lack of demand: IP 1Q down 8.1%, SW down 4.7% ",
  "• Linerboard +$220 in 17 months during COVID, -$110 destocking, +$120 in last 15 months from cost, inflation ",
  "• April/May talk of price pressure and downtime ",
].join("\n");

describe("fix 4a: S5-p11's bullet list", () => {
  const candidates = cutPage("S5", S5_BULLETS).flatMap((p) =>
    assembleCandidates(p, "dot-decimal", registry)
  );
  const partYearOf = (raw: string) => candidates.find((c) => c.raw.includes(raw))!.bind.partYear;

  it("keeps 'last 15 months' on its own item's numbers only", () => {
    expect(partYearOf("120")).toBe("last 15 months");
    expect(partYearOf("2.1")).toBeUndefined();
    expect(partYearOf("8.1")).toBeUndefined();
    expect(partYearOf("4.7")).toBeUndefined();
  });

  it("gives each bullet its own sentence", () => {
    expect(spanText(S5_BULLETS, "2.1%")).toBe(
      "• 2.1% US box volume decline in 1Q 2025 on YOY basis"
    );
    expect(spanText(S5_BULLETS, "8.1%")).toBe(
      "• Trump tariffs, inflation and uncertainty blamed for lack of demand: IP 1Q down 8.1%, SW down 4.7%"
    );
  });
});

describe("fix 4a: list forms", () => {
  it("splits inline bullets on one line", () => {
    const text =
      "Outlook • Demand reached 205 Mt in 2024 • Imports fell 4% in the last 12 months • Prices were flat";
    expect(spanText(text, "205")).toBe("• Demand reached 205 Mt in 2024");
    expect(spanText(text, "4%")).toBe("• Imports fell 4% in the last 12 months");
  });

  it("splits markdown and numbered items, each on its own line", () => {
    const dash =
      "Key points:\n- Demand reached 205 Mt in 2024\n- Imports fell 4% year to date\n* Exports rose 3% in 2025";
    expect(spanText(dash, "205")).toBe("- Demand reached 205 Mt in 2024");
    expect(spanText(dash, "3%")).toBe("* Exports rose 3% in 2025");
    const numbered =
      "Findings\n1. Demand reached 205 Mt in 2024\n2) Imports fell 4% in the first nine months\na) Prices were flat";
    expect(spanText(numbered, "205")).toBe("Demand reached 205 Mt in 2024"); // "1." + a capital already ended a sentence before fix 4a
    expect(spanText(numbered, "4%")).toBe("2) Imports fell 4% in the first nine months");
  });

  it("keeps a wrapped item's continuation line (indented, or starting in lower case) with its item", () => {
    const text =
      "- Linerboard prices rose by USD 40/t\n  over the last 12 months in the US\n- Demand reached 205 Mt in 2024";
    expect(spanText(text, "40")).toBe(
      "- Linerboard prices rose by USD 40/t\n  over the last 12 months in the US"
    );
    const lower = "• Exports reached 820 kt\nin 2025, up 4% on 2024\n• Imports fell";
    expect(spanText(lower, "820")).toBe("• Exports reached 820 kt\nin 2025, up 4% on 2024");
  });

  it("ends an item at its line break when the next line is not a list item or a continuation", () => {
    const text = "• Demand reached 205 Mt in 2024\nPrices rose 12% over the last 12 months.";
    expect(spanText(text, "205")).toBe("• Demand reached 205 Mt in 2024");
  });

  it("changes nothing without a list marker: a negative number, a hyphenated word or a wrapped line", () => {
    const negative = "Demand changed by\n-5% in 2024 and by 3% over the last 12 months";
    expect(spanText(negative, "5%")).toBe(negative);
    const wrapped = "Asian and European gas prices rose on Asian spot\nLNG prices in Q2 2026.";
    expect(spanText(wrapped, "Q2")).toBe(wrapped);
    const hyphen = "Year-on-year demand - a key signal - rose 3% in 2025.";
    expect(spanText(hyphen, "3%")).toBe(hyphen);
  });
});
