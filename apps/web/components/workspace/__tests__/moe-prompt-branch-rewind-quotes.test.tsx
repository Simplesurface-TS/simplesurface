// @vitest-environment jsdom

/**
 * The chat's own controls on an answer (20 Oct): "Branch from here", "Roll back to here" with our own confirm dialog
 * and the strip where the rolled-back messages were, and Reply on a selection, which puts quote cards above the
 * message box (any number, from any answers, each removable) and sends them beside the message as `quotes`.
 *
 * Mounts the whole MoePrompt on a hydrated chat (fetchSessionDetail mocked) with `runMoe` mocked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { SessionDetail, SessionMessage, SessionRewind } from "@/lib/sessions-api";
import { MOE_QUOTES_TOTAL_CHARS } from "@simplesurface/shared";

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
const undoFilingMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-filing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-filing")>();
  return { ...actual, apiUndoFiling: undoFilingMock };
});
const api = vi.hoisted(() => ({
  fetchSessionDetail: vi.fn(),
  forkSession: vi.fn(),
  rewindSession: vi.fn(),
  undoRewindSession: vi.fn(),
}));
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], side_threads: {}, limit: 20, offset: 0 }),
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
    ...api,
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useDocumentStore } from "@/lib/document-store";
import { apiFetch } from "@/lib/api";

const A1 = "aaaaaaaa-0000-4000-8000-000000000001";
const A2 = "aaaaaaaa-0000-4000-8000-000000000002";
const REWIND = "bbbbbbbb-0000-4000-8000-000000000001";

const msg = (
  id: string,
  role: "user" | "assistant",
  seq: number,
  segments: unknown[]
): SessionMessage => ({
  id,
  role,
  segments: segments as SessionMessage["segments"],
  tool_calls: [],
  sequence_num: seq,
  created_at: "2026-10-20T10:00:00Z",
  round_id: null,
});
const text = (t: string) => [{ type: "text", text: t }];

function detail(opts: { rewinds?: SessionRewind[]; userQuotes?: number } = {}): SessionDetail {
  const quotes = Array.from({ length: opts.userQuotes ?? 1 }, (_, k) => ({
    type: "quote",
    text: `quoted passage ${k + 1}`,
    messageId: A1,
  }));
  return {
    run: {
      id: "run-1",
      title: "EV market",
      status: "completed",
      started_at: "2026-10-20T10:00:00Z",
      last_message_at: "2026-10-20T10:00:00Z",
      ended_at: "2026-10-20T10:00:00Z",
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: null,
    },
    messages: [
      msg("u1", "user", 1, text("How big is the EV market?")),
      msg(A1, "assistant", 2, text("The EV market grew 14% last year.")),
      msg("u2", "user", 3, [...quotes, { type: "text", text: "Why so fast?" }]),
      msg(A2, "assistant", 4, text("Prices fell and charging spread.")),
    ],
    plans: [],
    ...(opts.rewinds ? { rewinds: opts.rewinds } : {}),
  };
}

const answerAt = (n: number) => screen.getAllByTestId("moe-answer")[n]!;
const actionsOf = (n: number) =>
  answerAt(n).parentElement!.querySelector('[data-testid="moe-byline-links"]') as HTMLElement;

async function openChat(d: SessionDetail = detail()) {
  api.fetchSessionDetail.mockResolvedValue(d);
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  await vi.waitFor(() => expect(screen.getAllByTestId("moe-answer")).toHaveLength(2));
}

function select(el: Element) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  act(() => {
    document.dispatchEvent(new Event("selectionchange"));
  });
}
/** Reply on the selection: the chip opens the comment box at the highlight; Enter adds the card. */
function reply(comment = "") {
  fireEvent.click(within(screen.getByTestId("moe-reply-chip")).getByRole("button"));
  const input = screen.getByTestId("moe-reply-comment-input");
  if (comment) fireEvent.change(input, { target: { value: comment } });
  fireEvent.keyDown(input, { key: "Enter" });
}
async function send(textValue: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: textValue } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
  // A follow-up on a loaded chat asks the server first (another tab may already be running it).
  await vi.waitFor(() => expect(runMoeMock).toHaveBeenCalled());
}

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true });
  useSessionsStore.setState({ currentRunId: "run-1" });
  Element.prototype.scrollIntoView = vi.fn();
  if (!Range.prototype.getBoundingClientRect)
    Range.prototype.getBoundingClientRect = () =>
      ({ left: 10, top: 40, width: 50, height: 10, right: 60, bottom: 50 }) as DOMRect;
  runMoeMock.mockClear();
  for (const f of Object.values(api)) f.mockReset();
  undoFilingMock.mockReset();
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null });
});

describe("Branch from here", () => {
  it("is on each saved answer, branches by the answer's id and opens the new chat", async () => {
    await openChat();
    expect(within(actionsOf(1)).getByTestId("moe-branch-from-here")).toBeTruthy();
    api.forkSession.mockResolvedValue({ run: { id: "run-2" } });
    api.fetchSessionDetail.mockResolvedValue({
      ...detail(),
      run: { ...detail().run, id: "run-2" },
    });
    fireEvent.click(within(actionsOf(0)).getByTestId("moe-branch-from-here"));
    await vi.waitFor(() =>
      expect(api.forkSession).toHaveBeenCalledWith("ws-1", "run-1", { atMessageId: A1 })
    );
    await vi.waitFor(() => expect(useSessionsStore.getState().currentRunId).toBe("run-2"));
  });

  it("a side chat says in the thread where it starts: after the last message it copied", async () => {
    const d = detail();
    await openChat({
      ...d,
      run: { ...d.run, forked_from_run_id: "run-0", forked_at_sequence: 2 } as SessionDetail["run"],
    });
    const marker = screen.getByTestId("moe-side-thread-marker");
    expect(marker.textContent).toBe(
      "Side chat starts here · the main chat is unchanged · Back to main chat →"
    );
    // Between answer 1 (copied) and the question after it (the side chat's own).
    const thread = screen.getByTestId("moe-prompt-thread");
    const order = Array.from(
      thread.querySelectorAll('[data-testid="moe-answer"], [data-testid="moe-side-thread-marker"]')
    ).map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual(["moe-answer", "moe-side-thread-marker", "moe-answer"]);
  });

  it("a main chat shows no side-chat marker", async () => {
    await openChat();
    expect(screen.queryByTestId("moe-side-thread-marker")).toBeNull();
  });

  it("waits while Moe is answering", async () => {
    await openChat();
    await send("And next year?");
    expect(
      (within(actionsOf(0)).getByTestId("moe-branch-from-here") as HTMLButtonElement).disabled
    ).toBe(true);
  });
});

/** A side chat of run-1, branched after its second answer (seq 4), with a question of its own. */
function branchDetail(): SessionDetail {
  const d = detail();
  return {
    ...d,
    run: {
      ...d.run,
      id: "run-2",
      forked_from_run_id: "run-1",
      forked_at_sequence: 2,
    } as SessionDetail["run"],
  };
}

async function openBranch() {
  api.fetchSessionDetail.mockImplementation(async (_ws: string, id: string) =>
    id === "run-2" ? branchDetail() : detail()
  );
  useSessionsStore.setState({ currentRunId: "run-2" });
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  await vi.waitFor(() => expect(screen.getByTestId("moe-side-thread-marker")).toBeTruthy());
}

describe("Going back to the main chat after a branch", () => {
  it("calls it a side chat everywhere: the breadcrumb, the divider", async () => {
    await openBranch();
    expect(screen.getByTestId("moe-side-thread-breadcrumb").textContent).toBe(
      "Side chat from question 1·Back to main chat·Make this side chat the main chat"
    );
    expect(screen.getByTestId("moe-side-thread-breadcrumb").textContent).not.toMatch(/thread/i);
  });

  it("the side chat's line links back to the main chat, which opens fully continuable", async () => {
    await openBranch();
    expect(screen.getByTestId("moe-side-thread-marker").textContent).toBe(
      "Side chat starts here · the main chat is unchanged · Back to main chat →"
    );
    fireEvent.click(screen.getByTestId("moe-side-thread-marker-back"));
    await vi.waitFor(() => expect(screen.queryByTestId("moe-side-thread-marker")).toBeNull());
    expect(useSessionsStore.getState().currentRunId).toBe("run-1");
    expect((screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement).disabled).toBe(false);
  });

  it("a message sent in the main chat after a branch continues the main chat", async () => {
    await openBranch();
    act(() => useSessionsStore.getState().openThread("run-1"));
    await vi.waitFor(() => expect(screen.queryByTestId("moe-side-thread-marker")).toBeNull());
    await send("And in Europe?");
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    expect(runMoeMock.mock.calls[0]![0]).toMatchObject({ sessionId: "run-1" });
  });

  it("while Moe answers in the side chat, the main chat waits, then opens; the answer never shows in it", async () => {
    await openBranch();
    await send("Branch question");
    const opts = runMoeMock.mock.calls.at(-1)![0];
    act(() => opts.onRunStarted?.("run-2"));
    act(() => useSessionsStore.getState().openThread("run-1"));
    // The store keeps naming the chat on screen while it streams, and the analyst is told why nothing moved.
    await vi.waitFor(() =>
      expect(screen.getByTestId("moe-chat-action-note").textContent).toBe(
        "Moe is still answering here. The chat you picked opens when the answer is done."
      )
    );
    expect(useSessionsStore.getState().currentRunId).toBe("run-2");
    expect(screen.getByTestId("moe-side-thread-marker")).toBeTruthy();
    // The side chat's answer keeps arriving in the side chat, the chat the store names.
    act(() => opts.onText?.("SIDE CHAT WORDS"));
    await vi.waitFor(() => expect(screen.getByText(/SIDE CHAT WORDS/)).toBeTruthy());
    act(() => opts.onRunEnded?.());
    await vi.waitFor(() => expect(useSessionsStore.getState().currentRunId).toBe("run-1"));
    await vi.waitFor(() => expect(screen.queryByTestId("moe-side-thread-marker")).toBeNull());
    expect(screen.queryByText(/The chat you picked opens when the answer is done/)).toBeNull();
    // The main chat shows its own two answers, and none of the side chat's words.
    expect(screen.queryByText(/SIDE CHAT WORDS/)).toBeNull();
    expect(screen.getAllByTestId("moe-answer")).toHaveLength(2);
  });
});

describe("After a deferred open, the side chat's late frames stay in the side chat (smoke #902, bug 1)", () => {
  it("the main chat's last answer never shows the side chat's work line, cost or spend", async () => {
    await openBranch();
    await send("Four cities, one line each");
    const opts = runMoeMock.mock.calls.at(-1)![0];
    act(() => opts.onRunStarted?.("run-2"));
    act(() => useSessionsStore.getState().openThread("run-1"));
    await vi.waitFor(() => expect(useSessionsStore.getState().currentRunId).toBe("run-2"));
    act(() => opts.onText?.("Pune 3.1M."));
    // run:completed ends the turn on screen: the main chat opens while the stream still delivers its last frames.
    act(() =>
      opts.onRunCompleted?.({ runId: "run-2", stopReason: null, sources: [], fallbackUsed: false })
    );
    await vi.waitFor(() => expect(screen.queryByTestId("moe-side-thread-marker")).toBeNull());
    expect(useSessionsStore.getState().currentRunId).toBe("run-1");
    act(() => {
      opts.onRunSummary?.({
        elapsedMs: 21000,
        searches: 4,
        reads: 2,
        sources: 6,
        claims: 4,
        priceUsd: 0.08,
        charged: true,
        steps: [{ kind: "search", text: "Searched Pune population" }],
      });
      opts.onActivityPhrased?.({ stepId: "s1", text: "Reading census tables" } as never);
      opts.onSpendSettled?.({ type: "spend:settled", spentCredits: 8, balanceAfter: 100 } as never);
    });
    // The main chat's answers were read without a work line: none appears from the side chat's frames.
    expect(screen.queryByTestId("moe-working-strip")).toBeNull();
    expect(screen.queryByTestId("moe-working-done")).toBeNull();
    expect(screen.queryByText(/21s/)).toBeNull();
    expect(screen.queryByText(/8¢/)).toBeNull();
    expect(screen.getAllByTestId("moe-answer")).toHaveLength(2);
  });
});

describe("Next questions", () => {
  it("show only under the newest answer: an older answer's stay while Moe answers, and go when the new answer arrives", async () => {
    vi.mocked(apiFetch).mockImplementation(async (url: string) =>
      url.startsWith("/moe/file/thread/")
        ? {
            documentId: null,
            exploring: false,
            nudges: [],
            answerNext: { messageId: A2, next: ["What about 2026?"] },
          }
        : {}
    );
    try {
      await openChat();
      await vi.waitFor(() => expect(screen.getAllByTestId("moe-filing-next")).toHaveLength(1));
      await send("And next year?");
      // While Moe answers, the links stay (one can be clicked and is queued: moe-prompt-filing.test.tsx).
      expect(screen.getAllByTestId("moe-filing-next")).toHaveLength(1);
      const opts = runMoeMock.mock.calls.at(-1)![0];
      act(() => opts.onText?.("Growth slows to 9%."));
      // The new answer has words: the older answer's links go, so one set shows, as after a reload.
      await vi.waitFor(() => expect(screen.queryAllByTestId("moe-filing-next")).toHaveLength(0));
    } finally {
      vi.mocked(apiFetch).mockResolvedValue({});
    }
  });
});

describe("Roll back to here", () => {
  it("asks in our own dialog with the agreed words, then rolls back and reads the chat again", async () => {
    await openChat();
    // Nothing comes after the last answer: no Roll back there.
    expect(within(actionsOf(1)).queryByTestId("moe-roll-back-to-here")).toBeNull();
    fireEvent.click(within(actionsOf(0)).getByTestId("moe-roll-back-to-here"));
    const dialog = await screen.findByTestId("moe-rewind-dialog");
    expect(dialog.textContent).toContain(
      "The 2 messages after this answer leave the chat, and Moe won't see them. Changes to the simpledoc and files Moe already made stay as they are."
    );
    api.rewindSession.mockResolvedValue({ rewind_id: REWIND, hidden_count: 2 });
    const reads = api.fetchSessionDetail.mock.calls.length;
    fireEvent.click(screen.getByTestId("moe-rewind-dialog-confirm"));
    await vi.waitFor(() => expect(api.rewindSession).toHaveBeenCalledWith("ws-1", "run-1", A1));
    await vi.waitFor(() => expect(api.fetchSessionDetail.mock.calls.length).toBeGreaterThan(reads));
  });

  it("shows the strip where the messages were: Undo roll back, the file still being made, the kept changes", async () => {
    const kept = {
      id: "fil-run-1-00000001",
      threadId: "run-1",
      documentId: "33333333-3333-4333-8333-333333333333",
      documentTitle: "EV market",
      createdReport: false,
      versionId: null,
      entries: [
        { changeId: "c1", where: "2 · Market size", sid: null, kind: "added_to_part", what: "" },
      ],
      question: null,
      offPlan: null,
      next: [],
      notFiled: null,
      undone: false,
      costUsd: 0,
      createdAt: "2026-10-20T10:00:00Z",
    } as SessionRewind["keptFilings"][number];
    const d = detail({
      rewinds: [
        {
          rewindId: REWIND,
          // The last row kept is the chat's report state row: it paints nothing, yet the strip follows it.
          afterSeq: 5,
          messageCount: 2,
          keptFilings: [kept],
          filesInProgress: [{ jobId: "job-1", format: "pptx" }],
          canUndo: true,
        },
      ],
    });
    d.messages.push({
      ...msg("state", "assistant", 5, []),
      tool_calls: [
        {
          tool_use_id: "moe_file_state:run-1",
          name: "moe_file_state",
          status: "completed",
          output: { documentId: null },
        },
      ],
    });
    await openChat(d);
    const strip = screen.getByTestId("moe-rewind-strip");
    expect(strip.textContent).toContain("Rolled back · 2 messages left the chat");
    expect(screen.getByTestId("moe-rewind-file-in-progress").textContent).toBe(
      "Moe is still making slides. It will arrive in Files."
    );
    expect(screen.getByTestId("moe-rewind-kept").textContent).toContain(
      "Changes kept from rolled-back messages"
    );
    expect(screen.getByTestId("moe-rewind-undo").textContent).toBe("Undo roll back");
    // One verb on screen.
    expect(screen.getByTestId("moe-rewind-strip").textContent).not.toMatch(/rewind|turn/i);
    undoFilingMock.mockResolvedValue({ ok: true, filing: { ...kept, undone: true } });
    fireEvent.click(screen.getByTestId("moe-rewind-kept-undo"));
    await vi.waitFor(() => expect(undoFilingMock).toHaveBeenCalledWith(kept.id));
    await screen.findByText("Taken back out of the simpledoc.");

    api.undoRewindSession.mockResolvedValue({ restored_count: 2 });
    fireEvent.click(screen.getByTestId("moe-rewind-undo"));
    await vi.waitFor(() =>
      expect(api.undoRewindSession).toHaveBeenCalledWith("ws-1", "run-1", REWIND)
    );
  });
});

describe("Roll back, undo one kept change, Undo roll back (stage-2 walk, Major 2)", () => {
  // The walk's sequence: answer 2's turn filed twice (four parts, then an addition to "3 · What it costs"). Roll back
  // to answer 1 keeps both changes in the strip; the strip's Undo takes the second back out; Undo roll back brings the
  // messages back. The restored line must say the turn as it stands: the four parts still in, one change taken back,
  // and no "Could not take back" / "Try again" (nothing failed).
  const DOC = "33333333-3333-4333-8333-333333333333";
  const parts = ["1 · The shortlist", "2 · Safety first", "3 · What it costs", "4 · How to choose"];
  const base = {
    threadId: "run-1",
    documentId: DOC,
    documentTitle: "Maternity",
    createdReport: false,
    versionId: null,
    question: null,
    offPlan: null,
    next: [],
    notFiled: null,
    costUsd: 0,
    createdAt: "2026-10-20T10:00:00Z",
    forMessageId: A2,
  };
  const four = {
    ...base,
    id: "fil-run-1-00000001",
    entries: parts.map((where, i) => ({
      changeId: `c${i + 1}`,
      where,
      sid: `s${i + 1}`,
      kind: "new_part",
      what: "",
    })),
    undone: false,
  } as unknown as SessionRewind["keptFilings"][number];
  const refile = {
    ...base,
    id: "fil-run-1-00000002",
    entries: [
      { changeId: "c5", where: "3 · What it costs", sid: "s3", kind: "added_to_part", what: "" },
    ],
    undone: false,
  } as unknown as SessionRewind["keptFilings"][number];
  const filingRow = (id: string, seq: number, f: unknown): SessionMessage => ({
    ...msg(id, "assistant", seq, []),
    tool_calls: [
      { tool_use_id: `moe_file:${id}`, name: "moe_file", status: "completed", output: f },
    ] as SessionMessage["tool_calls"],
  });
  const whole = (refileUndone: boolean): SessionDetail => {
    const d = detail();
    d.messages.push(
      filingRow("f-row-1", 5, four),
      filingRow("f-row-2", 6, { ...refile, undone: refileUndone })
    );
    return d;
  };

  it("restores the filed line as it stands: what is still in, with Undo, and the change taken back", async () => {
    await openChat(whole(false));
    expect(screen.getByTestId("moe-filed-line").textContent).toContain(
      "Added 4 parts to the simpledoc"
    );

    // 1. Roll back to answer 1: the strip keeps both changes.
    const rolledBack = detail({
      rewinds: [
        {
          rewindId: REWIND,
          afterSeq: 2,
          messageCount: 2,
          keptFilings: [four, refile],
          filesInProgress: [],
          canUndo: true,
        },
      ],
    });
    rolledBack.messages = rolledBack.messages.slice(0, 2);
    api.rewindSession.mockResolvedValue({ rewind_id: REWIND, hidden_count: 4 });
    api.fetchSessionDetail.mockResolvedValue(rolledBack);
    fireEvent.click(within(actionsOf(0)).getByTestId("moe-roll-back-to-here"));
    fireEvent.click(await screen.findByTestId("moe-rewind-dialog-confirm"));
    await screen.findByTestId("moe-rewind-strip");
    expect(screen.getAllByTestId("moe-rewind-kept-filing")).toHaveLength(2);

    // 2. Undo the second change from the strip.
    undoFilingMock.mockResolvedValue({ ok: true, filing: { ...refile, undone: true } });
    fireEvent.click(screen.getAllByTestId("moe-rewind-kept-undo")[1]!);
    await vi.waitFor(() => expect(undoFilingMock).toHaveBeenCalledWith(refile.id));
    await screen.findByText("Taken back out of the simpledoc.");

    // 3. Undo roll back: the messages come back, read from the server, the second filing stored as undone.
    api.undoRewindSession.mockResolvedValue({ restored_count: 4 });
    api.fetchSessionDetail.mockResolvedValue(whole(true));
    fireEvent.click(screen.getByTestId("moe-rewind-undo"));
    await vi.waitFor(() => expect(screen.getAllByTestId("moe-answer")).toHaveLength(2));
    const line = await screen.findByTestId("moe-filed-line");
    expect(line.textContent).toContain(
      "Added 4 parts to the simpledoc: The shortlist, Safety first, What it costs and 1 more"
    );
    expect(line.textContent).not.toContain("Could not take back");
    expect(screen.queryByTestId("moe-filed-partial")).toBeNull();
    expect(screen.getByTestId("moe-filed-taken-back").textContent).toBe(
      "Taken back: a change to What it costs."
    );
    expect(screen.getByTestId("moe-filed-undo").textContent).toBe("Undo");
    // Undo now takes back only what is still in: the four parts' filing.
    undoFilingMock.mockReset();
    undoFilingMock.mockResolvedValue({ ok: true, filing: { ...four, undone: true } });
    fireEvent.click(screen.getByTestId("moe-filed-undo"));
    await vi.waitFor(() => expect(undoFilingMock).toHaveBeenCalledTimes(1));
    expect(undoFilingMock).toHaveBeenCalledWith(four.id);
  });
});

describe("Roll back in a branch", () => {
  it("offers no Undo for a report change copied in from the parent chat", async () => {
    const parentFiling = {
      id: "fil-parent-00000001",
      threadId: "parent-run",
      documentId: "33333333-3333-4333-8333-333333333333",
      documentTitle: "EV market",
      createdReport: false,
      versionId: null,
      entries: [
        { changeId: "c1", where: "2 · Market size", sid: null, kind: "added_to_part", what: "" },
      ],
      question: null,
      offPlan: null,
      next: [],
      notFiled: null,
      undone: false,
      costUsd: 0,
      createdAt: "2026-10-20T10:00:00Z",
    } as SessionRewind["keptFilings"][number];
    await openChat(
      detail({
        rewinds: [
          {
            rewindId: REWIND,
            afterSeq: 4,
            messageCount: 2,
            keptFilings: [parentFiling],
            filesInProgress: [],
            canUndo: true,
          },
        ],
      })
    );
    expect(screen.getByTestId("moe-rewind-strip")).toBeTruthy();
    expect(screen.queryByTestId("moe-rewind-kept")).toBeNull();
    expect(screen.queryByTestId("moe-rewind-kept-undo")).toBeNull();
  });
});

describe("Reply on a selection", () => {
  it("sends no quotes when there are none", async () => {
    await openChat();
    await send("Tell me more");
    expect(runMoeMock.mock.calls.at(-1)![0].quotes).toBeUndefined();
  });

  it("adds one card per Reply, from two answers, lets one be removed, and sends the rest beside the message", async () => {
    await openChat();
    select(answerAt(0));
    expect(screen.getByTestId("moe-reply-chip")).toBeTruthy();
    reply();
    select(answerAt(1));
    reply();
    select(answerAt(0));
    reply();
    const box = screen.getByTestId("moe-composer-quotes");
    expect(within(box).getAllByTestId("moe-quote-card")).toHaveLength(3);
    // Remove the third card.
    fireEvent.click(within(box).getAllByTestId("moe-quote-remove")[2]!);
    expect(within(box).getAllByTestId("moe-quote-card")).toHaveLength(2);

    await send("Why do these differ?");
    const opts = runMoeMock.mock.calls.at(-1)![0];
    expect(opts.prompt).toBe("Why do these differ?");
    expect(opts.quotes).toEqual([
      { text: "The EV market grew 14% last year.", messageId: A1 },
      { text: "Prices fell and charging spread.", messageId: A2 },
    ]);
    // The cards leave the box and sit on the sent message.
    expect(screen.queryByTestId("moe-composer-quotes")).toBeNull();
    const sent = screen.getByTestId("moe-user-message-quotes-4");
    expect(within(sent).getAllByTestId("moe-quote-card")).toHaveLength(2);
    expect(within(sent).queryByTestId("moe-quote-remove")).toBeNull();
  });

  it("shows a reloaded message's quote cards (one or three)", async () => {
    await openChat(detail({ userQuotes: 1 }));
    expect(
      within(screen.getByTestId("moe-user-message-quotes-2")).getAllByTestId("moe-quote-card")
    ).toHaveLength(1);
    cleanup();
    await openChat(detail({ userQuotes: 3 }));
    const cards = within(screen.getByTestId("moe-user-message-quotes-2")).getAllByTestId(
      "moe-quote-text"
    );
    expect(cards.map((c) => c.textContent)).toEqual([
      "quoted passage 1",
      "quoted passage 2",
      "quoted passage 3",
    ]);
    // The quoted words are never part of the message's own text.
    expect(screen.getByTestId("moe-user-message-2").textContent).toContain("Why so fast?");
  });

  it("Reply opens a comment box at the highlight: Enter adds the card with its comment, Esc cancels", async () => {
    await openChat();
    select(answerAt(0));
    fireEvent.click(within(screen.getByTestId("moe-reply-chip")).getByRole("button"));
    const box = screen.getByTestId("moe-reply-comment-box");
    expect(box.getAttribute("role")).toBe("dialog");
    // The focus goes to the comment; the chip goes while the box is open.
    expect(document.activeElement).toBe(screen.getByTestId("moe-reply-comment-input"));
    expect(screen.queryByTestId("moe-reply-chip")).toBeNull();
    // Esc closes the box and adds nothing (and does not close the panel).
    fireEvent.keyDown(screen.getByTestId("moe-reply-comment-input"), { key: "Escape" });
    expect(screen.queryByTestId("moe-reply-comment-box")).toBeNull();
    expect(screen.queryByTestId("moe-composer-quotes")).toBeNull();
    expect(screen.getByTestId("moe-prompt-input")).toBeTruthy();
    // Cancel does the same.
    select(answerAt(0));
    fireEvent.click(within(screen.getByTestId("moe-reply-chip")).getByRole("button"));
    fireEvent.click(screen.getByTestId("moe-reply-comment-cancel"));
    expect(screen.queryByTestId("moe-composer-quotes")).toBeNull();
    // Esc from the box's buttons closes it too, and leaves the panel open.
    select(answerAt(0));
    fireEvent.click(within(screen.getByTestId("moe-reply-chip")).getByRole("button"));
    fireEvent.keyDown(screen.getByTestId("moe-reply-comment-add"), { key: "Escape" });
    expect(screen.queryByTestId("moe-reply-comment-box")).toBeNull();
    expect(screen.getByTestId("moe-prompt-input")).toBeTruthy();
    // Enter adds one card: the quoted words, the comment, and an ×. Shift+Enter is a new line, not an add.
    select(answerAt(0));
    fireEvent.click(within(screen.getByTestId("moe-reply-chip")).getByRole("button"));
    const input = screen.getByTestId("moe-reply-comment-input");
    fireEvent.change(input, { target: { value: "Which source says 14%?" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(screen.getByTestId("moe-reply-comment-box")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByTestId("moe-reply-comment-box")).toBeNull();
    const card = within(screen.getByTestId("moe-composer-quotes")).getByTestId("moe-quote-card");
    expect(within(card).getByTestId("moe-quote-text").textContent).toBe(
      "The EV market grew 14% last year."
    );
    expect(within(card).getByTestId("moe-quote-comment").textContent).toBe(
      "Which source says 14%?"
    );
    expect(within(card).getByTestId("moe-quote-remove")).toBeTruthy();
    // The Add button adds a card with no comment (the comment is optional).
    select(answerAt(1));
    fireEvent.click(within(screen.getByTestId("moe-reply-chip")).getByRole("button"));
    fireEvent.click(screen.getByTestId("moe-reply-comment-add"));
    const cards = within(screen.getByTestId("moe-composer-quotes")).getAllByTestId(
      "moe-quote-card"
    );
    expect(cards).toHaveLength(2);
    expect(within(cards[1]!).queryByTestId("moe-quote-comment")).toBeNull();
  });

  it("collects several cards with comments from different answers and sends them in one turn with the message", async () => {
    await openChat();
    select(answerAt(0));
    reply("Source?");
    select(answerAt(1));
    reply("Is this India only?");
    await send("Overall: tighten the numbers.");
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    const opts = runMoeMock.mock.calls.at(-1)![0];
    expect(opts.prompt).toBe("Overall: tighten the numbers.");
    expect(opts.quotes).toEqual([
      { text: "The EV market grew 14% last year.", messageId: A1, comment: "Source?" },
      { text: "Prices fell and charging spread.", messageId: A2, comment: "Is this India only?" },
    ]);
    // The sent message shows the cards (quote + comment) above its text.
    const sent = screen.getByTestId("moe-user-message-quotes-4");
    expect(
      within(sent)
        .getAllByTestId("moe-quote-comment")
        .map((c) => c.textContent)
    ).toEqual(["Source?", "Is this India only?"]);
    const bubble = screen.getByTestId("moe-user-message-4").textContent!;
    expect(bubble.indexOf("Source?")).toBeLessThan(bubble.indexOf("Overall: tighten the numbers."));
  });

  it("sends a message of cards only: Send works with no words typed", async () => {
    await openChat();
    expect((screen.getByTestId("moe-prompt-submit") as HTMLButtonElement).disabled).toBe(true);
    select(answerAt(0));
    reply("Why only 14%?");
    expect((screen.getByTestId("moe-prompt-submit") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    await vi.waitFor(() => expect(runMoeMock).toHaveBeenCalled());
    const opts = runMoeMock.mock.calls.at(-1)![0];
    expect(opts.prompt).toBe("");
    expect(opts.quotes).toEqual([
      { text: "The EV market grew 14% last year.", messageId: A1, comment: "Why only 14%?" },
    ]);
    expect(screen.queryByTestId("moe-composer-quotes")).toBeNull();
    expect(
      within(screen.getByTestId("moe-user-message-quotes-4")).getByTestId("moe-quote-comment")
        .textContent
    ).toBe("Why only 14%?");
  });

  it("shows a reloaded message's cards with their comments", async () => {
    const d = detail();
    d.messages[2] = msg("u2", "user", 3, [
      {
        type: "quote",
        text: "The EV market grew 14% last year.",
        messageId: A1,
        comment: "Source?",
      },
      { type: "quote", text: "Prices fell", messageId: A1 },
      { type: "text", text: "" },
    ]);
    await openChat(d);
    const sent = screen.getByTestId("moe-user-message-quotes-2");
    expect(within(sent).getAllByTestId("moe-quote-card")).toHaveLength(2);
    expect(
      within(sent)
        .getAllByTestId("moe-quote-comment")
        .map((c) => c.textContent)
    ).toEqual(["Source?"]);
  });

  it("notes on a card when its words are cut, or left out by the limit for quoted words", async () => {
    const d = detail();
    d.messages[1] = msg(A1, "assistant", 2, text("x".repeat(MOE_QUOTES_TOTAL_CHARS)));
    await openChat(d);
    for (let k = 0; k < 5; k++) {
      select(answerAt(0));
      reply(k === 4 ? "the fifth" : "");
    }
    const notes = within(screen.getByTestId("moe-composer-quotes"))
      .getAllByTestId("moe-quote-note")
      .map((n) => n.textContent);
    // Each passage is cut to its own 2,000 characters; four of them reach the 8,000 in all, so the fifth is left out.
    expect(notes.slice(0, 4).every((n) => n!.startsWith("Cut to the first 2,000 characters"))).toBe(
      true
    );
    expect(notes[4]).toMatch(
      /^Left out: the quoted words in this message are over 8,000 characters/
    );
  });

  it("shows no Reply chip while Moe is answering", async () => {
    await openChat();
    await send("And next year?");
    select(answerAt(0));
    expect(screen.queryByTestId("moe-reply-chip")).toBeNull();
  });
});

describe("Point Moe at a passage: the words selected in the open simpledoc", () => {
  const DOC = "dddddddd-0000-4000-8000-000000000001";
  const selection = {
    text: "Growth was steady through the year.",
    place: {
      documentId: DOC,
      kind: "simpledoc" as const,
      name: "Market memo",
      paragraphs: [],
      blockIds: ["bidpara001"],
    },
  };
  const pointAt = (sel: typeof selection | null = selection) =>
    act(() => {
      useDocumentStore.setState({ activeDocumentId: DOC });
      useWorkspaceStore.setState({ docPanelOpen: true, moeDocSelection: sel });
    });
  afterEach(() => {
    useWorkspaceStore.setState({ docPanelOpen: false, moeDocSelection: null });
    useDocumentStore.setState({ activeDocumentId: null });
  });

  it("shows a quiet chip above the message box, sends the selection with the message, and clears", async () => {
    await openChat();
    pointAt();
    const chip = screen.getByTestId("moe-selection-chip");
    expect(within(chip).getByTestId("moe-quote-file").textContent).toBe("Selected in Market memo");
    expect(within(chip).getByTestId("moe-quote-text").textContent).toBe(
      "“Growth was steady through the year.”"
    );
    await send("Rewrite this more concisely");
    expect(runMoeMock.mock.calls.at(-1)![0].quotes).toEqual([selection]);
    expect(screen.queryByTestId("moe-selection-chip")).toBeNull();
    expect(useWorkspaceStore.getState().moeDocSelection).toBeNull();
  });

  it("× drops it: the message goes without it", async () => {
    await openChat();
    pointAt();
    fireEvent.click(
      within(screen.getByTestId("moe-selection-chip")).getByTestId("moe-quote-remove")
    );
    expect(screen.queryByTestId("moe-selection-chip")).toBeNull();
    await send("What changed last year?");
    expect(runMoeMock.mock.calls.at(-1)![0].quotes).toBeUndefined();
  });

  it("is not sent from a simpledoc that is no longer open beside the chat", async () => {
    await openChat();
    pointAt();
    act(() =>
      useDocumentStore.setState({ activeDocumentId: "dddddddd-0000-4000-8000-000000000002" })
    );
    expect(screen.queryByTestId("moe-selection-chip")).toBeNull();
    act(() => useDocumentStore.setState({ activeDocumentId: DOC }));
    expect(screen.getByTestId("moe-selection-chip")).toBeTruthy();
    act(() => useWorkspaceStore.setState({ docPanelOpen: false }));
    expect(screen.queryByTestId("moe-selection-chip")).toBeNull();
    await send("And next year?");
    expect(runMoeMock.mock.calls.at(-1)![0].quotes).toBeUndefined();
  });

  it("gives way to an Ask Moe card from a simpledoc: one selection a turn", async () => {
    await openChat();
    act(() => useWorkspaceStore.getState().quoteToMoe(selection));
    await vi.waitFor(() => expect(screen.getByTestId("moe-composer-quotes")).toBeTruthy());
    pointAt({ ...selection, text: "Another passage." });
    expect(screen.queryByTestId("moe-selection-chip")).toBeNull();
    await send("Rewrite this");
    expect(runMoeMock.mock.calls.at(-1)![0].quotes).toEqual([selection]);
  });
});
