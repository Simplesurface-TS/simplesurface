/**
 * Draft evals for workflows: the admin's draft against live on a few cases. A broken draft shows its failed step and
 * why before anyone publishes; the cost is compared draft against live; nothing is written anywhere.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../moe-next/llm.js", async (orig) => ({
  ...((await orig()) as object),
  chat: vi.fn(async (c: { model: string }) => ({
    message: { role: "assistant", content: "An answer." },
    finish: "stop",
    host: "together",
    model: c.model,
    ms: 1,
    inTok: 1,
    cachedTok: 0,
    outTok: 1,
    thinkTok: 0,
    usd: 0.02,
  })),
  chatJSON: vi.fn(async () => ({ data: {}, calls: [] })),
}));

import { evalWorkflowDraft } from "../evals.js";
import { EMPTY_SNAPSHOT, type ContentScope } from "../../moe-content/store.js";
import "../keys.js";

const LIVE = {
  title: "Sizer",
  tool: { name: "sizer", description: "x" },
  input: "question",
  mode: "turn",
  steps: [
    { id: "answer", block: "helper", helper: { brief: "Answer." } },
    { id: "doc", block: "handoff", to: "simpledoc_new", from: "$answer" },
  ],
};
const scope = (value: unknown): ContentScope => ({
  snap: { version: 3, values: new Map([["workflow:sizer", LIVE]]), hashes: new Map() },
  drafts: value === undefined ? null : new Map([["workflow:sizer", value]]),
  draftOf: "admin",
});

describe("a workflow's draft eval", () => {
  it("shows a broken draft's failed step next to a working live, with the cost of each", async () => {
    const broken = { ...LIVE, steps: [LIVE.steps[1], LIVE.steps[0]] };
    const report = await evalWorkflowDraft({
      workflowId: "sizer",
      cases: [{ text: "How big is UK QSR?" }],
      tier: "casual",
      capUsd: 1,
      draft: scope(broken),
      live: scope(undefined),
    });
    const [c] = report.cases;
    expect(c!.draft).toMatchObject({ status: "failed", failedStep: "doc" });
    expect(c!.draft.error).toMatch(/names no step above/);
    expect(c!.live.status).toBe("done");
    // The document hand-off wrote nothing: the dry writers say what they would have made.
    expect(c!.live.result).toMatch(/eval: not made/);
    expect(report.cost).toMatchObject({ against: "live", paired: 1 });
    expect(report.cost.liveUsd).toBeGreaterThan(report.cost.draftUsd);
  });

  it("a workflow that is only a draft runs in the draft arm; live says it is missing", async () => {
    const report = await evalWorkflowDraft({
      workflowId: "sizer",
      cases: [{ text: "q" }],
      tier: "casual",
      capUsd: 1,
      draft: scope(LIVE),
      live: { snap: EMPTY_SNAPSHOT, drafts: null, draftOf: null },
    });
    expect(report.cases[0]!.draft.status).toBe("done");
    expect(report.cases[0]!.live.status).toBe("missing");
  });
});
