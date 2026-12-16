// @vitest-environment jsdom

/**
 * Filing in the Moe chat, only when asked (13 Oct): a finished answer files nothing; "Add to simpledoc" (and /update, and
 * Moe's put_in_report on the analyst's words) files. With no report the filing makes one (14 Oct: nothing asks what it
 * is for first), "Adding to the simpledoc…", the filed line with Show and Undo, the conflict question, the off-plan offer, the next links, the
 * one-at-a-time queue, and the filed line coming back after a reload. Mounts the whole MoePrompt with `runMoe` and the filing API
 * mocked (the idiom moe-prompt-smart-update.test.tsx explains).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { Filing } from "@simplesurface/shared";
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
vi.mock("@/lib/moe-studio/use-connectors", () => ({
  useConnectors: () => ({ connectors: [] }),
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

const fetchSessionsMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 })
);
const fetchSessionDetailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: fetchSessionsMock,
    fetchSessionDetail: fetchSessionDetailMock,
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

const api = vi.hoisted(() => ({
  apiFileThread: vi.fn(),
  apiGetThreadReportState: vi.fn(),
  apiAnswerFiling: vi.fn(),
  apiUndoFiling: vi.fn(),
}));
vi.mock("@/lib/api-filing", () => api);

const smartApi = vi.hoisted(() => ({
  apiGetUpdate: vi.fn(),
  apiApplyUpdate: vi.fn(),
  apiRestoreDocVersion: vi.fn(),
  apiExportDocx: vi.fn(),
}));
vi.mock("@/lib/api-smart-update", () => smartApi);

const showApi = vi.hoisted(() => ({ showFiling: vi.fn(), openReport: vi.fn() }));
vi.mock("@/components/moe/filing/show-filing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/moe/filing/show-filing")>()),
  ...showApi,
}));

// The bench's Document tab (below): its report list and the app's editor, stubbed.
const REPORT_X = "22222222-2222-4222-8222-222222222222";
vi.mock("@/lib/moe-bench/docs-api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { addKnownDocuments } = await import("@/lib/document-store");
  return {
    ...actual,
    listBenchReports: async () => {
      const x = {
        id: REPORT_X,
        workspaceId: "ws-bench",
        title: "Report X",
        format: "simpledoc",
        updatedAt: "2026-10-21T10:00:00.000Z",
      } as never;
      addKnownDocuments([x]);
      return [x];
    },
  };
});
vi.mock("@/components/workspace/simpledoc/simpledoc-editor-lazy", () => ({
  SimpleDocEditorLazy: () => null,
}));

import { MoePrompt } from "../moe-prompt";
import { DocumentPane } from "../../../app/(admin)/admin/moe/bench/document-pane";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useDocumentStore } from "@/lib/document-store";
import { useSessionsStore } from "@/lib/sessions-store";

const DOC = "11111111-1111-4111-8111-111111111111";
const MSG_ID = "44444444-4444-4444-8444-444444444444";
/** Another answer's id: chips saved for it never show under MSG_ID. */
const OTHER_MSG_ID = "55555555-5555-4555-8555-555555555555";
const RUN_COMPLETED = { runId: "r1", stopReason: null, sources: [], fallbackUsed: false };

function filing(over: Partial<Filing> = {}): Filing {
  return {
    id: "f1",
    threadId: "r1",
    documentId: DOC,
    documentTitle: "Market report",
    createdReport: false,
    versionId: null,
    entries: [
      {
        changeId: "c1",
        where: "1 · Market size",
        sid: "s1",
        kind: "added_to_part",
        what: "how the estimates differ",
      },
    ],
    question: null,
    offPlan: null,
    next: [],
    notFiled: null,
    undone: false,
    costUsd: 0.004,
    createdAt: "2026-10-07T10:42:00.000Z",
    ...over,
  };
}

function seedDocs(open: boolean) {
  useDocumentStore.setState({
    docsById: { [DOC]: { id: DOC, title: "Market report", format: "simpledoc" } as never },
    activeDocumentId: open ? DOC : null,
  });
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: open });
}

const input = () => screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;

function optsAt(n: number): RunMoeOptions {
  const call = runMoeMock.mock.calls[n];
  if (!call) throw new Error(`runMoe was not called a ${n + 1}th time`);
  return call[0];
}

/** The nth question (0-based) is asked and answered in thread r1. */
function answer(n: number, text = "The market grew 14% last year.", completed = {}) {
  fireEvent.change(input(), { target: { value: `Question ${n + 1}` } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
  act(() => {
    optsAt(n).onRunStarted?.("r1");
    optsAt(n).onText?.(text);
    optsAt(n).onRunCompleted?.({ ...RUN_COMPLETED, ...completed });
  });
}

/** "Add to simpledoc" under the newest answer. */
function addNewest() {
  const buttons = screen.getAllByTestId("moe-add-to-report");
  fireEvent.click(buttons[buttons.length - 1]!);
}

/** The nth question is answered, and the analyst presses "Add to simpledoc" under it. */
function answerAndAdd(n: number, text?: string, completed = {}) {
  answer(n, text, completed);
  addNewest();
}

/** What "Add to simpledoc" under the newest answer (no saved id yet) sends. */
const ADD_LATEST = { threadId: "r1", openDocumentId: DOC, forceMessageId: "latest" };

configure({ asyncUtilTimeout: 5000 });

beforeEach(() => {
  window.localStorage.clear();
  for (const f of [...Object.values(api), ...Object.values(smartApi), ...Object.values(showApi)]) {
    f.mockReset();
  }
  api.apiGetThreadReportState.mockResolvedValue({
    documentId: DOC,
    exploring: false,
  });
  api.apiFileThread.mockResolvedValue(null);
  fetchSessionsMock.mockReset().mockResolvedValue({ runs: [], limit: 20, offset: 0 });
  fetchSessionDetailMock.mockReset();
  runMoeMock.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  seedDocs(true);
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false, docPanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

describe("MoePrompt — only when asked", () => {
  it("a quick question with a report open files nothing and asks nothing", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "The report gives a 28% CAGR.");
    await act(async () => {});
    await act(async () => {});
    expect(api.apiFileThread).not.toHaveBeenCalled();
    expect(screen.queryByTestId("moe-filing-adding")).toBeNull();
    expect(screen.queryByTestId("moe-filed-line")).toBeNull();
    // One plain action under the answer.
    expect(screen.getByTestId("moe-add-to-report").textContent).toBe("Add to simpledoc");
  });

  it("pressing Add to report files that answer once", async () => {
    api.apiFileThread.mockResolvedValue(filing());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    expect(await screen.findByTestId("moe-filed-line")).toBeTruthy();
    expect(api.apiFileThread).toHaveBeenCalledTimes(1);
    expect(api.apiFileThread).toHaveBeenCalledWith({
      threadId: "r1",
      openDocumentId: DOC,
      forceMessageId: MSG_ID,
    });
    // The next answer files nothing by itself.
    answer(1, "Prices fell 8%.");
    await act(async () => {});
    expect(api.apiFileThread).toHaveBeenCalledTimes(1);
  });
});

describe("MoePrompt docked on the bench: the Document tab's open report is the filing target", () => {
  /** The bench: its Document tab (shown or not) beside the docked chat. */
  const bench = (visible: boolean) => (
    <>
      <DocumentPane
        workspaceId="ws-bench"
        workspaceName="bench dock"
        visible={visible}
        highlight={null}
        show={null}
      />
      <MoePrompt workspaceName="bench dock" workspaceId="ws-bench" docked bench />
    </>
  );
  const filedWith = (openDocumentId: string | null, forceMessageId: string) =>
    waitFor(() =>
      expect(api.apiFileThread).toHaveBeenCalledWith({
        threadId: "r1",
        openDocumentId,
        forceMessageId,
      })
    );
  const MSG_2 = "55555555-5555-4555-8555-555555555555";
  /** The admin opens report X in the Document tab (the only way a report opens there besides Moe making one). */
  const pickX = async () => {
    const pick = await screen.findByTestId("report-pick");
    await waitFor(() => expect(pick.querySelector(`option[value="${REPORT_X}"]`)).not.toBeNull());
    fireEvent.change(pick, { target: { value: REPORT_X } });
  };

  it("before any report is opened there, Add to report takes the no-report path", async () => {
    seedDocs(false);
    api.apiFileThread.mockResolvedValue(filing({ createdReport: true }));
    render(bench(false));
    // The report list is in, and still nothing is open: the tab was never shown.
    await waitFor(() =>
      expect(useDocumentStore.getState().docsById[REPORT_X]?.title).toBe("Report X")
    );
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
    answerAndAdd(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    await filedWith(null, MSG_ID);
  });

  it("with report X opened there, files into X, and still does after switching to Map", async () => {
    seedDocs(false);
    api.apiFileThread.mockResolvedValue(filing({ documentId: REPORT_X }));
    const { rerender } = render(bench(true));
    await pickX();
    await waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe(REPORT_X));
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);
    answerAndAdd(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    await filedWith(REPORT_X, MSG_ID);
    // Another tab: the report stays open, as an open report does in the app.
    rerender(bench(false));
    answerAndAdd(1, "Prices fell 8%.", { assistantMessageId: MSG_2 });
    await filedWith(REPORT_X, MSG_2);
  });

  it("showing the tab opens nothing by itself: Add to report still takes the no-report path", async () => {
    seedDocs(false);
    api.apiFileThread.mockResolvedValue(filing({ createdReport: true }));
    render(bench(true));
    const pick = await screen.findByTestId("report-pick");
    await waitFor(() => expect(pick.querySelector(`option[value="${REPORT_X}"]`)).not.toBeNull());
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
    answerAndAdd(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    await filedWith(null, MSG_ID);
  });

  it("arriving from a workspace with report Y open, never files into Y", async () => {
    seedDocs(true); // Y (DOC) open beside the chat in the app
    api.apiFileThread.mockResolvedValue(filing({ createdReport: true }));
    render(bench(false));
    await waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBeNull());
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
    answerAndAdd(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    await filedWith(null, MSG_ID);
    expect(api.apiFileThread).not.toHaveBeenCalledWith(
      expect.objectContaining({ openDocumentId: DOC })
    );
  });

  it("puts the app's open report and its panel back when the bench goes", async () => {
    seedDocs(true); // report A (DOC) open, panel open
    const { unmount } = render(
      <DocumentPane
        workspaceId="ws-bench"
        workspaceName={null}
        visible
        highlight={null}
        show={null}
      />
    );
    await pickX();
    await waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe(REPORT_X));
    unmount();
    expect(useDocumentStore.getState().activeDocumentId).toBe(DOC);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);
  });

  it("with nothing open before, puts back nothing open", async () => {
    seedDocs(false);
    const { unmount } = render(
      <DocumentPane
        workspaceId="ws-bench"
        workspaceName={null}
        visible
        highlight={null}
        show={null}
      />
    );
    await pickX();
    await waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe(REPORT_X));
    unmount();
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });
});

describe("MoePrompt — no report yet (14 Oct)", () => {
  beforeEach(() => {
    seedDocs(false);
    api.apiGetThreadReportState.mockResolvedValue({
      documentId: null,
      exploring: false,
    });
  });

  it("a finished answer with no report asks nothing and files nothing", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0);
    await act(async () => {});
    expect(screen.queryByTestId("moe-aim-question")).toBeNull();
    expect(api.apiFileThread).not.toHaveBeenCalled();
  });

  it("Add to report files the answer at once: the server makes the report, and it opens", async () => {
    api.apiFileThread.mockResolvedValue(filing({ createdReport: true }));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    expect(await screen.findByTestId("moe-filed-line")).toBeTruthy();
    expect(api.apiFileThread).toHaveBeenCalledWith({
      threadId: "r1",
      openDocumentId: null,
      forceMessageId: "latest",
    });
    expect(showApi.openReport).toHaveBeenCalledWith(DOC, "created");
    // No question about what the report is for.
    expect(screen.queryByTestId("moe-aim-question")).toBeNull();
    expect(document.body.textContent).not.toContain("What will it be for?");
  });

  it("a reopened chat with no report asks nothing", async () => {
    fetchSessionDetailMock.mockResolvedValue(savedChat());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));
    await screen.findByText("About 40 billion.");
    await waitFor(() => expect(api.apiGetThreadReportState).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("moe-aim-question")).toBeNull();
  });
});

/** A saved thread: one question and its answer (message id MSG_ID). */
function savedChat(): SessionDetail {
  const now = new Date().toISOString();
  return {
    run: {
      id: "r1",
      title: "Market",
      status: "completed",
      started_at: now,
      last_message_at: now,
      ended_at: now,
      total_credits_billed: 1,
      spent_usd: 0.1,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: null,
    },
    messages: [
      {
        id: "m1",
        role: "user",
        segments: [{ type: "text", text: "How big is the market?" }],
        tool_calls: [],
        sequence_num: 1,
        created_at: now,
        round_id: "x",
      },
      {
        id: MSG_ID,
        role: "assistant",
        segments: [{ type: "text", text: "About 40 billion." }],
        tool_calls: [],
        sequence_num: 2,
        created_at: now,
        round_id: "x",
      },
    ],
    plans: [],
  } as unknown as SessionDetail;
}

/** The thread state after Moe wrote next questions with the answer MSG_ID. */
function stateWithNext(next: string[], over: Record<string, unknown> = {}) {
  return {
    documentId: null,
    exploring: true,
    answerNext: { messageId: MSG_ID, next },
    answerReplies: null,
    ...over,
  };
}

/** The thread state after Moe wrote "Reply with" chips with the message MSG_ID. */
function stateWithReplies(replies: string[]) {
  return {
    documentId: null,
    exploring: true,
    aimPending: null,
    answerNext: null,
    answerReplies: { messageId: MSG_ID, replies },
  };
}

describe("MoePrompt — next questions under every finished answer", () => {
  beforeEach(() => {
    seedDocs(false);
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithNext(["Which retailers sell the most capsules?", "What do capsules cost in France?"])
    );
  });

  it("the newest answer gets the next questions Moe wrote with it, read from the thread state", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    const next = await screen.findByTestId("moe-filing-next");
    expect(next.textContent).toBe(
      "Next stepsWhich retailers sell the most capsules?What do capsules cost in France?"
    );
    expect(api.apiGetThreadReportState).toHaveBeenCalledWith("r1");
    expect(screen.queryByTestId("moe-reply-chips")).toBeNull();
    expect(runMoeMock).toHaveBeenCalledTimes(1);
  });

  it("shows up to three next questions, and no Other questions button", async () => {
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithNext([
        "Which retailers sell the most capsules?",
        "What do capsules cost in France?",
        "Who makes own-label capsules?",
      ])
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    const next = await screen.findByTestId("moe-filing-next");
    expect(next.textContent).toBe(
      "Next stepsWhich retailers sell the most capsules?What do capsules cost in France?Who makes own-label capsules?"
    );
    expect(screen.getByTestId("moe-filing-next-2").textContent).toBe(
      "Who makes own-label capsules?"
    );
    expect(screen.queryByTestId("moe-filing-next-other")).toBeNull();
    expect(document.body.textContent).not.toContain("Other questions");
    expect(screen.queryByTestId("moe-reply-chips")).toBeNull();
    expect(document.body.textContent).not.toContain("Reply with");
  });

  it("a link clicked while Moe is still answering is queued, then asked when the run ends; twice is once", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    await screen.findByTestId("moe-filing-next");
    fireEvent.change(input(), { target: { value: "And in France?" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    expect(runMoeMock).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId("moe-filing-next-0"));
    fireEvent.click(screen.getByTestId("moe-filing-next-0"));
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    act(() => {
      optsAt(1).onRunStarted?.("r1");
      optsAt(1).onText?.("France is smaller.");
      optsAt(1).onRunCompleted?.(RUN_COMPLETED);
    });
    await waitFor(() => expect(runMoeMock).toHaveBeenCalledTimes(3));
    expect(optsAt(2).prompt).toBe("Which retailers sell the most capsules?");
    act(() => {
      optsAt(2).onText?.("Rewe.");
      optsAt(2).onRunCompleted?.(RUN_COMPLETED);
    });
    // Queued once, so asked once.
    expect(runMoeMock).toHaveBeenCalledTimes(3);
  });

  it("the questions show as links, with no offer of a file or a report above them", async () => {
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithNext(["What do capsules cost in France?"])
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    expect((await screen.findByTestId("moe-filing-next-0")).textContent).toBe(
      "What do capsules cost in France?"
    );
    expect(screen.queryByTestId("moe-filing-next-ask")).toBeNull();
  });

  it("with a report open too: the answer gets its links and nothing is filed", async () => {
    seedDocs(true);
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithNext(["Which retailers sell the most capsules?"], {
        documentId: DOC,
        exploring: false,
      })
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    expect((await screen.findByTestId("moe-filing-next-0")).textContent).toBe(
      "Which retailers sell the most capsules?"
    );
    expect(api.apiFileThread).not.toHaveBeenCalled();
  });

  it("a reload shows the same saved next questions under the answer", async () => {
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithNext([
        "What do capsules cost in Spain?",
        "Which retailers sell the most capsules?",
        "Who makes own-label capsules?",
      ])
    );
    fetchSessionDetailMock.mockResolvedValue(savedChat());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));
    expect((await screen.findByTestId("moe-filing-next")).textContent).toBe(
      "Next stepsWhat do capsules cost in Spain?Which retailers sell the most capsules?Who makes own-label capsules?"
    );
    expect(screen.queryByTestId("moe-filing-next-other")).toBeNull();
    expect(screen.queryByTestId("moe-reply-chips")).toBeNull();
  });
});

describe("MoePrompt — no chips unless Moe wrote them for that answer", () => {
  beforeEach(() => seedDocs(false));

  /** The answer MSG_ID finishes; the state read is waited for and settled before anything is checked. */
  async function answerAndSettle() {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, ASKS, { assistantMessageId: MSG_ID });
    await waitFor(() => expect(api.apiGetThreadReportState).toHaveBeenCalledWith("r1"));
    await act(async () => {});
    await act(async () => {});
    expect(screen.getByText(/Who is the audience/)).toBeTruthy();
  }

  function expectNoChips() {
    expect(screen.queryByTestId("moe-reply-chips")).toBeNull();
    expect(screen.queryByTestId("moe-filing-next")).toBeNull();
    expect(document.body.textContent).not.toContain("Reply with");
    expect(document.body.textContent).not.toContain("Next steps");
  }

  it("a state with no chips shows none of either kind", async () => {
    api.apiGetThreadReportState.mockResolvedValue({ documentId: null, exploring: true });
    await answerAndSettle();
    expectNoChips();
  });

  it("chips saved for another message never show under this one", async () => {
    api.apiGetThreadReportState.mockResolvedValue({
      documentId: null,
      exploring: true,
      answerNext: { messageId: OTHER_MSG_ID, next: ["Which retailers sell the most capsules?"] },
      answerReplies: { messageId: OTHER_MSG_ID, replies: ["Investors; Germany only."] },
    });
    await answerAndSettle();
    expectNoChips();
  });

  it("a state read that fails shows nothing", async () => {
    api.apiGetThreadReportState.mockRejectedValue(new Error("boom"));
    await answerAndSettle();
    expectNoChips();
  });
});

/** Moe asking first (14 Oct, live). */
const ASKS = [
  "Before I start researching and building this, two quick things so the slides land right:",
  "",
  "1. Who is the audience — internal team, investors, a client, or something else?",
  "2. What decision or question should the deck serve — e.g. sizing the market, evaluating an entry, or just an overview?",
  "",
  "And one on scope: is the focus Germany only, or do you want European context (e.g. EU policy, cross-border comparison) as a backdrop?",
].join("\n");

describe("MoePrompt — Reply with, under Moe's questions", () => {
  beforeEach(() => {
    seedDocs(false);
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithReplies([
        "Internal team; sizing the market; Germany only.",
        "Investors; evaluating an entry; Germany with EU context.",
      ])
    );
  });

  it("shows Reply with and its chips, never Next steps; a chip sends its reply", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, ASKS, { assistantMessageId: MSG_ID });
    const chips = await screen.findByTestId("moe-reply-chips");
    expect(chips.textContent).toBe(
      "Reply withInternal team; sizing the market; Germany only.Investors; evaluating an entry; Germany with EU context."
    );
    expect(api.apiGetThreadReportState).toHaveBeenCalledWith("r1");
    expect(screen.queryByTestId("moe-filing-next")).toBeNull();
    expect(document.body.textContent).not.toContain("Next steps");

    expect(screen.getByTestId("moe-reply-chip-1").getAttribute("title")).toBe("Send this reply");
    fireEvent.click(screen.getByTestId("moe-reply-chip-1"));
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    expect(optsAt(1).prompt).toBe("Investors; evaluating an entry; Germany with EU context.");
    expect(input().value).toBe("");
  });

  it("the chips go once one is clicked", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, ASKS, { assistantMessageId: MSG_ID });
    fireEvent.click(await screen.findByTestId("moe-reply-chip-0"));
    await waitFor(() => expect(screen.queryByTestId("moe-reply-chips")).toBeNull());
    // The reply went as the next message, and no Next questions take the chips' place.
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("moe-filing-next")).toBeNull();
  });

  it("a double click on a chip sends it once", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, ASKS, { assistantMessageId: MSG_ID });
    const chip = await screen.findByTestId("moe-reply-chip-0");
    fireEvent.click(chip);
    fireEvent.click(chip);
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText("Internal team; sizing the market; Germany only.")).toHaveLength(1);
  });

  it("the chat never guesses from the words: a message full of questions shows the next questions Moe wrote", async () => {
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithNext(["Which retailers sell the most capsules?"])
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, ASKS, { assistantMessageId: MSG_ID });
    expect((await screen.findByTestId("moe-filing-next-heading")).textContent).toBe("Next steps");
    expect(screen.queryByTestId("moe-reply-chips")).toBeNull();
  });

  it("a reload shows the same saved replies under the message, never next questions", async () => {
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithReplies(["A client; just an overview."])
    );
    fetchSessionDetailMock.mockResolvedValue(savedChat());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));
    expect((await screen.findByTestId("moe-reply-chip-0")).textContent).toBe(
      "A client; just an overview."
    );
    expect(screen.queryByTestId("moe-filing-next")).toBeNull();
  });
});

describe("MoePrompt — an asked filing", () => {
  it("shows Adding to the report… and then the filed line with Show and Undo", async () => {
    let finish!: (f: Filing) => void;
    api.apiFileThread.mockReturnValue(new Promise<Filing>((r) => (finish = r)));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    expect((await screen.findByTestId("moe-filing-adding")).textContent).toBe(
      "Adding to the simpledoc…"
    );
    expect(api.apiFileThread).toHaveBeenCalledWith(ADD_LATEST);
    await act(async () => finish(filing()));
    const line = await screen.findByTestId("moe-filed-line");
    expect(line.textContent).toContain("Added how the estimates differ to Market size");
    expect(line.textContent).toContain("how the estimates differ");
    expect(screen.queryByTestId("moe-filing-adding")).toBeNull();

    fireEvent.click(screen.getByTestId("moe-filed-show"));
    expect(showApi.showFiling).toHaveBeenCalledWith(DOC, "f1", "s1");
  });

  it("with several entries names the parts in one line, and Show opens the first", async () => {
    api.apiFileThread.mockResolvedValue(
      filing({
        entries: [
          { changeId: "c1", where: "1 · Market size", sid: "s1", kind: "added_to_part", what: "" },
          { changeId: "c2", where: "2 · Prices", sid: "s2", kind: "filled_planned_part", what: "" },
        ],
      })
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    const line = await screen.findByTestId("moe-filed-line");
    expect(line.textContent).toContain("Added 2 parts to the simpledoc: Market size, Prices");
    fireEvent.click(screen.getByTestId("moe-filed-show"));
    expect(showApi.showFiling).toHaveBeenCalledWith(DOC, "f1", "s1");
  });

  it("says so when nothing fits and nothing is new", async () => {
    api.apiFileThread.mockResolvedValue(filing({ entries: [] }));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    expect((await screen.findByTestId("moe-filing-note")).textContent).toBe(
      "Nothing new to add to the simpledoc."
    );
    expect(screen.queryByTestId("moe-filing-adding")).toBeNull();
    expect(screen.queryByTestId("moe-filed-line")).toBeNull();
  });

  it("a nudge answered before a reload shows as answered: its sentence, no link", async () => {
    const now = new Date().toISOString();
    const stored = filing({
      nudge: {
        kind: "use_file",
        text: "Your Euromonitor sheet has pod prices by brand; want me to use it for part 3?",
        subject: "sheet-1",
        composer: { mentionDocumentId: null, text: "Use the pod prices for part 3." },
        format: null,
      },
    });
    api.apiGetThreadReportState.mockResolvedValue({
      documentId: DOC,
      exploring: false,
      nudges: [{ kind: "use_file", subject: "sheet-1", atAnswer: 3, outcome: "declined" }],
    });
    fetchSessionDetailMock.mockResolvedValue({
      run: {
        id: "r1",
        title: "Market",
        status: "completed",
        started_at: now,
        last_message_at: now,
        ended_at: now,
        total_credits_billed: 1,
        spent_usd: 0.1,
        fallback_used: false,
        stop_reason: null,
        last_persisted_frame_id: null,
      },
      messages: [
        {
          id: "m1",
          role: "user",
          segments: [{ type: "text", text: "Prices?" }],
          tool_calls: [],
          sequence_num: 1,
          created_at: now,
          round_id: "x",
        },
        {
          id: "m2",
          role: "assistant",
          segments: [{ type: "text", text: "About €0.19 a pod." }],
          tool_calls: [
            { tool_use_id: "t1", name: "moe_file", status: "completed", output: stored },
          ],
          sequence_num: 2,
          created_at: now,
          round_id: "x",
        },
      ],
      plans: [],
    } as unknown as SessionDetail);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));
    expect((await screen.findByTestId("moe-nudge-text")).textContent).toContain("Euromonitor");
    await waitFor(() => expect(screen.queryByTestId("moe-nudge-link")).toBeNull());
  });

  it("says why when nothing was filed for a reason that matters, and Try again files again", async () => {
    api.apiFileThread
      .mockResolvedValueOnce(filing({ entries: [], notFiled: "Your balance is empty." }))
      .mockResolvedValueOnce(filing());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    expect((await screen.findByTestId("moe-filing-notfiled")).textContent).toContain(
      "Your balance is empty."
    );
    fireEvent.click(screen.getByTestId("moe-filing-retry"));
    expect(await screen.findByTestId("moe-filed-line")).toBeTruthy();
    expect(api.apiFileThread).toHaveBeenCalledTimes(2);
  });

  it("a request that fails shows its reason and Try again", async () => {
    api.apiFileThread.mockRejectedValueOnce(new Error("Moe could not reach the model."));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    expect((await screen.findByTestId("moe-filing-failed")).textContent).toContain(
      "Moe could not reach the model."
    );
    expect(screen.getByTestId("moe-filing-retry").textContent).toBe("Try again");
  });

  it("Undo takes the filing back out", async () => {
    api.apiFileThread.mockResolvedValue(filing());
    api.apiUndoFiling.mockResolvedValue({ ok: true, filing: filing({ undone: true }) });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    fireEvent.click(await screen.findByTestId("moe-filed-undo"));
    await waitFor(() => expect(api.apiUndoFiling).toHaveBeenCalledWith("f1"));
    expect((await screen.findByTestId("moe-filing-undone")).textContent).toBe(
      "Taken back out of the simpledoc."
    );
  });

  it("Undo that cannot be done shows the reason and keeps the line", async () => {
    api.apiFileThread.mockResolvedValue(filing());
    api.apiUndoFiling.mockResolvedValue({
      ok: false,
      reason: "That part changed since; use the version list",
    });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    fireEvent.click(await screen.findByTestId("moe-filed-undo"));
    expect((await screen.findByTestId("moe-filing-notice")).textContent).toBe(
      "That part changed since; use the version list"
    );
    expect(screen.getByTestId("moe-filed-line")).toBeTruthy();
  });

  it("files one at a time per thread, and the next question never waits", async () => {
    let finishFirst!: (f: Filing) => void;
    api.apiFileThread
      .mockReturnValueOnce(new Promise<Filing>((r) => (finishFirst = r)))
      .mockResolvedValue(filing({ id: "f2" }));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    await screen.findByTestId("moe-filing-adding");
    // The second question goes out at once; its answer arrives, and is added, while the first filing still runs.
    answerAndAdd(1, "Prices fell 8%.");
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    await act(async () => {});
    expect(api.apiFileThread).toHaveBeenCalledTimes(1);
    await act(async () => finishFirst(filing()));
    await waitFor(() => expect(api.apiFileThread).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByTestId("moe-filed-line")).toHaveLength(2));
  });
});

describe("MoePrompt — the conflict question", () => {
  const withQuestion = () =>
    filing({
      question: {
        changeId: "c9",
        text: "Your report says Crusoe charges $3.90 an hour for an H100 (July). Today's sources say $3.20 for the same thing. Which should the report use?",
        where: "2 · Prices",
        existing: { value: "$3.90", cite: 1 },
        incoming: { value: "$3.20", cite: 2 },
        answer: null,
      },
    });

  it("asks in plain words with three answers; an answer applies at once", async () => {
    api.apiFileThread.mockResolvedValue(withQuestion());
    const answered = withQuestion();
    answered.question!.answer = "incoming";
    answered.entries = [
      {
        changeId: "c9",
        where: "2 · Prices",
        sid: "s2",
        kind: "figure_updated",
        what: "table, $3.20",
      },
    ];
    api.apiAnswerFiling.mockResolvedValue(answered);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    const q = await screen.findByTestId("moe-filing-question");
    expect(q.textContent).toContain("Which should the report use?");
    expect(screen.getByTestId("moe-filing-question-incoming").textContent).toBe(
      "$3.20, the newer figure"
    );
    expect(screen.getByTestId("moe-filing-question-existing").textContent).toBe("Keep $3.90");
    expect(screen.getByTestId("moe-filing-question-both").textContent).toBe(
      "Give both, with dates"
    );
    // The other changes in the filing are already written: the filed line is there beside the question.
    fireEvent.click(screen.getByTestId("moe-filing-question-incoming"));
    await waitFor(() =>
      expect(api.apiAnswerFiling).toHaveBeenCalledWith("f1", {
        kind: "question",
        choice: "incoming",
      })
    );
    expect((await screen.findByTestId("moe-filed-line")).textContent).toContain("to Prices");
    expect(screen.queryByTestId("moe-filing-question-incoming")).toBeNull();
    // The filed line names the figure and the part once; no second "Used $3.20 in 2 · Prices." line (M-4).
    expect(screen.queryByTestId("moe-filing-question-done")).toBeNull();
  });

  it("an unanswered question never blocks the next filing", async () => {
    api.apiFileThread.mockResolvedValueOnce(withQuestion()).mockResolvedValue(filing({ id: "f2" }));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    await screen.findByTestId("moe-filing-question");
    answerAndAdd(1, "More.");
    await waitFor(() => expect(api.apiFileThread).toHaveBeenCalledTimes(2));
    // Both questions of the thread are still on screen: the first stays answerable.
    expect(screen.getByTestId("moe-filing-question-both")).toBeTruthy();
  });
});

describe("MoePrompt — the off-plan offer", () => {
  const offPlan = (answer: "add" | "chat" | "back" | null = null) =>
    filing({
      entries: [],
      offPlan: {
        text: "Water use isn't part of the report's plan yet.",
        suggestedTitle: "Energy and water limits",
        nextPart: {
          where: "Part 3 · Suppliers",
          question: "Which suppliers report their water use?",
        },
        answer,
      },
    });

  it("is one line with three answers", async () => {
    api.apiFileThread.mockResolvedValue(offPlan());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    const offer = await screen.findByTestId("moe-filing-offplan");
    expect(offer.textContent).toContain("Water use isn't part of the report's plan yet.");
    expect(screen.getByTestId("moe-filing-offplan-add").textContent).toBe("Add it as a part");
    expect(screen.getByTestId("moe-filing-offplan-chat").textContent).toBe("Keep it in the chat");
    expect(screen.getByTestId("moe-filing-offplan-back").textContent).toBe("Back to the simpledoc");
  });

  it("Back to the report fills the box and never sends it", async () => {
    api.apiFileThread.mockResolvedValue(offPlan());
    api.apiAnswerFiling.mockResolvedValue(offPlan("back"));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    fireEvent.click(await screen.findByTestId("moe-filing-offplan-back"));
    await waitFor(() => expect(input().value).toBe("Which suppliers report their water use?"));
    expect(api.apiAnswerFiling).toHaveBeenCalledWith("f1", { kind: "offPlan", choice: "back" });
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    expect((await screen.findByTestId("moe-filing-offplan-done")).textContent).toContain(
      "Part 3 · Suppliers has nothing yet."
    );
  });

  it("Keep it in the chat leaves the box alone", async () => {
    api.apiFileThread.mockResolvedValue(offPlan());
    api.apiAnswerFiling.mockResolvedValue(offPlan("chat"));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    fireEvent.click(await screen.findByTestId("moe-filing-offplan-chat"));
    expect((await screen.findByTestId("moe-filing-offplan-done")).textContent).toContain(
      "Kept in the chat"
    );
    expect(input().value).toBe("");
    expect(screen.queryByTestId("moe-filing-offplan-add")).toBeNull();
  });

  it("Add it as a part shows where the new part went", async () => {
    api.apiFileThread.mockResolvedValue(offPlan());
    api.apiAnswerFiling.mockResolvedValue({
      ...offPlan("add"),
      entries: [
        {
          changeId: "n1",
          where: "5 · Energy and water limits",
          sid: "s5",
          kind: "new_part",
          what: "",
        },
      ],
    });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    fireEvent.click(await screen.findByTestId("moe-filing-offplan-add"));
    const line = await screen.findByTestId("moe-filed-line");
    expect(line.textContent).toContain("Added to Energy and water limits");
    expect(line.textContent).not.toContain("new part");
  });
});

describe("MoePrompt — next links", () => {
  it("sit directly under the answer, before the filed line; a click asks the question", async () => {
    api.apiFileThread.mockResolvedValue(
      filing({
        next: [
          "What do specialist providers charge for H100 GPUs?",
          "Do buyers sign multi-year capacity contracts?",
        ],
      })
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    const next = await screen.findByTestId("moe-filing-next");
    // A quiet heading (the chat voice's suggestions, never Moe asking), then the questions as links; no refresh.
    expect(next.textContent).not.toContain("You may want next");
    expect(next.textContent).toBe(
      "Next stepsWhat do specialist providers charge for H100 GPUs?Do buyers sign multi-year capacity contracts?"
    );
    // Under the answer, not in the lead line, and before it.
    const lead = screen.getByTestId("moe-filing");
    expect(lead.contains(next)).toBe(false);
    expect(next.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByTestId("moe-filing-next-1"));
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    expect(optsAt(1).prompt).toBe("Do buyers sign multi-year capacity contracts?");
    // A second click on the question already running neither starts nor queues another run.
    fireEvent.click(screen.getByTestId("moe-filing-next-1"));
    act(() => {
      optsAt(1).onRunStarted?.("r1");
      optsAt(1).onText?.("Often, yes.");
      optsAt(1).onRunCompleted?.(RUN_COMPLETED);
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(runMoeMock).toHaveBeenCalledTimes(2);
  });
});

describe("MoePrompt — Add to report", () => {
  it("replaces Update report under an answer, and files that answer by name", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    await act(async () => {});
    expect(api.apiFileThread).not.toHaveBeenCalled();
    expect(screen.queryByTestId("moe-update-report")).toBeNull();
    const button = screen.getByTestId("moe-add-to-report");
    expect(button.textContent).toBe("Add to simpledoc");

    api.apiFileThread.mockResolvedValueOnce(filing({ id: "f2" }));
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.apiFileThread).toHaveBeenLastCalledWith({
        threadId: "r1",
        openDocumentId: DOC,
        forceMessageId: MSG_ID,
      })
    );
    expect(await screen.findByTestId("moe-filed-line")).toBeTruthy();
    expect(api.apiFileThread).toHaveBeenCalledTimes(1);
  });

  it("names the newest answer 'latest' when the chat has no id for it", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0);
    fireEvent.click(screen.getByTestId("moe-add-to-report"));
    await waitFor(() =>
      expect(api.apiFileThread).toHaveBeenLastCalledWith({
        threadId: "r1",
        openDocumentId: DOC,
        forceMessageId: "latest",
      })
    );
  });

  it("is not on the byline of an answer that has a filed line", async () => {
    api.apiFileThread.mockResolvedValueOnce(filing());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answerAndAdd(0);
    await screen.findByTestId("moe-filed-line");
    expect(screen.getByTestId("moe-byline-links").textContent).toBe("Copy·Put on canvas");
    expect(screen.queryByTestId("moe-add-to-report")).toBeNull();
  });

  it("says so when there is nothing new, and keeps the next questions it had", async () => {
    api.apiGetThreadReportState.mockResolvedValue(
      stateWithNext(["Do buyers sign multi-year capacity contracts?"], {
        documentId: DOC,
        exploring: false,
      })
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "The market grew 14% last year.", { assistantMessageId: MSG_ID });
    await screen.findByTestId("moe-filing-next");
    api.apiFileThread.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByTestId("moe-add-to-report"));
    expect((await screen.findByTestId("moe-filing-note")).textContent).toBe(
      "Nothing new to add to the simpledoc."
    );
    expect(screen.getByTestId("moe-filing-next-0")).toBeTruthy();
  });

  it("with no report yet, files all the same: the report is made for it", async () => {
    seedDocs(false);
    api.apiGetThreadReportState.mockResolvedValue({
      documentId: null,
      exploring: true,
    });
    api.apiFileThread.mockResolvedValue(filing({ createdReport: true }));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0);
    await act(async () => {});
    fireEvent.click(screen.getByTestId("moe-add-to-report"));
    expect(await screen.findByTestId("moe-filed-line")).toBeTruthy();
    expect(api.apiFileThread).toHaveBeenCalledTimes(1);
    expect(showApi.openReport).toHaveBeenCalledWith(DOC, "created");
  });
});

describe("MoePrompt — /update", () => {
  it("is 'Add everything from this chat to the report' and files every answer not yet in it", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0);
    await act(async () => {});
    expect(api.apiFileThread).not.toHaveBeenCalled();
    api.apiFileThread.mockResolvedValueOnce(filing({ id: "f3" }));

    fireEvent.change(input(), { target: { value: "/update" } });
    expect(screen.getByTestId("moe-slash-suggestions").textContent).toContain(
      "Add everything from this chat to the simpledoc"
    );
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));

    await waitFor(() => expect(api.apiFileThread).toHaveBeenCalledTimes(1));
    expect(api.apiFileThread).toHaveBeenLastCalledWith({
      threadId: "r1",
      openDocumentId: DOC,
      everything: true,
    });
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("moe-filed-line")).toBeTruthy();
  });
});

describe("MoePrompt — the retired preview card and chips", () => {
  it("shows no suggestion chips", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0);
    await act(async () => {});
    expect(screen.queryByTestId("moe-suggestions")).toBeNull();
  });
});

describe("MoePrompt — a reopened chat", () => {
  it("shows the filed line again under the answer it was made for", async () => {
    const now = new Date().toISOString();
    const stored = filing({ next: ["What do specialist providers charge for H100 GPUs?"] });
    const detail = {
      run: {
        id: "r1",
        title: "Market",
        status: "completed",
        started_at: now,
        last_message_at: now,
        ended_at: now,
        total_credits_billed: 1,
        spent_usd: 0.1,
        fallback_used: false,
        stop_reason: null,
        last_persisted_frame_id: null,
      },
      messages: [
        {
          id: "m1",
          role: "user",
          segments: [{ type: "text", text: "How big is the market?" }],
          tool_calls: [],
          sequence_num: 1,
          created_at: now,
          round_id: "x",
        },
        {
          id: "m2",
          role: "assistant",
          segments: [{ type: "text", text: "About 40 billion." }],
          tool_calls: [],
          sequence_num: 2,
          created_at: now,
          round_id: "x",
        },
        {
          id: "m3",
          role: "assistant",
          segments: [],
          tool_calls: [
            { tool_use_id: "t1", name: "moe_file", status: "completed", output: stored },
          ],
          sequence_num: 3,
          created_at: now,
          round_id: "x",
        },
      ],
      plans: [],
    } as unknown as SessionDetail;
    fetchSessionDetailMock.mockResolvedValue(detail);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));

    const line = await screen.findByTestId("moe-filed-line");
    expect(line.textContent).toContain("Added how the estimates differ to Market size");
    expect(screen.getByTestId("moe-filing-next")).toBeTruthy();
    // It sits under the answer, not as a message of its own.
    expect(screen.getAllByTestId("moe-byline-links")).toHaveLength(1);
    expect(screen.getByText("About 40 billion.")).toBeTruthy();
    // The answer has its filed line, so its byline does not offer "Add to simpledoc".
    expect(screen.queryByTestId("moe-add-to-report")).toBeNull();
  });

  it("offers Add to report on a reopened answer with no filed line, and names the saved answer", async () => {
    const now = new Date().toISOString();
    fetchSessionDetailMock.mockResolvedValue({
      run: {
        id: "r1",
        title: "Market",
        status: "completed",
        started_at: now,
        last_message_at: now,
        ended_at: now,
        total_credits_billed: 1,
        spent_usd: 0.1,
        fallback_used: false,
        stop_reason: null,
        last_persisted_frame_id: null,
      },
      messages: [
        {
          id: "m1",
          role: "user",
          segments: [{ type: "text", text: "How big is the market?" }],
          tool_calls: [],
          sequence_num: 1,
          created_at: now,
          round_id: "x",
        },
        {
          id: "m2",
          role: "assistant",
          segments: [{ type: "text", text: "About 40 billion." }],
          tool_calls: [],
          sequence_num: 2,
          created_at: now,
          round_id: "x",
        },
      ],
      plans: [],
    } as unknown as SessionDetail);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));
    await screen.findByText("About 40 billion.");
    api.apiFileThread.mockResolvedValue(null);
    fireEvent.click(screen.getByTestId("moe-add-to-report"));
    await waitFor(() =>
      expect(api.apiFileThread).toHaveBeenCalledWith({
        threadId: "r1",
        openDocumentId: DOC,
        forceMessageId: "m2",
      })
    );
  });
});

describe("MoePrompt — Moe puts an answer into the report (#96)", () => {
  const parts = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      changeId: `p${i + 1}`,
      where: `${i + 1}. Part ${i + 1}`,
      sid: `s${i + 1}`,
      kind: "new_part" as const,
      what: "",
      ...(i === 0 ? { empty: true } : {}),
    }));
  const moeFiled = (n: number, output: unknown) =>
    act(() => optsAt(n).onToolCall?.({ name: "put_in_report", tool_use_id: "p1", output }));
  /** The message the element is in. */
  const messageOf = (el: HTMLElement) => el.closest("[class='min-w-0 max-w-full']")!;

  it("an earlier answer: the filed line goes under that answer, and the report opens", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0, "Here is the outline for the report.", { assistantMessageId: MSG_ID });
    fireEvent.change(input(), { target: { value: "Send the toc to a simple.doc" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => optsAt(1).onRunStarted?.("r1"));
    moeFiled(1, {
      filing: filing({
        id: "f9",
        createdReport: true,
        entries: parts(2),
        forMessageId: MSG_ID,
      }),
      messageId: MSG_ID,
      current: false,
    });
    const line = await screen.findByTestId("moe-filed-line");
    expect(line.textContent).toContain("Added 2 parts to the simpledoc: Part 1, Part 2");
    expect(line.textContent).not.toContain("from the list");
    expect(messageOf(line).textContent).toContain("Here is the outline for the report.");
    expect(showApi.openReport).toHaveBeenCalledWith(DOC, "created");
  });

  it("this answer: the line goes under it, and it is not filed again after it finishes", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "Size the market and put it in the report" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => {
      optsAt(0).onRunStarted?.("r1");
      optsAt(0).onText?.("The market reached $18.2B in 2025.");
    });
    moeFiled(0, { filing: filing({ id: "f8" }), messageId: MSG_ID, current: true });
    act(() => optsAt(0).onRunCompleted?.({ ...RUN_COMPLETED, assistantMessageId: MSG_ID }));
    const line = await screen.findByTestId("moe-filed-line");
    expect(line.textContent).toContain("Added how the estimates differ to Market size");
    expect(messageOf(line).textContent).toContain("The market reached $18.2B in 2025.");
    await act(async () => {});
    expect(api.apiFileThread).not.toHaveBeenCalled();
  });

  /** A turn in which Moe puts three answers in the report, one filing each (14 Oct: it showed only the last). */
  const made = new Map<string, Filing>();
  const threeFilings = async () => {
    made.clear();
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "Put the three parts in the report" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => {
      optsAt(0).onRunStarted?.("r1");
      optsAt(0).onText?.("Done: the three parts are in.");
    });
    ["Market size", "Prices", "Players"].forEach((name, i) => {
      const f = filing({
        id: `f${i + 1}`,
        entries: [
          {
            changeId: `c${i + 1}`,
            where: `${i + 1} · ${name}`,
            sid: `s${i + 1}`,
            kind: "added_to_part",
            what: "",
          },
        ],
      });
      made.set(f.id, f);
      moeFiled(0, { filing: f, current: true });
    });
    // The line waits for the turn's final set of filings.
    expect(screen.queryByTestId("moe-filed-line")).toBeNull();
    act(() => optsAt(0).onRunCompleted?.({ ...RUN_COMPLETED, assistantMessageId: MSG_ID }));
    return screen.findByTestId("moe-filed-line");
  };

  it("a turn that files three times is one line, and Undo takes back all three, newest first", async () => {
    api.apiUndoFiling.mockImplementation(async (id: string) => ({
      ok: true,
      filing: { ...made.get(id)!, undone: true },
    }));
    const line = await threeFilings();
    expect(screen.getAllByTestId("moe-filed-line")).toHaveLength(1);
    expect(line.textContent).toContain(
      "Added 3 parts to the simpledoc: Market size, Prices, Players"
    );
    fireEvent.click(screen.getByTestId("moe-filed-show"));
    expect(showApi.showFiling).toHaveBeenCalledWith(DOC, "f1", "s1");
    fireEvent.click(screen.getByTestId("moe-filed-undo"));
    expect((await screen.findByTestId("moe-filing-undone")).textContent).toBe(
      "Taken back out of the simpledoc."
    );
    expect(api.apiUndoFiling.mock.calls.map(([id]) => id)).toEqual(["f3", "f2", "f1"]);
  });

  it("when one filing cannot be taken back the line says which, never a full undo", async () => {
    api.apiUndoFiling.mockImplementation(async (id: string) =>
      id === "f2"
        ? { ok: false, reason: "That part changed since; use the version list" }
        : { ok: true, filing: { ...made.get(id)!, undone: true } }
    );
    await threeFilings();
    fireEvent.click(screen.getByTestId("moe-filed-undo"));
    expect((await screen.findByTestId("moe-filed-partial")).textContent).toBe(
      "Taken back: Market size, Players. Could not take back: Prices."
    );
    expect(screen.queryByTestId("moe-filing-undone")).toBeNull();
    expect(screen.getByTestId("moe-filing-notice").textContent).toBe(
      "That part changed since; use the version list"
    );
  });
});
