/**
 * The run summary line's new fields (routes/moe/harness-turn.ts): the input tokens read from the hosts' prompt cache,
 * and the chat voice's lines shown or dropped. Pure functions; the orchestrator logs them on moe.run.summary.
 */
import { describe, expect, it } from "vitest";
import { cachedInputTokensOf, newVoiceTally, tallyVoice, voiceSummary } from "../harness-turn.js";
import type { TurnStep } from "../../../moe-next/run.js";

describe("cachedInputTokensOf", () => {
  it("adds the cached input tokens of every paid step; a step without tokens counts none", () => {
    const steps: TurnStep[] = [
      { step: "research", ms: 1, usd: 0.01, tokens: { in: 9_000, cached: 6_000, out: 300 } },
      { step: "search", ms: 1, usd: 0.005 },
      { step: "research", ms: 1, usd: 0.01, tokens: { in: 12_000, cached: 8_500, out: 400 } },
      { step: "voice.round", ms: 1, usd: 0, tokens: { in: 800, cached: 0, out: 20 } },
    ];
    expect(cachedInputTokensOf(steps)).toBe(14_500);
    expect(cachedInputTokensOf([])).toBe(0);
  });
});

describe("the voice tally", () => {
  it("counts each line shown or dropped, by moment, with totals", () => {
    const t = newVoiceTally();
    tallyVoice(t, "start", true);
    tallyVoice(t, "round", true);
    tallyVoice(t, "round", false);
    tallyVoice(t, "round", true);
    tallyVoice(t, "sofar", false);
    expect(voiceSummary(t)).toEqual({
      voiceShown: 3,
      voiceDropped: 2,
      voiceLines: {
        start: { shown: 1, dropped: 0 },
        round: { shown: 2, dropped: 1 },
        sofar: { shown: 0, dropped: 1 },
      },
    });
  });

  it("a run that asked the voice nothing logs zeros", () => {
    expect(voiceSummary(newVoiceTally())).toMatchObject({ voiceShown: 0, voiceDropped: 0 });
  });
});
