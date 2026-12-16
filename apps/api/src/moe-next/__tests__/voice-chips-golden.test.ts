/**
 * Golden: the exact request Home's suggestion chips (voiceChips, where "home") send for one fixed input, captured when
 * the chips got their own lean brief (22 Oct: the suggestions skill only, no CHARACTER.md and no chat role). The file
 * holds the system and user text byte for byte and every call option. A change to it is a change to what the chips
 * ask the model: update it on purpose (vitest -u on this file), never to make an unrelated change pass. The chat's
 * own request is pinned apart, unchanged (voice-suggest-golden.test.ts).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";
import { homeContext } from "../suggestions.js";
import { voiceChips } from "../voice.js";

const HOME = homeContext({
  workspaces: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Atlas Copco vs Siemens Energy",
      answer: { id: "m1", title: "Atlas Copco and Siemens Energy order books, 2024–2026" },
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "UK heat pump installers",
      answer: { id: "m2", title: "UK heat pump installs by region" },
    },
  ],
})!;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("voiceChips golden request (Home)", () => {
  it("sends the lean brief and Home's labelled material, byte for byte", async () => {
    vi.stubEnv("MOE_VOICE", "");
    vi.stubEnv("VOICE_PROVIDER", "");
    const asked: CallOpts[] = [];
    await voiceChips({
      where: "home",
      context: HOME.text,
      workspaces: HOME.workspaces,
      shown: [],
      today: new Date("2026-10-22T09:00:00Z"),
      call: async (o: CallOpts): Promise<CallResult> => {
        asked.push(o);
        return {
          message: { role: "assistant", content: '{"chips":[]}' },
          finish: "stop",
          host: "together",
          model: o.model,
          ms: 1,
          inTok: 1,
          cachedTok: 0,
          outTok: 1,
          thinkTok: 0,
          usd: 0,
        };
      },
    });
    expect(asked).toHaveLength(1);
    const { signal, ...opts } = asked[0]!;
    expect(signal).toBeInstanceOf(AbortSignal);
    const system = String(opts.messages[0]!.content);
    expect(system).not.toMatch(/\b(?:Word|PowerPoint|Excel)\b/);
    expect(String(opts.messages[1]!.content)).not.toContain("11111111-1111");
    await expect(JSON.stringify(opts, null, 2) + "\n").toMatchFileSnapshot(
      "./golden/voice-chips-home-request.json"
    );
  });
});
