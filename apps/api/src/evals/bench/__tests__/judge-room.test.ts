// The bench judges think at low effort and, when a call still runs out of output room, come back ungraded with a
// reason that says so (never a fail of what Moe did).
import { describe, expect, it, vi } from "vitest";
import { JSONReplyError } from "../../../moe-next/llm.js";
import { judgeCriterion, judgeDeckTitles, judgeOutlineTitles, ranOutOfRoom } from "../judge.js";

const ok = () => vi.fn().mockResolvedValue({ data: {}, calls: [{ usd: 0 }] });
const exhausted = () =>
  vi
    .fn()
    .mockRejectedValue(
      new JSONReplyError(
        "the model used its whole output allowance (4000 tokens) before replying",
        [{ usd: 0.002, finish: "length" } as never],
        true
      )
    );
const card = { id: "c1" } as never;
const titles = { cover: null, reader: null, slides: [] };

describe("judge calls", () => {
  it("every judge sends low reasoning effort and a bounded allowance", async () => {
    const a = ok();
    const b = ok();
    const c = ok();
    await judgeCriterion("t", "f", "x", a);
    await judgeDeckTitles("f1", titles, b);
    await judgeOutlineTitles(card, "hypotheses", c).catch(() => {});
    for (const m of [a, b, c]) {
      const sent = m.mock.calls[0]![0] as { effort: string; maxTokens: number };
      expect(sent.effort).toBe("low");
      expect(sent.maxTokens).toBeLessThanOrEqual(4000);
    }
  });
});

describe("an exhausted judge is ungraded, ran out of room", () => {
  it("criterion judge", async () => {
    const v = await judgeCriterion("t", "f", "x", exhausted());
    expect(v).toMatchObject({ pass: false, ungraded: true, usd: 0.002 });
    expect(v.why).toContain("ran out of room");
  });
  it("deck titles judge", async () => {
    const v = await judgeDeckTitles("f1", titles, exhausted());
    expect(v).toMatchObject({ ungraded: true, scores: [], usd: 0.002 });
    expect(v.why).toContain("ran out of room");
  });
  it("outline titles judge", async () => {
    const v = await judgeOutlineTitles({ id: "c1", rows: [] } as never, "hypotheses", exhausted());
    expect(v.ungraded).toBe(true);
    expect(v.why).toContain("ran out of room");
  });
  it("a plain host failure is not labelled as running out of room", async () => {
    const v = await judgeDeckTitles(
      "f1",
      titles,
      vi.fn().mockRejectedValue(new Error("host down"))
    );
    expect(v.ungraded).toBe(true);
    expect(v.why).toBe("host down");
    expect(ranOutOfRoom(new Error("x"), [])).toBe(false);
    expect(ranOutOfRoom(new Error("x"), [{ finish: "length" } as never])).toBe(true);
  });
});
