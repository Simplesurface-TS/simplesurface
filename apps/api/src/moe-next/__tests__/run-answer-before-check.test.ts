/**
 * runAgentTurn hands the written answer to onAnswer before the citation check (26 Nov: the chat showed the answer only
 * once the whole turn returned, the check included). The answer and its claims' texts are those the turn returns; the
 * check sets only the verdicts, on the same claims, after. Model calls are scripted: no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";

const order: string[] = [];
const result = (content: string, model: CallOpts["model"]): CallResult => ({
  message: { role: "assistant", content },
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

vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) =>
    result("Data Center revenue was $193.7 billion in fiscal 2026 [S1.1].", o.model)
  ),
  // The checker: called once the answer was handed over.
  chatJSON: vi.fn(async (o: CallOpts) => {
    order.push("check");
    return { data: { results: [{ i: 0, verdict: "supported" }] }, calls: [result("{}", o.model)] };
  }),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import type { Claim } from "../cite.js";

const base = {
  agent: MOE,
  question: "What was data center revenue in fiscal 2026?",
  depth: "quick" as const,
  today: "2026-11-26",
  earlierSources: [
    {
      url: "https://www.sec.gov/r25.htm",
      title: "Segment information",
      passages: ["Data Center revenue was $193.7 billion in fiscal 2026."],
    },
  ],
};

describe("runAgentTurn — the answer before the check", () => {
  beforeEach(() => {
    order.length = 0;
  });

  it("hands the answer and its claims over before the check, unchecked, and returns the same answer", async () => {
    let handed: { answer: string; claims: Claim[]; verdicts: (string | undefined)[] } | undefined;
    const turn = await runAgentTurn({
      ...base,
      rewrite: false,
      onAnswer: async ({ answer, claims }) => {
        order.push("shown");
        handed = { answer, claims, verdicts: claims.map((c) => c.verdict) };
      },
    });
    expect(order).toEqual(["shown", "check"]);
    expect(handed!.answer).toBe(turn.answer);
    // Not yet checked when handed over; the same claim objects carry the verdict once the check returned.
    expect(handed!.verdicts).toEqual([undefined]);
    expect(handed!.claims).toBe(turn.claims);
    expect(turn.claims[0]).toMatchObject({ cites: ["S1.1"], verdict: "supported" });
  });

  it("waits for the answer to be shown, and fails when showing it failed", async () => {
    await expect(
      runAgentTurn({
        ...base,
        rewrite: false,
        onAnswer: async () => {
          throw new Error("could not save the sources");
        },
      })
    ).rejects.toThrow("could not save the sources");
    // The check still ran: the failure is read after it, never left unhandled.
    expect(order).toEqual(["check"]);
  });

  it("hands nothing over when the check may rewrite the answer", async () => {
    const onAnswer = vi.fn(async () => undefined);
    await runAgentTurn({ ...base, onAnswer });
    expect(onAnswer).not.toHaveBeenCalled();
  });
});
