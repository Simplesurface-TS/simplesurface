// @vitest-environment jsdom

/**
 * 3.5.7: a new deck watched being built in the document panel. The slides appear one by one as the job finishes them,
 * with a place held for each still to come; the line above them has the stage, the time left (which never goes up and
 * never counts up) and Stop. A Stop leaves the slides made and a line saying nothing was saved and what it cost; a made
 * deck that opened has a bar with its cost above it. Opening another document takes the view away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FileJob, SimpleDeck } from "@simplesurface/shared";

const { pagesImpl, getJobImpl, stopImpl } = vi.hoisted(() => ({
  pagesImpl: vi.fn(),
  getJobImpl: vi.fn(),
  stopImpl: vi.fn(),
}));

vi.mock("@/lib/api-files", () => ({
  apiCreateFileOffer: vi.fn(),
  apiDeclineFileOffer: vi.fn(),
  apiGetFileOffer: vi.fn(),
  apiSaveFileCard: vi.fn(),
  apiStartFileJob: vi.fn(),
  apiGetFileJob: (id: string) => getJobImpl(id),
  apiStopFileJob: (id: string) => stopImpl(id),
  apiGetSimplePages: (id: string) => pagesImpl(id),
}));

import { useDocumentStore } from "@/lib/document-store";
import { clearFilePolls, useFileJobsStore } from "@/lib/file-jobs-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { BUILD_VIEW_WORDS, DeckBuildBar, DeckBuildView } from "../deck-build-view";

const JOB = "b2a7a5d0-1e0c-4b8e-8d3c-5f3d9a2f7c90";
const DECK_DOC = "6f1d3b1e-0a53-4c2a-9d50-3a0f6f0c9a90";
const OTHER_DOC = "6f1d3b1e-0a53-4c2a-9d50-3a0f6f0c9a91";

const words = {
  under: "under a minute left",
  one: "about a minute left",
  many: "about {{n}} min left",
  hours: "more than an hour left",
  over: "Taking longer than usual · {{stage}}",
  over_plain: "Taking longer than usual",
};

function job(over: Partial<FileJob> = {}): FileJob {
  return {
    id: JOB,
    threadId: "chat1",
    format: "pptx",
    deck: "simpleslides",
    status: "running",
    steps: ["Reading", "Planning 6 slides", "Writing the slides", "Finishing the slides"],
    stepIndex: 2,
    quoteUsd: 0.6,
    chargedUsd: 0,
    documentId: null,
    fileName: null,
    units: null,
    flags: [],
    snapshotAt: "2026-11-28T10:00:00.000Z",
    reportChangedSince: false,
    endedNote: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  } as FileJob;
}

const running = (stage: string, leftSeconds: number | null): FileJob["running"] => ({
  stage,
  leftSeconds,
  at: new Date().toISOString(),
  words,
});

const deckOf = (n: number): SimpleDeck => ({
  kind: "simpleslides",
  v: 2,
  theme: "classic",
  title: "Germany entry",
  css: "body{}",
  slides: Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    html: `<p>Page ${i + 1}</p>`,
    refs: [],
    charts: [],
  })),
});

/** The job as the server has it now: the store holds it, and the poll reads the same. */
let current: FileJob;
function put(j: FileJob) {
  current = j;
  act(() => {
    useFileJobsStore.setState((s) => ({
      jobs: { ...s.jobs, [j.id]: { ...s.jobs[j.id], job: j } },
    }));
  });
}

beforeEach(() => {
  clearFilePolls();
  pagesImpl.mockReset();
  getJobImpl.mockReset().mockImplementation(async () => current);
  stopImpl.mockReset();
  useDocumentStore.setState({
    workspaceId: "ws",
    docsById: {},
    docOrder: [],
    activeDocumentId: OTHER_DOC,
  });
  useFileJobsStore.setState({
    offers: {},
    jobs: {},
    endedCharges: {},
    building: { jobId: JOB, workspace: "ws", thread: "chat1", doc: OTHER_DOC },
  });
});

afterEach(() => {
  cleanup();
  clearFilePolls();
});

const line = () => screen.getByTestId("deck-build-line").textContent ?? "";

describe("a new deck watched being built in the document panel (3.5.7)", () => {
  it("the slides appear one by one as Moe makes them, a place held for each still to come", async () => {
    pagesImpl.mockResolvedValue(deckOf(1));
    put(
      job({ progress: { done: 1, total: 6 }, running: running("Writing the slides · 1 of 6", 200) })
    );
    render(<DeckBuildView />);
    await waitFor(() => expect(screen.getAllByTestId("deck-build-page")).toHaveLength(1));
    expect(screen.getAllByTestId("deck-build-to-come")).toHaveLength(5);
    expect(screen.getByTestId("deck-build-current")).toBeTruthy();

    // The next page is finished: the pages are read again, and the new one shows (large, the newest).
    pagesImpl.mockResolvedValue(deckOf(2));
    put(
      job({ progress: { done: 2, total: 6 }, running: running("Writing the slides · 2 of 6", 160) })
    );
    await waitFor(() => expect(screen.getAllByTestId("deck-build-page")).toHaveLength(2));
    expect(screen.getAllByTestId("deck-build-to-come")).toHaveLength(4);
    expect(screen.getAllByTestId("deck-build-page")[1]!.getAttribute("aria-pressed")).toBe("true");

    pagesImpl.mockResolvedValue(deckOf(4));
    put(
      job({ progress: { done: 4, total: 6 }, running: running("Writing the slides · 4 of 6", 90) })
    );
    await waitFor(() => expect(screen.getAllByTestId("deck-build-page")).toHaveLength(4));
    expect(screen.getAllByTestId("deck-build-to-come")).toHaveLength(2);
    expect(pagesImpl).toHaveBeenCalledTimes(3);
  });

  it("the time left only goes down; taking longer only while the server says it has stalled, never a count up", async () => {
    pagesImpl.mockResolvedValue(deckOf(1));
    put(
      job({ progress: { done: 1, total: 6 }, running: running("Writing the slides · 1 of 6", 180) })
    );
    render(<DeckBuildView />);
    expect(line()).toBe("Writing the slides · 1 of 6 · about 3 min left");

    // A later read that expects more time: the line keeps the earlier moment.
    put(
      job({ progress: { done: 2, total: 6 }, running: running("Writing the slides · 2 of 6", 600) })
    );
    expect(line()).toBe("Writing the slides · 2 of 6 · about 3 min left");

    // Stalled (the server's null): "Taking longer than usual", with no time at all.
    put(
      job({
        progress: { done: 3, total: 6 },
        running: running("Writing the slides · 3 of 6", null),
      })
    );
    expect(line()).toBe("Taking longer than usual · writing the slides · 3 of 6");
    expect(line()).not.toMatch(/\d+ ?(min|s)\b/);

    // deck-progress: moving again, it says so, with the time the server gives now.
    put(
      job({ progress: { done: 4, total: 6 }, running: running("Writing the slides · 4 of 6", 120) })
    );
    expect(line()).toBe("Writing the slides · 4 of 6 · about 2 min left");
  });

  it("Stop: the slides made stay in view, with a line that you stopped it and what it charged", async () => {
    pagesImpl.mockResolvedValue(deckOf(3));
    put(
      job({ progress: { done: 3, total: 6 }, running: running("Writing the slides · 3 of 6", 120) })
    );
    const stopped = job({
      status: "stopped",
      chargedUsd: 0.14,
      costUsd: 0.14,
      charged: true,
      progress: undefined,
    });
    stopImpl.mockResolvedValue(stopped);
    render(<DeckBuildView />);
    await waitFor(() => expect(screen.getAllByTestId("deck-build-page")).toHaveLength(3));

    current = stopped;
    fireEvent.click(screen.getByTestId("deck-build-stop"));
    await waitFor(() => expect(screen.getByTestId("deck-build").dataset.status).toBe("stopped"));
    expect(stopImpl).toHaveBeenCalledWith(JOB);
    expect(line()).toBe("You stopped it. 14¢ was charged.");
    expect(screen.getByTestId("deck-build-note").textContent).toBe(BUILD_VIEW_WORDS.stoppedNote);
    expect(screen.queryByTestId("deck-build-stop")).toBeNull();
    // The slides made before the Stop, and no place held for the ones that never came.
    expect(screen.getAllByTestId("deck-build-page")).toHaveLength(3);
    expect(screen.queryByTestId("deck-build-to-come")).toBeNull();
  });

  it("made and opened beside the chat: the view goes and a bar above the deck says what it cost", async () => {
    pagesImpl.mockResolvedValue(deckOf(7));
    put(job({ progress: { done: 7, total: 7 }, running: running("Finishing the slides", 30) }));
    render(
      <>
        <DeckBuildBar />
        <DeckBuildView />
      </>
    );
    expect(screen.getByTestId("deck-build")).toBeTruthy();
    expect(screen.queryByTestId("deck-build-bar")).toBeNull();

    put(
      job({ status: "done", documentId: DECK_DOC, chargedUsd: 0.62, costUsd: 0.62, charged: true })
    );
    act(() => useDocumentStore.setState({ activeDocumentId: DECK_DOC }));
    expect(screen.queryByTestId("deck-build")).toBeNull();
    expect(screen.getByTestId("deck-build-cost").textContent).toBe("The deck is made · 62¢");

    fireEvent.click(screen.getByTestId("deck-build-close"));
    expect(screen.queryByTestId("deck-build-bar")).toBeNull();
    expect(useFileJobsStore.getState().building).toBeNull();
  });

  it("made but it could not open there: the view says it is made, its cost, and offers Open", async () => {
    pagesImpl.mockResolvedValue(deckOf(7));
    put(
      job({ status: "done", documentId: DECK_DOC, chargedUsd: 0.62, costUsd: 0.62, charged: false })
    );
    render(<DeckBuildView />);
    expect(line()).toBe("The deck is made · 62¢ · not charged");
    expect(screen.getByTestId("deck-build-open")).toBeTruthy();
  });

  it("the analyst opens another document: the view gives the panel back; Close does too", async () => {
    pagesImpl.mockResolvedValue(deckOf(2));
    put(
      job({ progress: { done: 2, total: 6 }, running: running("Writing the slides · 2 of 6", 120) })
    );
    render(<DeckBuildView />);
    expect(screen.getByTestId("deck-build")).toBeTruthy();
    act(() => useDocumentStore.setState({ activeDocumentId: "another" }));
    expect(screen.queryByTestId("deck-build")).toBeNull();

    act(() => useDocumentStore.setState({ activeDocumentId: OTHER_DOC }));
    expect(screen.getByTestId("deck-build")).toBeTruthy();
    fireEvent.click(screen.getByTestId("deck-build-close"));
    expect(screen.queryByTestId("deck-build")).toBeNull();
    // The job runs on: closing the view stops nothing.
    expect(stopImpl).not.toHaveBeenCalled();
  });
});

/**
 * Live, 10 Dec (j13): a deck started with no document open showed its build view in another workspace. The build named
 * no workspace or chat, and "no document" in one workspace matched "no document" in the next.
 */
describe("the build view stays in the workspace and chat it was started in", () => {
  /** The page moves to another workspace: its documents are let go, and its chat is that workspace's. */
  const openWorkspace = (id: string, chat: string | null) =>
    act(() => {
      useDocumentStore.getState().reset();
      useDocumentStore.setState({ workspaceId: id });
      useSessionsStore.getState().claimRunScope(id);
      if (chat) useSessionsStore.getState().setCurrentRunId(chat, id);
    });

  it("a deck started in workspace X with no document open does not show in workspace Y, and shows again back in X", async () => {
    pagesImpl.mockResolvedValue(deckOf(1));
    useFileJobsStore.setState({ building: null });
    useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
    openWorkspace("ws-x", "chat1");
    put(job({ progress: { done: 1, total: 6 }, running: running("Writing the slides", 200) }));
    act(() => useFileJobsStore.getState().watchJob(JOB));
    await waitFor(() => expect(useFileJobsStore.getState().building?.jobId).toBe(JOB));
    render(<DeckBuildView />);
    expect(screen.getByTestId("deck-build")).toBeTruthy();

    // Workspace Y, no document open there either: not its deck.
    openWorkspace("ws-y", null);
    expect(screen.queryByTestId("deck-build")).toBeNull();
    openWorkspace("ws-y", "chat-in-y");
    expect(screen.queryByTestId("deck-build")).toBeNull();
    // The job runs on and is still followed.
    expect(useFileJobsStore.getState().building?.jobId).toBe(JOB);
    expect(stopImpl).not.toHaveBeenCalled();

    // Back in X, on another chat: not this chat's deck.
    openWorkspace("ws-x", "chat2");
    expect(screen.queryByTestId("deck-build")).toBeNull();
    // On the chat that made it, while it runs: it shows again.
    act(() => useSessionsStore.getState().setCurrentRunId("chat1", "ws-x"));
    expect(screen.getByTestId("deck-build")).toBeTruthy();
  });
});
