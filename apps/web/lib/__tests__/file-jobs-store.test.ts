// @vitest-environment jsdom

/**
 * A finished file job adds its file to the workspace's file list without a reload: the list reads the document
 * store, so the store is told about the new document when the job is read as done (not before, not twice).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetchImpl, apiGetFileJobImpl, apiGetFileOfferImpl, apiStartFileJobImpl } = vi.hoisted(
  () => ({
    apiFetchImpl: vi.fn(),
    apiGetFileJobImpl: vi.fn(),
    apiGetFileOfferImpl: vi.fn(),
    apiStartFileJobImpl: vi.fn(),
  })
);

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, opts?: RequestInit) => apiFetchImpl(path, opts),
  apiDownloadDocument: vi.fn(),
  apiReplaceDocumentContent: vi.fn(),
  apiUploadFile: vi.fn(),
}));
vi.mock("@/lib/api-files", () => ({
  apiCreateFileOffer: vi.fn(),
  apiDeclineFileOffer: vi.fn(),
  apiGetFileJob: (id: string, opts?: unknown) => apiGetFileJobImpl(id, opts),
  apiGetFileOffer: (id: string) => apiGetFileOfferImpl(id),
  apiStartFileJob: (body: unknown) => apiStartFileJobImpl(body),
  apiStopFileJob: vi.fn(),
}));

import { useDocumentStore } from "@/lib/document-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import {
  CHANGE_FIRST_READ_MS,
  clearFilePolls,
  POLL_MS,
  endedJobsUsd,
  forgetEndedJobs,
  noteEndedCharge,
  refreshOpenDeckCards,
  useFileJobsStore,
} from "@/lib/file-jobs-store";
import { resetCameBackForTests } from "@/lib/use-came-back";
import { CREDITS_REFRESH_EVENT } from "@/lib/credits-events";

const ISO = "2026-10-22T00:00:00Z";
const DOC_ID = "6f1d3b1e-0a53-4c2a-9d50-3a0f6f0c9a11";
const JOB_IDS = [
  "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c10",
  "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c11",
  "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c12",
] as const;

const madeFile = {
  id: DOC_ID,
  workspaceId: "ws_test",
  title: "Storyline.pptx",
  format: "pptx",
  mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  sizeBytes: 1,
  storagePath: null,
  fileId: null,
  version: 1,
  position: 3,
  createdAt: ISO,
  updatedAt: ISO,
};

const job = (id: string, status: "running" | "done") => ({
  id,
  status,
  documentId: status === "done" ? DOC_ID : null,
});

beforeEach(() => {
  apiFetchImpl.mockReset();
  apiGetFileJobImpl.mockReset();
  apiGetFileOfferImpl.mockReset();
  apiStartFileJobImpl.mockReset();
  useDocumentStore.setState({
    workspaceId: "ws_test",
    docsById: {},
    docOrder: [],
    activeDocumentId: null,
  });
  useFileJobsStore.setState({ offers: {}, jobs: {}, endedCharges: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("file jobs and the workspace file list", () => {
  it("a finished job adds its file to the list, without opening it and without a reload", async () => {
    apiGetFileJobImpl.mockResolvedValue(job(JOB_IDS[0], "done"));
    apiFetchImpl.mockResolvedValue(madeFile);

    useFileJobsStore.getState().watchJob(JOB_IDS[0]);

    await vi.waitFor(() => expect(useDocumentStore.getState().docOrder).toEqual([DOC_ID]));
    expect(useDocumentStore.getState().docsById[DOC_ID]?.title).toBe("Storyline.pptx");
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
    expect(apiFetchImpl).toHaveBeenCalledWith(`/documents/${DOC_ID}`, undefined);
  });

  it("a job still running adds nothing", async () => {
    vi.useFakeTimers();
    apiGetFileJobImpl.mockResolvedValue(job(JOB_IDS[1], "running"));

    useFileJobsStore.getState().watchJob(JOB_IDS[1]);
    await vi.advanceTimersByTimeAsync(10);

    expect(useDocumentStore.getState().docOrder).toEqual([]);
    expect(apiFetchImpl).not.toHaveBeenCalled();
  });

  it("a file already listed, or made in another workspace, is not added twice or here", async () => {
    apiGetFileJobImpl.mockResolvedValue(job(JOB_IDS[2], "done"));
    apiFetchImpl.mockResolvedValue({ ...madeFile, workspaceId: "ws_other" });

    useFileJobsStore.getState().watchJob(JOB_IDS[2]);
    await vi.waitFor(() => expect(apiFetchImpl).toHaveBeenCalled());
    await Promise.resolve();

    expect(useDocumentStore.getState().docOrder).toEqual([]);
  });
});

describe("deck latency PR 2: a deck written while it polishes (setting:slides.early_open)", () => {
  it("joins the list the moment it is openable, not when the polish ends; at the end it is read again in place, not added twice", async () => {
    vi.useFakeTimers();
    clearFilePolls();
    apiFetchImpl.mockResolvedValue({ ...madeFile, format: "simpleslides" });
    const bump = vi.fn();
    useWorkspaceStore.setState({ bumpDocReloadKey: bump } as never);
    const ID = JOB_IDS[0];
    apiGetFileJobImpl.mockResolvedValueOnce(job(ID, "running"));
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);

    // Written and saved: openable while it still runs.
    apiGetFileJobImpl.mockResolvedValueOnce({
      ...job(ID, "running"),
      openable: { documentId: DOC_ID },
    });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(useDocumentStore.getState().docOrder).toEqual([DOC_ID]);
    expect(bump).not.toHaveBeenCalled();

    // Polished: done with the same deck. Read again in place where it is open (never mounted again: words typed and
    // not yet saved would go); still listed once.
    const polishedBefore = useFileJobsStore.getState().polished[DOC_ID] ?? 0;
    apiGetFileJobImpl.mockResolvedValue(job(ID, "done"));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(useFileJobsStore.getState().jobs[ID]?.job?.status).toBe("done");
    expect(bump).not.toHaveBeenCalled();
    expect(useFileJobsStore.getState().polished[DOC_ID]).toBe(polishedBefore + 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(useDocumentStore.getState().docOrder).toEqual([DOC_ID]);
    clearFilePolls();
  });
});

describe("a made file opens on its own beside the chat that made it (F1)", () => {
  const CHAT = "c0ffee00-0000-4000-8000-0000000000aa";
  const OTHER_DOC = "6f1d3b1e-0a53-4c2a-9d50-3a0f6f0c9a22";
  const JOB = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c20";
  const deckJob = (status: "running" | "done", over: Record<string, unknown> = {}) => ({
    ...job(JOB, status),
    threadId: CHAT,
    ...over,
  });
  /** The job read running, then (the next poll) done. */
  const runThenDone = (over: Record<string, unknown> = {}) => {
    apiGetFileJobImpl
      .mockResolvedValueOnce(deckJob("running"))
      .mockResolvedValue(deckJob("done", over));
    apiFetchImpl.mockResolvedValue(madeFile);
  };
  const otherDoc = { ...madeFile, id: OTHER_DOC, title: "Notes", format: "simpledoc" };

  beforeEach(() => {
    useSessionsStore.setState({ currentRunId: CHAT, currentRunWorkspaceId: "ws_test" });
    useWorkspaceStore.setState({ docPanelOpen: false });
    useDocumentStore.setState({
      docsById: { [OTHER_DOC]: otherDoc as never },
      docOrder: [OTHER_DOC],
      activeDocumentId: OTHER_DOC,
    });
    clearFilePolls();
  });
  afterEach(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.body.innerHTML = "";
  });

  it("still in that chat, the same document beside it: the deck opens in the document panel", async () => {
    vi.useFakeTimers();
    runThenDone();
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    await vi.waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe(DOC_ID));
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);
    expect(useDocumentStore.getState().docOrder).toEqual([OTHER_DOC, DOC_ID]);
  });

  // Staging walk, 26 Nov: "Make the DOCX file" with a DOCX tab open froze the page 45 s+ (a second ONLYOFFICE editor
  // booted beside the first).
  it("a DOCX made while a DOCX is open beside the chat only joins the file list", async () => {
    vi.useFakeTimers();
    useDocumentStore.setState({
      docsById: { [OTHER_DOC]: { ...otherDoc, format: "docx" } as never },
    });
    runThenDone({ format: "docx" });
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    await vi.waitFor(() => expect(useDocumentStore.getState().docOrder).toContain(DOC_ID));
    expect(useDocumentStore.getState().activeDocumentId).toBe(OTHER_DOC);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });

  it("a simpleslides deck made while a DOCX is open still opens (its viewer is light)", async () => {
    vi.useFakeTimers();
    useDocumentStore.setState({
      docsById: { [OTHER_DOC]: { ...otherDoc, format: "docx" } as never },
    });
    runThenDone({ format: "pptx", deck: "simpleslides" });
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    await vi.waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe(DOC_ID));
  });

  it("moved to another chat: it only joins the file list", async () => {
    vi.useFakeTimers();
    runThenDone();
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    useSessionsStore.setState({ currentRunId: "another-chat" });
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    await vi.waitFor(() => expect(useDocumentStore.getState().docOrder).toContain(DOC_ID));
    expect(useDocumentStore.getState().activeDocumentId).toBe(OTHER_DOC);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });

  it("moved to another document: it only joins the file list", async () => {
    vi.useFakeTimers();
    runThenDone();
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    useDocumentStore.setState({ activeDocumentId: null });
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    await vi.waitFor(() => expect(useDocumentStore.getState().docOrder).toContain(DOC_ID));
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
  });

  it("working in the document beside the chat (its editor has the keyboard): it never takes the focus", async () => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<div data-doc-panel><div contenteditable="true" tabindex="0" id="ed">Draft</div></div>';
    runThenDone();
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    (document.getElementById("ed") as HTMLElement).focus();
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    await vi.waitFor(() => expect(useDocumentStore.getState().docOrder).toContain(DOC_ID));
    expect(useDocumentStore.getState().activeDocumentId).toBe(OTHER_DOC);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });

  it("a job first read already done (a reload), or a change to a file made earlier, opens nothing new", async () => {
    apiGetFileJobImpl.mockResolvedValue(deckJob("done"));
    apiFetchImpl.mockResolvedValue(madeFile);
    useFileJobsStore.getState().watchJob(JOB);
    await vi.waitFor(() => expect(useDocumentStore.getState().docOrder).toContain(DOC_ID));
    expect(useDocumentStore.getState().activeDocumentId).toBe(OTHER_DOC);

    clearFilePolls();
    useFileJobsStore.setState({ jobs: {} });
    vi.useFakeTimers();
    const editing = { fileId: "f9", slides: [2], title: false };
    apiGetFileJobImpl
      .mockReset()
      .mockResolvedValueOnce(deckJob("running", { editing }))
      .mockResolvedValue(deckJob("done", { editing }));
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    expect(useDocumentStore.getState().activeDocumentId).toBe(OTHER_DOC);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });
});

describe("a new deck is watched being built in the document panel (3.5.7)", () => {
  const CHAT = "c0ffee00-0000-4000-8000-0000000000bb";
  const OTHER_DOC = "6f1d3b1e-0a53-4c2a-9d50-3a0f6f0c9a33";
  const JOB = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c30";
  const deckJob = (status: "running" | "done", over: Record<string, unknown> = {}) => ({
    ...job(JOB, status),
    threadId: CHAT,
    format: "pptx",
    deck: "simpleslides",
    ...over,
  });

  beforeEach(() => {
    useSessionsStore.setState({ currentRunId: CHAT, currentRunWorkspaceId: "ws_test" });
    useWorkspaceStore.setState({ docPanelOpen: false });
    useDocumentStore.setState({ activeDocumentId: OTHER_DOC });
    clearFilePolls();
  });
  afterEach(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.body.innerHTML = "";
  });

  it("seen running in its chat: the panel opens on the build, over the document that was beside the chat", async () => {
    vi.useFakeTimers();
    apiGetFileJobImpl.mockResolvedValue(deckJob("running"));
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    expect(useFileJobsStore.getState().building).toEqual({
      jobId: JOB,
      workspace: "ws_test",
      thread: CHAT,
      doc: OTHER_DOC,
    });
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);
    // The document beside the chat is left as it was: the view lies over it.
    expect(useDocumentStore.getState().activeDocumentId).toBe(OTHER_DOC);
  });

  it("deck latency PR 2: the deck shown while it polishes is not covered by the build view again", async () => {
    vi.useFakeTimers();
    apiFetchImpl.mockResolvedValue({ ...madeFile, format: "simpleslides" });
    apiGetFileJobImpl.mockResolvedValueOnce(deckJob("running"));
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    expect(useFileJobsStore.getState().building).toEqual({
      jobId: JOB,
      workspace: "ws_test",
      thread: CHAT,
      doc: OTHER_DOC,
    });

    // Written and saved early: it opens beside the chat while the job polishes it.
    apiGetFileJobImpl.mockResolvedValue(deckJob("running", { openable: { documentId: DOC_ID } }));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await vi.waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe(DOC_ID));

    // The polls while it polishes leave the build where it was: the view never lies over the deck now open.
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(useFileJobsStore.getState().building).toEqual({
      jobId: JOB,
      workspace: "ws_test",
      thread: CHAT,
      doc: OTHER_DOC,
    });
  });

  it("another chat's deck, a change to a deck made earlier, or another format: no build view", async () => {
    vi.useFakeTimers();
    useSessionsStore.setState({ currentRunId: "another-chat" });
    apiGetFileJobImpl.mockResolvedValue(deckJob("running"));
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    expect(useFileJobsStore.getState().building).toBeNull();

    for (const over of [
      { editing: { fileId: "f9", slides: [2], title: false } },
      { deck: undefined, format: "docx" },
    ]) {
      clearFilePolls();
      useFileJobsStore.setState({ jobs: {} });
      useSessionsStore.setState({ currentRunId: CHAT });
      apiGetFileJobImpl.mockReset().mockResolvedValue(deckJob("running", over));
      useFileJobsStore.getState().watchJob(JOB);
      await vi.advanceTimersByTimeAsync(10);
      expect(useFileJobsStore.getState().building).toBeNull();
    }
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });

  it("working in the document beside the chat: its focus is never taken", async () => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<div data-doc-panel><div contenteditable="true" tabindex="0" id="ed">Draft</div></div>';
    (document.getElementById("ed") as HTMLElement).focus();
    apiGetFileJobImpl.mockResolvedValue(deckJob("running"));
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    expect(useFileJobsStore.getState().building).toBeNull();
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });

  it("a slide picked in the build view is not a document worked in: the made deck still opens there", async () => {
    vi.useFakeTimers();
    apiGetFileJobImpl.mockResolvedValueOnce(deckJob("running")).mockResolvedValue(deckJob("done"));
    apiFetchImpl.mockResolvedValue({ ...madeFile, format: "simpleslides" });
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    document.body.innerHTML =
      '<div data-doc-panel><div data-deck-build><button id="slide">Slide 2</button></div></div>';
    (document.getElementById("slide") as HTMLElement).focus();
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    await vi.waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe(DOC_ID));
    // The build stays named, so the panel's bar can say what the made deck cost.
    expect(useFileJobsStore.getState().building?.jobId).toBe(JOB);
  });

  it("Close: the view goes; the job is still followed", async () => {
    vi.useFakeTimers();
    apiGetFileJobImpl.mockResolvedValue(deckJob("running"));
    useFileJobsStore.getState().watchJob(JOB);
    await vi.advanceTimersByTimeAsync(10);
    useFileJobsStore.getState().closeBuilding();
    expect(useFileJobsStore.getState().building).toBeNull();
    const reads = apiGetFileJobImpl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS + 10);
    expect(apiGetFileJobImpl.mock.calls.length).toBe(reads + 1);
  });
});

describe("a change to a deck made earlier is seen done within about a second (3.5.7)", () => {
  const JOB = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c40";
  const editing = { fileId: DOC_ID, slides: [3], title: false };
  const changeJob = (status: "running" | "done") => ({
    ...job(JOB, status),
    threadId: "chat-x",
    format: "pptx",
    deck: "simpleslides",
    editing,
  });

  beforeEach(() => {
    clearFilePolls();
    useFileJobsStore.setState({
      offers: {
        o1: {
          offer: { offerId: "o1", format: "pptx", status: "open", jobId: null, edit: {} } as never,
          answers: {},
        },
      },
    });
  });

  it("Change: the job is read again after CHANGE_FIRST_READ_MS, not a whole interval", async () => {
    vi.useFakeTimers();
    apiStartFileJobImpl.mockResolvedValue({ ok: true, job: changeJob("running") });
    apiGetFileJobImpl.mockResolvedValue(changeJob("done"));
    apiFetchImpl.mockResolvedValue({ ...madeFile, format: "simpleslides" });
    await useFileJobsStore.getState().start("o1");
    expect(useFileJobsStore.getState().jobs[JOB]?.job?.status).toBe("running");
    expect(CHANGE_FIRST_READ_MS).toBeLessThan(POLL_MS);
    await vi.advanceTimersByTimeAsync(CHANGE_FIRST_READ_MS + 10);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(1);
    expect(useFileJobsStore.getState().jobs[JOB]?.job?.status).toBe("done");
  });

  it("a new deck keeps the usual interval", async () => {
    vi.useFakeTimers();
    apiStartFileJobImpl.mockResolvedValue({
      ok: true,
      job: { ...changeJob("running"), editing: undefined },
    });
    apiGetFileJobImpl.mockResolvedValue({ ...changeJob("running"), editing: undefined });
    await useFileJobsStore.getState().start("o1");
    await vi.advanceTimersByTimeAsync(CHANGE_FIRST_READ_MS + 10);
    expect(apiGetFileJobImpl).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(1);
  });
});

describe("a turn ends: the open deck cards are read again (#1035)", () => {
  const FILE = "00000000-0000-4000-8000-0000000000d1";
  const card = (offerId: string, more: Record<string, unknown>) => ({
    offerId,
    format: "pptx",
    status: "open",
    jobId: null,
    questions: [],
    ...more,
  });
  const outline = (flag?: string) => [
    { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "From: answer 1" },
    {
      id: "r2",
      title: "The players",
      from: { answers: [4] },
      fromLabel: "From: the answer this card is under",
      ...(flag ? { flag } : {}),
    },
  ];
  const edit = (flag?: string) => ({
    fileId: FILE,
    changes: [
      {
        kind: "add",
        slide: 5,
        change: "the top players",
        from: { answers: [4] },
        fromLabel: "From: the answer this card is under",
        ...(flag ? { flag } : {}),
      },
    ],
  });
  const put = (offers: Record<string, unknown>) =>
    useFileJobsStore.setState({
      offers: Object.fromEntries(
        Object.entries(offers).map(([id, offer]) => [id, { offer, answers: {} }])
      ) as never,
    });
  const FLAG = "Nothing to draw on yet for answer 4: ask Moe to write it first.";

  it("an open change card and an open outline card show the flags the turn stored, without a reload", async () => {
    put({
      o1: card("o1", { outline: outline() }),
      c1: card("c1", { edit: edit() }),
    });
    apiGetFileOfferImpl.mockImplementation(async (id: string) =>
      id === "o1"
        ? card("o1", { outline: outline("Nothing to draw on yet for answer 4") })
        : card("c1", { edit: edit(FLAG) })
    );

    refreshOpenDeckCards();

    await vi.waitFor(() =>
      expect(useFileJobsStore.getState().offers.c1?.offer?.edit?.changes[0]?.flag).toBe(FLAG)
    );
    expect(useFileJobsStore.getState().offers.o1?.offer?.outline?.[1]?.flag).toBe(
      "Nothing to draw on yet for answer 4"
    );
    expect(apiGetFileOfferImpl.mock.calls.map((c) => c[0]).sort()).toEqual(["c1", "o1"]);
  });

  it("cards that are started, starting, not open or not a deck card are not read", async () => {
    put({
      started: card("started", { edit: edit(), jobId: "j1" }),
      replaced: card("replaced", { edit: edit(), status: "replaced" }),
      workbook: card("workbook", { format: "xlsx" }),
    });
    useFileJobsStore.setState((s) => ({
      offers: {
        ...s.offers,
        starting: {
          offer: card("starting", { edit: edit() }) as never,
          answers: {},
          starting: true,
        },
      },
    }));

    refreshOpenDeckCards();
    await Promise.resolve();

    expect(apiGetFileOfferImpl).not.toHaveBeenCalled();
  });
});

describe("following a running job (collab S1: every 5 s while in view, parked while hidden)", () => {
  const ID = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c20";
  let visibility: DocumentVisibilityState = "visible";

  beforeEach(() => {
    clearFilePolls();
    resetCameBackForTests();
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    vi.useFakeTimers();
    apiGetFileJobImpl.mockResolvedValue(job(ID, "running"));
  });

  afterEach(() => {
    clearFilePolls();
  });

  it("reads every POLL_MS (5 s) while the tab is in view", async () => {
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(1);
    expect(POLL_MS).toBe(5000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(13);
  });

  it("a hidden tab reads nothing; in view again, the chain picks up on its next step", async () => {
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // The one read already on its way when the tab went hidden, and none after.
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(1);

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    // Away for 10 minutes: the came-back reads it at once.
    await vi.advanceTimersByTimeAsync(0);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(3);
  });

  it("a short hide: no read at once, the next one within POLL_MS of coming back", async () => {
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(8_000);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(2);
  });
});

/**
 * Deck latency PR 1 (27 Nov): the card once saw a finished deck 95 s late. A read that got no answer (a stalled
 * connection, a Clerk token that never came) held the job "in flight": no next read was scheduled, and the came-back
 * and the card's own watch both skipped a job in flight, so the chain waited for the browser to give up on that one
 * request. And five failed reads in a row stopped the chain for good while the card still said "running".
 */
describe("a read that gets no answer, or keeps failing, never stalls the chain", () => {
  const ID = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c30";

  beforeEach(() => {
    apiFetchImpl.mockResolvedValue(madeFile);
    clearFilePolls();
    resetCameBackForTests();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    vi.useFakeTimers();
  });

  afterEach(() => {
    clearFilePolls();
  });

  it("a read with no answer is given up after one interval: a job done meanwhile shows within ~6 s", async () => {
    apiGetFileJobImpl.mockResolvedValueOnce(job(ID, "running"));
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    // The next read hangs (never answers); the job finishes on the server just after it went out.
    apiGetFileJobImpl.mockImplementationOnce(() => new Promise(() => undefined));
    apiGetFileJobImpl.mockResolvedValue(job(ID, "done"));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(2);
    // Within one more interval (plus a second): the hung read is dropped and the job is read again, as done.
    await vi.advanceTimersByTimeAsync(POLL_MS + 1_000);
    expect(useFileJobsStore.getState().jobs[ID]?.job?.status).toBe("done");
    // No extra load: one read per interval, never two at once.
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(3);
  });

  it("a hung read is aborted, so the browser drops it (no request left open)", async () => {
    let signal: AbortSignal | undefined;
    apiGetFileJobImpl.mockImplementationOnce((_id: string, opts?: { signal?: AbortSignal }) => {
      signal = opts?.signal;
      return new Promise(() => undefined);
    });
    apiGetFileJobImpl.mockResolvedValue(job(ID, "running"));
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(signal?.aborted).toBe(true);
  });

  it("five failed reads in a row say so but keep following: the job is seen done once the API answers", async () => {
    apiGetFileJobImpl.mockResolvedValueOnce(job(ID, "running"));
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    apiGetFileJobImpl.mockRejectedValue(Object.assign(new Error("HTTP 503"), { status: 503 }));
    // Five misses, at today's error pace (one per 2 × POLL_MS).
    await vi.advanceTimersByTimeAsync(POLL_MS + 4 * 2 * POLL_MS);
    expect(apiGetFileJobImpl).toHaveBeenCalledTimes(6);
    expect(useFileJobsStore.getState().jobs[ID]?.loadError).toBeTruthy();
    // The API is back, the job finished meanwhile: seen within the error pace, never left "running".
    apiGetFileJobImpl.mockResolvedValue(job(ID, "done"));
    await vi.advanceTimersByTimeAsync(2 * POLL_MS);
    expect(useFileJobsStore.getState().jobs[ID]?.job?.status).toBe("done");
    expect(useFileJobsStore.getState().jobs[ID]?.loadError).toBeUndefined();
  });
});

// Money M2: a job is charged as it ends, so its end reads the balance again: once, and only for a job seen running.
describe("a file job's end and the balance", () => {
  const ID = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c30";

  afterEach(() => {
    clearFilePolls();
    vi.restoreAllMocks();
  });

  it("a job seen running that ends re-reads the balance once; a job already ended does not", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    window.addEventListener(CREDITS_REFRESH_EVENT, refresh);
    try {
      apiGetFileJobImpl.mockResolvedValue(job(ID, "running"));
      useFileJobsStore.getState().watchJob(ID);
      await vi.advanceTimersByTimeAsync(0);
      expect(refresh).not.toHaveBeenCalled();

      apiFetchImpl.mockResolvedValue(madeFile);
      apiGetFileJobImpl.mockResolvedValue(job(ID, "done"));
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(refresh).toHaveBeenCalledTimes(1);

      // A later reading of the ended job (a reload of its card) changes nothing.
      await vi.advanceTimersByTimeAsync(POLL_MS * 3);
      expect(refresh).toHaveBeenCalledTimes(1);

      // A job first seen already ended (a reopened chat) was charged long ago: no re-read.
      const OTHER = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c31";
      apiGetFileJobImpl.mockResolvedValue(job(OTHER, "done"));
      useFileJobsStore.getState().watchJob(OTHER);
      await vi.advanceTimersByTimeAsync(0);
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(CREDITS_REFRESH_EVENT, refresh);
    }
  });
});

// Money fix (7 Nov): "this chat" adds a deck that ended on this page (the saved total was read before it ended).
describe("what a file job charged as it ended, for the 'this chat' footer", () => {
  const ID = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c40";
  const SEEN_ENDED = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c41";
  const charged = (id: string, status: "running" | "done" | "stopped", chargedUsd: number) => ({
    ...job(id, status === "done" ? "done" : "running"),
    status,
    threadId: "run-1",
    chargedUsd,
  });

  afterEach(() => {
    clearFilePolls();
    vi.restoreAllMocks();
  });

  it("counts a job seen ending once, only for its chat; not a job first seen ended", async () => {
    vi.useFakeTimers();
    apiFetchImpl.mockResolvedValue(madeFile);
    apiGetFileJobImpl.mockResolvedValue(charged(ID, "running", 0));
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    expect(endedJobsUsd(useFileJobsStore.getState().endedCharges, "run-1")).toBe(0);

    apiGetFileJobImpl.mockResolvedValue(charged(ID, "done", 0.07));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    // More reads of the ended job add nothing.
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    apiGetFileJobImpl.mockResolvedValue(charged(SEEN_ENDED, "done", 0.5));
    useFileJobsStore.getState().watchJob(SEEN_ENDED);
    await vi.advanceTimersByTimeAsync(0);

    const ended = useFileJobsStore.getState().endedCharges;
    expect(endedJobsUsd(ended, "run-1")).toBeCloseTo(0.07, 6);
    expect(endedJobsUsd(ended, "run-2")).toBe(0);
    expect(endedJobsUsd(ended, null)).toBe(0);
  });

  it("a job that ended at $0 adds nothing, and re-reading the chat's saved total forgets the ones it holds", async () => {
    vi.useFakeTimers();
    apiFetchImpl.mockResolvedValue(madeFile);
    apiGetFileJobImpl.mockResolvedValue(charged(ID, "running", 0));
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    apiGetFileJobImpl.mockResolvedValue(charged(ID, "stopped", 0));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(useFileJobsStore.getState().endedCharges).toEqual({});

    useFileJobsStore.setState({ endedCharges: { a: { threadId: "run-1", usd: 0.07 } } });
    forgetEndedJobs("run-1");
    expect(useFileJobsStore.getState().endedCharges).toEqual({});
  });
});

describe("filing and workflow charges, and a brand-new chat's first deck", () => {
  afterEach(() => {
    clearFilePolls();
    vi.restoreAllMocks();
  });

  it("a filing's charge counts once under its id, re-priced when answered again; zero and no-chat count nothing", async () => {
    const { noteFilingCharge } = await import("@/components/moe/filing/use-filing");
    noteFilingCharge("run-1", { id: "f-1", priceUsd: 0.0014 });
    expect(endedJobsUsd(useFileJobsStore.getState().endedCharges, "run-1")).toBeCloseTo(0.0014, 6);
    noteFilingCharge("run-1", { id: "f-1", priceUsd: 0.03 });
    noteFilingCharge("run-1", { id: "f-2", priceUsd: 0.02 });
    expect(endedJobsUsd(useFileJobsStore.getState().endedCharges, "run-1")).toBeCloseTo(0.05, 6);
    // An account never charged, a filing priced at zero, and a chat with no id yet add nothing.
    noteFilingCharge("run-1", { id: "f-3", priceUsd: 0.5, charged: false });
    noteFilingCharge("run-1", { id: "f-4", priceUsd: 0 });
    noteFilingCharge(null, { id: "f-5", priceUsd: 0.5 });
    expect(endedJobsUsd(useFileJobsStore.getState().endedCharges, "run-1")).toBeCloseTo(0.05, 6);
  });

  it("a workflow job's charge counts under its id, beside a deck's, for its own chat only", () => {
    noteEndedCharge("workflow:w-1", "run-1", 0.04);
    noteEndedCharge("b2a7a5d0-deck", "run-1", 0.07);
    noteEndedCharge("workflow:w-9", "run-2", 0.5);
    const ended = useFileJobsStore.getState().endedCharges;
    expect(endedJobsUsd(ended, "run-1")).toBeCloseTo(0.11, 6);
    forgetEndedJobs("run-1");
    expect(endedJobsUsd(useFileJobsStore.getState().endedCharges, "run-1")).toBe(0);
    expect(endedJobsUsd(useFileJobsStore.getState().endedCharges, "run-2")).toBeCloseTo(0.5, 6);
    // Nothing left of run-1: forgetting it again keeps the very same object (no extra chat render).
    const before = useFileJobsStore.getState().endedCharges;
    forgetEndedJobs("run-1");
    expect(useFileJobsStore.getState().endedCharges).toBe(before);
  });

  it("a first deck in a brand-new chat counts: the chat is never read (no forget), the run id comes from the job", async () => {
    // A new chat has no saved total to read; the run id is set in the sessions store when the first run starts
    // (onRunStarted), before any answer can offer a deck, and the job names that same run as its thread.
    vi.useFakeTimers();
    apiFetchImpl.mockResolvedValue(madeFile);
    const ID = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c50";
    const j = (status: "running" | "done", chargedUsd: number) => ({
      ...job(ID, status),
      threadId: "brand-new-run",
      chargedUsd,
    });
    apiGetFileJobImpl.mockResolvedValue(j("running", 0));
    useFileJobsStore.getState().watchJob(ID);
    await vi.advanceTimersByTimeAsync(0);
    apiGetFileJobImpl.mockResolvedValue(j("done", 0.07));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    const ended = useFileJobsStore.getState().endedCharges;
    // The footer's sum for a chat that started this session: baseline 0, no messages' amounts, plus the deck.
    expect(0 + endedJobsUsd(ended, "brand-new-run")).toBeCloseTo(0.07, 6);
    // Before the run id is known the sum is 0 rather than a wrong chat's.
    expect(endedJobsUsd(ended, null)).toBe(0);
  });
});
