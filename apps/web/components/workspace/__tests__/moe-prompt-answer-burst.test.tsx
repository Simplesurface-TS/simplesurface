// @vitest-environment jsdom

/**
 * An answer arrives as a burst of frames (a text frame and a cite frame per claim). Each frame updates the message
 * list; before the memoised segments every update re-ran every text segment of every message through
 * sanitizeChatMarkdown + ReactMarkdown, and the tab froze for 45 s+ on a long thread (staging walk, 8 Oct).
 *
 * Here: the earlier answer and the analyst's messages are never parsed again during the burst, and the new answer's
 * segments are parsed a bounded number of times each (not once per frame).
 */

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

/** Every text sanitizeChatMarkdown is asked to clean: the proxy for "this segment was parsed again". */
const sanitized = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/html-to-markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/html-to-markdown")>();
  return {
    ...actual,
    sanitizeChatMarkdown: (text: string, opts?: { isMessageHead?: boolean }) => {
      sanitized.push(text);
      return actual.sanitizeChatMarkdown(text, opts);
    },
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

const completed = (runId: string) => ({
  runId,
  stopReason: null,
  sources: [],
  fallbackUsed: false,
});

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  sanitized.length = 0;
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

function ask(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

const optsAt = (n: number): RunMoeOptions => {
  const call = runMoeMock.mock.calls[n];
  if (!call) throw new Error(`runMoe call ${n} missing`);
  return call[0];
};

/** One claim of an answer as the server sends it: a text frame, then its cite frame (each its own update). */
function claimFrames(o: RunMoeOptions, tag: string, k: number) {
  act(() => {
    o.onText?.(`${tag} claim ${k} says the market grew **${k}%** in 2024.`);
  });
  act(() => {
    o.onToolCall?.({
      tool_use_id: `${tag}-cite-${k}`,
      name: "cite",
      input: { source_ids: [`s${k + 1}`], claim: `the market grew **${k}%**` },
      output: { cited_source_ids: [`s${k + 1}`] },
    } as Parameters<NonNullable<RunMoeOptions["onToolCall"]>>[0]);
  });
}

describe("MoePrompt — an answer arriving as a burst of frames", () => {
  it("never re-parses earlier messages, and parses each new segment a bounded number of times", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    // An earlier answer with a few cited claims.
    ask("FIRST QUESTION about capsules?");
    act(() => {
      optsAt(0).onRunStarted?.("r1");
    });
    for (let k = 0; k < 4; k += 1) claimFrames(optsAt(0), "EARLIER", k);
    act(() => {
      optsAt(0).onRunCompleted?.(completed("r1"));
    });
    expect(screen.getAllByTestId("citation-marker").length).toBeGreaterThan(0);

    // The next answer: N claims, 2N frames, each its own render.
    ask("SECOND QUESTION about suppliers?");
    const before = sanitized.length;
    const N = 30;
    for (let k = 0; k < N; k += 1) claimFrames(optsAt(1), "NEWER", k);
    act(() => {
      optsAt(1).onRunCompleted?.(completed("r1"));
    });
    const during = sanitized.slice(before);

    // The earlier answer and both questions were not cleaned (so not parsed) again.
    expect(during.filter((t) => t.includes("EARLIER"))).toEqual([]);
    expect(during.filter((t) => t.includes("QUESTION"))).toEqual([]);
    // Each new claim's text is parsed a few times (when it lands, when its chip lands, when the next text lands),
    // never once per frame: 2N frames would otherwise mean ~N² parses.
    for (let k = 0; k < N; k += 1) {
      const times = during.filter((t) => t.includes(`NEWER claim ${k} `)).length;
      expect(times).toBeGreaterThan(0);
      expect(times).toBeLessThanOrEqual(3);
    }
    expect(screen.getAllByTestId("citation-marker").length).toBeGreaterThanOrEqual(N);
  });
});
