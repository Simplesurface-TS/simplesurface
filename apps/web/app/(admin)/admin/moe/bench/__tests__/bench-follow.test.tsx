// @vitest-environment jsdom

/**
 * "Watch on bench" (stage-2 integration, Major 3): the bench reads `?follow=<chatId>`, follows that chat in whatever
 * workspace it is (its record, its frames, the server's `active`), and the turn's post-turn records (next questions,
 * reply chips) show under it in Steps and light their nodes on the map. Also the "running now" lighting (minor 6).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { BenchChatResponse, BenchRecordRef, TraceStep } from "@simplesurface/shared";
import { MOE_NODES } from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));

import { addMark, lightNodes, resolveRows, NO_MARKS } from "../map-lighting";
import { StepsPanel } from "../steps-panel";
import { useLinkedPosts } from "../use-bench-records";
import {
  followParam,
  relayedFrame,
  runningJob,
  runningTurn,
  useDockFollow,
} from "../use-dock-follow";
import { chatView, postNodeOf } from "../trace-shapes";

function step(seq: number, extra: Partial<TraceStep> = {}): TraceStep {
  return {
    seq,
    parentSeq: null,
    kind: "note",
    label: "x",
    startedAt: `2026-10-20T10:00:${String(seq).padStart(2, "0")}.000Z`,
    endedAt: null,
    ms: 1,
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: null,
    output: null,
    ...extra,
  };
}

const CHAT = "33333333-3333-4333-8333-333333333333";

const turn = (roundId: string, outcome: "ok" | "running" | "error") => ({
  runId: CHAT,
  roundId,
  workspaceId: "ws-app",
  ask: "q",
  startedAt: `2026-10-20T10:0${roundId.slice(-1)}:00.000Z`,
  ms: 1,
  usd: 0,
  outcome,
  steps: 3,
  tier: "casual" as const,
});

function chat(over: Partial<BenchChatResponse> = {}): BenchChatResponse {
  return {
    chatId: CHAT,
    workspaceId: "ws-app",
    title: "Maternity",
    turns: [turn("r1", "ok"), turn("r2", "ok")],
    records: [],
    jobs: [],
    ...over,
  } as BenchChatResponse;
}

beforeEach(() => {
  apiFetchImpl.mockReset();
});
afterEach(() => cleanup());

describe("?follow=", () => {
  it("reads a chat id from the URL, and nothing else", () => {
    expect(followParam(`?follow=${CHAT}`)).toBe(CHAT);
    expect(followParam("?follow=")).toBeNull();
    expect(followParam("?follow=<script>")).toBeNull();
    expect(followParam("")).toBeNull();
  });

  it("follows the named chat in its own workspace, not the dock's, and matches its frames on it", async () => {
    apiFetchImpl.mockImplementation((path: string) =>
      path === `/admin/moe/bench/chats/${CHAT}`
        ? Promise.resolve(chat({ active: { roundId: "r2", jobIds: [] } }))
        : Promise.reject(new Error(path))
    );
    const onFrame = vi.fn();
    const { result } = renderHook(() =>
      useDockFollow({ workspaceId: "ws-dock", follow: CHAT, onFrame })
    );
    await waitFor(() => expect(result.current.chat?.chatId).toBe(CHAT));
    expect(result.current.chatId).toBe(CHAT);
    expect(result.current.workspaceId).toBe("ws-app");
    expect(result.current.busy).toBe(true);
    expect(runningTurn(result.current.chat)?.roundId).toBe("r2");
  });

  it("drops a frame of another chat in the same workspace while following one chat", () => {
    const wrapped = (runId: string) => ({
      frame: { type: "run:started", runId },
      workspaceId: "ws",
    });
    expect(relayedFrame(wrapped(CHAT), "ws", CHAT)).toEqual({ type: "run:started", runId: CHAT });
    expect(relayedFrame(wrapped("other-chat"), "ws", CHAT)).toBeNull();
    // A frame that names no chat (most of a turn's) is the followed workspace's.
    expect(relayedFrame({ frame: { type: "text" }, workspaceId: "ws" }, "ws", CHAT)).toEqual({
      type: "text",
    });
  });

  it("takes what runs from the server's `active`, else from the turns' outcomes", () => {
    const job = {
      id: "j1",
      kind: "job" as const,
      offerId: null,
      threadId: CHAT,
      workspaceId: "ws-app",
      format: "pptx",
      status: "done",
      tier: "casual",
      createdAt: "2026-10-20T10:00:00.000Z",
      updatedAt: "2026-10-20T10:00:00.000Z",
      heartbeatAt: null,
      finishedAt: null,
      spentUsd: 0,
      chargedUsd: 0,
      detail: {},
    };
    // The server says the job runs (its row's status is behind): the server wins.
    const v = chatView(chat({ jobs: [job], active: { roundId: null, jobIds: ["j1"] } }));
    expect(runningJob(v)?.id).toBe("j1");
    expect(runningTurn(v)).toBeNull();
    // An older server: the newest turn's outcome.
    const old = chatView(chat({ turns: [turn("r1", "ok"), turn("r2", "running")] }));
    expect(old.active).toBeNull();
    expect(runningTurn(old)?.roundId).toBe("r2");
  });
});

describe("post-turn records", () => {
  const post = (recordId: string): BenchRecordRef => ({
    recordId,
    scope: "post",
    jobId: null,
    parentJobId: null,
    forRoundId: "r2",
    messageId: "m1",
    startedAt: "2026-10-20T10:03:00.000Z",
    steps: 3,
    usd: 0.0004,
  });
  const nextRows = [
    step(1, { label: "record" }),
    step(2, {
      kind: "model",
      label: "voice.suggest",
      model: "gpt-oss-20b",
      bodies: { prompt: 900 },
    }),
    step(3, { label: "next questions" }),
  ];
  const replyRows = [
    step(1, { label: "record" }),
    step(2, { kind: "model", label: "voice.replies" }),
    step(3, { label: "replies" }),
  ];

  it("names the node a post record is about from its rows", () => {
    expect(postNodeOf(nextRows)).toBe("chat.next_questions");
    expect(postNodeOf(replyRows)).toBe("chat.replies");
    expect(postNodeOf([step(1, { label: "record" })])).toBeNull();
  });

  it("reads each linked post record, keeps its own source, and shows them under the turn in Steps", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === `/admin/moe/bench/runs/${CHAT}/steps?roundId=p-next`)
        return Promise.resolve({ steps: nextRows, rounds: [], done: true, scope: "post" });
      if (path === `/admin/moe/bench/runs/${CHAT}/steps?roundId=p-replies`)
        return Promise.resolve({ steps: replyRows, rounds: [], done: true, scope: "post" });
      return Promise.reject(new Error(path));
    });
    const linked = [
      post("p-next"),
      post("p-replies"),
      { ...post("fil-1"), scope: "filing" as const },
    ];
    const { result } = renderHook(() => useLinkedPosts(CHAT, linked));
    await waitFor(() => expect(result.current).toHaveLength(2));
    expect(result.current.map((p) => [p.node, p.source.roundId])).toEqual([
      ["chat.next_questions", "p-next"],
      ["chat.replies", "p-replies"],
    ]);

    render(
      <StepsPanel
        live={[]}
        steps={[step(1, { kind: "gate", label: "gate" })]}
        note={null}
        running={false}
        traceOn
        rounds={["r2"]}
        roundId="r2"
        onSelectRound={() => undefined}
        source={{ runId: CHAT, roundId: "r2" }}
        posts={result.current}
      />
    );
    const records = screen.getAllByTestId("steps-post-record");
    expect(records.map((r) => r.getAttribute("data-node"))).toEqual([
      "chat.next_questions",
      "chat.replies",
    ]);
    expect(records[0]!.textContent).toContain("Next questions");
    expect(records[0]!.textContent).toContain("voice.suggest");
    expect(records[1]!.textContent).toContain("Reply chips");
  });

  it("no longer lights the chips from old post records: Moe writes them with its answer (22 Oct)", () => {
    // Older threads' next-questions and replies records still list under the turn (above), but the chips have no
    // request of their own now (records: false), so the map leaves those nodes dark.
    const rows = [...resolveRows(nextRows), ...resolveRows(replyRows)];
    const lit = lightNodes(MOE_NODES, { rows });
    expect(lit["chat.next_questions"]!.state).toBe("dark");
    expect(lit["chat.replies"]!.state).toBe("dark");
  });
});

describe("running now (minor 6)", () => {
  it("one node runs at a time: a new active mark finishes the one before", () => {
    let m = addMark(NO_MARKS, { node: "turn.gate", state: "active" });
    m = addMark(m, { node: "turn.research", state: "active" });
    expect(m).toEqual({ "turn.gate": "done", "turn.research": "active" });
  });

  it("while live, a running node stays amber when its rows land; once over, rows decide", () => {
    const marks = addMark(NO_MARKS, { node: "turn.research", state: "active" });
    const rows = resolveRows([step(1, { kind: "model", label: "research", usd: 0.01 })]);
    expect(lightNodes(MOE_NODES, { marks, rows, running: true })["turn.research"]).toMatchObject({
      state: "active",
      rows: 1,
    });
    expect(lightNodes(MOE_NODES, { marks, rows })["turn.research"]!.state).toBe("done");
  });
});
