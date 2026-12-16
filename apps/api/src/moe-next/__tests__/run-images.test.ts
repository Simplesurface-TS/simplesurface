import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";

const calls: CallOpts[] = [];

const result = (content: string, model: CallOpts["model"]): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});

const imageOf = (o: CallOpts) => {
  const parts = o.messages[0]?.content;
  if (!Array.isArray(parts)) return "";
  return parts.find((p) => p.type === "image_url")?.image_url.url ?? "";
};

vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    if (o.model === "image-reader") {
      if (imageOf(o).endsWith("BROKEN")) throw new Error("fireworks 400: bad image");
      return result(
        "Table of regional revenue.\n\n| Region | FY2025 revenue |\n|---|---|\n| India | $1.2 billion |",
        o.model
      );
    }
    return result("India revenue was $1.2 billion in FY2025 [I1.2].", o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => {
    calls.push(o);
    return {
      data: { results: [{ i: 0, verdict: "supported" }], replacements: [] },
      calls: [result("{}", o.model)],
    };
  }),
}));

import { runAgentTurn, type TurnStep } from "../run.js";
import { MOE } from "../agent.js";

describe("runAgentTurn — attached images", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("reads each image first, hands the write-up to the model as citable passages, and checks citations to it", async () => {
    const trace: TurnStep[] = [];
    const activity: string[] = [];
    const turn = await runAgentTurn({
      agent: MOE,
      question: "What was India's revenue?",
      depth: "quick",
      today: "2026-10-06",
      images: [
        { mediaType: "image/png", dataBase64: "GOOD", url: "attachment://run-1/msg-1/1" },
        { mediaType: "image/png", dataBase64: "BROKEN", url: "attachment://run-1/msg-1/2" },
      ],
      trace,
      onActivity: (a) => activity.push(a.text),
    });

    // Both images go to the image reader before the research model is called.
    expect(calls.slice(0, 2).map((c) => c.model)).toEqual(["image-reader", "image-reader"]);
    const research = calls.find((c) => c.model === MOE.model)!;
    const question = String(research.messages.at(-1)!.content);
    expect(question).toContain("[I1] Image 1");
    expect(question).toContain("[I1.1] Table of regional revenue.");
    expect(question).toContain(
      "[I1.2] | Region | FY2025 revenue |\n|---|---|\n| India | $1.2 billion |"
    );
    expect(question).toContain("couldn't read image 2");

    // The image is a source with its attachment address; the failed one is not.
    expect(turn.evidence.sources).toEqual([
      expect.objectContaining({
        id: "I1",
        kind: "image",
        url: "attachment://run-1/msg-1/1",
        title: "Image 1: Table of regional revenue.",
      }),
    ]);
    expect(turn.evidence.passages.map((p) => p.id)).toEqual(["I1.1", "I1.2"]);

    // The answer's [I1.2] survives the citation clean-up and its figure is found in the passage.
    expect(turn.answer).toContain("[I1.2]");
    expect(turn.claims[0]).toMatchObject({
      cites: ["I1.2"],
      missingNumbers: [],
      verdict: "supported",
    });

    // The image read is metered with the rest of the turn; the failure is shown, not thrown.
    expect(trace.filter((s) => s.step === "image")).toEqual([
      expect.objectContaining({ modelKey: "image-reader", usd: 0.0001 }),
    ]);
    expect(activity).toContain("Couldn't read image 2");
  });
});
