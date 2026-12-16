/**
 * Walk of 11 Nov (run 7d49f088, "Write a one-page brief … as a .docx"): the spend limit stopped the research
 * ("Stopping here: this answer reached its spend limit"), so the answer was written with tools off. The host ignored
 * that and Moe called make_file; the run answered "No more tool use. Write the answer." and Moe wrote "I couldn't
 * generate the .docx this turn — the file tool is unavailable right now". The correction round then made the card.
 *
 * A call that spends nothing (a file offer) now still runs in the write, once; any other call is still refused. The
 * model and the search are scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ExaModule from "../../lib/search-providers/exa.js";
import type { CallOpts, CallResult, Msg } from "../llm.js";

const writes: Msg[][] = [];
/** What the scripted model calls in the write, in order; then it answers. */
let script: { name: string; arguments: string }[][] = [];
const result = (
  content: string | null,
  model: CallOpts["model"],
  calls: { name: string; arguments: string }[] = []
): CallResult => ({
  message: {
    role: "assistant",
    content,
    ...(calls.length
      ? {
          tool_calls: calls.map((c, i) => ({
            id: `w${writes.length}-${i}`,
            type: "function" as const,
            function: c,
          })),
        }
      : {}),
  },
  finish: calls.length ? "tool_calls" : "stop",
  host: "together",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.01,
});

vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    if (o.toolChoice !== "none") return result("Searching.", o.model);
    writes.push([...o.messages]);
    const calls = script.shift();
    if (calls) return result(null, o.model, calls);
    return result("The brief is in the simpledoc; the DOCX card is ready below.", o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result("{}", o.model)],
  })),
}));

vi.mock("../../lib/search-providers/exa.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ExaModule>()),
  exaSearch: async () => ({ hits: [], usd: 0 }),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import { REPORT_BUDGET_USD, modelFor } from "../models.js";
import { newTurnLedger } from "../ledger.js";

const DOCX = { name: "make_file", arguments: JSON.stringify({ format: "docx" }) };

/** A turn whose report is already at its budget: no research round, straight to the write with tools off. */
const turn = () => {
  const makeFile = vi.fn(async () => ({
    text: "Offer shown: DOCX file of the simpledoc (The vacuum pump market in Europe). The analyst starts it with “Make the DOCX file”.",
    segment: { type: "file_offer", offerId: "a1c3871c-631e-417b-8b8b-5f1e73e5aa65" },
  }));
  const ledger = newTurnLedger();
  const run = runAgentTurn({
    agent: { ...MOE, model: modelFor("casual", "research") },
    tier: "casual",
    question: "Write a one-page brief on the vacuum pump market in Europe as a .docx.",
    depth: "standard",
    today: "2026-11-11",
    reportSpentUsd: REPORT_BUDGET_USD,
    makeFile,
    ledger,
  });
  return { run, makeFile, ledger };
};

const PUT = {
  name: "put_in_report",
  arguments: JSON.stringify({ content: "## Vacuum pumps\n\nThe market grew in 2025." }),
};
const FILED_NOTE = "This answer goes into the simpledoc as soon as you finish it.";

/** R1a (5 Dec walk): the same write, with code to file the answer once it is saved (or not). */
const filingTurn = (forcedPutResult: () => string | null) => {
  const putInReport = vi.fn(async () => ({ text: "Filed." }));
  const run = runAgentTurn({
    agent: { ...MOE, model: modelFor("casual", "research") },
    tier: "casual",
    question: "How big is the vacuum pump market in Europe? Put it in the simpledoc.",
    depth: "standard",
    today: "2026-12-05",
    reportSpentUsd: REPORT_BUDGET_USD,
    putInReport,
    forcedPutResult,
  });
  return { run, putInReport };
};

const toolReplies = (msgs: Msg[]) =>
  msgs.filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));

describe("the answer's write after the research stopped", () => {
  beforeEach(() => {
    writes.length = 0;
    script = [];
  });

  it("a file offer Moe calls still runs: the card is made and Moe hears it, not 'No more tool use' alone", async () => {
    script = [[DOCX]];
    const { run, makeFile, ledger } = turn();
    const done = await run;
    expect(makeFile).toHaveBeenCalledTimes(1);
    expect(done.answer).toBe("The brief is in the simpledoc; the DOCX card is ready below.");
    const replies = toolReplies(writes.at(-1)!);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("Offer shown: DOCX file of the simpledoc");
    expect(ledger.entries.map((e) => [e.tool, e.outcome])).toContainEqual(["make_file", "done"]);
  });

  it("a research call is still refused, and a free call runs once however often it is repeated", async () => {
    script = [
      [DOCX, { name: "search", arguments: JSON.stringify({ query: "vacuum pumps" }) }],
      [DOCX],
    ];
    const { run, makeFile } = turn();
    const done = await run;
    expect(makeFile).toHaveBeenCalledTimes(1);
    const first = toolReplies(writes[1]!);
    expect(first[0]).toContain("Offer shown");
    // The refusal says what is true (12 Nov): the research time is over, the tool works; never "unavailable".
    expect(first[1]).toMatch(/^Not run: the research time for this question is over/);
    expect(first[1]).toMatch(/The tool works: never tell the analyst it is unavailable\./);
    expect(toolReplies(writes.at(-1)!).at(-1)).toBe(first[1]);
    expect(done.answer).toBe("The brief is in the simpledoc; the DOCX card is ready below.");
  });

  // R1a (5 Dec walk, chat dd68a94f): the write called put_in_report, heard "Not run … say what is left to do", and
  // wrote "I couldn't file it" over an answer code then filed (fileForcedAnswer).
  it("put_in_report in the write hears that the answer goes in when code will file it, and does not run", async () => {
    script = [[PUT]];
    const { run, putInReport } = filingTurn(() => FILED_NOTE);
    await run;
    expect(putInReport).not.toHaveBeenCalled();
    expect(toolReplies(writes.at(-1)!)).toEqual([FILED_NOTE]);
  });

  it("put_in_report in the write still hears that it did not run when nothing will be filed", async () => {
    script = [[PUT]];
    const { run, putInReport } = filingTurn(() => null);
    await run;
    expect(putInReport).not.toHaveBeenCalled();
    expect(toolReplies(writes.at(-1)!)[0]).toMatch(
      /^Not run: the research time for this question is over/
    );
  });
});
