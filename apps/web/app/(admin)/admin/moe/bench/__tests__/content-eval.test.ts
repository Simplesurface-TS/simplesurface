/**
 * The content eval's loop (use-content-eval.ts) against mocked routes and a stand-in runMoe: the draft arm's
 * workspace runs on drafts and the live arm's never does; a turn with no round id is skipped and the eval goes on; the
 * server's stop ends it. And the dock's refused-drafts check judges a turn by what it was sent as.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvalResponse } from "@simplesurface/shared";

const { apiFetchImpl, runMoeImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  runMoeImpl: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@/lib/moe-run", () => ({ runMoe: (o: unknown) => runMoeImpl(o) }));

import { contentModeOf } from "@/lib/moe-bench-dock";
import { draftTurnRefused } from "@/lib/moe-bench/content-api";
import { runContentEval } from "@/lib/moe-bench/content-eval";
import { createEvalControl } from "@/lib/moe-bench/eval-runner";

afterEach(() => {
  apiFetchImpl.mockReset();
  runMoeImpl.mockReset();
});

const EV = {
  id: "11111111-2222-4333-8444-555555555555",
  status: "running",
  mode: "both",
  capUsd: 1,
  spentUsd: 0,
  draftHash: "h",
  liveVersion: 1,
  stale: false,
  plan: [
    {
      sourceRunId: "s",
      tier: "casual",
      messages: ["first", "second"],
      gradeTurns: [1],
      recorded: {},
    },
  ],
  results: [],
  summary: { live: null, draft: { passed: 0, total: 0 }, usd: 0 },
  createdAt: "2026-10-20T10:00:00.000Z",
} as unknown as EvalResponse;

/** runMoe stand-in: each turn starts, names its round (unless `noRound`) and completes. */
function turns(modes: string[], noRoundFor = -1) {
  let n = 0;
  runMoeImpl.mockImplementation(
    (o: {
      workspaceId: string;
      onRunStarted: (id: string) => void;
      onFrame: (f: Record<string, unknown>) => void;
      onRunCompleted: (s: { runId: string }) => void;
    }) => {
      const i = n++;
      modes.push(`${o.workspaceId}:${contentModeOf(o.workspaceId)}`);
      queueMicrotask(() => {
        o.onRunStarted(`run-${i}`);
        if (i !== noRoundFor) o.onFrame({ roundId: `22222222-2222-4222-8222-00000000000${i}` });
        o.onRunCompleted({ runId: `run-${i}` });
      });
      return () => undefined;
    }
  );
}

describe("the content eval loop", () => {
  it("runs each arm in its own workspace, drafts on the draft arm only, and stops when the server says so", async () => {
    const modes: string[] = [];
    turns(modes);
    let ws = 0;
    const posted: unknown[] = [];
    apiFetchImpl.mockImplementation((path: string, init?: { body?: string }) => {
      if (path === "/workspaces") return Promise.resolve({ id: `ws-${ws++}` });
      if (path.endsWith("/turns")) {
        posted.push(JSON.parse(init!.body!));
        return Promise.resolve({ spentUsd: 0.01, stop: posted.length === 2 });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const out = await runContentEval(EV, {
      control: createEvalControl(),
      onProgress: () => undefined,
      onTurnPosted: () => undefined,
    });
    expect(out).toBe("server_stop");
    // Both messages run in each arm; only turn 1 is graded.
    expect(modes).toEqual(["ws-0:draft", "ws-0:draft", "ws-1:live", "ws-1:live"]);
    expect(posted).toMatchObject([
      { arm: "draft", item: 0, turn: 1 },
      { arm: "live", item: 0, turn: 1 },
    ]);
    // The markers are cleared once each arm ends.
    expect(contentModeOf("ws-0")).toBe("live");
  }, 15_000);

  it("skips a turn with no round id and goes on", async () => {
    const modes: string[] = [];
    turns(modes, 1);
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === "/workspaces") return Promise.resolve({ id: "ws-x" });
      if (path.endsWith("/turns")) return Promise.resolve({ spentUsd: 0.01, stop: false });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const out = await runContentEval(EV, {
      control: createEvalControl(),
      onProgress: () => undefined,
      onTurnPosted: () => undefined,
    });
    expect(out).toMatch(/without a round id/);
    // The live arm still ran.
    expect(modes).toHaveLength(4);
  }, 15_000);
});

describe("refused drafts in the dock", () => {
  const gate = (draft: boolean) => [{ kind: "gate", output: { content: { draft } } }];
  it("only for a turn sent as a draft turn that ran on live", () => {
    expect(draftTurnRefused("draft", gate(false))).toBe(true);
    // A turn sent live before the first draft existed: never an alarm, whatever the toggle says now.
    expect(draftTurnRefused("live", gate(false))).toBe(false);
    expect(draftTurnRefused(undefined, gate(false))).toBe(false);
    expect(draftTurnRefused("draft", gate(true))).toBe(false);
  });
});
