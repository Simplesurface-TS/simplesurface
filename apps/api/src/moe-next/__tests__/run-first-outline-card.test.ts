/**
 * Live walk 28 Nov, step C4 (run e1e50f6c, "Looks right, research it"): the turn that researched a first outline used
 * all its rounds (10 rounds, 17 searches, forcedWrite), so its answer was written with tools off, after nudges that only
 * said "finish up and write the answer". No make_file call was made, and no card came back.
 *
 * The run now says the orchestrator's first-outline line after the rounds-left nudge while the turn still has tools,
 * and its no-card line in the forced write. The model and the search are scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ExaModule from "../../lib/search-providers/exa.js";
import type { CallOpts, CallResult, Msg } from "../llm.js";

const seen: Msg[][] = [];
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
            id: `c${seen.length}-${i}`,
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
    seen.push([...o.messages]);
    // Every research round searches again, so the turn runs out of rounds and writes with tools off.
    if (o.toolChoice !== "none")
      return result(null, o.model, [
        { name: "search", arguments: JSON.stringify({ query: `heat pumps ${seen.length}` }) },
      ]);
    return result("Europe's heat pump sales fell 22% in 2024.", o.model);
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
import { modelFor } from "../models.js";
import { firstOutlineNote } from "../briefing.js";

const OFFER = "a1c3871c-631e-417b-8b8b-5f1e73e5aa65";

const turn = (notes: { roundsLeft?: string | null; forced?: string | null }) =>
  runAgentTurn({
    agent: { ...MOE, model: modelFor("casual", "research") },
    tier: "casual",
    question: "Looks right, research it.",
    depth: "standard",
    today: "2026-11-28",
    budget: { rounds: 3, searches: 10, reads: 4, minutes: 5 },
    makeFile: vi.fn(async () => ({ text: "Offer shown." })),
    ...(notes.roundsLeft !== undefined ? { roundsLeftNote: () => notes.roundsLeft! } : {}),
    ...(notes.forced !== undefined ? { forcedWriteNote: () => notes.forced! } : {}),
  });

const toolTexts = (msgs: Msg[]) =>
  msgs.filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
const lastUser = (msgs: Msg[]) =>
  String(msgs.filter((m) => m.role === "user").at(-1)?.content ?? "");

describe("a turn that researches a first outline and runs out of rounds", () => {
  beforeEach(() => {
    seen.length = 0;
  });

  it("hears, after the rounds-left nudge, that the card is still to offer; and in the write, that none came back", async () => {
    const roundsLeft = firstOutlineNote("rounds_left", OFFER);
    const forced = firstOutlineNote("no_card", OFFER);
    const done = await turn({ roundsLeft, forced });
    expect(done.stats.forcedWrite).toBe(true);
    const write = seen.at(-1)!;
    const nudged = toolTexts(write).filter((t) => t.includes("tool round"));
    expect(nudged.length).toBeGreaterThan(0);
    for (const t of nudged) expect(t).toContain(roundsLeft);
    expect(roundsLeft).toContain(`offer://${OFFER}`);
    expect(roundsLeft).toMatch(/offer it in your next round/);
    expect(lastUser(write)).toContain(forced);
    expect(forced).toMatch(/Never say the card is back/);
  });

  it("with no note (no first outline open, or its card already back), the nudges are as before", async () => {
    await turn({ roundsLeft: null });
    const write = seen.at(-1)!;
    const nudged = toolTexts(write).filter((t) => t.includes("tool round"));
    expect(nudged.length).toBeGreaterThan(0);
    for (const t of nudged) expect(t).toMatch(/finish up and write the answer\.\)$/);
    await turn({});
    for (const t of toolTexts(seen.at(-1)!).filter((x) => x.includes("tool round")))
      expect(t).toMatch(/finish up and write the answer\.\)$/);
  });
});
