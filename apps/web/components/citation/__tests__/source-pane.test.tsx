// @vitest-environment jsdom

/**
 * SourcePane — Sprint 16 §3.11 + Sources Phase 1 (2026-05-20).
 *
 * Pre-Phase-1: the test pinned the dispatcher + the four type-specific
 * renderers + close behavior. Phase 1 adds the saved_at-driven pin
 * toggle in the header, so this file gains:
 *   - mkSource fixtures now include `saved_at` (matches new wire shape)
 *   - new test suite for the pin toggle (visibility + click → PUT/DELETE
 *     + optimistic flip + revert on error)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { SourcePane } from "../SourcePane";
import { _resetSourceByIdCache, replaceCachedSource } from "../hooks/useSourceById";
import type { SourceData } from "../hooks/useSourceById";
import { useWorkspaceStore } from "@/lib/workspace-store";

// Mock apiFetch so we can control source-by-id resolution + the
// save/unsave mutation per test. The hook in useSaveSourceMutation
// also imports apiFetch from @/lib/api; the mock path matches that
// resolution too. (Both useSourceById and useSaveSourceMutation
// route through the same module — one mock covers both.)
const apiFetchMock = vi.fn();
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));
// useSourceById imports via a relative path — alias the same mock.
vi.mock("../../../lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

// Suppress real toast output during error-revert tests; we assert on
// the mock call rather than DOM presence.
vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<typeof import("@simplesurface/ui")>("@simplesurface/ui");
  return {
    ...actual,
    toast: Object.assign(vi.fn(), {
      error: vi.fn(),
      success: vi.fn(),
    }),
  };
});

afterEach(() => {
  cleanup();
  _resetSourceByIdCache();
  apiFetchMock.mockReset();
  // Reset workspace-store slices so prior-test mutations don't leak.
  useWorkspaceStore.setState({
    sourcesLibraryVersion: 0,
    activeSourceId: null,
    sourcePaneOpen: false,
    sourcePaneWidth: null,
  });
});

beforeEach(() => {
  apiFetchMock.mockReset();
});

const ws = "ws-1";
const mkSource = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: "src-1",
  workspace_id: ws,
  type: "user_input",
  reference: { note: "fallback note" },
  title: "Source title",
  content_hash: null,
  retrieved_at: "2026-04-15T10:30:00.000Z",
  created_at: "2026-04-15T10:30:00.000Z",
  saved_at: null,
  body_text: null,
  body_text_fetched_at: null,
  ...overrides,
});

describe("SourcePane — visibility", () => {
  // Phase 1.6: the pane no longer self-unmounts on sourceId === null.
  // The parent SourcePaneShell decides whether to mount based on
  // (sourcePaneOpen || activeSourceId !== null); inside the
  // SourcePane, sourceId=null means "render the library list" mode.
  it("renders in library mode when sourceId is null", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcePane workspaceId={ws} sourceId={null} onClose={() => {}} />);
    const pane = screen.getByTestId("source-pane");
    expect(pane.getAttribute("data-mode")).toBe("library");
    // Library header label uses the plural "Sources".
    expect(pane.querySelector("header")?.textContent).toContain("Sources");
  });

  it("renders the pane shell in source-detail mode when a sourceId is provided", () => {
    apiFetchMock.mockResolvedValue(mkSource());
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const pane = screen.getByTestId("source-pane");
    expect(pane.getAttribute("data-mode")).toBe("source");
  });

  // S4 (C) — the reader is a COMPANION: a real flex column in the
  // workspace row, sized by the layout engine rather than by a gutter
  // anyone has to keep in step. It reverts to the original fixed
  // drawer (below the 48px header at top-12, under modals at z-[55])
  // only when the row cannot seat it beside a 480px work surface.
  describe("column vs. covering drawer (S4 C)", () => {
    const realInnerWidth = window.innerWidth;

    afterEach(() => {
      window.innerWidth = realInnerWidth;
      useWorkspaceStore.setState({
        sidebarCollapsed: false,
        moePanelOpen: false,
        moePanelWidth: null,
        fullScreenEditor: false,
      });
    });

    it("renders as a sibling column — not fixed — when the row has space", () => {
      window.innerWidth = 1440;
      // The shell mounts on this same flag, so the layout hook reads
      // it rather than trusting the prop.
      useWorkspaceStore.setState({
        sourcePaneOpen: true,
        sidebarCollapsed: true,
        moePanelOpen: false,
      });
      apiFetchMock.mockResolvedValue(mkSource());

      render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);

      const pane = screen.getByTestId("source-pane");
      expect(pane.getAttribute("data-layout-mode")).toBe("beside");
      expect(pane.className).not.toContain("fixed");
      expect(pane.className).not.toContain("top-12");
      // The work surface's 480px floor is held by CSS, so it survives
      // a Moe / sidebar drag that the width arithmetic hasn't seen yet.
      expect(pane.className).toContain("max-w-[calc(100%-480px)]");
    });

    it("falls back to the fixed drawer (top-12, z-[55]) on a narrow row", () => {
      // 900 − 256 − 380 = 264 of slot: no room for a 480 surface plus
      // a 320 reader even with the rail collapsed.
      window.innerWidth = 900;
      useWorkspaceStore.setState({
        sourcePaneOpen: true,
        sidebarCollapsed: false,
        moePanelOpen: true,
      });
      apiFetchMock.mockResolvedValue(mkSource());

      render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);

      const pane = screen.getByTestId("source-pane");
      expect(pane.getAttribute("data-layout-mode")).toBe("overlay");
      expect(pane.className).toContain("fixed");
      expect(pane.className).toContain("top-12");
      expect(pane.className).toContain("z-[55]");
    });
  });
});

describe("SourcePane — loading + error states", () => {
  it("shows the loading indicator while the fetch is pending", () => {
    apiFetchMock.mockReturnValue(new Promise(() => {})); // never resolves
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    expect(screen.getByTestId("source-pane-loading")).toBeTruthy();
  });

  it("shows an error message when the fetch rejects", async () => {
    apiFetchMock.mockRejectedValue(new Error("boom"));
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByTestId("source-pane-error").textContent).toMatch(/boom/);
    });
  });
});

describe("SourcePane — type dispatch", () => {
  // These cases assert only source.type → the matching renderer (a
  // synchronous `switch` in SourceTypeDispatch); the fetch/loading path
  // is covered by the suites above and below.
  //
  // They used to mock apiFetch and `waitFor` the renderer. But a
  // cache-miss in useSourceById resolves via useEffect → microtask →
  // setState, so the renderer only appears after a re-render — and
  // `waitFor`'s 1000ms budget (wall-clock, independent of vitest's 15s
  // testTimeout) was exceeded whenever the full parallel suite starved
  // the jsdom workers past 1000ms between render and resolution. That
  // surfaced as a flake — `Unable to find ... [data-testid=...]` — only
  // in the full run, never in isolation.
  //
  // Fix: seed the source into the cache before render. On a cache hit
  // useSourceById returns the row straight from its useState
  // initializer, so the renderer mounts on the first synchronous render.
  // No async wait, so the contention timeout cannot occur by construction.
  const seedAndRender = (overrides: Partial<Record<string, unknown>>) => {
    replaceCachedSource(ws, mkSource(overrides) as unknown as SourceData);
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
  };

  it("dispatches user_input → UserInputSourceRenderer", () => {
    seedAndRender({ type: "user_input", reference: { note: "An analyst note" } });
    expect(screen.getByTestId("source-renderer-user-input")).toBeTruthy();
  });

  it("shows the text Moe read from an attached image, labelled as such", () => {
    seedAndRender({
      type: "user_input",
      title: "Image 1: Bar chart of revenue",
      reference: {
        note: "Bar chart.\n| Year | Revenue |",
        url: "attachment://run-1/msg-1/1",
        kind: "image",
      },
    });
    const pane = screen.getByTestId("source-renderer-user-input");
    expect(pane.textContent).toContain("Read from an attached image");
    expect(pane.textContent).toContain("| Year | Revenue |");
    expect(pane.textContent).not.toContain("Analyst note");
  });

  it("dispatches web_url → WebUrlSourceRenderer", () => {
    // body_text non-null so WebUrlSourceRenderer's backfill effect
    // short-circuits — keeps this dispatch case fully synchronous.
    seedAndRender({
      type: "web_url",
      reference: { url: "https://reuters.com/article", snapshotKey: "k/1" },
      body_text: "Snapshot body.",
    });
    expect(screen.getByTestId("source-renderer-web-url")).toBeTruthy();
  });

  it("dispatches pdf_region → PdfRegionSourceRenderer", () => {
    seedAndRender({
      type: "pdf_region",
      reference: { documentId: "doc-1", page: 4, bbox: { x: 1, y: 2, w: 100, h: 50 } },
    });
    expect(screen.getByTestId("source-renderer-pdf-region")).toBeTruthy();
  });

  it("dispatches extracted_table → ExtractedTableSourceRenderer", () => {
    seedAndRender({
      type: "extracted_table",
      reference: { documentId: "doc-1", page: 7, range: "B3:F18" },
    });
    expect(screen.getByTestId("source-renderer-extracted-table")).toBeTruthy();
  });

  it("renders an unknown-type fallback when source.type is not recognized", () => {
    seedAndRender({ type: "future_kind" });
    expect(screen.getByTestId("source-renderer-unknown")).toBeTruthy();
  });
});

describe("SourcePane — interaction", () => {
  it("calls onClose when the close button is clicked", async () => {
    const onClose = vi.fn();
    apiFetchMock.mockResolvedValue(mkSource());
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={onClose} />);
    fireEvent.click(screen.getByTestId("source-pane-close"));
    expect(onClose).toHaveBeenCalled();
  });

  it("calls onClose when Escape is pressed", async () => {
    const onClose = vi.fn();
    apiFetchMock.mockResolvedValue(mkSource());
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("SourcePane — back navigation (Sprint 3 / Item C)", () => {
  it("does not render the back button in library mode", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcePane workspaceId={ws} sourceId={null} onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByTestId("source-pane-library-empty")).toBeTruthy();
    });
    expect(screen.queryByTestId("source-pane-back")).toBeNull();
  });

  it("renders the back button in source-detail mode with the expected a11y label", async () => {
    apiFetchMock.mockResolvedValue(mkSource());
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const back = await screen.findByTestId("source-pane-back");
    expect(back.getAttribute("aria-label")).toBe("Back to source library");
  });

  it("clicking back clears activeSourceId (flips the pane back to library mode)", async () => {
    apiFetchMock.mockResolvedValue(mkSource());
    useWorkspaceStore.setState({ activeSourceId: "src-1" });
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const back = await screen.findByTestId("source-pane-back");
    fireEvent.click(back);
    expect(useWorkspaceStore.getState().activeSourceId).toBeNull();
  });

  it("does NOT close the pane when back is clicked (only close does that)", async () => {
    const onClose = vi.fn();
    apiFetchMock.mockResolvedValue(mkSource());
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={onClose} />);
    const back = await screen.findByTestId("source-pane-back");
    fireEvent.click(back);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("SourcePane — pin toggle (Sources Phase 1)", () => {
  it("hides the pin toggle while the source is still loading", () => {
    apiFetchMock.mockReturnValue(new Promise(() => {})); // pending
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    expect(screen.queryByTestId("source-pane-pin-toggle")).toBeNull();
  });

  it("hides the pin toggle when the fetch errored", async () => {
    apiFetchMock.mockRejectedValue(new Error("nope"));
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByTestId("source-pane-error")).toBeTruthy();
    });
    expect(screen.queryByTestId("source-pane-pin-toggle")).toBeNull();
  });

  it("renders the pin toggle in unpinned state when saved_at is null", async () => {
    apiFetchMock.mockResolvedValue(mkSource({ saved_at: null }));
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const btn = await screen.findByTestId("source-pane-pin-toggle");
    expect(btn.getAttribute("data-pinned")).toBe("false");
    expect(btn.getAttribute("aria-label")).toBe("Add to library");
  });

  it("renders the pin toggle in pinned state when saved_at is set", async () => {
    apiFetchMock.mockResolvedValue(mkSource({ saved_at: "2026-05-19T09:00:00.000Z" }));
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const btn = await screen.findByTestId("source-pane-pin-toggle");
    expect(btn.getAttribute("data-pinned")).toBe("true");
    expect(btn.getAttribute("aria-label")).toBe("Remove from library");
  });

  it("clicking unpinned → PUT save → button flips to pinned + library version bumps", async () => {
    apiFetchMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path === `/workspaces/${ws}/sources/src-1` && (!opts || !opts.method)) {
        return Promise.resolve(mkSource({ saved_at: null }));
      }
      if (path === `/workspaces/${ws}/sources/src-1/save` && opts?.method === "PUT") {
        return Promise.resolve(mkSource({ saved_at: "2026-05-20T12:00:00.000Z" }));
      }
      throw new Error(`unexpected apiFetch call: ${path} ${opts?.method ?? "GET"}`);
    });
    const initialVersion = useWorkspaceStore.getState().sourcesLibraryVersion;
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const btn = await screen.findByTestId("source-pane-pin-toggle");
    fireEvent.click(btn);
    await waitFor(() => {
      expect(btn.getAttribute("data-pinned")).toBe("true");
    });
    expect(useWorkspaceStore.getState().sourcesLibraryVersion).toBe(initialVersion + 1);
  });

  it("clicking pinned → DELETE save → button flips to unpinned + library version bumps", async () => {
    apiFetchMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path === `/workspaces/${ws}/sources/src-1` && (!opts || !opts.method)) {
        return Promise.resolve(mkSource({ saved_at: "2026-05-19T09:00:00.000Z" }));
      }
      if (path === `/workspaces/${ws}/sources/src-1/save` && opts?.method === "DELETE") {
        return Promise.resolve(mkSource({ saved_at: null }));
      }
      throw new Error(`unexpected apiFetch call: ${path} ${opts?.method ?? "GET"}`);
    });
    const initialVersion = useWorkspaceStore.getState().sourcesLibraryVersion;
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const btn = await screen.findByTestId("source-pane-pin-toggle");
    await waitFor(() => {
      expect(btn.getAttribute("data-pinned")).toBe("true");
    });
    fireEvent.click(btn);
    await waitFor(() => {
      expect(btn.getAttribute("data-pinned")).toBe("false");
    });
    expect(useWorkspaceStore.getState().sourcesLibraryVersion).toBe(initialVersion + 1);
  });

  it("reverts the optimistic flip when the save call rejects", async () => {
    apiFetchMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path === `/workspaces/${ws}/sources/src-1` && (!opts || !opts.method)) {
        return Promise.resolve(mkSource({ saved_at: null }));
      }
      if (path.endsWith("/save")) {
        return Promise.reject(new Error("network down"));
      }
      throw new Error(`unexpected apiFetch call: ${path}`);
    });
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const btn = await screen.findByTestId("source-pane-pin-toggle");
    expect(btn.getAttribute("data-pinned")).toBe("false");
    fireEvent.click(btn);
    // After the failed mutation, the button should revert back to
    // the un-pinned state we started from (the optimistic "pinned"
    // briefly seen in between is racy to assert reliably).
    await waitFor(() => {
      expect(btn.getAttribute("data-pinned")).toBe("false");
    });
  });
});

describe("SourcePane — library mode (Phase 1.6)", () => {
  it("defaults to Recent and renders the recent empty-state copy when there are no rows", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcePane workspaceId={ws} sourceId={null} onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Recent" }).getAttribute("aria-pressed")).toBe(
        "true"
      );
      expect(screen.getByTestId("source-pane-library-empty").textContent).toContain(
        "No sources in this workspace yet"
      );
    });
  });

  it("renders recent rows and clicking one sets activeSourceId", async () => {
    apiFetchMock.mockResolvedValue({
      rows: [
        {
          id: "lib-1",
          workspace_id: ws,
          type: "web_url",
          reference: { url: "https://example.com/a" },
          title: "Alpha",
          content_hash: null,
          retrieved_at: "2026-04-15T10:30:00.000Z",
          created_at: "2026-04-15T10:30:00.000Z",
          saved_at: "2026-05-20T09:00:00.000Z",
          body_text: null,
          body_text_fetched_at: null,
        },
      ],
    });
    render(<SourcePane workspaceId={ws} sourceId={null} onClose={() => {}} />);
    const row = await screen.findByTestId("source-pane-library-row-lib-1");
    expect(row.textContent).toContain("Alpha");
    fireEvent.click(row);
    expect(useWorkspaceStore.getState().activeSourceId).toBe("lib-1");
  });

  it("switches to Saved and shows saved-only empty copy", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcePane workspaceId={ws} sourceId={null} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Saved" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Saved" }).getAttribute("aria-pressed")).toBe(
        "true"
      );
      expect(screen.getByTestId("source-pane-library-empty").textContent).toContain(
        "No saved sources yet"
      );
    });
  });

  it("filters library rows by title, domain, and type", async () => {
    apiFetchMock.mockResolvedValue({
      rows: [
        {
          id: "lib-alpha",
          workspace_id: ws,
          type: "web_url",
          reference: { url: "https://example.com/a" },
          title: "Alpha",
          content_hash: null,
          retrieved_at: "2026-04-15T10:30:00.000Z",
          created_at: "2026-04-15T10:30:00.000Z",
          saved_at: null,
          body_text: null,
          body_text_fetched_at: null,
        },
        {
          id: "lib-beta",
          workspace_id: ws,
          type: "pdf_region",
          reference: { file_name: "beta.pdf", page: 2 },
          title: "Beta deck",
          content_hash: null,
          retrieved_at: "2026-04-15T10:30:00.000Z",
          created_at: "2026-04-15T10:30:00.000Z",
          saved_at: null,
          body_text: null,
          body_text_fetched_at: null,
        },
      ],
    });
    render(<SourcePane workspaceId={ws} sourceId={null} onClose={() => {}} />);
    await screen.findByTestId("source-pane-library-row-lib-alpha");
    fireEvent.change(screen.getByTestId("source-pane-library-filter"), {
      target: { value: "pdf" },
    });
    expect(screen.queryByTestId("source-pane-library-row-lib-alpha")).toBeNull();
    expect(screen.getByTestId("source-pane-library-row-lib-beta").textContent).toContain(
      "Beta deck"
    );
  });

  it("hides the pin toggle in library mode (nothing to pin)", async () => {
    apiFetchMock.mockResolvedValue({ rows: [] });
    render(<SourcePane workspaceId={ws} sourceId={null} onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByTestId("source-pane-library-empty")).toBeTruthy();
    });
    expect(screen.queryByTestId("source-pane-pin-toggle")).toBeNull();
  });
});

describe("SourcePane — width (Phase 1.6)", () => {
  it("renders at the 360 default when no persisted width is set", () => {
    apiFetchMock.mockResolvedValue(mkSource());
    useWorkspaceStore.setState({ sourcePaneWidth: null });
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const pane = screen.getByTestId("source-pane") as HTMLElement;
    expect(pane.style.width).toBe("360px");
  });

  it("renders at the persisted width when the store has one", () => {
    apiFetchMock.mockResolvedValue(mkSource());
    useWorkspaceStore.setState({ sourcePaneWidth: 520 });
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const pane = screen.getByTestId("source-pane") as HTMLElement;
    expect(pane.style.width).toBe("520px");
  });
});

describe("SourcePane — soft-deny badge (redesign PR-9/13)", () => {
  it("renders 'reasoning input — not citable' for a soft-denied source", async () => {
    apiFetchMock.mockResolvedValue(mkSource({ type: "web_url", quality_tier: "soft_deny" }));
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    const badge = await screen.findByTestId("source-pane-soft-deny");
    expect(badge.textContent).toMatch(/not citable/i);
    expect(badge.textContent).toMatch(/market-research aggregator/i);
  });

  it("shows NO badge for a standard source", async () => {
    apiFetchMock.mockResolvedValue(mkSource({ type: "web_url", quality_tier: "standard" }));
    render(<SourcePane workspaceId={ws} sourceId="src-1" onClose={() => {}} />);
    // Wait for the source to load (the pin toggle appears once data is present).
    await screen.findByTestId("source-pane-pin-toggle");
    expect(screen.queryByTestId("source-pane-soft-deny")).toBeNull();
  });
});
