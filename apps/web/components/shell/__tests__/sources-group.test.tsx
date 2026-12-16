// @vitest-environment jsdom

/**
 * SourcesGroup — Sources Phase 1 (2026-05-20) tests.
 *
 * What's pinned:
 *   - Renders nothing for sibling workspaces (isActive=false).
 *   - Collapsed by default; toggling expands the list.
 *   - Empty state explains that the sidebar group is for pinned/saved
 *     sources when fetch returns an empty array.
 *   - Populated state renders one button per row with the right
 *     title + data-source-id + data-source-type.
 *   - Clicking a row dispatches useWorkspaceStore.setActiveSourceId
 *     with the row's id.
 *   - Refetches when sourcesLibraryVersion bumps (the cross-component
 *     invalidation channel the save mutation uses).
 *   - web_url with empty title falls back to the reference.url.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { SourcesGroup } from "../sources-group";
import { useWorkspaceStore } from "@/lib/workspace-store";

const apiFetchMock = vi.fn();
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

afterEach(() => {
  cleanup();
  apiFetchMock.mockReset();
  useWorkspaceStore.setState({ sourcesLibraryVersion: 0, activeSourceId: null });
});

beforeEach(() => {
  apiFetchMock.mockReset();
});

const ws = "ws-1";

function mkRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "src-1",
    workspace_id: ws,
    type: "web_url",
    reference: { url: "https://example.com/a" },
    title: "First saved source",
    content_hash: null,
    retrieved_at: "2026-04-15T10:30:00.000Z",
    created_at: "2026-04-15T10:30:00.000Z",
    saved_at: "2026-05-20T09:00:00.000Z",
    body_text: null,
    body_text_fetched_at: null,
    ...overrides,
  };
}

describe("<SourcesGroup>", () => {
  it("renders nothing when not the active workspace", () => {
    const { container } = render(<SourcesGroup workspaceId={ws} isActive={false} />);
    expect(container.innerHTML).toBe("");
  });

  it("renders the section header collapsed by default", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    const toggle = await screen.findByTestId("sources-group-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("sources-group-list")).toBeNull();
  });

  it("expands when the header is clicked", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    fireEvent.click(await screen.findByTestId("sources-group-toggle"));
    expect(screen.getByTestId("sources-group-list")).toBeTruthy();
  });

  it("shows the empty-state copy when no rows are saved", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    fireEvent.click(await screen.findByTestId("sources-group-toggle"));
    await waitFor(() => {
      expect(screen.getByText("Pin sources from the Sources panel to keep them here")).toBeTruthy();
    });
  });

  it("shows a count badge when there are saved rows", async () => {
    apiFetchMock.mockResolvedValue({
      rows: [mkRow({ id: "src-1" }), mkRow({ id: "src-2", title: "Second source" })],
    });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    await waitFor(() => {
      expect(screen.getByTestId("sources-group-count").textContent).toBe("2");
    });
  });

  it("renders a row per saved source with title + type data attrs", async () => {
    apiFetchMock.mockResolvedValue({
      rows: [
        mkRow({ id: "src-a", title: "Alpha", type: "web_url" }),
        mkRow({ id: "src-b", title: "Beta", type: "pdf_region" }),
      ],
    });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    fireEvent.click(await screen.findByTestId("sources-group-toggle"));
    const rowA = await screen.findByTestId("sources-group-row-src-a");
    const rowB = await screen.findByTestId("sources-group-row-src-b");
    expect(rowA.getAttribute("data-source-type")).toBe("web_url");
    expect(rowB.getAttribute("data-source-type")).toBe("pdf_region");
    expect(rowA.textContent).toContain("Alpha");
    expect(rowB.textContent).toContain("Beta");
  });

  it("clicking a row sets useWorkspaceStore.activeSourceId", async () => {
    apiFetchMock.mockResolvedValue({ rows: [mkRow({ id: "src-42" })] });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    fireEvent.click(await screen.findByTestId("sources-group-toggle"));
    fireEvent.click(await screen.findByTestId("sources-group-row-src-42"));
    expect(useWorkspaceStore.getState().activeSourceId).toBe("src-42");
  });

  it("falls back to the reference url when a web_url row has no title", async () => {
    apiFetchMock.mockResolvedValue({
      rows: [
        mkRow({
          id: "src-1",
          title: null,
          type: "web_url",
          reference: { url: "https://reuters.com/article" },
        }),
      ],
    });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    fireEvent.click(await screen.findByTestId("sources-group-toggle"));
    const row = await screen.findByTestId("sources-group-row-src-1");
    expect(row.textContent).toContain("https://reuters.com/article");
  });

  it("refetches when sourcesLibraryVersion bumps", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledTimes(1);
    });
    useWorkspaceStore.getState().bumpSourcesLibraryVersion();
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("queries the API with saved=true so only pinned rows come back", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcesGroup workspaceId={ws} isActive={true} />);
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(`/workspaces/${ws}/sources?saved=true`);
    });
  });
});
