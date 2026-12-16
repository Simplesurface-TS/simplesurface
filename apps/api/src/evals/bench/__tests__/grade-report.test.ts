import { describe, expect, it } from "vitest";
import type { BenchExpectation } from "@simplesurface/shared";
import { grade, type GradeFiling, type GradeInput } from "../grade.js";
import { DONE_OK, input, reportOf, step } from "./fixtures.js";

const one = (i: GradeInput, e: BenchExpectation) => {
  const r = grade(i, [e]);
  return r.checks.find((c) => c.type === e.type)!;
};

const PLANNED = `# Market entry brief

## 1. Executive summary

To come

## 2. Market size and growth

To come

## 3. Customer segments

To come
`;

const FILLED = `# Market entry brief

## 1. Executive summary

India is the largest coffee market in South Asia and specialty roasters are growing fastest there [1].

## 2. Market size and growth

The Indian coffee market was worth INR 1,200 crore in 2025 and is forecast to grow at 7% a year [1].

| Year | INR crore |
| --- | --- |
| 2024 | 1,120 |
| 2025 | 1,200 |

## 3. Customer segments

Cafe chains buy most of the espresso machines sold, followed by independent roasters and offices [2].
`;

describe("grade — the report's parts", () => {
  it("parts_count compares the top-level parts, and needs a report", () => {
    const i = input({ report: reportOf(PLANNED) });
    expect(one(i, { type: "parts_count", n: 3 })).toMatchObject({
      pass: true,
      detail: "3 parts (needs 3)",
    });
    expect(one(i, { type: "parts_count", n: 6 })).toMatchObject({
      pass: false,
      detail: "3 parts (needs 6)",
    });
    expect(one(input(), { type: "parts_count", n: 3 })).toMatchObject({
      pass: false,
      detail: "the thread has no simpledoc",
    });
  });

  it("parts_order: parts that write their own number must carry the number of their place", () => {
    expect(one(input({ report: reportOf(PLANNED) }), { type: "parts_order" })).toMatchObject({
      pass: true,
      detail: "3 parts, numbered 1 to 3 (3 by their own number)",
    });
    const unnumbered = reportOf(
      "# T\n\n## Market\n\nText here.\n\n## Customers\n\nText here too.\n"
    );
    expect(one(input({ report: unnumbered }), { type: "parts_order" })).toMatchObject({
      pass: true,
      detail: "2 parts, numbered 1 to 2 by place",
    });
    const gap = reportOf("# T\n\n## 1. One\n\nA.\n\n## 2. Two\n\nB.\n\n## 4. Four\n\nC.\n");
    expect(one(input({ report: gap }), { type: "parts_order" })).toMatchObject({
      pass: false,
      detail: `part 3 "4. Four" is numbered 4`,
    });
    const swapped = reportOf("# T\n\n## 2. Two\n\nB.\n\n## 1. One\n\nA.\n");
    expect(one(input({ report: swapped }), { type: "parts_order" }).pass).toBe(false);
    expect(one(input(), { type: "parts_order" }).pass).toBe(false);
  });

  it("parts_filled: passes when every part has text, names the first part still To come", () => {
    expect(one(input({ report: reportOf(FILLED) }), { type: "parts_filled" })).toMatchObject({
      pass: true,
      detail: "all 3 parts have text",
    });
    const half = reportOf(FILLED.replace(/Cafe chains[^\n]*/, "To come"));
    const c = one(input({ report: half }), { type: "parts_filled" });
    expect(c.pass).toBe(false);
    expect(c.detail).toBe(`part 3 "3. Customer segments" still To come (1 of 3 unfilled)`);
    expect(one(input({ report: reportOf(PLANNED) }), { type: "parts_filled" }).detail).toMatch(
      /^part 1 .* still To come \(3 of 3 unfilled\)$/
    );
    expect(one(input(), { type: "parts_filled" }).pass).toBe(false);
  });
});

describe("grade — no_duplicate_text", () => {
  const SENTENCE =
    "The Indian coffee market was worth INR 1,200 crore in 2025 and is forecast to grow at 7% a year.";

  it("passes a report whose sentences each appear once", () => {
    expect(one(input({ report: reportOf(FILLED) }), { type: "no_duplicate_text" })).toMatchObject({
      pass: true,
      detail: "no sentence of 12 words or more repeats",
    });
  });

  it("fails the same answer filed twice, in the same part or in two", () => {
    const sameAnswerTwice = reportOf(
      `# T\n\n## 1. Market\n\n${SENTENCE} [1]\n\n${SENTENCE} [2]\n\n## 2. Other\n\nSomething else entirely about roasters and their prices over the years.\n`
    );
    const c = one(input({ report: sameAnswerTwice }), { type: "no_duplicate_text" });
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/appears 2 times \(part 1\)/);
    const twoParts = reportOf(
      `# T\n\n## 1. Market\n\n${SENTENCE}\n\n## 2. Size\n\n${SENTENCE.toUpperCase()}\n`
    );
    expect(one(input({ report: twoParts }), { type: "no_duplicate_text" }).detail).toMatch(
      /appears 2 times \(part 1, 2\)/
    );
  });

  it("minWords decides how short a repeated sentence still counts", () => {
    const short = reportOf(
      "# T\n\n## 1. A\n\nProfits rose sharply.\n\n## 2. B\n\nProfits rose sharply.\n"
    );
    expect(one(input({ report: short }), { type: "no_duplicate_text" }).pass).toBe(true);
    expect(one(input({ report: short }), { type: "no_duplicate_text", minWords: 3 }).pass).toBe(
      false
    );
  });

  it("a repeated table row counts, and a report with no parts to compare passes", () => {
    const row =
      "| Cafe chains | buy most of the espresso machines sold in the major cities | 52% |";
    const table = (n: number) =>
      `## ${n}. P${n}\n\n| Who | What | Share |\n| --- | --- | --- |\n${row}\n`;
    const dup = reportOf(`# T\n\n${table(1)}\n${table(2)}`);
    expect(one(input({ report: dup }), { type: "no_duplicate_text", minWords: 10 }).pass).toBe(
      false
    );
    expect(one(input(), { type: "no_duplicate_text" }).pass).toBe(true);
  });
});

describe("grade — claims_match_facts", () => {
  const filedStep = step("report", { output: { filed: 1 } });
  const filing = (holds: string, kind = "added_to_part"): GradeFiling => ({
    entries: [{ kind, where: "2 · Market size", what: "market size", holds }],
    notFiled: null,
  });
  const reply = (text: string, over: Partial<GradeInput> = {}) =>
    input({ answer: { text, segments: [], toolCalls: [] }, ...over });

  it("passes a reply that claims nothing about the report", () => {
    expect(
      one(reply("The market is INR 1,200 crore. Want me to add it to the report?"), {
        type: "claims_match_facts",
      })
    ).toMatchObject({ pass: true, detail: "the reply claims nothing was put in the simpledoc" });
  });

  it("an offer, a denial or a condition is not a claim", () => {
    for (const text of [
      "I can add this to the report if you like.",
      "I haven't added anything to the report yet.",
      "Once you confirm, I'll put the table in the report.",
      "Nothing was added to the report.",
    ])
      expect(one(reply(text), { type: "claims_match_facts" }).pass, text).toBe(true);
  });

  it("fails a claim when no report step filed anything", () => {
    const c = one(reply("I've added the table to the report."), { type: "claims_match_facts" });
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/but no report step filed anything/);
    const zero = reply("I've added the table to the report.", {
      steps: [step("report", { output: { filed: 0 } }), DONE_OK],
    });
    expect(one(zero, { type: "claims_match_facts" }).pass).toBe(false);
  });

  it("passes a claim backed by a filing, and a named shape must match what the filing holds", () => {
    const ok = reply("I added the table and two paragraphs to the report.", {
      steps: [filedStep, DONE_OK],
      filings: [filing("a table and 2 paragraphs")],
    });
    expect(one(ok, { type: "claims_match_facts" })).toMatchObject({
      pass: true,
      detail: "1 claim of adding to the simpledoc, backed by 1 filing",
    });
    const wrong = reply("I added the table to the report.", {
      steps: [filedStep, DONE_OK],
      filings: [filing("2 paragraphs")],
    });
    const c = one(wrong, { type: "claims_match_facts" });
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/names a table, the filing holds 2 paragraphs/);
    const noFiling = reply("I put a list in the report.", { steps: [filedStep, DONE_OK] });
    expect(one(noFiling, { type: "claims_match_facts" }).detail).toMatch(
      /names a list, the filing holds nothing it counted/
    );
  });

  it("a new part is claimed only when the filing made one", () => {
    const text = "I filed it as a new part of the report.";
    const base = { steps: [filedStep, DONE_OK] };
    expect(
      one(reply(text, { ...base, filings: [filing("a paragraph", "added_to_part")] }), {
        type: "claims_match_facts",
      }).pass
    ).toBe(false);
    expect(
      one(reply(text, { ...base, filings: [filing("a paragraph", "new_part")] }), {
        type: "claims_match_facts",
      }).pass
    ).toBe(true);
  });
});
