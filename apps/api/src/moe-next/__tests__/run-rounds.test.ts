/**
 * The chat window's steps (LEAD-CONTRACT.md §8.1, §8.3): a round line when a round's calls are issued, built from the
 * calls' arguments only; cleaned result lines with no tool or model names; the check step with its count. The model
 * and the search are scripted; no paid call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ExaModule from "../../lib/search-providers/exa.js";
import type { CallOpts, CallResult, ToolCall } from "../llm.js";

const result = (
  content: string | null,
  model: CallOpts["model"],
  extra: { tool_calls?: ToolCall[]; reasoning_content?: string } = {}
): CallResult => ({
  message: { role: "assistant", content, ...extra },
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

let round = 0;
/** The model writes its whole answer beside its last tool call, then a one-line note. */
let draftBesideCall = false;
/** Moe asks the analyst first: no research, a message of questions only. */
let asking = false;
/** The first reply is only a chips block, with no answer above it. */
let chipsOnly = false;
/** Moe answers at once with words that cite nothing: a picture's or a placement's answer (C6). */
let uncited = false;
const UNCITED =
  "Done — a navy-and-teal abstract cover, with clean space for your title. It shows under this answer.\n" +
  "If you'd like a different feel, tell me and I'll draw another.";
const ASKS =
  "Before I start, two quick things:\n\n1. Who is the audience?\n2. Germany only, or Europe as well?";
const DRAFT = `Capsule sales in Germany were €1.3 billion in 2024 [S1.1]. ${"Detail. ".repeat(90)}`;
vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    round += 1;
    if (asking) return result(ASKS, o.model);
    if (uncited) return result(UNCITED, o.model);
    if (chipsOnly && round === 1)
      return result('```chips\n{"next_questions":["Which brands lead?"]}\n```', o.model);
    if (round === 1 && draftBesideCall)
      return result(DRAFT, o.model, {
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: { name: "search", arguments: JSON.stringify({ query: "pods 2024" }) },
          },
        ],
      });
    if (round === 2 && draftBesideCall) return result("My answer above is complete.", o.model);
    if (round === 1)
      return result(null, o.model, {
        reasoning_content:
          "The analyst wants German capsule sales. I should search for 2024 figures and work out growth.",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: "search",
              arguments: JSON.stringify({ query: "German capsule sales 2024" }),
            },
          },
          {
            id: "c2",
            type: "function",
            function: {
              name: "calculate",
              arguments: JSON.stringify({ expression: "1.3 / 1.2 - 1", label: "growth 2023–2024" }),
            },
          },
        ],
      });
    return result("Capsule sales in Germany were €1.3 billion in 2024 [S1.1].", o.model);
  }),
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
        url: "https://www.statista.com/capsules",
        title: "Capsule sales Germany",
        highlights: ["Capsule sales in Germany were €1.3 billion in 2024."],
      },
    ],
    usd: 0.007,
  }),
}));

import { chatJSON } from "../llm.js";
import { runAgentTurn, type RoundStart } from "../run.js";
import { MOE } from "../agent.js";
import { roundDetail, roundLine } from "../tools.js";
import { newEvidence, webSource } from "../evidence.js";
import type { Activity } from "../tools.js";

describe("runAgentTurn — the chat's steps", () => {
  beforeEach(() => {
    round = 0;
    draftBesideCall = false;
    asking = false;
    chipsOnly = false;
    vi.mocked(chatJSON).mockClear();
  });

  it("a reply that is only chips is no answer: Moe is asked again, and the answer is the next reply", async () => {
    chipsOnly = true;
    const turn = await runAgentTurn({
      agent: MOE,
      question: "How big were capsule sales in Germany in 2024?",
      depth: "quick",
      today: "2026-10-08",
    });
    expect(round).toBe(2);
    expect(turn.answer).toContain("€1.3 billion");
  });

  it("keeps the full answer written beside the last call, and says so without naming the machinery", async () => {
    draftBesideCall = true;
    const steps: Activity[] = [];
    const turn = await runAgentTurn({
      agent: MOE,
      question: "How big were capsule sales in Germany in 2024?",
      depth: "quick",
      today: "2026-10-08",
      onActivity: (a) => steps.push(a),
    });
    expect(turn.answer).toContain("€1.3 billion");
    const kept = steps.find((s) => s.kind === "note")!;
    expect(kept.text).toBe("Kept the full answer written with the last step");
    expect(kept.text).not.toMatch(/model|tool/i);
  });

  it("sends one round line as the calls are issued, then clean result lines and the check with its count", async () => {
    const rounds: RoundStart[] = [];
    const steps: Activity[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "How big were capsule sales in Germany in 2024?",
      depth: "quick",
      today: "2026-10-08",
      onRound: (r) => rounds.push(r),
      onActivity: (a) => steps.push(a),
    });

    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({
      n: 1,
      // Never the raw query in the line: it goes in the detail.
      line: "Searching the web; working out growth 2023–2024",
      detail: "German capsule sales 2024",
      calls: [
        { name: "search", args: { query: "German capsule sales 2024" } },
        { name: "calculate", args: { expression: "1.3 / 1.2 - 1", label: "growth 2023–2024" } },
      ],
      sources: 0,
    });
    // No page read yet: no titles for the chat voice.
    expect(rounds[0]!.titles).toEqual([]);

    const search = steps.find((s) => s.kind === "search")!;
    expect(search).toMatchObject({
      text: "Searched the web · 1 result",
      detail: "German capsule sales 2024",
      count: 1,
      sources: 1,
    });
    expect(steps.find((s) => s.kind === "calc")!.text).toMatch(/^Worked out growth 2023–2024 · /);
    // The check is the last step before the answer, with the number of claims: "Checking", then, once it has
    // returned, "Checked".
    expect(steps.slice(-2)).toEqual([
      expect.objectContaining({
        kind: "check",
        text: "Checking 1 claim against their sources",
        count: 1,
      }),
      expect.objectContaining({
        kind: "check",
        text: "Checked 1 claim against their sources",
        count: 1,
      }),
    ]);
    // Never a tool name or a model name in the strip.
    for (const s of steps) expect(s.text).not.toMatch(/calculate|search\b|GLM|DeepSeek|Kimi/);
  });
});

describe("runAgentTurn — a message that asks the analyst", () => {
  beforeEach(() => {
    round = 0;
    asking = true;
    vi.mocked(chatJSON).mockClear();
  });

  it("skips the claim check: no check step, no checker call, the questions kept as written", async () => {
    const steps: Activity[] = [];
    const turn = await runAgentTurn({
      agent: MOE,
      question: "Make me slides on the German capsule market.",
      depth: "quick",
      today: "2026-10-14",
      onActivity: (a) => steps.push(a),
    });
    expect(turn.answer).toBe(ASKS);
    expect(steps.some((s) => s.kind === "check")).toBe(false);
    expect(chatJSON).not.toHaveBeenCalled();
    expect(turn.claims.every((c) => c.verdict === undefined)).toBe(true);
  });
});

describe("runAgentTurn — an answer that cites nothing", () => {
  beforeEach(() => {
    round = 0;
    asking = false;
    uncited = true;
    vi.mocked(chatJSON).mockClear();
  });
  afterEach(() => {
    uncited = false;
  });

  it("has nothing to check against a source: no check step and no checker call (28 Oct: 'Checked 3 claims' on a picture)", async () => {
    const steps: Activity[] = [];
    const turn = await runAgentTurn({
      agent: MOE,
      question: "Make me a cover image",
      depth: "quick",
      today: "2026-10-28",
      onActivity: (a) => steps.push(a),
    });
    expect(turn.answer).toBe(UNCITED);
    // Three sentences, none citing a source: before C6 the strip read "Checked 3 claims against their sources".
    expect(turn.claims).toHaveLength(3);
    expect(turn.claims.every((c) => c.cites.length === 0)).toBe(true);
    expect(steps.some((s) => s.kind === "check")).toBe(false);
    expect(chatJSON).not.toHaveBeenCalled();
  });
});

describe("roundLine", () => {
  it("says it searches (with the count past one) and names the hosts read, never a query or a tool", () => {
    const ev = newEvidence();
    webSource(ev, { url: "https://www.statista.com/x", title: "X" });
    expect(
      roundLine(
        [
          { name: "search", args: { query: "pod prices France" } },
          { name: "search", args: { query: "pod prices Italy" } },
          { name: "read", args: { source: "S1", focus: "prices" } },
          { name: "read", args: { source: "https://www.euromonitor.com/a", focus: "x" } },
          { name: "place_on_canvas", args: { kind: "table" } },
        ],
        ev
      )
    ).toBe(
      "Searching the web (2 searches); reading statista.com and euromonitor.com; placing a table on the canvas"
    );
    expect(roundLine([{ name: "search", args: { query: "pod prices" } }], ev)).toBe(
      "Searching the web"
    );
    expect(roundLine([{ name: "unknown", args: {} }], ev)).toBe("");
  });

  it("roundDetail holds the queries, once each, for the step's detail", () => {
    expect(
      roundDetail([
        { name: "search", args: { query: "pod prices France" } },
        { name: "search", args: { query: " pod  prices Italy " } },
        { name: "search", args: { query: "pod prices France" } },
        { name: "read", args: { source: "S1" } },
      ])
    ).toBe("pod prices France; pod prices Italy");
    expect(roundDetail([{ name: "read", args: { source: "S1" } }])).toBe("");
  });
});
