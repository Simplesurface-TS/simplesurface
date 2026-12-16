/**
 * The serious tier's planner sets the turn's research limits: the research turn is handed the limits code allowed, and
 * the plan step's trace payload carries both what the planner asked for and what code allowed (stub DB, scripted turn
 * and plan, in-memory trace store).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import type { ChatVoice } from "../../../moe-next/voice.js";
import { memoryTraceStore } from "../../../moe-next/trace.js";
import { TIERS } from "../../../moe-next/models.js";

const quiet = {
  start: async () => ({ ack: { text: "On it.", voiced: true }, voiced: true, call: null }),
  round: async () => ({ line: null, call: null }),
  answer: async () => ({ text: null, call: null }),
} as unknown as Partial<ChatVoice>;

describe("Moe run — the planner's research plan, on the serious tier", () => {
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
  });
  beforeEach(() => {
    vi.stubEnv("MOE_TRACE", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hands the turn the allowed limits and records asked against allowed on the plan step", async () => {
    vi.stubEnv("MOE_TIER", "serious");
    const asked = { rounds: 99, searches: 5, reads: 4 };
    const allowed = { ...TIERS.serious.budgets.deep, searches: 5, reads: 4 };
    const turn = fakeTurn();
    const store = memoryTraceStore();
    const harness = await createHarness({
      orchestrator: {
        runTurn: turn,
        traceStore: store,
        voice: quiet,
        planTurn: async (input) => {
          expect(input.tier).toBe("serious");
          return {
            depth: "deep" as const,
            why: "many players",
            angles: ["a"],
            asked,
            budget: allowed,
          };
        },
      },
    });
    harnesses.push(harness);
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        sessionId: newSessionId(),
        prompt: "Size the German heat pump market by maker.",
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    await vi.waitFor(() => expect(store.rows.some((r) => r.kind === "done")).toBe(true), {
      timeout: 3_000,
    });

    expect(turn.calls[0]).toMatchObject({ tier: "serious", depth: "deep", budget: allowed });
    const plan = store.rows.find((r) => r.kind === "plan")!;
    expect(plan.output).toMatchObject({
      depth: "deep",
      tier: "serious",
      asked,
      allowed,
      tierBudget: TIERS.serious.budgets.deep,
    });
  });

  it("casual: no limits are set, and the plan step says nothing about them", async () => {
    const turn = fakeTurn();
    const store = memoryTraceStore();
    const harness = await createHarness({
      orchestrator: { runTurn: turn, traceStore: store, voice: quiet },
    });
    harnesses.push(harness);
    await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        sessionId: newSessionId(),
        prompt: "What was EV market share in 2024?",
      })
    );
    await vi.waitFor(() => expect(store.rows.some((r) => r.kind === "done")).toBe(true), {
      timeout: 3_000,
    });
    expect(turn.calls[0]!.budget).toBeUndefined();
    expect(turn.calls[0]!.tier).toBe("casual");
    const plan = store.rows.find((r) => r.kind === "plan")!;
    expect(plan.output).toMatchObject({ tier: "casual" });
    expect(plan.output).not.toHaveProperty("asked");
  });
});
