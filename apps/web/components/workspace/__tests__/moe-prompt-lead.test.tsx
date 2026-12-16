// @vitest-environment jsdom

/**
 * Release #73 in the whole chat (contract §2): Moe's offer from its `make_file` tool, the job and the card after a
 * reload (polling resumes), the make-file nudge said yes and no to, a file nudge that fills the box with an
 * @-mention and never sends, and "nothing else under a question turn" (no byline links while Moe asks).
 *
 * Mounts the whole MoePrompt with `runMoe` mocked (the idiom moe-byline.test.tsx explains), the filing calls mocked
 * at `@/lib/api-filing`, and the file calls mocked at `apiFetch`.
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
import type { FileJob, FileOffer, Filing, Nudge } from "@simplesurface/shared";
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

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: (path: string, opts?: RequestInit) => fetchMock(path, opts) };
});

const fetchSessionDetailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: fetchSessionDetailMock,
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

const filingApi = vi.hoisted(() => ({
  apiFileThread: vi.fn(),
  apiGetThreadReportState: vi.fn(),
  apiAnswerFiling: vi.fn(),
  apiUndoFiling: vi.fn(),
}));
vi.mock("@/lib/api-filing", () => filingApi);

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useDocumentStore } from "@/lib/document-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { clearFilePolls, useFileJobsStore } from "@/lib/file-jobs-store";

const REPORT = "11111111-1111-4111-8111-111111111111";
const SHEET = "33333333-3333-4333-8333-333333333333";
const PPTX = "55555555-5555-4555-8555-555555555555";
const RUN_COMPLETED = { runId: "r1", stopReason: null, sources: [], fallbackUsed: false };

function offer(over: Partial<FileOffer> = {}): FileOffer {
  return {
    offerId: "of1",
    threadId: "r1",
    format: "pptx",
    documentId: REPORT,
    documentTitle: "Coffee pods",
    units: "about 12 slides",
    balanceUsd: 4.82,
    questions: [],
    partsWithMaterial: 5,
    partsTotal: 6,
    alternatives: ["docx", "xlsx"],
    blocked: null,
    status: "open",
    jobId: null,
    ...over,
  };
}

function job(over: Partial<FileJob> = {}): FileJob {
  return {
    id: "job1",
    threadId: "r1",
    format: "pptx",
    status: "running",
    steps: ["Reading the report", "Planning the slides", "Drawing charts"],
    stepIndex: 0,
    quoteUsd: 0.2,
    chargedUsd: 0,
    documentId: null,
    fileName: null,
    units: null,
    flags: [],
    snapshotAt: "2026-10-08T10:42:00.000Z",
    reportChangedSince: false,
    endedNote: null,
    createdAt: "2026-10-08T10:42:00.000Z",
    updatedAt: "2026-10-08T10:42:00.000Z",
    ...over,
  };
}

function filing(over: Partial<Filing> = {}): Filing {
  return {
    id: "f1",
    threadId: "r1",
    documentId: REPORT,
    documentTitle: "Coffee pods",
    createdReport: false,
    versionId: null,
    entries: [{ changeId: "c1", where: "3 · Pricing", sid: "s3", kind: "added_to_part", what: "" }],
    question: null,
    offPlan: null,
    next: [],
    notFiled: null,
    undone: false,
    costUsd: 0,
    createdAt: "2026-10-08T10:21:00.000Z",
    ...over,
  };
}

/** Routes the mocked apiFetch by method + path; anything else answers `{}`. */
const table = new Map<string, (body: unknown) => unknown>();
function route(key: string, handler: (body: unknown) => unknown) {
  table.set(key, handler);
}

const input = () => screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;
function optsAt(n: number): RunMoeOptions {
  const call = runMoeMock.mock.calls[n];
  if (!call) throw new Error(`runMoe was not called a ${n + 1}th time`);
  return call[0];
}
function answer(n: number, text = "Aldi and Lidl sell own-label pods at about €0.19.") {
  fireEvent.change(input(), { target: { value: `Question ${n + 1}` } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
  act(() => {
    optsAt(n).onRunStarted?.("r1");
    optsAt(n).onText?.(text);
    optsAt(n).onRunCompleted?.(RUN_COMPLETED);
  });
}

function savedThread(assistantSegments: unknown[]): SessionDetail {
  const now = new Date().toISOString();
  return {
    run: {
      id: "r1",
      title: "Coffee pods",
      status: "completed",
      started_at: now,
      last_message_at: now,
      ended_at: now,
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: null,
    },
    messages: [
      {
        id: "m1",
        role: "user",
        segments: [{ type: "text", text: "make slides" }],
        tool_calls: [],
        sequence_num: 1,
        created_at: now,
        round_id: "x",
      },
      {
        id: "m2",
        role: "assistant",
        segments: assistantSegments,
        tool_calls: [],
        sequence_num: 2,
        created_at: now,
        round_id: "x",
      },
    ],
    plans: [],
  } as unknown as SessionDetail;
}

configure({ asyncUtilTimeout: 5000 });

beforeEach(() => {
  window.localStorage.clear();
  table.clear();
  fetchMock.mockReset().mockImplementation(async (path: string, opts?: RequestInit) => {
    const handler = table.get(`${opts?.method ?? "GET"} ${path}`);
    return handler ? handler(opts?.body ? JSON.parse(String(opts.body)) : undefined) : {};
  });
  for (const f of Object.values(filingApi)) f.mockReset();
  filingApi.apiGetThreadReportState.mockResolvedValue({
    documentId: REPORT,
    exploring: false,
  });
  filingApi.apiFileThread.mockResolvedValue(null);
  filingApi.apiAnswerFiling.mockResolvedValue(filing());
  fetchSessionDetailMock.mockReset();
  runMoeMock.mockClear();
  clearFilePolls();
  useFileJobsStore.setState({ offers: {}, jobs: {} });
  Element.prototype.scrollIntoView = vi.fn();
  useDocumentStore.setState({
    docsById: {
      [REPORT]: { id: REPORT, title: "Coffee pods", format: "simpledoc" },
      [SHEET]: { id: SHEET, title: "Euromonitor coffee pods DE 2025.xlsx", format: "xlsx" },
    },
    docOrder: [REPORT, SHEET],
    activeDocumentId: REPORT,
  } as unknown as Partial<ReturnType<typeof useDocumentStore.getState>>);
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: true });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  clearFilePolls();
  vi.useRealTimers();
  useWorkspaceStore.setState({ moePanelOpen: false, docPanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

describe("Moe's make_file tool", () => {
  it("puts the offer under Moe's answer, read from the server by id", async () => {
    route("GET /moe/files/offers/of1", () => offer());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "make slides from this" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => {
      optsAt(0).onRunStarted?.("r1");
      optsAt(0).onToolCall?.({
        name: "make_file",
        tool_use_id: "t1",
        output: { offerId: "of1", text: "Offer shown: slides" },
      });
      optsAt(0).onText?.("Here is what slides of the report would be.");
      optsAt(0).onRunCompleted?.(RUN_COMPLETED);
    });
    expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
      "Slides of the simpledoc (Coffee pods)"
    );
    // The card reads the file and the action; the price is for the done line after a run.
    expect(screen.queryByTestId("moe-file-offer-price")).toBeNull();
    expect(screen.getByTestId("moe-file-offer").textContent).not.toMatch(/¢|balance/i);
  });

  /** Turn 0: Moe puts its answer in the report and offers slides of it. */
  const offerTurn = async () => {
    route("GET /moe/files/offers/of1", () => offer());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "put it in and offer slides" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => {
      optsAt(0).onRunStarted?.("r1");
      optsAt(0).onToolCall?.({
        name: "put_in_report",
        tool_use_id: "p1",
        output: { filing: filing(), current: true },
      });
      optsAt(0).onToolCall?.({
        name: "make_file",
        tool_use_id: "t1",
        output: { offerId: "of1", text: "Offer shown: slides" },
      });
      optsAt(0).onText?.("Here is the answer.");
      optsAt(0).onRunCompleted?.(RUN_COMPLETED);
    });
    await screen.findByTestId("moe-file-offer-title");
  };

  // Launch blocker A-2: Moe points the analyst to the offer's button, so writing again ("go", "yes make them") must
  // not take the offer away. Only a newer offer replaces it (started and declined come from the server).
  it("an offer stays under its answer when the analyst writes again", async () => {
    await offerTurn();
    fireEvent.change(input(), { target: { value: "yes make them" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    expect(screen.getByTestId("moe-file-offer")).toBeTruthy();
    act(() => {
      optsAt(1).onRunStarted?.("r1");
      optsAt(1).onText?.("Press the button on the offer above to begin.");
      optsAt(1).onRunCompleted?.(RUN_COMPLETED);
    });
    expect(screen.getAllByTestId("moe-file-offer")).toHaveLength(1);
    expect(screen.getByTestId("moe-file-offer-title").textContent).toBe(
      "Slides of the simpledoc (Coffee pods)"
    );
  });

  // Walk 5 Nov: the outline card was read while its turn was still writing, and its rows stayed as read until a reload.
  it("an open outline card is read again when a turn ends: its rows show what they draw on now", async () => {
    const outlined = (flag: string | null) =>
      offer({
        documentId: null,
        title: "Cold chain",
        questions: [],
        outline: [
          {
            id: "r1",
            title: "The market is worth INR 2,28,700 crore",
            from: { answers: [1] },
            fromLabel: flag ? "From: the answer this card is under" : "From: answer 1",
            ...(flag ? { flag } : {}),
          },
        ],
      });
    const flag =
      "Nothing to draw on yet for the answer this card is under: remove it, or ask Moe to write it.";
    let served = outlined(flag);
    route("GET /moe/files/offers/of1", () => served);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "Make me a 5-slide deck" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => {
      optsAt(0).onRunStarted?.("r1");
      optsAt(0).onToolCall?.({
        name: "make_file",
        tool_use_id: "t1",
        output: { offerId: "of1", text: "Offer shown: slides" },
      });
    });
    // The flag, then its one way on in the chat (walk 10 Nov): Ask Moe to write it.
    expect((await screen.findByTestId("moe-file-offer-outline-flag")).textContent).toBe(
      `${flag} Ask Moe to write it`
    );
    // The answer is stored with the card: the turn ends, and the card is read again without a reload.
    served = outlined(null);
    act(() => {
      optsAt(0).onText?.("The market is worth INR 2,28,700 crore [1].");
      optsAt(0).onRunCompleted?.(RUN_COMPLETED);
    });
    await waitFor(() => expect(screen.queryByTestId("moe-file-offer-outline-flag")).toBeNull());
    expect(screen.getByTestId("moe-file-offer-outline-from").textContent).toBe("From: answer 1");
  });

  // S6 (CEO 6 Nov): a first outline's "Looks right, research it" is the analyst's go, sent as their own message. The
  // card's edits are saved on the card as they are made, and a message waits for a save still on its way.
  const coldChain = () =>
    offer({
      documentId: null,
      title: "Cold chain",
      questions: [],
      firstOutline: true,
      cardVersion: 0,
      outline: ["The market doubles by 2033", "Reefer trucks are the gap"].map((title, i) => ({
        id: `r${i + 1}`,
        title,
        from: {},
        fromLabel: "Nothing named yet",
      })),
    });
  /** The card's save: records the rows saved and how many turns had been asked for when it landed. */
  function savesCard() {
    const saves: { rows: string[]; runsBefore: number }[] = [];
    route("PUT /moe/files/offers/of1/card", (body) => {
      const b = body as { outline: { id: string }[]; cardVersion: number };
      saves.push({ rows: b.outline.map((r) => r.id), runsBefore: runMoeMock.mock.calls.length });
      const card = coldChain();
      return {
        ...card,
        cardVersion: b.cardVersion + 1,
        outline: card.outline!.filter((r) => b.outline.some((k) => k.id === r.id)),
      };
    });
    return saves;
  }

  it("a first outline's sign-off sends the analyst's go alone, after their change to the card is saved", async () => {
    route("GET /moe/files/offers/of1", coldChain);
    const saves = savesCard();
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "Make me a deck on India's cold chain" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => {
      optsAt(0).onRunStarted?.("r1");
      optsAt(0).onToolCall?.({
        name: "make_file",
        tool_use_id: "t1",
        output: { offerId: "of1", text: "Offer shown: slides" },
      });
    });
    const link = (await screen.findByTestId("moe-file-offer-research")) as HTMLButtonElement;
    // While the turn that offered it still runs, nothing is sent and the link stays live.
    fireEvent.click(link);
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    expect(link.disabled).toBe(false);
    act(() => {
      optsAt(0).onText?.("Two slides after the cover. Change or reorder anything first.");
      optsAt(0).onRunCompleted?.(RUN_COMPLETED);
    });
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-remove")[1]!);
    fireEvent.click(screen.getByTestId("moe-file-offer-research"));
    await waitFor(() => expect(runMoeMock).toHaveBeenCalledTimes(2));
    expect(optsAt(1).prompt).toBe("Looks right, research it.");
    // The removal reached the card before the go reached Moe: his briefing reads the card as the analyst left it.
    expect(saves).toEqual([{ rows: ["r1"], runsBefore: 1 }]);
  });

  it("a typed message right after a card change waits for the change to be saved, then goes as typed", async () => {
    route("GET /moe/files/offers/of1", coldChain);
    const saves = savesCard();
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "Make me a deck on India's cold chain" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => {
      optsAt(0).onRunStarted?.("r1");
      optsAt(0).onToolCall?.({
        name: "make_file",
        tool_use_id: "t1",
        output: { offerId: "of1", text: "Offer shown: slides" },
      });
      optsAt(0).onText?.("Two slides after the cover.");
      optsAt(0).onRunCompleted?.(RUN_COMPLETED);
    });
    fireEvent.click((await screen.findAllByTestId("moe-file-offer-outline-remove"))[1]!);
    fireEvent.change(input(), { target: { value: "go, and add a slide on cold storage" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    await waitFor(() => expect(runMoeMock).toHaveBeenCalledTimes(2));
    expect(optsAt(1).prompt).toBe("go, and add a slide on cold storage");
    expect(saves).toEqual([{ rows: ["r1"], runsBefore: 1 }]);
  });

  it("a newer offer replaces the one before it", async () => {
    await offerTurn();
    route("GET /moe/files/offers/of2", () =>
      offer({ offerId: "of2", format: "xlsx", documentTitle: "Pod prices" })
    );
    fireEvent.change(input(), { target: { value: "a spreadsheet instead" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    act(() => {
      optsAt(1).onRunStarted?.("r1");
      optsAt(1).onToolCall?.({
        name: "make_file",
        tool_use_id: "t2",
        output: { offerId: "of2", text: "Offer shown: spreadsheet" },
      });
      optsAt(1).onText?.("Here is what the spreadsheet would hold.");
      optsAt(1).onRunCompleted?.(RUN_COMPLETED);
    });
    await waitFor(() =>
      expect(screen.getByTestId("moe-file-offer-title").textContent).toContain("Pod prices")
    );
    expect(screen.getAllByTestId("moe-file-offer")).toHaveLength(1);
  });

  it("Undo emptying the report takes away the offer made from it", async () => {
    filingApi.apiUndoFiling.mockResolvedValue({ ok: true, filing: filing({ undone: true }) });
    await offerTurn();
    fireEvent.click(await screen.findByTestId("moe-filed-undo"));
    await screen.findByTestId("moe-filing-undone");
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
  });
});

describe("after a reload", () => {
  it("a running job is followed again, and its card comes when it is done", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    route("GET /moe/files/jobs/job1", () => {
      reads += 1;
      return reads < 2
        ? job({
            stepIndex: 1,
            // F1 timer: the server's running line, on the step the job is at.
            running: {
              stage: "Planning the slides",
              leftSeconds: 120,
              at: new Date().toISOString(),
              words: {
                under: "under a minute left",
                one: "about a minute left",
                many: "about {{n}} min left",
                hours: "more than an hour left",
                over: "Taking longer than usual · {{stage}}",
                over_plain: "Taking longer than usual",
              },
            },
          })
        : job({
            status: "done",
            chargedUsd: 0.19,
            documentId: PPTX,
            fileName: "Coffee pods.pptx",
            units: "12 slides",
          });
    });
    fetchSessionDetailMock.mockResolvedValue(
      savedThread([
        { type: "text", text: "Started at 10:42. I'll put the slides here when they're done." },
        { type: "file_job", jobId: "job1" },
      ])
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));
    expect((await screen.findByTestId("moe-file-job-running")).textContent).toMatch(
      /^Planning the slides · .*left·Stop$/
    );
    // The segment is not printed as text.
    expect(document.body.textContent).not.toContain("file_job");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect((await screen.findByTestId("moe-file-card-meta")).textContent).toBe("19¢");
    expect(screen.getByTestId("moe-file-card-title").textContent).toBe("Coffee pods");
  });

  it("a saved offer shows again, and a started one shows its job", async () => {
    route("GET /moe/files/offers/of1", () => offer({ status: "started", jobId: "job1" }));
    route("GET /moe/files/jobs/job1", () =>
      job({
        status: "done",
        chargedUsd: 0.19,
        documentId: PPTX,
        fileName: "Coffee pods.pptx",
        units: "12 slides",
      })
    );
    fetchSessionDetailMock.mockResolvedValue(
      savedThread([
        { type: "text", text: "Here is what slides would be." },
        { type: "file_offer", offerId: "of1" },
      ])
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));
    expect((await screen.findByTestId("moe-file-card-title")).textContent).toBe("Coffee pods");
    expect(document.body.textContent).not.toContain("file_offer");
  });
});

describe("the nudge in the lead line", () => {
  const useFile: Nudge = {
    kind: "use_file",
    text: "Your Euromonitor sheet has pod prices by brand for 2023–2025; want me to use it for part 3?",
    subject: SHEET,
    composer: {
      mentionDocumentId: SHEET,
      text: "Use the pod prices by brand, 2023–2025, for 3 · Pricing.",
    },
    format: null,
  };

  it("a file nudge's link fills the box with the file @-mentioned, and never sends", async () => {
    filingApi.apiFileThread.mockResolvedValue(filing({ nudge: useFile }));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0);
    fireEvent.click(screen.getByTestId("moe-add-to-report"));
    fireEvent.click(await screen.findByTestId("moe-nudge-link"));
    await waitFor(() =>
      expect(input().value).toBe("Use the pod prices by brand, 2023–2025, for 3 · Pricing.")
    );
    expect(screen.getByTestId(`moe-file-chip-doc-${SHEET}`).textContent).toContain(
      "Euromonitor coffee pods DE 2025.xlsx"
    );
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    expect(filingApi.apiAnswerFiling).toHaveBeenCalledWith("f1", {
      kind: "nudge",
      choice: "accepted",
    });
  });
});

describe("Moe asks: the question under what went in, nothing else", () => {
  it("a clash: the question and its answers (links) under the filed line; no byline links, no next links", async () => {
    filingApi.apiFileThread.mockResolvedValue(
      filing({
        next: ["Should the grocer launch?"],
        question: {
          changeId: "c9",
          text: "Your report says the market was €1.9B in 2025. Today's source says €2.1B for the same year. Which should the report use?",
          where: "1 · Market size",
          existing: { value: "€1.9B", cite: 1 },
          incoming: { value: "€2.1B", cite: 6 },
          answer: null,
        },
      })
    );
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0);
    fireEvent.click(screen.getByTestId("moe-add-to-report"));
    await screen.findByTestId("moe-filing-question");
    expect(screen.queryByTestId("moe-byline-links")).toBeNull();
    // What the same filing put in still shows (#97): nothing goes in unseen.
    expect(screen.getByTestId("moe-filed-line")).toBeTruthy();
    expect(screen.queryByTestId("moe-filing-next")).toBeNull();
  });

  it("no report yet: Add to report files at once, with no question under the turn", async () => {
    useDocumentStore.setState({ activeDocumentId: null });
    useWorkspaceStore.setState({ docPanelOpen: false });
    filingApi.apiGetThreadReportState.mockResolvedValue({
      documentId: null,
      exploring: false,
    });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    answer(0);
    fireEvent.click(screen.getByTestId("moe-add-to-report"));
    await waitFor(() => expect(filingApi.apiFileThread).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("moe-aim-question")).toBeNull();
  });
});
