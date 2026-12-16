// @vitest-environment jsdom

/**
 * A long chat (9 cited answers, 180 citation chips, 54 sources) and the updates that arrive while Moe answers or
 * builds a deck: a frame of the new answer, a keystroke, a store change elsewhere (a pane resized, a file's charge
 * ended, a search's sources), the grounding labels. Each must re-render only what it changed, never every past
 * answer (the chat page froze on a long thread, 7 Nov).
 *
 * The count is how many answer rows rendered (each draws one byline) and how many commits the chat made. `PERF_LOG=1`
 * also prints each update's render time, for comparing a change against the base.
 */

import { Profiler, type ProfilerOnRenderCallback } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));
vi.mock("@/lib/sources-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sources-api")>();
  return {
    ...actual,
    fetchSessionSources: vi.fn().mockResolvedValue([]),
    fetchSessionCitations: vi.fn().mockResolvedValue([]),
  };
});
const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => () => {}));
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: runMoeMock };
});
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
});
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: vi.fn(),
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});
/** Each answer row draws one byline: its renders count the answer rows React rendered. */
const rows = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/components/moe/lead/answer-byline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/moe/lead/answer-byline")>();
  return {
    ...actual,
    AnswerByline: (props: Parameters<typeof actual.AnswerByline>[0]) => {
      rows.n += 1;
      return actual.AnswerByline(props);
    },
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useSourcesStore } from "@/lib/sources-store";
import { noteEndedCharge } from "@/lib/file-jobs-store";

const commits: number[] = [];
const onRender: ProfilerOnRenderCallback = (_id, _phase, actualDuration) => {
  commits.push(actualDuration);
};

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
});
afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  useSourcesStore.setState({ activeSessionId: null, sessions: {} });
});

function ask(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}
const optsAt = (n: number): RunMoeOptions => runMoeMock.mock.calls[n]![0];

const PROSE =
  "The European capsule market grew strongly in 2024, led by **Germany** and France, while Italy held its share. " +
  "Retail prices rose by a few percent as coffee costs climbed, and private labels took more of the shelf. ";

const source = (n: number) => ({
  id: `id${n}`,
  source_id: `s${n}`,
  url: `https://example${n}.com/a`,
  title: `Source ${n}`,
  published_at: null,
  excerpt: "x",
  created_at: new Date().toISOString(),
});

/** One answered turn: `claims` claims, each a text frame and its cite frame, then run:completed. */
function answerTurn(t: number, claims: number) {
  const o = optsAt(t);
  act(() => {
    o.onRunStarted?.("r1");
    for (let k = 0; k < claims; k += 1) {
      o.onText?.(`${PROSE}Turn ${t} claim ${k}: the market grew **${k}%** in 2024.`);
      o.onToolCall?.({
        tool_use_id: `t${t}-cite-${k}`,
        name: "cite",
        input: { source_ids: [`s${(k % 54) + 1}`], claim: `the market grew **${k}%**` },
        output: { cited_source_ids: [`s${(k % 54) + 1}`] },
      } as Parameters<NonNullable<RunMoeOptions["onToolCall"]>>[0]);
    }
    o.onRunCompleted?.({ runId: "r1", stopReason: null, sources: [], fallbackUsed: false });
  });
}

/** Runs one update and returns how many answer rows rendered and how many commits the chat made. */
function update(label: string, fn: () => void): { rows: number; commits: number } {
  commits.length = 0;
  rows.n = 0;
  const t0 = performance.now();
  act(fn);
  if (process.env.PERF_LOG) {
    const wall = performance.now() - t0;
    const renderMs = commits.reduce((a, b) => a + b, 0);
    console.log(
      `[cost] ${label.padEnd(36)} wall ${wall.toFixed(1)} ms · render ${renderMs.toFixed(1)} ms · commits ${commits.length} · answer rows ${rows.n}`
    );
  }
  return { rows: rows.n, commits: commits.length };
}

describe("MoePrompt — a long chat re-renders only what an update changed", () => {
  it("frames, keystrokes and store changes never re-render the past answers", () => {
    render(
      <Profiler id="moe" onRender={onRender}>
        <MoePrompt workspaceName="ws-1" workspaceId="ws-1" />
      </Profiler>
    );
    useSourcesStore.setState({
      activeSessionId: "r1",
      sessions: {
        r1: {
          sources: Array.from({ length: 54 }, (_, k) => source(k + 1)),
          citations: [],
          loadedAt: 1,
          loading: false,
        },
      },
    });
    for (let t = 0; t < 9; t += 1) {
      ask(`Question ${t} about capsules?`);
      answerTurn(t, 20);
    }
    expect(screen.getAllByTestId("citation-marker")).toHaveLength(180);

    ask("Make me an outline");
    const o = optsAt(9);
    act(() => {
      o.onRunStarted?.("r1");
    });
    // The first words: the new answer, and the one before it (its next questions go: it is no longer the newest).
    expect(update("SSE: first text frame", () => o.onText?.("Here's the outline.")).rows).toBe(2);
    expect(update("SSE: next text frame", () => o.onText?.("Slide 1 covers it.")).rows).toBe(1);
    // A keystroke while Moe answers.
    expect(
      update("typing in the message box", () =>
        fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: "a" } })
      ).rows
    ).toBe(0);
    // Elsewhere in the workspace: nothing the chat reads.
    expect(
      update("workspace: a pane resized", () =>
        useWorkspaceStore.setState({ editorPanelWidth: 500 })
      )
    ).toEqual({ rows: 0, commits: 0 });
    expect(
      update("workspace: a file reopened", () =>
        useWorkspaceStore.getState().bumpDocReloadKey("doc-1")
      )
    ).toEqual({ rows: 0, commits: 0 });
    // A file job's charge ended: the footer total changes, the answers do not.
    expect(update("file job: a charge ended", () => noteEndedCharge("j1", "r1", 0.4)).rows).toBe(0);
    // A search found a source no chip cites: no chip re-renders.
    expect(
      update("sources: a search's results", () =>
        useSourcesStore.getState().addSources("r1", [source(99)])
      )
    ).toEqual({ rows: 0, commits: 0 });
    update("SSE: run completed", () =>
      o.onRunCompleted?.({ runId: "r1", stopReason: null, sources: [], fallbackUsed: false })
    );
    expect(screen.getAllByTestId("citation-marker")).toHaveLength(180);
  });
});
