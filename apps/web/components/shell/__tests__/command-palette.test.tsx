// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AgentSummary, CanvasBlock, Workspace } from "@simplesurface/shared";

const { pushSpy, listAgentsMock } = vi.hoisted(() => ({
  pushSpy: vi.fn(),
  listAgentsMock: vi.fn(),
}));

const { sourcesLibraryMock } = vi.hoisted(() => ({
  sourcesLibraryMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn(), back: vi.fn() }),
}));

vi.mock("@/lib/agents/agents-api", () => ({
  listAgents: listAgentsMock,
}));

vi.mock("@/components/citation/hooks/useWorkspaceSourcesLibrary", () => ({
  useWorkspaceSourcesLibrary: sourcesLibraryMock,
}));

import { CommandPalette } from "../command-palette";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCommandsStore } from "@/lib/commands-store";
import { useDocumentStore } from "@/lib/document-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

const WS_ID = "ws-command-palette";

function workspace(id: string, name: string, position: number): Workspace {
  return {
    id,
    name,
    description: null,
    ownerId: "user-1",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    position,
    folderId: null,
  };
}

function agent(): AgentSummary {
  return {
    id: "agent-1",
    name: "Strategy Agent",
    description: "Competitive strategy specialist",
    instructions: "Be useful.",
    model: "gpt-4o",
    allowedSkills: [],
    allowedTools: [],
    enabled: true,
    status: "published",
    version: 1,
    toolWarnings: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
  };
}

function textBlock(): CanvasBlock {
  return {
    id: "blk-market",
    schemaVersion: 3,
    type: "text",
    x: 0,
    y: 0,
    width: 320,
    height: 180,
    data: { type: "text", content: "Market sizing note" },
    tags: [],
    locked: false,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
  };
}

beforeEach(() => {
  pushSpy.mockReset();
  listAgentsMock.mockReset();
  listAgentsMock.mockResolvedValue([agent()]);
  sourcesLibraryMock.mockReset();
  sourcesLibraryMock.mockReturnValue({ rows: [], loading: false, error: null });

  window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  };

  useCanvasStore.setState({
    workspaceId: WS_ID,
    blocks: [textBlock()],
    connections: [],
    pendingFocusBlockId: null,
  });

  useDocumentStore.setState({
    workspaceId: WS_ID,
    docOrder: ["doc-revenue"],
    docsById: {
      "doc-revenue": {
        id: "doc-revenue",
        workspaceId: WS_ID,
        title: "Revenue Model.pdf",
        format: "pdf",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        fileId: "file-1",
        storagePath: "documents/revenue.pdf",
        version: 1,
        position: 0,
        isDirty: false,
        isSaving: false,
        lastSavedAt: null,
        saveError: null,
        lastSaveError: null,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      },
    },
    activeDocumentId: null,
    fetchStatus: "ok",
    isLoaded: true,
  });

  useSessionsStore.setState({
    currentRunId: null,
    sessionsByWorkspace: {
      [WS_ID]: {
        runs: [
          {
            id: "run-ev",
            title: "EV market sizing",
            status: "completed",
            started_at: "2026-06-01T00:00:00.000Z",
            last_message_at: "2026-06-01T00:05:00.000Z",
            ended_at: "2026-06-01T00:05:00.000Z",
            total_credits_billed: 0,
            spent_usd: 0,
            fallback_used: false,
            stop_reason: "end_turn",
            message_count: 4,
            source_count: 0,
            has_plan: false,
            last_persisted_frame_id: null,
          },
        ],
        exhausted: true,
        loading: false,
        loadedAt: Date.now(),
        error: null,
      },
    },
  });

  useCommandsStore.setState({
    personaForksByWorkspace: { [WS_ID]: [] },
  });

  useWorkspaceStore.setState({
    moePanelOpen: false,
    moePanelTab: "chat",
    moePanelStudioSection: "agents",
    docPanelOpen: true,
    canvasVisible: false,
    activeAgentId: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CommandPalette", () => {
  it("uses a curated empty state and expands to searchable entities after typing", async () => {
    render(
      <CommandPalette
        open
        onClose={() => {}}
        workspaces={[
          workspace(WS_ID, "Investor Calls", 0),
          workspace("ws-2", "Mining Equipment report", 1),
          workspace("ws-3", "Investor Deck", 2),
          workspace("ws-4", "Demo", 3),
          workspace("ws-5", "Hidden until search", 4),
        ]}
      />
    );

    const input = screen.getByLabelText("Command palette search");
    expect(input.getAttribute("placeholder")).toBe(
      "Search simpledocs, files, chats, sources, people…"
    );

    expect(screen.getByText("Open Moe chat")).toBeTruthy();
    expect(screen.getByText("EV market sizing")).toBeTruthy();
    expect(screen.getByText("Investor Calls")).toBeTruthy();
    expect(screen.queryByText("Revenue Model.pdf")).toBeNull();
    expect(screen.queryByText("Market sizing note")).toBeNull();
    expect(screen.queryByText("Hidden until search")).toBeNull();

    fireEvent.change(input, { target: { value: "revenue" } });
    expect(screen.getByText("Revenue Model.pdf")).toBeTruthy();
    expect(screen.queryByText("Open Moe chat")).toBeNull();

    // Studio is paused (launch B-1): no agents, persona forks or "Manage agents", and the agents list is not read.
    fireEvent.change(input, { target: { value: "agent" } });
    await waitFor(() => expect(screen.queryByText("Strategy Agent")).toBeNull());
    expect(screen.queryByText("Manage agents")).toBeNull();
    expect(listAgentsMock).not.toHaveBeenCalled();
  });

  it("searches saved sources and opens the source pane", () => {
    const onClose = vi.fn();
    sourcesLibraryMock.mockReturnValue({
      rows: [
        {
          id: "src-annual-report",
          workspace_id: WS_ID,
          type: "web_url",
          reference: { url: "https://example.com/annual-report" },
          title: "Annual Report Source",
          content_hash: null,
          retrieved_at: "2026-06-01T00:00:00.000Z",
          created_at: "2026-06-01T00:00:00.000Z",
          saved_at: "2026-06-01T00:00:00.000Z",
          body_text: null,
          body_text_fetched_at: null,
          published_at: null,
        },
      ],
      loading: false,
      error: null,
    });

    render(<CommandPalette open onClose={onClose} workspaces={[workspace(WS_ID, "WS", 0)]} />);

    fireEvent.change(screen.getByLabelText("Command palette search"), {
      target: { value: "annual" },
    });
    const sourceRow = screen.getByText("Annual Report Source").closest("button");
    expect(sourceRow).toBeTruthy();
    fireEvent.click(sourceRow!);

    expect(useWorkspaceStore.getState().activeSourceId).toBe("src-annual-report");
    expect(useWorkspaceStore.getState().sourcePaneOpen).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("focuses a canvas block instead of only opening Moe context", () => {
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} workspaces={[workspace(WS_ID, "WS", 0)]} />);

    fireEvent.change(screen.getByLabelText("Command palette search"), {
      target: { value: "market sizing" },
    });
    const blockRow = screen.getAllByText("Market sizing note")[0].closest("button");
    expect(blockRow).toBeTruthy();
    fireEvent.click(blockRow!);

    expect(useCanvasStore.getState().pendingFocusBlockId).toBe("blk-market");
    expect(useWorkspaceStore.getState().canvasVisible).toBe(true);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the shared quick actions, with no Agents or Personas groups", () => {
    render(<CommandPalette open onClose={() => {}} workspaces={[workspace(WS_ID, "WS", 0)]} />);
    for (const label of [
      "New workspace",
      "Open Moe chat",
      "Moe history",
      "Open Documents",
      "Dark mode",
    ])
      expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText("Agents")).toBeNull();
    expect(screen.queryByText("Personas")).toBeNull();
    expect(screen.queryByText("Open document editor")).toBeNull();
  });

  it("honours needs: the deck asks wait for a chat, and Keyboard shortcuts opens the help", () => {
    const heard = vi.fn();
    window.addEventListener("blitz:open-shortcuts-help", heard);
    render(<CommandPalette open onClose={() => {}} workspaces={[workspace(WS_ID, "WS", 0)]} />);
    const input = screen.getByLabelText("Command palette search");
    fireEvent.change(input, { target: { value: "make a deck" } });
    expect(screen.queryByText("Make a deck")).toBeNull();
    fireEvent.change(input, { target: { value: "keyboard" } });
    fireEvent.click(screen.getByText("Keyboard shortcuts").closest("button")!);
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener("blitz:open-shortcuts-help", heard);
  });

  it("with a chat open, Make a deck puts its sentence in Moe's box and sends nothing", () => {
    useSessionsStore.setState({ currentRunId: "run-ev" });
    render(<CommandPalette open onClose={() => {}} workspaces={[workspace(WS_ID, "WS", 0)]} />);
    fireEvent.change(screen.getByLabelText("Command palette search"), {
      target: { value: "make a deck" },
    });
    fireEvent.click(screen.getByText("Make a deck").closest("button")!);
    expect(useWorkspaceStore.getState().stagedMoePrompt?.prompt).toBe(
      "Make a deck from this chat. Show me the outline first."
    );
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
  });
});
