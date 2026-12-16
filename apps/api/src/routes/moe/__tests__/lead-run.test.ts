/**
 * Release #73 in the chat shell (stub DB, scripted turn and the chat voice's ack): the canvas tools are offered
 * whatever the canvas's state (C2; once only while it was open or named); the ack arrives as `run:ack` before the answer, or not at all; the run request
 * takes the web's workspace facts and still works without them (older clients).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import type { ChatVoice } from "../../../moe-next/voice.js";

const DOC = "00000000-0000-4000-8000-0000000000d1";
const facts = (canvasOpen: boolean) => ({
  openTabs: [{ documentId: DOC, lastActiveAt: "2026-10-08T10:00:00Z" }],
  docPanelOpen: true,
  canvasOpen,
});

describe("Moe run — the lead's parts of the chat shell", () => {
  const turn = fakeTurn({ answer: "BEVs reached 18% of new-car sales in 2024 [S1.1]." });
  const acks: Parameters<ChatVoice["start"]>[0][] = [];
  let ackText: string | null = "Looking up EV sales shares for 2024…";
  const ack: ChatVoice["start"] = async (input) => {
    acks.push(input);
    return { ack: ackText ? { text: ackText } : null, voiced: !!ackText, call: null };
  };
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({ orchestrator: { runTurn: turn, voice: { start: ack } } });
  });
  afterAll(async () => {
    await harness.close();
  });

  const run = (body: Record<string, unknown>) =>
    collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        sessionId: newSessionId(),
        ...body,
      })
    );

  it("offers the canvas tools whatever the canvas's state or the question's words (C2)", async () => {
    // C2: every workspace has a canvas, so the tools are always offered; the canvas skill decides when Moe uses them.
    await run({ prompt: "What was EV market share in 2024?", workspace: facts(false) });
    expect(turn.calls.at(-1)?.canvas).toBeTypeOf("function");
    expect(turn.calls.at(-1)?.canvasBoard).toBeDefined();
    await run({ prompt: "What was EV market share in 2024?", workspace: facts(true) });
    expect(turn.calls.at(-1)?.canvas).toBeTypeOf("function");
    // An older client sends no facts: still offered.
    await run({ prompt: "What was EV market share in 2024?" });
    expect(turn.calls.at(-1)?.canvas).toBeTypeOf("function");
  });

  it("sends the ack before the answer, and nothing when there is no ack", async () => {
    ackText = "Looking up EV sales shares for 2024…";
    const events = await run({
      prompt: "What was EV market share in 2024?",
      workspace: facts(false),
    });
    const types = events.map((e) => e.type);
    const at = types.indexOf("run:ack");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(types.indexOf("text"));
    expect(events[at]).toMatchObject({ text: "Looking up EV sales shares for 2024…" });
    expect(acks.at(-1)?.question).toBe("What was EV market share in 2024?");
    expect(types.at(-1)).toBe("run:completed");

    ackText = null;
    const quiet = await run({ prompt: "What was EV market share in 2024?" });
    expect(quiet.map((e) => e.type)).not.toContain("run:ack");
    expect(quiet.at(-1)?.type).toBe("run:completed");
    // No placeholder note before the ack, and never a research label on a turn that may run no search.
    const notes = quiet
      .filter((e) => e.type === "activity" && e.kind === "note")
      .map((e) => e.label);
    expect(notes).not.toContain("Working on it");
    expect(notes).not.toContain("Starting research");
  });

  it("refuses malformed workspace facts", async () => {
    const res = await harness.fastify.inject({
      method: "POST",
      url: `/workspaces/${harness.fixtures.workspaceId}/moe/run`,
      headers: {
        "x-test-user-id": harness.fixtures.userId,
        "x-test-clerk-org-id": harness.fixtures.clerkOrgId,
      },
      payload: { prompt: "Hi", workspace: { openTabs: "all", canvasOpen: true } },
    });
    expect(res.statusCode).toBe(400);
  });
});
