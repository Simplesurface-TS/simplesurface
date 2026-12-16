/**
 * The free replay (G1): every fixture deck through today's code, no model call. With REPLAY_OUT set to a file path, the
 * per-slide log is written there (the before/after record the gate compares); the test itself holds what must stay true
 * on every slide whatever the rules: each page assembles, and a figure shown names a source when its fact cites one.
 */
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readFacts } from "../../slide-maker/facts.js";
import { REPLAY_DECKS, replayDeck, type SlideLog } from "./fixtures/replay.js";

describe("the free replay", () => {
  const logs: SlideLog[] = REPLAY_DECKS.flatMap((d) => replayDeck(d));

  it("replays every fixture page", () => {
    expect(logs.length).toBe(REPLAY_DECKS.reduce((n, d) => n + d.pages.length, 0));
    const out = process.env.REPLAY_OUT;
    if (out) writeFileSync(out, `${JSON.stringify(logs, null, 2)}\n`);
  });

  it("every figure shown names a source when its fact cites one or has a publisher", () => {
    for (const d of REPLAY_DECKS) {
      const facts = readFacts(d.input, "classic");
      for (const s of logs.filter((x) => x.deck === d.name))
        for (const r of s.refs) {
          const f = facts.figures.get(r)!;
          const named = f.cites.length > 0 || !!facts.publisher.get(f.sourceId);
          if (named) expect(s.refSources[r]!.length, `${s.deck} ${s.page} ${r}`).toBeGreaterThan(0);
        }
    }
  });
});
