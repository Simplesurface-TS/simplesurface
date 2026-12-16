// @vitest-environment jsdom

/**
 * The inline citation chip (contract §8.1). Clicking a one-source chip opens the source in the SourcePane (resolve
 * URL → workspace_sources row via by-url), falling back to a new tab only when the source isn't bridged. Adjacent
 * citations group into one chip with the count; hover or focus shows the card, floating in a portal above the chat
 * (the sentence and the check's words once, then each source's publisher · year, title, own passage and Open). The
 * grounding label folds an honest phrase into the accessible label.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  CitationGroup,
  CitationMarker,
  citationDisplayNumber,
  placeCard,
  plainClaim,
  plainExcerpt,
} from "../citation-marker";
import { useSourcesStore } from "@/lib/sources-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { _resetSourceByIdCache } from "../../citation/hooks/useSourceById";

const apiFetchMock = vi.fn();
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));
// openSourceInPane imports apiFetch via the relative `../../lib/api`, which
// resolves to the same module — mocking the alias covers both.
vi.mock("../../lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

afterEach(() => {
  cleanup();
  useSourcesStore.setState({
    activeSessionId: null,
    filterArtifactId: null,
    filterArtifactType: null,
    searchQuery: "",
    sessions: {},
  });
  useWorkspaceStore.setState({ activeWorkspace: null, activeSourceId: null });
  apiFetchMock.mockReset();
  _resetSourceByIdCache();
});

beforeEach(() => {
  apiFetchMock.mockReset();
});

const ws = "ws-1";

type Seed = {
  id?: string;
  source_id: string;
  url: string;
  title?: string;
  excerpt?: string;
  published_at?: string | null;
  site?: string | null;
};

function seedSession(source: Seed, ...more: Seed[]): void {
  const sessionId = "session-y";
  useSourcesStore.setState({
    activeSessionId: sessionId,
    sessions: {
      [sessionId]: {
        sources: [source, ...more].map((src, i) => ({
          id: src.id ?? `uuid-row-${i + 9}`,
          source_id: src.source_id,
          url: src.url,
          title: src.title ?? "Some source",
          published_at: src.published_at ?? null,
          excerpt: src.excerpt ?? "...",
          created_at: "2026-04-26T00:00:00Z",
          ...(src.site !== undefined ? { site: src.site } : {}),
        })),
        citations: [],
        loadedAt: Date.now(),
        loading: false,
      },
    },
    filterArtifactId: null,
    filterArtifactType: null,
    searchQuery: "",
  });
  useWorkspaceStore.setState({ activeWorkspace: { id: ws, name: "WS" } });
}

describe("citationDisplayNumber", () => {
  it("maps `s3` to `3`", () => {
    expect(citationDisplayNumber("s3")).toBe("3");
  });
  it("returns the raw string for malformed ids", () => {
    expect(citationDisplayNumber("s-bad")).toBe("s-bad");
    expect(citationDisplayNumber("")).toBe("");
  });
});

describe("CitationMarker", () => {
  it("renders nothing when sourceIds is empty", () => {
    const { container } = render(<CitationMarker sourceIds={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("renders `[1]` for a single s1 source", () => {
    render(<CitationMarker sourceIds={["s1"]} />);
    const btn = screen.getByTestId("citation-marker");
    expect(btn.textContent).toBe("[1]");
    expect(btn.tagName).toBe("BUTTON");
  });

  it("groups several sources into ONE chip showing the first number and the count", () => {
    render(<CitationMarker sourceIds={["s2", "s5", "s6"]} />);
    const chips = screen.getAllByTestId("citation-marker");
    expect(chips).toHaveLength(1);
    expect(chips[0]!.textContent).toBe("[2 +2]");
    expect(chips[0]!.getAttribute("data-source-ids")).toBe("s2,s5,s6");
    expect(chips[0]!.getAttribute("data-citation-count")).toBe("3");
    expect(chips[0]!.getAttribute("aria-label")).toBe("Citation: sources 2, 5 and 6");
  });

  it("a group chip's click pins its card; every source in it opens from the card", async () => {
    seedSession(
      { source_id: "s1", url: "https://a.example.com/one", title: "One" },
      { source_id: "s3", url: "https://b.example.com/three", title: "Three" }
    );
    apiFetchMock.mockRejectedValue(new Error("network"));
    const openSpy = vi.fn();
    const originalOpen = window.open;
    window.open = openSpy as unknown as typeof window.open;
    const spy = vi.fn();
    try {
      render(<CitationMarker sourceIds={["s1", "s3"]} onClick={spy} />);
      fireEvent.click(screen.getByTestId("citation-marker"));
      expect(screen.getByTestId("citation-marker").getAttribute("aria-expanded")).toBe("true");
      const opens = screen.getAllByTestId("citation-card-open");
      expect(opens).toHaveLength(2);
      fireEvent.click(opens[1]!);
      await waitFor(() => expect(spy).toHaveBeenCalledWith(["s3"]));
      expect(openSpy).toHaveBeenCalledWith(
        "https://b.example.com/three",
        "_blank",
        "noopener,noreferrer"
      );
    } finally {
      window.open = originalOpen;
    }
  });

  it("renders the displayMap number when supplied (per-response numbering)", () => {
    const map = new Map<string, number>([
      ["s7", 1],
      ["s2", 2],
    ]);
    render(<CitationMarker sourceIds={["s7"]} displayMap={map} />);
    expect(screen.getByTestId("citation-marker").textContent).toBe("[1]");

    cleanup();
    render(<CitationMarker sourceIds={["s2", "s7"]} displayMap={map} />);
    expect(screen.getByTestId("citation-marker").textContent).toBe("[2 +1]");
  });

  it("falls back to session-global digits when no displayMap is supplied", () => {
    render(<CitationMarker sourceIds={["s7"]} />);
    expect(screen.getByTestId("citation-marker").textContent).toBe("[7]");
  });

  it("surfaces the claim in the accessible label", () => {
    render(<CitationMarker sourceIds={["s1"]} claim="EV sales grew 23%" />);
    const btn = screen.getByTestId("citation-marker");
    expect(btn.getAttribute("aria-label")).toContain("EV sales grew 23%");
  });

  describe("click opens the source in the SourcePane (with external fallback)", () => {
    it("calls by-url + sets activeSourceId on success (no external open)", async () => {
      seedSession({ source_id: "s1", url: "https://example.com/q1-revenue" });
      apiFetchMock.mockResolvedValue({
        id: "wsrc-42",
        workspace_id: ws,
        type: "web_url",
        reference: { url: "https://example.com/q1-revenue" },
        title: "Q1 revenue release",
        content_hash: "abc",
        retrieved_at: "2026-04-26T00:00:00Z",
        created_at: "2026-04-26T00:00:00Z",
        saved_at: null,
        body_text: "Q1 revenue grew 18%.",
      });

      const openSpy = vi.fn();
      const originalOpen = window.open;
      window.open = openSpy as unknown as typeof window.open;
      try {
        render(<CitationMarker sourceIds={["s1"]} />);
        fireEvent.click(screen.getByTestId("citation-marker"));
        await waitFor(() => {
          expect(useWorkspaceStore.getState().activeSourceId).toBe("wsrc-42");
        });
        expect(openSpy).not.toHaveBeenCalled();
        expect(apiFetchMock).toHaveBeenCalledWith(
          `/workspaces/${ws}/sources/by-url?url=${encodeURIComponent(
            "https://example.com/q1-revenue"
          )}`
        );
      } finally {
        window.open = originalOpen;
      }
    });

    it("falls back to opening the URL externally when by-url 404s", async () => {
      seedSession({ source_id: "s1", url: "https://example.com/q1-revenue" });
      apiFetchMock.mockRejectedValue(new Error("source_not_found"));

      const openSpy = vi.fn();
      const originalOpen = window.open;
      window.open = openSpy as unknown as typeof window.open;
      try {
        render(<CitationMarker sourceIds={["s1"]} />);
        fireEvent.click(screen.getByTestId("citation-marker"));
        await waitFor(() => {
          expect(openSpy).toHaveBeenCalledWith(
            "https://example.com/q1-revenue",
            "_blank",
            "noopener,noreferrer"
          );
        });
        expect(useWorkspaceStore.getState().activeSourceId).toBeNull();
      } finally {
        window.open = originalOpen;
      }
    });

    it("falls back to external open when there's no active workspace context", async () => {
      seedSession({ source_id: "s1", url: "https://example.com/q1-revenue" });
      useWorkspaceStore.setState({ activeWorkspace: null, activeSourceId: null });

      const openSpy = vi.fn();
      const originalOpen = window.open;
      window.open = openSpy as unknown as typeof window.open;
      try {
        render(<CitationMarker sourceIds={["s1"]} />);
        fireEvent.click(screen.getByTestId("citation-marker"));
        await waitFor(() => {
          expect(openSpy).toHaveBeenCalledWith(
            "https://example.com/q1-revenue",
            "_blank",
            "noopener,noreferrer"
          );
        });
        expect(apiFetchMock).not.toHaveBeenCalled();
      } finally {
        window.open = originalOpen;
      }
    });
  });

  // M2-C — a marker whose ids resolve to no source record is no longer a silent
  // dead click: it is flagged unresolved and its click gives visible feedback
  // (toast) instead of doing nothing / navigating nowhere.
  describe("unresolved marker (no matching source)", () => {
    it("flags an unresolved marker and does not navigate on click", async () => {
      // Seed s1 only; render a marker for s9 (not in the session) → unresolved.
      seedSession({ source_id: "s1", url: "https://example.com/q1-revenue" });
      const onClick = vi.fn();
      const openSpy = vi.fn();
      const originalOpen = window.open;
      window.open = openSpy as unknown as typeof window.open;
      try {
        render(<CitationMarker sourceIds={["s9"]} onClick={onClick} />);
        const el = screen.getByTestId("citation-marker");
        expect(el.getAttribute("data-citation-unresolved")).toBe("true");
        expect(el.getAttribute("title")).toContain("source not available");
        fireEvent.click(el);
        await waitFor(() => expect(onClick).toHaveBeenCalledWith(["s9"]));
        // No dead navigation: neither the SourcePane nor a new tab opens.
        expect(useWorkspaceStore.getState().activeSourceId).toBeNull();
        expect(openSpy).not.toHaveBeenCalled();
        expect(apiFetchMock).not.toHaveBeenCalled();
      } finally {
        window.open = originalOpen;
      }
    });

    it("does NOT flag a resolved marker as unresolved", () => {
      seedSession({ source_id: "s1", url: "https://example.com/q1-revenue" });
      render(<CitationMarker sourceIds={["s1"]} />);
      expect(screen.getByTestId("citation-marker").hasAttribute("data-citation-unresolved")).toBe(
        false
      );
    });
  });

  // Phase 1c — grounding label tints the pill (data-citation-label) and folds
  // an honest provenance phrase into the accessible label + native title.
  describe("Phase 1c — grounding label", () => {
    it("renders no label affordance when `label` is absent (TRUST_LABELING off)", () => {
      render(<CitationMarker sourceIds={["s1"]} />);
      const btn = screen.getByTestId("citation-marker");
      expect(btn.hasAttribute("data-citation-label")).toBe(false);
      expect(btn.getAttribute("aria-label")).not.toMatch(/Grounded|Partial|Inferred/);
    });

    it("tags a grounded cite + folds the honest phrase into the accessible label + title", () => {
      render(<CitationMarker sourceIds={["s1"]} claim="EV sales grew 23%" label="grounded" />);
      const btn = screen.getByTestId("citation-marker");
      expect(btn.getAttribute("data-citation-label")).toBe("grounded");
      const aria = btn.getAttribute("aria-label") ?? "";
      expect(aria).toContain("EV sales grew 23%");
      expect(aria).toContain("Grounded");
    });

    it("tags a partial cite", () => {
      render(<CitationMarker sourceIds={["s1"]} label="partial" />);
      const btn = screen.getByTestId("citation-marker");
      expect(btn.getAttribute("data-citation-label")).toBe("partial");
      expect(btn.getAttribute("aria-label")).toContain("Partial");
    });

    it("tags an inferred cite (the honest down-label) — not a fabricated 'verified' look", () => {
      render(<CitationMarker sourceIds={["s1"]} label="inferred" />);
      const btn = screen.getByTestId("citation-marker");
      expect(btn.getAttribute("data-citation-label")).toBe("inferred");
      expect(btn.getAttribute("aria-label")).toContain("Inferred");
    });
  });

  describe("the card (hover or focus)", () => {
    it("shows publisher · year, title, its own passage and Open per source; each claim and check once", () => {
      seedSession(
        {
          source_id: "s1",
          url: "https://www.statista.com/statistics/coffee",
          title: "Coffee capsule sales in Germany",
          published_at: "2024-03-01T00:00:00Z",
          site: "statista.com",
          excerpt: "Capsules took 22% of coffee spending.",
        },
        {
          source_id: "s2",
          url: "https://www.kaffeeverband.de/report",
          title: "German Coffee Report",
          published_at: null,
          excerpt: "Growth eased to 3% in 2024.",
        }
      );
      render(
        <CitationGroup
          items={[
            { sourceId: "s1", claim: "Pods are 22% of spending", label: "grounded" },
            { sourceId: "s2", claim: "Growth slowed to 3%", label: "partial" },
            { sourceId: "s2", claim: "duplicate", label: "inferred" },
          ]}
        />
      );
      expect(screen.queryByTestId("citation-card")).toBeNull();
      fireEvent.mouseEnter(screen.getByTestId("citation-marker").parentElement!);
      const items = screen.getAllByTestId("citation-card-item");
      expect(items).toHaveLength(2);
      expect(screen.getAllByTestId("citation-card-byline").map((e) => e.textContent)).toEqual([
        "[1] statista.com · 2024",
        "[2] kaffeeverband.de",
      ]);
      expect(screen.getAllByTestId("citation-card-title").map((e) => e.textContent)).toEqual([
        "Coffee capsule sales in Germany",
        "German Coffee Report",
      ]);
      expect(screen.getAllByTestId("citation-card-excerpt").map((e) => e.textContent)).toEqual([
        "Capsules took 22% of coffee spending.",
        "Growth eased to 3% in 2024.",
      ]);
      // Two cites in one run: each sentence once, with its own check.
      expect(screen.getAllByTestId("citation-card-claim").map((e) => e.textContent)).toEqual([
        "\u201cPods are 22% of spending\u201d",
        "\u201cGrowth slowed to 3%\u201d",
      ]);
      expect(screen.getAllByTestId("citation-card-check").map((e) => e.textContent)).toEqual([
        "Supported by this source",
        "Partly supported by this source",
      ]);
      expect(screen.getAllByTestId("citation-card-open")).toHaveLength(2);
    });

    it("shows the claim as plain words: the answer's inline markdown is taken off (card and label)", () => {
      seedSession({ source_id: "s1", url: "https://example.com/a" });
      render(
        <CitationMarker
          sourceIds={["s1"]}
          claim="The market reached **€1.3 billion** in _2024_, per [Statista](https://statista.com) and `IDC`"
        />
      );
      const btn = screen.getByTestId("citation-marker");
      expect(btn.getAttribute("aria-label")).toContain(
        '"The market reached €1.3 billion in 2024, per Statista and IDC"'
      );
      fireEvent.focus(btn);
      expect(screen.getByTestId("citation-card-claim").textContent).toBe(
        "“The market reached €1.3 billion in 2024, per Statista and IDC”"
      );
    });

    it("plainClaim keeps words with underscores and lone asterisks", () => {
      expect(plainClaim("snake_case_name grew 5*3 times")).toBe("snake_case_name grew 5*3 times");
      expect(plainClaim("~~old~~ *new* __bold__")).toBe("old new bold");
    });

    it("says Moe's reasoning for an inferred citation", () => {
      seedSession({ source_id: "s1", url: "https://example.com/a" });
      render(<CitationMarker sourceIds={["s1"]} label="inferred" />);
      fireEvent.focus(screen.getByTestId("citation-marker"));
      expect(screen.getByTestId("citation-card-check").textContent).toBe(
        "Moe's reasoning; the source does not say it directly"
      );
    });

    it("is keyboard reachable: focus shows it, Escape closes it, leaving the chip and card hides it", () => {
      seedSession({ source_id: "s1", url: "https://example.com/a", title: "A" });
      render(
        <div>
          <CitationMarker sourceIds={["s1"]} />
          <button type="button">after</button>
        </div>
      );
      const chip = screen.getByTestId("citation-marker");
      fireEvent.focus(chip);
      expect(screen.getByTestId("citation-card")).toBeTruthy();
      expect(chip.getAttribute("aria-controls")).toBe(screen.getByTestId("citation-card").id);
      fireEvent.keyDown(chip, { key: "Escape" });
      expect(screen.queryByTestId("citation-card")).toBeNull();
      fireEvent.focus(chip);
      // Focus moving into the card keeps it open; moving out closes it.
      const open = screen.getByTestId("citation-card-open");
      fireEvent.blur(chip, { relatedTarget: open });
      expect(screen.getByTestId("citation-card")).toBeTruthy();
      fireEvent.blur(open, { relatedTarget: screen.getByText("after") });
      expect(screen.queryByTestId("citation-card")).toBeNull();
    });

    it("a source that is not in the session says so and offers no Open", () => {
      render(<CitationMarker sourceIds={["s9"]} />);
      fireEvent.focus(screen.getByTestId("citation-marker"));
      expect(screen.getByTestId("citation-card-byline").textContent).toBe(
        "[9] Source not available"
      );
      expect(screen.queryByTestId("citation-card-open")).toBeNull();
    });

    it("the chip is a quiet superscript number: no tinted box", () => {
      render(<CitationMarker sourceIds={["s1"]} label="grounded" />);
      const cls = screen.getByTestId("citation-marker").className;
      expect(cls).not.toMatch(/bg-accent|border-accent|bg-paper-sand/);
      expect(cls).toContain("align-super");
    });
  });

  // #95 — the card floats above the chat instead of sitting in the answer's text, and says the check once.
  describe("the card floats above the chat (#95)", () => {
    const threeSources = () =>
      seedSession(
        { source_id: "s1", url: "https://a.example.com/1", title: "A", excerpt: "Passage from A." },
        { source_id: "s2", url: "https://b.example.com/2", title: "B", excerpt: "Passage from B." },
        { source_id: "s3", url: "https://c.example.com/3", title: "C", excerpt: "" }
      );

    it("renders in a portal on the page body, not inside the answer, and adds nothing to the answer", () => {
      threeSources();
      render(
        <p data-testid="answer">
          Pods are 22% of spending.
          <CitationMarker sourceIds={["s1"]} claim="Pods are 22% of spending" />
        </p>
      );
      const answer = screen.getByTestId("answer");
      const before = answer.innerHTML;
      fireEvent.focus(screen.getByTestId("citation-marker"));
      const card = screen.getByTestId("citation-card");
      expect(answer.contains(card)).toBe(false);
      expect(card.parentElement).toBe(document.body);
      expect(card.className).toContain("fixed");
      // Only the chip's own state attributes change; nothing new sits in the text.
      expect(answer.textContent).toBe("Pods are 22% of spending.⁠[1]");
      expect(answer.innerHTML.replace(/ aria-(expanded|controls)="[^"]*"/g, "")).toBe(
        before.replace(/ aria-(expanded|controls)="[^"]*"/g, "")
      );
    });

    it("says the sentence and the check once for a group, then each source's own passage", () => {
      threeSources();
      render(
        <CitationMarker
          sourceIds={["s1", "s2", "s3"]}
          claim="Pods are 22% of spending"
          label="grounded"
        />
      );
      fireEvent.focus(screen.getByTestId("citation-marker"));
      expect(screen.getAllByTestId("citation-card-claim").map((e) => e.textContent)).toEqual([
        "“Pods are 22% of spending”",
      ]);
      expect(screen.getAllByTestId("citation-card-check").map((e) => e.textContent)).toEqual([
        "Supported by these 3 sources together",
      ]);
      expect(screen.getAllByTestId("citation-card-item")).toHaveLength(3);
      // Each source quotes its own passage; one with none shows no quote.
      expect(screen.getAllByTestId("citation-card-excerpt").map((e) => e.textContent)).toEqual([
        "Passage from A.",
        "Passage from B.",
      ]);
      expect(screen.getAllByTestId("citation-card-open")).toHaveLength(3);
    });

    it("words the group check plainly for partial and inferred", () => {
      threeSources();
      render(<CitationMarker sourceIds={["s1", "s2"]} claim="x" label="partial" />);
      fireEvent.focus(screen.getByTestId("citation-marker"));
      expect(screen.getByTestId("citation-card-check").textContent).toBe(
        "Partly supported by these 2 sources together"
      );
      cleanup();
      threeSources();
      render(<CitationMarker sourceIds={["s1", "s2"]} claim="x" label="inferred" />);
      fireEvent.focus(screen.getByTestId("citation-marker"));
      expect(screen.getByTestId("citation-card-check").textContent).toBe(
        "Moe's reasoning; the sources don't say it directly"
      );
    });

    it("Escape inside the card closes it and puts focus back on the chip", () => {
      threeSources();
      render(<CitationMarker sourceIds={["s1", "s2"]} />);
      const chip = screen.getByTestId("citation-marker");
      act(() => chip.focus());
      expect(screen.getByTestId("citation-card")).toBeTruthy();
      const open = screen.getAllByTestId("citation-card-open")[0]!;
      act(() => open.focus());
      expect(screen.getByTestId("citation-card")).toBeTruthy();
      fireEvent.keyDown(open, { key: "Escape" });
      expect(screen.queryByTestId("citation-card")).toBeNull();
      expect(document.activeElement).toBe(chip);
    });

    it("a click outside closes it; a second click on a pinned chip closes it", () => {
      threeSources();
      render(
        <div>
          <CitationMarker sourceIds={["s1", "s2"]} />
          <button type="button">elsewhere</button>
        </div>
      );
      const chip = screen.getByTestId("citation-marker");
      fireEvent.click(chip);
      expect(screen.getByTestId("citation-card")).toBeTruthy();
      // A click inside the card keeps it.
      fireEvent.pointerDown(screen.getAllByTestId("citation-card-item")[0]!);
      expect(screen.getByTestId("citation-card")).toBeTruthy();
      fireEvent.pointerDown(screen.getByText("elsewhere"));
      expect(screen.queryByTestId("citation-card")).toBeNull();
      fireEvent.click(chip);
      expect(screen.getByTestId("citation-card")).toBeTruthy();
      fireEvent.click(chip);
      expect(screen.queryByTestId("citation-card")).toBeNull();
    });

    it("hovering from the chip onto the card keeps it open", () => {
      vi.useFakeTimers();
      try {
        threeSources();
        render(<CitationMarker sourceIds={["s1", "s2"]} />);
        const wrap = screen.getByTestId("citation-marker").parentElement!;
        fireEvent.mouseEnter(wrap);
        fireEvent.mouseLeave(wrap);
        fireEvent.mouseEnter(screen.getByTestId("citation-card"));
        act(() => vi.advanceTimersByTime(500));
        expect(screen.getByTestId("citation-card")).toBeTruthy();
        fireEvent.mouseLeave(screen.getByTestId("citation-card"));
        act(() => vi.advanceTimersByTime(500));
        expect(screen.queryByTestId("citation-card")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("is a bottom sheet on a phone-width window", () => {
      const width = window.innerWidth;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
      try {
        threeSources();
        render(<CitationMarker sourceIds={["s1", "s2"]} />);
        fireEvent.focus(screen.getByTestId("citation-marker"));
        const card = screen.getByTestId("citation-card");
        expect(card.getAttribute("data-citation-placement")).toBe("sheet");
        expect(card.className).toContain("bottom-0");
        expect(card.className).toContain("max-h-[60vh]");
      } finally {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      }
    });
  });

  describe("placeCard", () => {
    const panel = { top: 100, left: 500, right: 900, bottom: 700 };

    it("goes below the chip, left-aligned with it, 300 wide, as tall as the room below", () => {
      const p = placeCard({ top: 200, bottom: 214, left: 520, right: 540 }, panel, 150);
      expect(p).toEqual({ top: 218, left: 520, width: 300, maxHeight: 474, hidden: false });
    });

    it("stays below, scrolling inside, when there is enough room below for a tall card", () => {
      const p = placeCard({ top: 450, bottom: 464, left: 520, right: 540 }, panel, 600);
      expect(p.top).toBe(468);
      expect(p.maxHeight).toBe(700 - 8 - 468);
    });

    it("above, clears the whole sentence's block when there is room", () => {
      const p = placeCard({ top: 600, bottom: 614, left: 520, right: 540 }, panel, 200, 540);
      expect(p.top).toBe(540 - 4 - 200);
      expect(p.top + 200).toBeLessThan(540);
    });

    it("flips above when the content does not fit below and there is more room above", () => {
      const p = placeCard({ top: 600, bottom: 614, left: 520, right: 540 }, panel, 200);
      expect(p.top).toBe(600 - 4 - 200);
      expect(p.maxHeight).toBe(600 - 4 - 108);
    });

    it("clamps inside the panel with an 8px margin, and narrows to a narrow panel", () => {
      const right = placeCard({ top: 200, bottom: 214, left: 880, right: 895 }, panel, 50);
      expect(right.left).toBe(900 - 8 - 300);
      const narrow = placeCard(
        { top: 200, bottom: 214, left: 520, right: 540 },
        { ...panel, right: 700 },
        50
      );
      expect(narrow.width).toBe(184);
      expect(narrow.left).toBe(508);
    });

    it("hides while the chip is scrolled out of the panel", () => {
      expect(placeCard({ top: 40, bottom: 54, left: 520, right: 540 }, panel, 50).hidden).toBe(
        true
      );
    });
  });
});

describe("plainExcerpt", () => {
  it("takes markdown marks off a source's passage", () => {
    expect(
      plainExcerpt("##### Whether it's **Barissimo** in Europe\n- one [link](https://x.y)")
    ).toBe("Whether it's Barissimo in Europe one link");
  });
});
