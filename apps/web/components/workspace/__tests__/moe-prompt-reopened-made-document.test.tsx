// @vitest-environment jsdom

/**
 * #44 — a conversation reopened from Moe's History tab shows a file the assistant made (the .pptx from "Create
 * slides") as a card with an Open button, not as the file's JSON printed under the prose. The file is saved as a
 * `{ type: "document" }` segment on the assistant message; `handleSelectSession` (the hydrate path) used to run
 * every saved segment through the text/cite validator, which salvaged the unknown segment into its own JSON.
 */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useDocumentStore } from "@/lib/document-store";

const DOCUMENT_ID = "11111111-1111-4111-8111-111111111111";

function detailWithMadeDeck(documentSegment: Record<string, unknown>): SessionDetail {
  const now = new Date().toISOString();
  return {
    run: {
      id: "run-deck-1",
      title: "Create slides",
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
        segments: [{ type: "text", text: "Create slides from this document" }],
        tool_calls: [],
        sequence_num: 1,
        created_at: now,
        round_id: "round-1",
      },
      {
        id: "m2",
        role: "assistant",
        segments: [
          { type: "text", text: "Slides created: Q3 board update.pptx — 6 slides." },
          documentSegment as unknown as SessionDetail["messages"][number]["segments"][number],
        ],
        tool_calls: [],
        sequence_num: 2,
        created_at: now,
        round_id: "round-1",
      },
    ],
    plans: [],
  };
}

async function openRun() {
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  act(() => {
    useSessionsStore.getState().setCurrentRunId("run-deck-1");
  });
  await waitFor(() => {
    expect(screen.getByText(/Slides created: Q3 board update\.pptx/)).toBeTruthy();
  });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  fetchSessionsMock.mockReset().mockResolvedValue({ runs: [], limit: 20, offset: 0 });
  fetchSessionDetailMock.mockReset();
  useWorkspaceStore.setState({ moePanelOpen: true });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  runMoeMock.mockClear();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

describe("MoePrompt — a reopened chat shows the file the assistant made as a card (#44)", () => {
  it("renders a saved document segment as a card with Open, and prints no JSON", async () => {
    fetchSessionDetailMock.mockResolvedValue(
      detailWithMadeDeck({
        type: "document",
        documentId: DOCUMENT_ID,
        title: "Q3 board update.pptx",
        format: "pptx",
      })
    );
    await openRun();

    const card = screen.getByTestId("moe-document-card");
    expect(card.getAttribute("data-document-id")).toBe(DOCUMENT_ID);
    expect(card.textContent).toContain("Q3 board update.pptx");
    expect(document.body.textContent).not.toContain('"type":"document"');
    expect(document.body.textContent).not.toContain("documentId");
  });

  it("Open fetches and opens the file (it was never loaded in this page)", async () => {
    const original = useDocumentStore.getState().openCreatedDocument;
    const open = vi.fn().mockResolvedValue(true);
    useDocumentStore.setState({ openCreatedDocument: open });
    onTestFinished(() => useDocumentStore.setState({ openCreatedDocument: original }));
    fetchSessionDetailMock.mockResolvedValue(
      detailWithMadeDeck({
        type: "document",
        documentId: DOCUMENT_ID,
        title: "Q3 board update.pptx",
        format: "pptx",
      })
    );
    await openRun();

    fireEvent.click(screen.getByTestId("moe-document-open"));
    expect(open).toHaveBeenCalledWith(DOCUMENT_ID);
  });

  it("a malformed document segment is dropped, never printed as JSON", async () => {
    fetchSessionDetailMock.mockResolvedValue(
      detailWithMadeDeck({ type: "document", documentId: DOCUMENT_ID })
    );
    await openRun();

    expect(screen.queryByTestId("moe-document-card")).toBeNull();
    expect(document.body.textContent).not.toContain('"type":"document"');
  });
});
