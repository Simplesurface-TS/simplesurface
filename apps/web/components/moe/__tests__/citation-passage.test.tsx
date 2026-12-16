// @vitest-environment jsdom

/**
 * Items 16 and 17: a citation opens the source at the cited place, never the source's first passage or page 1.
 * The card quotes THIS citation's passage, a PDF opens on its page, a page of the web opens with the passage marked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CitationGroup } from "../citation-marker";
import { useSourcesStore } from "@/lib/sources-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useDocumentStore } from "@/lib/document-store";
import { useCitationFocusStore, passageNeedles, sameAddress } from "@/lib/citation-focus";
import { _resetSourceByIdCache } from "../../citation/hooks/useSourceById";

const apiFetchMock = vi.fn();
vi.mock("@/lib/api", () => ({ apiFetch: (...args: unknown[]) => apiFetchMock(...args) }));
vi.mock("../../lib/api", () => ({ apiFetch: (...args: unknown[]) => apiFetchMock(...args) }));

const ws = "ws-1";

function seed(...sources: { source_id: string; url: string; title: string; excerpt: string }[]) {
  useSourcesStore.setState({
    activeSessionId: "sess",
    sessions: {
      sess: {
        sources: sources.map((s, i) => ({
          id: `row-${i}`,
          published_at: null,
          created_at: "2026-10-01T00:00:00Z",
          ...s,
        })),
        citations: [],
        loadedAt: Date.now(),
        loading: false,
      },
    },
  });
  useWorkspaceStore.setState({ activeWorkspace: { id: ws, name: "WS" } });
}

beforeEach(() => {
  apiFetchMock.mockReset();
});

afterEach(() => {
  cleanup();
  useSourcesStore.setState({ activeSessionId: null, sessions: {} });
  useWorkspaceStore.setState({ activeWorkspace: null, activeSourceId: null });
  useCitationFocusStore.setState({ pdfJump: null, passageFocus: null });
  _resetSourceByIdCache();
});

describe("the card quotes the passage this citation points at", () => {
  it("shows the cited passage and its page, not the source's first passage", () => {
    seed({
      source_id: "s1",
      url: "document://doc-1",
      title: "Annual report",
      excerpt: "Contents. Segment note ... 124",
    });
    render(
      <CitationGroup
        items={[
          {
            sourceId: "s1",
            passage: { sourceId: "s1", page: 124, excerpt: "Segment revenue was $4.2bn in 2025." },
          },
        ]}
      />
    );
    fireEvent.focus(screen.getByTestId("citation-marker"));
    const card = screen.getByTestId("citation-card");
    expect(card.textContent).toContain("Segment revenue was $4.2bn in 2025.");
    expect(card.textContent).toContain("page 124");
    expect(card.textContent).not.toContain("Contents. Segment note");
  });

  it("falls back to the source's own passage when the citation names none", () => {
    seed({ source_id: "s1", url: "https://a.example/x", title: "A", excerpt: "First passage." });
    render(<CitationGroup items={[{ sourceId: "s1" }]} />);
    fireEvent.focus(screen.getByTestId("citation-marker"));
    expect(screen.getByTestId("citation-card").textContent).toContain("First passage.");
  });
});

describe("opening a citation lands on the cited place", () => {
  it("a workspace PDF opens on the cited page", async () => {
    seed({ source_id: "s1", url: "document://doc-1", title: "Annual report", excerpt: "x" });
    const openTab = vi.fn();
    useWorkspaceStore.setState({ openTab } as never);
    useDocumentStore.setState({ docsById: { "doc-1": { id: "doc-1", format: "pdf" } } } as never);
    render(
      <CitationGroup
        items={[
          { sourceId: "s1", passage: { sourceId: "s1", page: 160, excerpt: "Auditor fees" } },
        ]}
      />
    );
    fireEvent.click(screen.getByTestId("citation-marker"));
    await waitFor(() => expect(openTab).toHaveBeenCalledWith("doc-1", "pdf"));
    expect(useCitationFocusStore.getState().pdfJump).toMatchObject({ docId: "doc-1", page: 160 });
  });

  it("a page of the web opens with the cited passage marked, not just the top", async () => {
    seed({ source_id: "s1", url: "https://a.example/market", title: "Market", excerpt: "First." });
    apiFetchMock.mockResolvedValue({
      id: "wsrc-1",
      workspace_id: ws,
      type: "web_url",
      reference: { url: "https://a.example/market" },
      title: "Market",
      content_hash: "h",
      retrieved_at: "2026-10-01T00:00:00Z",
      created_at: "2026-10-01T00:00:00Z",
      saved_at: null,
      body_text: "x",
    });
    render(
      <CitationGroup
        items={[
          {
            sourceId: "s1",
            passage: { sourceId: "s1", excerpt: "Margins rose to 40% in the second half." },
          },
        ]}
      />
    );
    fireEvent.click(screen.getByTestId("citation-marker"));
    await waitFor(() => expect(useWorkspaceStore.getState().activeSourceId).toBe("wsrc-1"));
    expect(useCitationFocusStore.getState().passageFocus).toMatchObject({
      url: "https://a.example/market",
      excerpt: "Margins rose to 40% in the second half.",
    });
  });
});

describe("finding the passage on the page", () => {
  it("takes sentence starts, longest first, cut at a word, from plain words", () => {
    const needles = passageNeedles(
      "## Heading\n**Margins rose to 40% in the second half of the year across every region we cover.** Short."
    );
    expect(needles.length).toBeGreaterThan(0);
    expect(needles[0]!.length).toBeLessThanOrEqual(70);
    expect(needles[0]).toMatch(/^Margins rose to 40%/);
    expect(needles.join(" ")).not.toMatch(/[*#]/);
  });

  it("tries the figure before the heading above it, and reads &amp; as &", () => {
    const needles = passageNeedles(
      "## Market Size, Share, Growth &amp; Trends By Type (Freeze-Dried Instant Coffee Market)\nMarket Size in 2025 USD 0.72 billion, with a forecast of 1.1 billion by 2031."
    );
    expect(needles[0]).toMatch(/^Market Size in 2025 USD 0.72 billion/);
    expect(needles.some((n) => n.includes("Growth & Trends"))).toBe(true);
    expect(needles.join(" ")).not.toContain("&amp;");
  });

  it("matches one page's address with or without a slash or fragment", () => {
    expect(sameAddress("https://a.example/x/", "https://a.example/x#p=3")).toBe(true);
    expect(sameAddress("https://a.example/x", "https://a.example/y")).toBe(false);
  });
});
