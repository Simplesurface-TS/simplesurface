// @vitest-environment jsdom

/**
 * Live, 10 Dec (j12): the analyst asked for a deck, and 14 s later the chat reloaded and re-attached to Moe's reply,
 * still running, through /resume. The re-attached stream dropped the `make_file` frame, and nothing re-read the thread
 * when the run ended, so the Make slides card showed only after another reload. Moe's next replies then told the
 * analyst to press a card they could not see.
 *
 * The re-attached stream now draws the file cards as a live send does (one handler), and re-reads the saved thread
 * when the run ends, so a card the stream did not carry shows too. A pointer to an open card that no answer draws
 * draws the card.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, configure, fireEvent, render, screen } from "@testing-library/react";
import type { FileOffer } from "@simplesurface/shared";
import type { RunMoeOptions } from "@/lib/moe-run";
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

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { clearFilePolls, useFileJobsStore } from "@/lib/file-jobs-store";

const RUN = "r1";
const REPORT = "11111111-1111-4111-8111-111111111111";

const offer: FileOffer = {
  offerId: "of1",
  threadId: RUN,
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
};

type Msg = { role: "user" | "assistant"; segments: unknown[] };
const ask = (text: string): Msg => ({ role: "user", segments: [{ type: "text", text }] });
const answer = (...segments: unknown[]): Msg => ({ role: "assistant", segments });

function thread(status: "running" | "completed", messages: Msg[]): SessionDetail {
  const now = new Date().toISOString();
  return {
    run: {
      id: RUN,
      title: "Coffee pods",
      status,
      started_at: now,
      last_message_at: now,
      ended_at: status === "running" ? null : now,
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: status === "running" ? 5 : null,
    },
    messages: messages.map((m, i) => ({
      id: `m${i + 1}`,
      role: m.role,
      segments: m.segments,
      tool_calls: [],
      sequence_num: i + 1,
      created_at: now,
      round_id: `round-${Math.floor(i / 2) + 1}`,
    })),
    plans: [],
  } as unknown as SessionDetail;
}

/** What the server holds for the chat now; the test moves it on as the run ends. */
let saved: SessionDetail;

configure({ asyncUtilTimeout: 5000 });

beforeEach(() => {
  window.localStorage.clear();
  fetchMock
    .mockReset()
    .mockImplementation(async (path: string) => (path === "/moe/files/offers/of1" ? offer : {}));
  fetchSessionDetailMock.mockReset().mockImplementation(async () => saved);
  runMoeMock.mockClear();
  clearFilePolls();
  useFileJobsStore.setState({ offers: {}, jobs: {} });
  Element.prototype.scrollIntoView = vi.fn();
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  clearFilePolls();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

/** The chat opens on the running reply and re-attaches to it: the /resume stream's handlers, opened. */
async function reattach(): Promise<RunMoeOptions> {
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  act(() => useSessionsStore.getState().setCurrentRunId(RUN, "ws-1"));
  await vi.waitFor(() =>
    expect(runMoeMock.mock.calls.some(([o]) => o.resumeFromFrameId !== undefined)).toBe(true)
  );
  const opts = runMoeMock.mock.calls.find(([o]) => o.resumeFromFrameId !== undefined)![0];
  act(() => opts.onReconnecting?.(1));
  return opts;
}

describe("a reply followed after the chat re-attached to it (/resume)", () => {
  it("a make_file frame on the re-attached stream draws the card", async () => {
    saved = thread("running", [ask("make slides from this")]);
    const opts = await reattach();
    act(() => {
      opts.onText?.("Here is what slides of the report would be.");
      opts.onToolCall?.({
        name: "make_file",
        tool_use_id: "make-file-round-1-1",
        output: { offerId: "of1" },
      });
    });
    expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
      "Slides of the simpledoc (Coffee pods)"
    );
  });

  it("the run ends: the saved answer is read again, and the offer it holds shows", async () => {
    saved = thread("running", [ask("make slides from this")]);
    const opts = await reattach();
    // The card's frame went out before the reload; the stream picks up after it.
    act(() => opts.onText?.("Here is what slides of the report would be."));
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();

    saved = thread("completed", [
      ask("make slides from this"),
      answer(
        { type: "text", text: "Here is what slides of the report would be." },
        { type: "file_offer", offerId: "of1" }
      ),
    ]);
    act(() =>
      opts.onRunCompleted?.({ runId: RUN, stopReason: null, sources: [], fallbackUsed: false })
    );
    expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
      "Slides of the simpledoc (Coffee pods)"
    );
    expect(screen.getAllByTestId("moe-file-offer")).toHaveLength(1);
  });

  it("a pointer to the chat's open card, which no answer draws, shows the card again under the reply", async () => {
    // The answer that offered the card holds it only on the server's card record (it was lost to the re-attach).
    saved = thread("running", [
      ask("make slides from this"),
      answer({ type: "text", text: "Here is what slides of the report would be." }),
      ask("where is the card?"),
    ]);
    const opts = await reattach();
    act(() => {
      opts.onText?.("The card is under this answer.");
      opts.onToolCall?.({
        name: "offer_pointer",
        tool_use_id: "offer-pointer-round-2-1",
        output: { openOfferId: "of1" },
      });
    });
    expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
      "Slides of the simpledoc (Coffee pods)"
    );
  });

  it("a pointer to a card an earlier answer draws is a link to it, never a second card", async () => {
    saved = thread("running", [
      ask("make slides from this"),
      answer(
        { type: "text", text: "Here is what slides of the report would be." },
        { type: "file_offer", offerId: "of1" }
      ),
      ask("make the slides"),
    ]);
    const opts = await reattach();
    await screen.findByTestId("moe-file-offer-title");
    act(() => {
      opts.onText?.("Press Make slides on the card.");
      opts.onToolCall?.({
        name: "offer_pointer",
        tool_use_id: "offer-pointer-round-2-1",
        output: { openOfferId: "of1" },
      });
    });
    expect((await screen.findByTestId("moe-offer-pointer")).textContent).toBe("The card is above");
    expect(screen.getAllByTestId("moe-file-offer")).toHaveLength(1);
  });

  it("a message queued while the reply ran is sent when it ends, and the re-read never writes over it", async () => {
    saved = thread("running", [ask("make slides from this")]);
    const opts = await reattach();
    act(() => opts.onText?.("Here is what slides of the report would be."));
    const box = screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "And one on Germany?" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });

    saved = thread("completed", [
      ask("make slides from this"),
      answer(
        { type: "text", text: "Here is what slides of the report would be." },
        { type: "file_offer", offerId: "of1" }
      ),
    ]);
    // The re-read of the ended run is slow, as over the network: the queued message goes before it lands.
    let reads = 0;
    fetchSessionDetailMock.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(saved), reads++ === 0 ? 300 : 5))
    );
    act(() =>
      opts.onRunCompleted?.({ runId: RUN, stopReason: null, sources: [], fallbackUsed: false })
    );
    // The queued message goes as the next turn.
    await vi.waitFor(() =>
      expect(runMoeMock.mock.calls.some(([o]) => o.prompt === "And one on Germany?")).toBe(true)
    );
    const next = runMoeMock.mock.calls.find(([o]) => o.prompt === "And one on Germany?")![0];
    // The re-read lands; then the new turn writes its answer.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    act(() => next.onText?.("Germany is next."));
    expect(screen.getByText("And one on Germany?")).toBeTruthy();
    expect(screen.getByText("Germany is next.")).toBeTruthy();
    expect(screen.getByText("Here is what slides of the report would be.")).toBeTruthy();
  });
});
