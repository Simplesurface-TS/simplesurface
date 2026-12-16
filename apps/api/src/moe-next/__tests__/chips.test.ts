/**
 * The chips Moe writes under its answer (moe-next/chips.ts): code takes the block out of the answer, checks shape and
 * length, and gives one kind or nothing. No words are judged.
 */
import { describe, expect, it } from "vitest";
import {
  answerHeadings,
  checkChips,
  NEXT_QUESTION_VOICE,
  canMakeThisTurn,
  repeats,
  splitChips,
  tidyChips,
} from "../chips.js";
import { MOE_CHIPS } from "../agent.js";
import { FILING_PLANNER_RULES } from "../update/prompts.js";

const LIMITS = { max: 3, chars: 200 };
const block = (body: string) => `\`\`\`chips\n${body}\n\`\`\``;
const ASKS =
  "Capsules sold 2.1 billion units in Germany in 2024 [S1.1].\n\n" +
  "Two quick questions: does this storyline look right, and who's the reader?";

describe("splitChips", () => {
  it("an answer that cites and then asks keeps its replies, and the block leaves the answer", () => {
    const out = splitChips(
      `${ASKS}\n\n${block('{"reply_with":["Looks right, go ahead","Change the order: risks first","Our clients"]}')}`,
      LIMITS
    );
    expect(out.answer).toBe(ASKS);
    expect(out.chips).toEqual({
      kind: "reply_with",
      items: ["Looks right, go ahead", "Change the order: risks first", "Our clients"],
    });
    expect(out.dropped).toBeUndefined();
  });

  it("a plain answer keeps its next questions", () => {
    const out = splitChips(
      `Revenue was SEK 176bn [S2.1].\n\n${block('{"next_questions":["Which division grew fastest?","What drove margins?"]}')}`,
      LIMITS
    );
    expect(out.answer).toBe("Revenue was SEK 176bn [S2.1].");
    expect(out.chips).toEqual({
      kind: "next_questions",
      items: ["Which division grew fastest?", "What drove margins?"],
    });
  });

  it("no block: the answer as written, no chips, nothing dropped", () => {
    expect(splitChips(ASKS, LIMITS)).toEqual({ answer: ASKS, chips: null });
  });

  it("never both: a block naming both kinds gives none", () => {
    const out = splitChips(
      `${ASKS}\n\n${block('{"reply_with":["Yes"],"next_questions":["Why?"]}')}`,
      LIMITS
    );
    expect(out.answer).toBe(ASKS);
    expect(out.chips).toBeNull();
    expect(out.dropped).toBe("both kinds in one block");
  });

  it("a malformed block gives none, and never reaches the analyst as text", () => {
    for (const body of [
      "{not json",
      "[]",
      '{"other":["x"]}',
      '{"reply_with":"Yes"}',
      '{"reply_with":[1,2]}',
      '{"reply_with":["  "]}',
      `{"reply_with":["${"x".repeat(201)}"]}`,
    ]) {
      const out = splitChips(`${ASKS}\n\n${block(body)}`, LIMITS);
      expect(out.answer, body).toBe(ASKS);
      expect(out.chips, body).toBeNull();
      expect(out.dropped, body).toBeTruthy();
    }
  });

  it("a block cut off before its closing fence is taken out too", () => {
    const out = splitChips(`${ASKS}\n\n\`\`\`chips\n{"reply_with":["Yes, go`, LIMITS);
    expect(out.answer).toBe(ASKS);
    expect(out.chips).toBeNull();
  });

  it("keeps at most the setting's count, trims and drops repeats", () => {
    const out = splitChips(block('{"next_questions":["  A?  ","A?","B?","C?","D?"]}'), {
      max: 2,
      chars: 200,
    });
    expect(out.chips).toEqual({ kind: "next_questions", items: ["A?", "B?"] });
  });

  it("the last block wins and every block leaves the answer", () => {
    const out = splitChips(
      `${block('{"reply_with":["Old"]}')}\nBody.\n\n${block('{"next_questions":["New?"]}')}`,
      LIMITS
    );
    expect(out.answer).toBe("Body.");
    expect(out.chips).toEqual({ kind: "next_questions", items: ["New?"] });
  });

  it("a fence of another language holding anything but chips is left alone", () => {
    const text = 'Here:\n\n```json\n{"region":"EU","units":2100}\n```';
    expect(splitChips(text, LIMITS)).toEqual({ answer: text, chips: null });
  });
});

describe("splitChips: a chips object written outside the chips fence (read by its keys, not its words)", () => {
  const NEXT = {
    kind: "next_questions",
    items: ["Which division grew fastest?", "What drove margins?"],
  };
  const ONE_LINE = '{"next_questions":["Which division grew fastest?","What drove margins?"]}';
  const MANY_LINES =
    '{\n  "next_questions": [\n    "Which division grew fastest?",\n    "What drove margins?"\n  ]\n}';

  it.each([
    ["a json fence", `${ASKS}\n\n\`\`\`json\n${MANY_LINES}\n\`\`\``],
    ["a plain fence", `${ASKS}\n\n\`\`\`\n${ONE_LINE}\n\`\`\``],
    ["a bare object over many lines", `${ASKS}\n\n${MANY_LINES}`],
    ["a bare object on one line", `${ASKS}\n\n${ONE_LINE}\n`],
    ["a one-line fence", `${ASKS}\n\`\`\`json ${ONE_LINE} \`\`\``],
    ["a json fence cut short", `${ASKS}\n\n\`\`\`json\n${ONE_LINE}`],
  ])("%s leaves the answer, and gives its chips", (_shape, text) => {
    const out = splitChips(text, LIMITS);
    expect(out.answer).toBe(ASKS);
    expect(out.chips).toEqual(NEXT);
    expect(out.dropped).toBeUndefined();
  });

  it("a trailing object with any other key is the answer's own: it stays, and gives no chips", () => {
    for (const text of [
      `${ASKS}\n\n{"next_questions":["Why?"],"region":"EU"}`,
      `${ASKS}\n\n\`\`\`json\n{"reply_with":["Yes"],"note":1}\n\`\`\``,
      `${ASKS}\n\n{}`,
    ]) {
      expect(splitChips(text, LIMITS), text).toEqual({ answer: text, chips: null });
    }
  });

  it("an object that is not last is the answer's own", () => {
    const text = `${ONE_LINE}\n\nThat is the shape the API returns.`;
    expect(splitChips(text, LIMITS)).toEqual({ answer: text, chips: null });
  });

  it("another block's closing fence before a bare object stays", () => {
    const code = "Run this:\n\n```python\nprint(1)\n```";
    const out = splitChips(`${code}\n${ONE_LINE}`, LIMITS);
    expect(out.answer).toBe(code);
    expect(out.chips).toEqual(NEXT);
  });

  it("both kinds in a trailing object: taken out, no chips (never both)", () => {
    const out = splitChips(`${ASKS}\n\n{"reply_with":["Yes"],"next_questions":["Why?"]}`, LIMITS);
    expect(out.answer).toBe(ASKS);
    expect(out.chips).toBeNull();
    expect(out.dropped).toBe("both kinds in one block");
  });
});

describe("checkChips", () => {
  it("0 turns the chips off", () => {
    expect(checkChips({ reply_with: ["Yes"] }, { max: 0, chars: 200 }).chips).toBeNull();
  });
});

describe("the make step (20 Nov)", () => {
  const INDIA = "India added 24.5 GW of solar in 2025 [S1.1].";
  const Q1 = "Compare India's 24.5 GW with Germany's 2025 installs";
  const Q2 = "What would have to be true for India to miss 30 GW in 2026?";
  const DECK = "Make a 6-slide deck on India's 2025 solar build-out";

  it("rides with the next questions, and the block leaves the answer", () => {
    const out = splitChips(
      `${INDIA}\n\n${block(JSON.stringify({ next_questions: [Q1, Q2], make: { deck: DECK } }))}`,
      LIMITS
    );
    expect(out.answer).toBe(INDIA);
    expect(out.chips).toEqual({
      kind: "next_questions",
      items: [Q1, Q2],
      make: { kind: "deck", text: DECK },
    });
    expect(out.dropped).toBeUndefined();
  });

  it("is read as a trailing object too, and in the kind/text spelling", () => {
    const out = splitChips(
      `${INDIA}\n\n{"next_questions":["${Q1}"],"make":{"kind":"spreadsheet","text":"Make a spreadsheet of India's installs by year"}}`,
      LIMITS
    );
    expect(out.answer).toBe(INDIA);
    expect(out.chips?.make).toEqual({
      kind: "spreadsheet",
      text: "Make a spreadsheet of India's installs by year",
    });
  });

  it("counts toward the most chips shown: the first question and the last (the check) stay", () => {
    const out = checkChips(
      { next_questions: ["A one?", "B two?", "C three?"], make: { deck: DECK } },
      LIMITS
    );
    expect(out.chips).toEqual({
      kind: "next_questions",
      items: ["A one?", "C three?"],
      make: { kind: "deck", text: DECK },
    });
  });

  it("alone is a set of its own", () => {
    expect(
      checkChips({ make: { simpledoc: "Add the 24.5 GW finding to the simpledoc" } }, LIMITS).chips
    ).toEqual({
      kind: "next_questions",
      items: [],
      make: { kind: "simpledoc", text: "Add the 24.5 GW finding to the simpledoc" },
    });
  });

  it("a malformed or unknown make step never costs the block its questions", () => {
    for (const make of [
      { video: "Make a video" },
      "deck",
      ["deck"],
      { deck: "x".repeat(201) },
      { deck: 3 },
    ]) {
      const out = checkChips({ next_questions: [Q1], make }, LIMITS);
      expect(out.chips, JSON.stringify(make)).toEqual({ kind: "next_questions", items: [Q1] });
      expect(out.dropped).toBe("the make step is malformed");
    }
  });

  it("beside replies it is left out: Moe asked something, the replies answer it", () => {
    const out = checkChips({ reply_with: ["Yes, go ahead"], make: { deck: DECK } }, LIMITS);
    expect(out.chips).toEqual({ kind: "reply_with", items: ["Yes, go ahead"] });
    expect(out.dropped).toBe("a make step beside reply_with");
  });
});

describe("tidyChips: only what code can prove", () => {
  const CAN = { simpledoc: true, deck: true, spreadsheet: true };
  const QUESTION = "How much solar did India add in 2025?";
  const ANSWER =
    "India added 24.5 GW of solar in 2025 [S1.1].\n\n## Rooftop versus utility scale\n\nUtility scale led [S1.2].\n\n**Risks to the 2026 pipeline**\n\nModule prices [S2.1].";
  const next = (
    items: string[],
    make?: { kind: "simpledoc" | "deck" | "spreadsheet"; text: string }
  ) => ({ kind: "next_questions" as const, items, ...(make ? { make } : {}) });
  const tidy = (chips: Parameters<typeof tidyChips>[0], can = CAN) =>
    tidyChips(chips, { question: QUESTION, answer: ANSWER, can });

  it("reads the answer's headings: markdown headings and one-bold-phrase lines", () => {
    expect(answerHeadings(ANSWER)).toEqual([
      "Rooftop versus utility scale",
      "Risks to the 2026 pipeline",
    ]);
  });

  it("a question that repeats the analyst's message is left out, reordered too", () => {
    const out = tidy(
      next([
        "How much solar did India add in 2025",
        "India 2025 solar: how much?",
        "Compare with Germany's 2025 installs",
      ])
    );
    expect(out.chips?.items).toEqual(["Compare with Germany's 2025 installs"]);
    expect(out.dropped).toContain("repeats the question or a heading");
  });

  it("a question a heading of the answer already covers is left out", () => {
    const out = tidy(
      next([
        "What are the risks to the 2026 pipeline?",
        "Which states added the most rooftop in 2025?",
      ])
    );
    expect(out.chips?.items).toEqual(["Which states added the most rooftop in 2025?"]);
  });

  it("one new subject makes it a new step; a short check is never held against the question", () => {
    expect(repeats("Compare India's 2025 solar additions with Germany's", QUESTION)).toBe(false);
    expect(repeats("How much solar did India add in 2024?", QUESTION)).toBe(false);
    expect(repeats("What would change this view?", QUESTION)).toBe(false);
    expect(repeats("Why?", QUESTION)).toBe(false);
    // A pasted brief names many subjects: a chip about two of them is still a new step.
    const brief =
      "Brief: India solar 2025, rooftop, utility scale, module prices, tariffs, auctions, Gujarat, Rajasthan, " +
      "storage tenders, transmission, curtailment, manufacturing, exports and financing costs.";
    expect(repeats("How did module prices move against tariffs?", brief)).toBe(false);
  });

  it("a make step with nothing behind it this turn is left out; the questions stay", () => {
    const deck = {
      kind: "deck" as const,
      text: "Make a 6-slide deck on India's 2025 solar build-out",
    };
    const off = tidy(next(["Compare with Germany's 2025 installs"], deck), { ...CAN, deck: false });
    expect(off.chips).toEqual(next(["Compare with Germany's 2025 installs"]));
    expect(off.dropped).toBe("the deck step has nothing to act on this turn");
    expect(tidy(next(["Compare with Germany's 2025 installs"], deck)).chips?.make).toEqual(deck);
    const doc = { kind: "simpledoc" as const, text: "Add the 24.5 GW finding to the simpledoc" };
    expect(tidy(next([], doc), { ...CAN, simpledoc: false }).chips).toBeNull();
  });

  it("the words go out as Moe wrote them: code never capitalises", () => {
    const items = [
      "iPhone 16 unit sales against iPhone 15 in the first quarter",
      "eBay's 2025 take rate against Etsy's",
      "mRNA vaccine revenue at Moderna in 2025 vs 2024",
      "adidas's 2025 margin against Nike's",
    ];
    const make = { kind: "spreadsheet" as const, text: "make a spreadsheet of GW added by year" };
    expect(tidy(next(items, make)).chips).toEqual(next(items, make));
  });

  it("a check on the same subject as the question is a new step, not a repeat", () => {
    expect(
      repeats(
        "Verify Atlas Copco's 2025 revenue against the latest report",
        "What was Atlas Copco's revenue in 2025?"
      )
    ).toBe(false);
    expect(repeats("Is India's 2025 solar figure current?", QUESTION)).toBe(false);
    const out = tidy(next(["Is India's 2025 solar figure current?"]));
    expect(out.chips?.items).toEqual(["Is India's 2025 solar figure current?"]);
  });

  it("replies and no chips pass through untouched", () => {
    const replies = {
      kind: "reply_with" as const,
      items: ["How much solar did India add in 2025?"],
    };
    expect(tidy(replies)).toEqual({ chips: replies });
    expect(tidy(null)).toEqual({ chips: null });
  });
});

describe("canMakeThisTurn: a make step only where the turn can act on it", () => {
  const base = {
    offered: new Set(["make_file", "put_in_report"]),
    formats: ["pptx", "docx", "xlsx"],
    claims: 2,
    asks: false,
    cardsOffered: 0,
  };
  it("all three with the tools, the formats and a cited answer", () => {
    expect(canMakeThisTurn(base)).toEqual({ simpledoc: true, deck: true, spreadsheet: true });
  });
  it("no spreadsheet on a server that can't make xlsx (no file box), though make_file is offered", () => {
    expect(canMakeThisTurn({ ...base, formats: ["pptx", "docx"] })).toEqual({
      simpledoc: true,
      deck: true,
      spreadsheet: false,
    });
  });
  it("no file step under a card this turn put up, or without make_file", () => {
    expect(canMakeThisTurn({ ...base, cardsOffered: 1 })).toMatchObject({
      deck: false,
      spreadsheet: false,
    });
    expect(canMakeThisTurn({ ...base, offered: new Set(["put_in_report"]) })).toMatchObject({
      deck: false,
      spreadsheet: false,
    });
  });
  it("no simpledoc step without put_in_report, a cited claim, or when the answer asks", () => {
    expect(canMakeThisTurn({ ...base, offered: new Set(["make_file"]) }).simpledoc).toBe(false);
    expect(canMakeThisTurn({ ...base, claims: 0 }).simpledoc).toBe(false);
    expect(canMakeThisTurn({ ...base, asks: true }).simpledoc).toBe(false);
  });
});

describe("the chips guidance (prompt:agent.CHIPS) teaches by pairs", () => {
  it("holds good and weak examples, the order, and each make kind", () => {
    for (const part of [
      "Good,",
      "Weak,",
      "Go deeper",
      "Check",
      '"simpledoc"',
      '"deck"',
      '"spreadsheet"',
    ])
      expect(MOE_CHIPS, part).toContain(part);
  });
});

describe("next questions read the same wherever they are written (backlog #15)", () => {
  it("the chips guidance and the filing call's next questions carry the one voice sentence", () => {
    expect(MOE_CHIPS).toContain(NEXT_QUESTION_VOICE);
    expect(FILING_PLANNER_RULES).toContain(NEXT_QUESTION_VOICE);
    expect(NEXT_QUESTION_VOICE).toContain("never Moe asking the analyst");
  });
});
