/**
 * A part a card waits on, written beside the make_file call (6 Nov, add a slide on staging; decks d3 t3). Moe writes the
 * part in the message that calls make_file, then only lines about the work after the card ("built from the part
 * above"). The answer was that last message alone, so the part was never stored, Start found nothing under its heading,
 * and asking again did the same. The part the card names is now kept in the answer, by its heading, as Start matches it.
 * The model and the search are scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ExaModule from "../../lib/search-providers/exa.js";
import type { CallOpts, CallResult, ToolCall } from "../llm.js";
import type { MakeFile } from "../tools.js";

const result = (
  content: string | null,
  model: CallOpts["model"],
  tool_calls?: ToolCall[]
): CallResult => ({
  message: { role: "assistant", content, ...(tool_calls ? { tool_calls } : {}) },
  finish: "stop",
  host: "together",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});

const call = (id: string, name: string, args: unknown): ToolCall => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});

const HEADING = "Post-harvest losses: what they cost";
const PART = `## ${HEADING}\n\nIndia loses about ₹1.53 lakh crore of produce a year after harvest [S1.1].`;
const CLOSING =
  "The card is up to add the new slide after slide 6, built from the part above. It will land as slide 7, " +
  "ahead of the closing slide. One thing to note: NABCONS and CIPHET measure the losses differently.";
const ADD = {
  edit: {
    fileId: "f1",
    changes: [
      {
        kind: "add",
        slide: 6,
        from: { answerParts: [{ part: HEADING, answer: 4 }] },
        headline: "Post-harvest losses cost India about ₹1.5 lakh crore a year",
      },
    ],
  },
};

/** How the scripted model behaves this test. */
let script: (round: number, o: CallOpts) => CallResult;
let round = 0;
vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => script(++round, o)),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [{ i: 0, verdict: "supported" }], replacements: [] },
    calls: [result("{}", o.model)],
  })),
}));

vi.mock("../../lib/search-providers/exa.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ExaModule>()),
  exaSearch: async () => ({
    hits: [
      {
        url: "https://www.nabcons.com/post-harvest",
        title: "Post-harvest losses in India",
        highlights: ["India loses about ₹1.53 lakh crore of produce a year after harvest."],
      },
    ],
    usd: 0.007,
  }),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";

/** make_file as the server answers it: a change card whose new slide names a part of this turn's answer (4). */
function cardNaming(parts: string[] | null): MakeFile {
  return async () => ({
    text: "Change card shown (offer://o1). Waiting on the answer you are writing now: …",
    segment: { type: "file_offer", offerId: "o1" },
    ...(parts ? { awaits: parts } : {}),
  });
}

/** `oneRound`: a turn with one research round, so its answer is the forced write. */
const ask = (makeFile: MakeFile, oneRound = false) =>
  runAgentTurn({
    agent: MOE,
    question: "Add one more slide on the post-harvest losses and what they cost.",
    depth: "quick",
    ...(oneRound ? { budget: { rounds: 1, searches: 2, reads: 1, minutes: 1 } } : {}),
    today: "2026-11-06",
    makeFile,
  });

describe("runAgentTurn — a part the turn's card waits on", () => {
  beforeEach(() => {
    round = 0;
  });

  it("written beside the make_file call, then only lines about the work: the part is kept in the answer", async () => {
    script = (n, o) => {
      if (n === 1) return result(null, o.model, [call("s1", "search", { query: "post-harvest" })]);
      if (n === 2) return result(PART, o.model, [call("m1", "make_file", ADD)]);
      return result(CLOSING, o.model);
    };
    const turn = await ask(cardNaming([HEADING]));
    // What Start reads: the heading the card names, with its cited sentence, above Moe's lines about the card.
    expect(turn.answer).toContain(`## ${HEADING}`);
    expect(turn.answer).toContain("₹1.53 lakh crore");
    expect(turn.answer.indexOf(HEADING)).toBeLessThan(turn.answer.indexOf("The card is up"));
    expect(turn.stats.keptParts).toEqual([HEADING]);
  });

  it("the same when the last message is the forced write (a turn out of research rounds)", async () => {
    script = (n, o) =>
      n === 1
        ? result(PART, o.model, [
            call("s1", "search", { query: "post-harvest" }),
            call("m1", "make_file", ADD),
          ])
        : result(CLOSING, o.model);
    const turn = await ask(cardNaming([HEADING]), true);
    expect(turn.stats.forcedWrite).toBe(true);
    expect(turn.answer).toContain(`## ${HEADING}`);
    expect(turn.stats.keptParts).toEqual([HEADING]);
  });

  it("asking for the same card again: no new card, and the part it waits on is still kept", async () => {
    script = (n, o) =>
      n === 1
        ? result(PART, o.model, [
            call("s1", "search", { query: "post-harvest" }),
            call("m1", "make_file", ADD),
          ])
        : result(CLOSING, o.model);
    // make_file as the server answers an identical call (C4b): no segment, a pointer to the open card.
    const same: MakeFile = async () => ({
      text: "This card is already open: offer://o1, under an earlier answer in this chat.",
      segment: null,
      awaits: [HEADING],
    });
    const turn = await ask(same, true);
    expect(turn.answer).toContain(`## ${HEADING}`);
    expect(turn.stats.keptParts).toEqual([HEADING]);
  });

  it("a heading written as Start matches it (bold, numbered, other case) counts as the part", async () => {
    script = (n, o) => {
      if (n === 1) return result(null, o.model, [call("s1", "search", { query: "post-harvest" })]);
      if (n === 2)
        return result(
          PART.replace(`## ${HEADING}`, `### 7. **${HEADING.toUpperCase()}**`),
          o.model,
          [call("m1", "make_file", ADD)]
        );
      return result(CLOSING, o.model);
    };
    const turn = await ask(cardNaming([HEADING]));
    expect(turn.answer).toContain("₹1.53 lakh crore");
    expect(turn.stats.keptParts).toEqual([HEADING]);
  });

  it("the answer already holds the part: nothing is added twice", async () => {
    script = (n, o) => {
      if (n === 1) return result(null, o.model, [call("s1", "search", { query: "post-harvest" })]);
      if (n === 2) return result(PART, o.model, [call("m1", "make_file", ADD)]);
      return result(`${PART}\n\n${CLOSING}`, o.model);
    };
    const turn = await ask(cardNaming([HEADING]));
    expect(turn.answer.split(HEADING)).toHaveLength(2);
    expect(turn.stats.keptParts).toBeUndefined();
  });

  it("text beside a call that no card waits on stays out of the answer, as before", async () => {
    script = (n, o) => {
      if (n === 1) return result(null, o.model, [call("s1", "search", { query: "post-harvest" })]);
      if (n === 2) return result(PART, o.model, [call("m1", "make_file", ADD)]);
      return result(CLOSING, o.model);
    };
    const turn = await ask(cardNaming(null));
    expect(turn.answer).not.toContain(HEADING);
    expect(turn.stats.keptParts).toBeUndefined();
  });

  it("a part the card names that Moe wrote nowhere is not made up: the card says so when the turn ends", async () => {
    script = (n, o) => {
      if (n === 1) return result(null, o.model, [call("s1", "search", { query: "post-harvest" })]);
      if (n === 2) return result("Offering the card now.", o.model, [call("m1", "make_file", ADD)]);
      return result(CLOSING, o.model);
    };
    const turn = await ask(cardNaming([HEADING]));
    expect(turn.answer).not.toContain(HEADING);
    expect(turn.stats.keptParts).toBeUndefined();
  });
});
