// @vitest-environment jsdom

/**
 * Live, 25 Nov: while a workspace answer streamed in (six cites, every one to "s8"), no sourced claim had its chip,
 * and the words after each cite (". Point: …", ", and 9 cut outsourcing") started a new line. After a reload the same
 * saved answer drew correctly: the chip inline after its claim and the sentence flowing on.
 *
 * The server sends the answer as the segments it saves, in order: a text frame, the claim's `cite` frame, the next
 * text frame. The chat following a run it re-attached to (a chat opened, or reopened, on a run still working) took
 * the text frames and dropped the `cite` frames, so each text was joined to the one before by a paragraph break and
 * no chip was drawn. Here the frames arrive one at a time, the sources not loaded yet, on both ways of following a
 * run; after every frame no paragraph breaks the sentence before a cite's closing words, and every cite has a chip.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RunMoeOptions, ToolCallEvent } from "@/lib/moe-run";
import type { SessionDetail } from "@/lib/sessions-api";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));

vi.mock("@/lib/moe-studio/use-visible-models", () => ({
  useVisibleModels: () => ({ models: [], isLoading: false, error: null }),
}));

vi.mock("@/lib/sources-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sources-api")>();
  return {
    ...actual,
    // The sources are not loaded while the answer streams: every chip is drawn without its source.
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

const LIVE_RUN = vi.hoisted(
  (): SessionDetail => ({
    run: {
      id: "run-live-1",
      title: "Plant survey",
      status: "running",
      started_at: new Date().toISOString(),
      last_message_at: new Date().toISOString(),
      ended_at: null,
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: 5,
    },
    // The question is saved; the answer is still being written.
    messages: [
      {
        id: "m1",
        role: "user",
        segments: [{ type: "text", text: "What did the plant survey find?" }],
        tool_calls: [],
        sequence_num: 1,
        created_at: new Date().toISOString(),
        round_id: "round-1",
      },
    ],
    plans: [],
  })
);

vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: vi.fn(async () => LIVE_RUN),
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { selectSessionEntry, useSourcesStore } from "@/lib/sources-store";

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
});

type Frame = { text: string } | { cite: number };

/** The 25 Nov answer's shape: claims each followed by a cite to "s8", the words after a cite opening on punctuation. */
const FRAMES: Frame[] = [
  { text: "Of the 14 plants surveyed, 5 raised prices" },
  { cite: 1 },
  { text: ", and 9 cut outsourcing" },
  { cite: 2 },
  { text: ". Point: freight drove the margin squeeze" },
  { cite: 3 },
  { text: ".\n\nMargins fell to 12% across the group" },
  { cite: 4 },
  { text: ". Point: the smallest plants fell furthest" },
  { cite: 5 },
  { text: ", with two closing a line" },
  { cite: 6 },
  { text: "." },
];

/** The words that must carry on the line of the claim and chip before them. */
const AFTER_CITE = [
  ", and 9 cut outsourcing",
  ". Point: freight drove the margin squeeze",
  ". Point: the smallest plants fell furthest",
  ", with two closing a line",
];

const citeFrame = (k: number): ToolCallEvent => ({
  tool_use_id: `cite-round-1-${k}`,
  name: "cite",
  input: { source_ids: ["s8"], claim: `claim ${k}` },
  output: { cited_source_ids: ["s8"] },
});

/** The element a run of words is drawn in (the innermost one whose own text holds it). */
function holderOf(words: string): HTMLElement {
  const answer = screen.getByTestId("message-segments");
  const all = [answer, ...Array.from(answer.querySelectorAll<HTMLElement>("*"))];
  const holders = all.filter((el) =>
    Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").includes(words)
    )
  );
  expect(holders, `"${words}" is drawn`).toHaveLength(1);
  return holders[0]!;
}

/** After each frame: every closing run of words that has arrived flows on from its chip, and each cite has a chip. */
function expectInlineSoFar(arrived: Frame[]) {
  const cites = arrived.filter((f) => "cite" in f).length;
  if (cites === 0) return;
  const answer = screen.getByTestId("message-segments");
  // A chip for every cite so far, with its source not loaded yet (a placeholder number, never nothing).
  expect(answer.querySelectorAll('[data-testid="citation-marker"]')).toHaveLength(cites);
  for (const words of AFTER_CITE) {
    if (!arrived.some((f) => "text" in f && f.text === words)) continue;
    const holder = holderOf(words);
    // Not a paragraph of its own, nor inside one: it carries on the line.
    expect(holder.closest("p"), `"${words}" starts a new paragraph`).toBeNull();
    expect(holder.className).toContain("md-inline");
    // The chip it follows sits in the line just before it, not a block above.
    const prev = holder.previousElementSibling as HTMLElement | null;
    expect(prev, `"${words}" follows the claim before it`).not.toBeNull();
    expect(prev!.tagName).toBe("SPAN");
    expect(prev!.className).toContain("md-inline");
    expect(prev!.querySelector('[data-testid="citation-marker"]')).not.toBeNull();
  }
}

function play(o: RunMoeOptions) {
  const arrived: Frame[] = [];
  for (const frame of FRAMES) {
    act(() => {
      if ("text" in frame) o.onText?.(frame.text);
      else o.onToolCall?.(citeFrame(frame.cite));
    });
    arrived.push(frame);
    expectInlineSoFar(arrived);
  }
  // Six cites to the same source, each after its own claim: six chips, none merged away.
  expect(screen.getAllByTestId("citation-marker")).toHaveLength(6);
  // Nothing of the answer's sources is loaded: every chip above was drawn without its source.
  const store = useSourcesStore.getState();
  expect(selectSessionEntry(store, store.activeSessionId).sources).toEqual([]);
}

describe("an answer streaming in, its sources not loaded yet", () => {
  it("a run followed after opening its chat (the re-attach): chips inline, no break before the closing words", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-live-1");
    });
    await vi.waitFor(() => {
      expect(runMoeMock.mock.calls.some(([o]) => o.resumeFromFrameId !== undefined)).toBe(true);
    });
    const opts = runMoeMock.mock.calls.find(([o]) => o.resumeFromFrameId !== undefined)![0];
    act(() => opts.onReconnecting?.(1));
    play(opts);
  });

  it("a run the analyst just sent (the live send): chips inline, no break before the closing words", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(screen.getByTestId("moe-prompt-input"), {
      target: { value: "What did the plant survey find?" },
    });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    const opts = runMoeMock.mock.calls[0]![0];
    play(opts);
  });
});
