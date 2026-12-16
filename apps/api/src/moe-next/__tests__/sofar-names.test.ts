/**
 * The so-far check (voice.ts checkSofar) against the live model test of 21 Oct (scratchpad voice-probe): good lines
 * were dropped for the first person the comms skill asks for ("I'm", "I've") and for a currency written another way
 * than the facts write it ("USD" when the facts say "$" or "dollar", "Rs" for "₹", "US$1.3 billion" for "USD 1.3
 * billion"). Invented figures and invented names are still dropped.
 */
import { describe, expect, it } from "vitest";
import { checkSofar } from "../voice.js";

const check = (line: string, facts: string[]) =>
  checkSofar(
    JSON.stringify({ line, used: facts.map((_, i) => `f${i + 1}`) }),
    new Map(facts.map((f, i) => [`f${i + 1}`, f]))
  );

const RUPEE_FACTS = [
  "read: India cold chain will grow to ₹5 lakh crore by 2030 from ₹2 lakh crore now",
  'search: query "rupee dollar exchange rate today"; results 6',
  "worked out: India market 2025 in INR billion · 2,205.8 INR billion = 220,578 INR crore",
];

describe("checkSofar: first person and currencies", () => {
  it("keeps the first person mid-line: I'm, I've, I'll, I'd (straight or curly)", () => {
    for (const line of [
      "Found ₹2 lakh crore now, and I'm checking the rupee rate.",
      "Found ₹2 lakh crore now; I've read the cold chain figures.",
      "Found ₹2 lakh crore now. Next I'll check the rupee rate.",
      "Found ₹2 lakh crore now, so I’d check the rupee rate next.",
    ])
      expect(check(line, RUPEE_FACTS)).toEqual({ line });
  });

  it("keeps a currency code or mark the facts write another way", () => {
    for (const [line, facts] of [
      ["Found ₹2 lakh crore. Now pulling the USD conversion.", RUPEE_FACTS],
      ["Found the market at Rs 2,205.8 billion.", RUPEE_FACTS],
      ["Found the market at INR 2,205.8 billion.", ["worked out: market at ₹2,205.8 billion"]],
      ["Found sales of US$1.3 billion.", ["read: sales reached USD 1.3 billion in 2024"]],
      ["Found sales of USD 1.3 billion.", ["read: sales reached $1.3 billion in 2024"]],
      ["Found sales of USD 1.3 billion.", ["read: sales reached 1.3 billion US dollars in 2024"]],
    ] as const)
      expect(check(line, [...facts])).toEqual({ line });
  });

  it("still drops a currency the facts never mention, an invented name and an invented figure", () => {
    expect(check("Found ₹2 lakh crore. Now pulling the EUR conversion.", RUPEE_FACTS)).toEqual({
      reason: 'names "EUR", which the cited facts do not',
    });
    expect(check("Found sales of US$1.3 billion.", ["read: sales reached ₹1.3 billion"])).toEqual({
      reason: 'names "US$1.3", which the cited facts do not',
    });
    expect(check("Found ₹2 lakh crore, and I'm reading Euromonitor.", RUPEE_FACTS)).toEqual({
      reason: 'names "Euromonitor", which the cited facts do not',
    });
    // The live test's 120b line: a dollar conversion the facts do not hold.
    expect(check("Found ₹2 lakh crore (≈$24 billion) today.", RUPEE_FACTS)).toEqual({
      reason: "a number the cited facts do not hold",
    });
    expect(
      check("Found sales of $2.6 billion.", ["read: sales reached USD 1.3 billion in 2024"])
    ).toEqual({ reason: "a number the cited facts do not hold" });
  });
});
