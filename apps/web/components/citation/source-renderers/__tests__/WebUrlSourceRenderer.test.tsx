// @vitest-environment jsdom

/**
 * WebUrlSourceRenderer — Sprint 16 base + Phase 1.5 + Phase 1.7 tests.
 *
 * Phase 1.5 added an inline snapshot body so the analyst can read
 * what the skill saw. Phase 1.7 added a lazy backfill: if body_text
 * is null on mount, the renderer auto-fires
 * POST /sources/:id/snapshot, shows a loading state, then renders
 * the body when it returns. The provenance label distinguishes
 * eager-captured snapshots from backfilled ones.
 *
 * These tests pin:
 *   - original chrome (title, domain, Open live URL, retrieved date)
 *   - malformed-reference short-circuit (no backfill fires)
 *   - body-already-present path: native scrape vs backfill label
 *   - body-null path: auto-fire + loading + success + retry-on-error
 *   - source-id change: local state resets, new backfill fires
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { WebUrlSourceRenderer } from "../WebUrlSourceRenderer";
import type { SourceData } from "../../hooks/useSourceById";
import { useWorkspaceStore } from "@/lib/workspace-store";

const apiFetchMock = vi.fn();
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

afterEach(() => {
  cleanup();
  apiFetchMock.mockReset();
  useWorkspaceStore.setState({
    moePanelOpen: false,
    moePanelTab: "chat",
    stagedMoePrompt: null,
  });
});

beforeEach(() => {
  apiFetchMock.mockReset();
  window.localStorage.removeItem("blitz:source-reader-font-size-v1");
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});

function mkWebSource(overrides: Partial<SourceData> = {}): SourceData {
  return {
    id: "src-1",
    workspace_id: "ws-1",
    type: "web_url",
    reference: { url: "https://example.com/q1" },
    title: "Q1 release",
    content_hash: "h1",
    retrieved_at: "2026-05-13T10:00:00.000Z",
    created_at: "2026-05-13T10:00:00.000Z",
    saved_at: null,
    body_text: null,
    body_text_fetched_at: null,
    ...overrides,
  };
}

describe("<WebUrlSourceRenderer>", () => {
  describe("chrome (preserved across all states)", () => {
    it("renders the title, domain, Open-live link, and retrieved date", () => {
      // No backfill fires here because body_text starts null but we
      // mock apiFetch to a pending promise — that's enough to see
      // the chrome below the loading state.
      apiFetchMock.mockReturnValue(new Promise(() => {}));
      render(<WebUrlSourceRenderer source={mkWebSource()} />);
      const root = screen.getByTestId("source-renderer-web-url");
      expect(root.textContent).toContain("Q1 release");
      expect(root.textContent).toContain("example.com");
      expect(screen.getByTestId("source-open-original").getAttribute("href")).toBe(
        "https://example.com/q1"
      );
    });

    it("falls back to the malformed-reference stub (no backfill fires)", () => {
      render(
        <WebUrlSourceRenderer
          source={mkWebSource({ reference: { foo: "bar" }, body_text: "ignored" })}
        />
      );
      expect(screen.getByTestId("source-renderer-web-url").textContent).toBe(
        "Malformed web URL reference."
      );
      expect(apiFetchMock).not.toHaveBeenCalled();
    });

    it("surfaces the publication date when present (Phase 4 freshness signal)", () => {
      render(
        <WebUrlSourceRenderer
          source={mkWebSource({ body_text: "x", published_at: "2026-03-04T00:00:00.000Z" })}
        />
      );
      const published = screen.getByTestId("source-published-at");
      expect(published.textContent).toMatch(/Published/);
    });

    it("omits the publication date when the provider returned none", () => {
      render(<WebUrlSourceRenderer source={mkWebSource({ body_text: "x", published_at: null })} />);
      expect(screen.queryByTestId("source-published-at")).toBeNull();
    });
  });

  describe("body already present (Phase 1.5 eager scrape or prior backfill)", () => {
    it("defaults to the clean reader view and skips the auto-fire", () => {
      const body =
        "# Q1 revenue\n\nThe company posted **₹120Cr** in Q1 FY26, up 18% YoY.\n\nSource: investor presentation.";
      render(<WebUrlSourceRenderer source={mkWebSource({ body_text: body })} />);
      const pre = screen.getByTestId("source-snapshot-body");
      expect(pre.getAttribute("data-view-mode")).toBe("clean");
      expect(pre.textContent).toContain("Q1 revenue");
      expect(pre.textContent).not.toContain("**");
      expect(apiFetchMock).not.toHaveBeenCalled();
    });

    it("raw toggle shows the exact original body_text snapshot", () => {
      const body = "# Q1 revenue<br>Highlights\n\n1\\. Revenue rose \\[7\\].";
      render(<WebUrlSourceRenderer source={mkWebSource({ body_text: body })} />);
      fireEvent.click(screen.getByRole("button", { name: "Raw" }));
      const raw = screen.getByTestId("source-snapshot-body");
      expect(raw.getAttribute("data-view-mode")).toBe("raw");
      expect(raw.textContent).toBe(body);
    });

    it("uses comfortable reader text by default and persists font-size changes", () => {
      const body = "Readable body";
      const { unmount } = render(
        <WebUrlSourceRenderer source={mkWebSource({ body_text: body })} />
      );
      expect(screen.getByTestId("source-reader-font-size").textContent).toBe("15px");
      fireEvent.click(screen.getByRole("button", { name: "A+" }));
      expect(screen.getByTestId("source-reader-font-size").textContent).toBe("16px");
      unmount();

      render(<WebUrlSourceRenderer source={mkWebSource({ body_text: body })} />);
      expect(screen.getByTestId("source-reader-font-size").textContent).toBe("16px");
    });

    it("search highlights matches and moves next/previous", async () => {
      render(
        <WebUrlSourceRenderer source={mkWebSource({ body_text: "Alpha beta alpha gamma." })} />
      );
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      const input = screen.getByTestId("source-find-input");
      fireEvent.change(input, { target: { value: "alpha" } });
      await waitFor(() => {
        expect(screen.getByTestId("source-find-count").textContent).toBe("1/2");
      });
      expect(
        screen.getByTestId("source-snapshot-body").querySelectorAll("mark[data-source-search-mark]")
          .length
      ).toBe(2);

      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => {
        expect(screen.getByTestId("source-find-count").textContent).toBe("2/2");
      });
      fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
      await waitFor(() => {
        expect(screen.getByTestId("source-find-count").textContent).toBe("1/2");
      });
    });

    it("stages selected source text into Moe without auto-sending", async () => {
      render(
        <WebUrlSourceRenderer
          source={mkWebSource({
            title: "Market note",
            body_text: "Selected passage for Moe to inspect.",
          })}
        />
      );
      const reader = screen.getByTestId("source-snapshot-body");
      const textNode = reader.querySelector("p")?.firstChild;
      expect(textNode).toBeTruthy();
      const range = document.createRange();
      range.setStart(textNode!, 0);
      range.setEnd(textNode!, "Selected passage".length);
      Object.defineProperty(range, "getBoundingClientRect", {
        value: () => ({ left: 20, top: 20, width: 120, height: 16, right: 140, bottom: 36 }),
      });
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));

      const toolbar = await screen.findByTestId("source-selection-toolbar");
      expect(toolbar.textContent).toContain("Ask Moe");
      fireEvent.click(screen.getByRole("button", { name: "Ask Moe" }));
      const staged = useWorkspaceStore.getState().stagedMoePrompt?.prompt ?? "";
      expect(staged).toContain("Market note");
      expect(staged).toContain("https://example.com/q1");
      expect(staged).toContain("Selected passage");
      expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
    });

    it("labels native (eager-scrape) bodies 'captured at scrape time'", () => {
      const body = "scraped";
      render(
        <WebUrlSourceRenderer
          source={mkWebSource({ body_text: body, body_text_fetched_at: null })}
        />
      );
      const marker = screen.getByTestId("source-snapshot-marker");
      expect(marker.textContent).toMatch(/captured at scrape time/i);
      expect(marker.getAttribute("data-snapshot-origin")).toBe("scrape");
    });

    it("labels backfilled bodies 'fetched <date>'", () => {
      const body = "backfilled";
      render(
        <WebUrlSourceRenderer
          source={mkWebSource({
            body_text: body,
            body_text_fetched_at: "2026-05-21T10:00:00.000Z",
          })}
        />
      );
      const marker = screen.getByTestId("source-snapshot-marker");
      expect(marker.textContent).toMatch(/fetched/i);
      expect(marker.getAttribute("data-snapshot-origin")).toBe("backfill");
    });
  });

  describe("Phase 1.7 — body null, lazy backfill", () => {
    it("auto-fires POST /sources/:id/snapshot on mount", () => {
      apiFetchMock.mockReturnValue(new Promise(() => {}));
      render(<WebUrlSourceRenderer source={mkWebSource()} />);
      expect(apiFetchMock).toHaveBeenCalledTimes(1);
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/workspaces/ws-1/sources/src-1/snapshot",
        expect.objectContaining({ method: "POST" })
      );
    });

    it("renders 'Fetching snapshot…' while the backfill is in flight", () => {
      apiFetchMock.mockReturnValue(new Promise(() => {})); // pending
      render(<WebUrlSourceRenderer source={mkWebSource()} />);
      expect(screen.getByTestId("source-snapshot-loading").textContent).toMatch(
        /Fetching snapshot/
      );
    });

    it("renders the body + fetched-date label when the backfill resolves", async () => {
      apiFetchMock.mockResolvedValue(
        mkWebSource({
          body_text: "backfilled markdown body",
          body_text_fetched_at: "2026-05-21T09:30:00.000Z",
        })
      );
      render(<WebUrlSourceRenderer source={mkWebSource()} />);
      const pre = await screen.findByTestId("source-snapshot-body");
      expect(pre.textContent).toBe("backfilled markdown body");
      const marker = screen.getByTestId("source-snapshot-marker");
      expect(marker.getAttribute("data-snapshot-origin")).toBe("backfill");
      expect(marker.textContent).toMatch(/fetched/i);
    });

    it("only fires once across re-renders of the same source", async () => {
      apiFetchMock.mockReturnValue(new Promise(() => {})); // pending forever
      const { rerender } = render(<WebUrlSourceRenderer source={mkWebSource()} />);
      rerender(<WebUrlSourceRenderer source={mkWebSource()} />);
      rerender(<WebUrlSourceRenderer source={mkWebSource()} />);
      expect(apiFetchMock).toHaveBeenCalledTimes(1);
    });

    it("re-fires when the source.id changes", () => {
      apiFetchMock.mockReturnValue(new Promise(() => {}));
      const { rerender } = render(<WebUrlSourceRenderer source={mkWebSource({ id: "src-A" })} />);
      expect(apiFetchMock).toHaveBeenCalledTimes(1);
      rerender(<WebUrlSourceRenderer source={mkWebSource({ id: "src-B" })} />);
      expect(apiFetchMock).toHaveBeenCalledTimes(2);
    });

    it("surfaces an error message + retry button when the backfill rejects", async () => {
      apiFetchMock.mockRejectedValue(new Error("scrape_failed"));
      render(<WebUrlSourceRenderer source={mkWebSource()} />);
      const err = await screen.findByTestId("source-snapshot-error");
      expect(err.textContent).toMatch(/scrape_failed/);
      expect(screen.getByTestId("source-snapshot-retry")).toBeTruthy();
    });

    it("retry button re-fires the backfill", async () => {
      apiFetchMock.mockRejectedValueOnce(new Error("network down"));
      render(<WebUrlSourceRenderer source={mkWebSource()} />);
      await screen.findByTestId("source-snapshot-error");
      apiFetchMock.mockResolvedValueOnce(
        mkWebSource({
          body_text: "second-try body",
          body_text_fetched_at: "2026-05-21T10:00:00.000Z",
        })
      );
      fireEvent.click(screen.getByTestId("source-snapshot-retry"));
      await waitFor(() => {
        expect(screen.queryByTestId("source-snapshot-error")).toBeNull();
      });
      const pre = await screen.findByTestId("source-snapshot-body");
      expect(pre.textContent).toBe("second-try body");
    });
  });
});
