// @vitest-environment jsdom

/**
 * Sprint 38B — NoteBlockNode render contract.
 *
 * Pins the V2 redesign:
 *   - Drops the 3px left stripe + 8px category dot.
 *   - 5% category-tinted backgrounds (with the warning-amber question
 *     exception per Q3 watch-for: question category gets the eyebrow,
 *     NOT the tint).
 *   - Animates collapse via CSS transition.
 *   - Inline category switcher dropdown.
 *   - Category-aware empty states.
 *   - Selection via the cross-block `block-selected` utility (no
 *     border-swap layout shift).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CanvasBlock, NoteBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";

vi.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  NodeResizer: () => null,
}));

const openSourceInPaneMock = vi.fn();
vi.mock("@/components/citation/open-source", () => ({
  openSourceInPane: (url: string) => openSourceInPaneMock(url),
}));

import { NoteBlockNode } from "../note-block-node";

const NOW = new Date().toISOString();

beforeEach(() => {
  const block: CanvasBlock = {
    id: "note-1",
    type: "note",
    x: 0,
    y: 0,
    width: 240,
    height: 160,
    data: { type: "note", content: "", category: "insight", collapsed: false },
    tags: [],
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
  useCanvasStore.setState({
    workspaceId: "ws-test",
    blocks: [block],
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: 1,
    pendingFocusBlockId: null,
  });
});

afterEach(() => {
  cleanup();
  openSourceInPaneMock.mockClear();
});

function renderNoteV2(blockData: NoteBlockData, opts?: { selected?: boolean; locked?: boolean }) {
  useCanvasStore.setState((s) => ({
    blocks: s.blocks.map((b) =>
      b.id === "note-1" ? { ...b, data: blockData, locked: opts?.locked ?? false } : b
    ),
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props: any = {
    id: "note-1",
    selected: opts?.selected ?? false,
    data: { blockData, tags: [], locked: opts?.locked ?? false, width: 240, height: 160 },
  };
  return render(<NoteBlockNode {...props} />);
}

describe("NoteBlockNode — frame", () => {
  it("does not render a 3px left-border stripe (Q1+Q2)", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "insight", collapsed: false });
    const card = screen.getByTestId("note-block-node");
    // Read the inline border-left style; V1 set "3px solid <color>".
    // V2 uses a uniform 1px parchment border on all sides.
    expect(card.style.border).toMatch(/1px (solid|dashed)/);
    // Convert any borderLeft inline override; should not be 3px.
    expect(card.style.borderLeft).not.toContain("3px");
  });

  it("does not render the redundant 8px category dot", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "insight", collapsed: false });
    const card = screen.getByTestId("note-block-node");
    // V1 emitted a div with width=8, height=8, borderRadius=50%.
    const dot = card.querySelector('div[style*="border-radius: 50%"]');
    expect(dot).toBeNull();
  });

  it("applies the block-selected class when selected", () => {
    renderNoteV2(
      { type: "note", content: "Hi", category: "insight", collapsed: false },
      { selected: true }
    );
    expect(screen.getByTestId("note-block-node").className).toContain("block-selected");
  });
});

describe("NoteBlockNode — Q3 5% category tints", () => {
  it("applies a 5% info-blue tint for the insight category", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "insight", collapsed: false });
    const card = screen.getByTestId("note-block-node");
    expect(card.style.background).toContain("color-mix");
    expect(card.style.background).toContain("--color-semantic-info");
    expect(card.style.background).toContain("5%");
  });

  it("applies a 5% success-green tint for the todo category", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "todo", collapsed: false });
    const card = screen.getByTestId("note-block-node");
    expect(card.style.background).toContain("--color-semantic-success");
    expect(card.style.background).toContain("5%");
  });

  it("applies a paper-sand tint for the reference category", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "reference", collapsed: false });
    const card = screen.getByTestId("note-block-node");
    expect(card.style.background).toContain("--color-paper-sand");
  });

  it("kills the warning-amber tint for question (Q3 eye-test exception)", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "question", collapsed: false });
    const card = screen.getByTestId("note-block-node");
    // Question must NOT carry a semantic-warning tint — that produces
    // a system-warning ambient at 5% over parchment which is the
    // sanctioned-out per the locked spec watch-for. Falls back to
    // the neutral block-bg.
    expect(card.style.background).not.toContain("--color-semantic-warning");
    expect(card.style.background).toBe("var(--color-block-bg)");
  });
});

describe("NoteBlockNode — collapse animation", () => {
  it("renders a transition style on the height property", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "insight", collapsed: false });
    const card = screen.getByTestId("note-block-node");
    expect(card.style.transition).toContain("height");
    expect(card.style.transition).toContain("120ms");
    expect(card.style.transition).toContain("ease-out");
  });

  it("collapses to 36px height when blockData.collapsed is true", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "insight", collapsed: true });
    const card = screen.getByTestId("note-block-node");
    expect(card.style.height).toBe("36px");
  });
});

describe("NoteBlockNode — category-aware empty states", () => {
  it.each([
    ["insight", "Capture the insight"],
    ["question", "Write the question"],
    ["todo", "What needs doing"],
    ["reference", "Note the reference"],
  ])("renders the %s prompt when content is empty", (category, expected) => {
    renderNoteV2({
      type: "note",
      content: "",
      category: category as NoteBlockData["category"],
      collapsed: false,
    });
    expect(screen.getByTestId("note-empty-state").textContent).toContain(expected);
  });
});

// Phase 3 — the inline category dropdown was retired (the context-view
// popover that hosted it was removed). The eyebrow stays as a quiet,
// non-interactive label identifying the note's category at a glance.
describe("NoteBlockNode — category eyebrow", () => {
  it("renders the category as a non-interactive eyebrow label", () => {
    renderNoteV2({
      type: "note",
      content: "Hi",
      category: "insight",
      collapsed: false,
    });
    const eyebrow = screen.getByTestId("note-category-eyebrow");
    expect(eyebrow.tagName.toLowerCase()).toBe("span");
    expect(eyebrow.textContent).toContain("Insight");
  });
});

describe("NoteBlockNode — Sprint 39A aiProvenance", () => {
  const NOW = "2026-05-08T12:00:00.000Z";
  const PROV: NoteBlockData["aiProvenance"] = {
    skillRunId: "11111111-2222-3333-4444-555555555555",
    skillName: "research",
    title: "Q3 insight",
    costUsd: 0.03,
    durationMs: 800,
    modelId: "claude-sonnet-4-6",
    completedAt: NOW,
  };

  it("wraps the note in <AIProvenanceShell> when aiProvenance is present", () => {
    renderNoteV2({
      type: "note",
      content: "Generated insight",
      category: "insight",
      collapsed: false,
      aiProvenance: PROV,
    });
    expect(screen.getByTestId("ai-provenance-shell")).toBeTruthy();
    expect(screen.getByTestId("ai-provenance-title").textContent).toBe("Q3 insight");
  });

  it("suppresses the 5% category tint background when shelled (avoids visual conflict)", () => {
    renderNoteV2({
      type: "note",
      content: "Generated insight",
      category: "insight",
      collapsed: false,
      aiProvenance: PROV,
    });
    const card = screen.getByTestId("note-block-node");
    // Without shell the insight tint mixes color-mix(... 5% ...).
    // When shelled the tint is suppressed in favor of the bare
    // block-bg so the shell's chrome doesn't fight the per-category
    // tint visually.
    expect(card.style.background).not.toContain("color-mix");
    expect(card.style.background).toBe("var(--color-block-bg)");
  });

  it("drops the inner border when shelled (shell already supplies the outer border)", () => {
    renderNoteV2({
      type: "note",
      content: "Generated insight",
      category: "insight",
      collapsed: false,
      aiProvenance: PROV,
    });
    const card = screen.getByTestId("note-block-node");
    // Bare note has a 1px solid/dashed border. Shelled note drops it
    // to avoid a double-rule artifact. JSDOM normalizes `border: none`
    // to the shorthand `medium` on the longhand-style; assert via the
    // borderStyle longhand which is the load-bearing channel.
    expect(card.style.borderStyle).toBe("none");
    expect(card.style.borderWidth).not.toContain("1px");
  });

  it("drops the redundant inner note header when shelled (single title bar)", () => {
    // The shell supplies the title bar ("RESEARCH RESULT …"); rendering
    // the note's own header (collapse + category eyebrow + title) under
    // it stacked a second title bar with uneven padding. The AI-artifact
    // body has no inner header — the eyebrow + collapse chrome are gone.
    renderNoteV2({
      type: "note",
      content: "Generated insight",
      category: "insight",
      collapsed: false,
      aiProvenance: PROV,
    });
    expect(screen.queryByTestId("note-category-eyebrow")).toBeNull();
    expect(screen.queryByTestId("note-block-header-bar")).toBeNull();
  });

  it("auto-grows to fit content instead of clipping at a fixed height", () => {
    // The bug: AI research reports rendered into a fixed-height note
    // (height + overflow:hidden, non-resizable) were clipped mid-report
    // with no way to scroll or grow. The fix mirrors agent-result:
    // minHeight + overflow:auto so the body grows (React Flow pins only
    // node width, not height).
    renderNoteV2({
      type: "note",
      content: "## Top 5\n\nLong multi-section report…",
      category: "reference",
      collapsed: false,
      aiProvenance: PROV,
    });
    const card = screen.getByTestId("note-block-node");
    // No fixed height — content drives the box.
    expect(card.style.height).toBe("");
    expect(card.style.minHeight).not.toBe("");
    expect(card.style.overflow).toBe("auto");
    // Uniform padding (no double-header asymmetry).
    expect(card.style.padding).toBe("12px 16px");
  });

  it("renders without a shell when aiProvenance is absent (V1 path unchanged)", () => {
    renderNoteV2({
      type: "note",
      content: "Hand-written",
      category: "insight",
      collapsed: false,
    });
    expect(screen.queryByTestId("ai-provenance-shell")).toBeNull();
  });
});

describe("NoteBlockNode — Phase 2 BlockShell migration", () => {
  it("wraps the inner div in nodrag nopan so click events never start a drag", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "insight", collapsed: false });
    const card = screen.getByTestId("note-block-node");
    expect(card.className).toContain("nodrag");
    expect(card.className).toContain("nopan");
  });

  it("mounts the BlockShell floating panel with universal + edit slots", () => {
    renderNoteV2({ type: "note", content: "Hi", category: "insight", collapsed: false });
    expect(screen.getByTestId("block-shell-slot-drag")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-expand")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-moe")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-delete")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-edit")).toBeTruthy();
  });
});

// Live-reported pain point: a plain note clips to its stored height with
// `overflow: hidden` — content past the box is simply invisible, no
// scrollbar at all (worse than the table's scrollable clip). Double-
// clicking the header bar toggles `blockData.revealed`, switching the box
// to `minHeight` + `overflow: auto` (capped), mirroring the aiArtifactInner
// pattern already proven above for AI-provenance notes.
describe("NoteBlockNode — reveal (plain note)", () => {
  it("un-revealed: fixed height, overflow hidden (today's clipping behavior)", () => {
    renderNoteV2({
      type: "note",
      content: "long content ".repeat(50),
      category: "insight",
      collapsed: false,
    });
    const card = screen.getByTestId("note-block-node");
    expect(card.style.height).toBe("160px");
    expect(card.style.overflow).toBe("hidden");
  });

  it("revealed: minHeight + overflow auto, no fixed height clipping the content", () => {
    renderNoteV2({
      type: "note",
      content: "long content ".repeat(50),
      category: "insight",
      collapsed: false,
      revealed: true,
    });
    const card = screen.getByTestId("note-block-node");
    expect(card.style.height).toBe("");
    expect(card.style.minHeight).toBe("160px");
    expect(card.style.overflow).toBe("auto");
  });

  it("revealed height is capped so a huge note can't fill the viewport", () => {
    renderNoteV2({
      type: "note",
      content: "x".repeat(50000),
      category: "insight",
      collapsed: false,
      revealed: true,
    });
    expect(screen.getByTestId("note-block-node").style.maxHeight).toBe("720px");
  });

  it("double-clicking the header bar toggles revealed on", () => {
    renderNoteV2({ type: "note", content: "hello", category: "insight", collapsed: false });
    fireEvent.doubleClick(screen.getByTestId("note-block-header-bar"));
    const updated = useCanvasStore.getState().blocks.find((b) => b.id === "note-1");
    expect((updated?.data as NoteBlockData).revealed).toBe(true);
  });

  it("double-clicking again un-reveals", () => {
    renderNoteV2({
      type: "note",
      content: "hello",
      category: "insight",
      collapsed: false,
      revealed: true,
    });
    fireEvent.doubleClick(screen.getByTestId("note-block-header-bar"));
    const updated = useCanvasStore.getState().blocks.find((b) => b.id === "note-1");
    expect((updated?.data as NoteBlockData).revealed).toBe(false);
  });

  it("clicking the RevealToggleButton toggles revealed (keyboard/screen-reader-accessible path)", () => {
    renderNoteV2({ type: "note", content: "hello", category: "insight", collapsed: false });
    fireEvent.click(screen.getByTestId("reveal-toggle-button"));
    const updated = useCanvasStore.getState().blocks.find((b) => b.id === "note-1");
    expect((updated?.data as NoteBlockData).revealed).toBe(true);
  });

  it("hides the RevealToggleButton while collapsed (nothing to reveal)", () => {
    renderNoteV2({ type: "note", content: "hello", category: "insight", collapsed: true });
    expect(screen.queryByTestId("reveal-toggle-button")).toBeNull();
  });

  it("collapsed note ignores revealed — still collapses to 36px", () => {
    renderNoteV2({
      type: "note",
      content: "hello",
      category: "insight",
      collapsed: true,
      revealed: true,
    });
    const card = screen.getByTestId("note-block-node");
    expect(card.style.height).toBe("36px");
    expect(card.style.overflow).toBe("hidden");
  });
});

// Sprint M3-B (B2) — note-block links (plain notes AND Moe research-
// report artifacts) route through the same in-app Sources panel the
// table CitationPill uses, instead of leaving the workspace via a new
// browser tab.
describe("NoteBlockNode — Sprint M3-B (B2): links open the Sources panel", () => {
  it("clicking a link in a plain note calls openSourceInPane and does not enter edit mode", () => {
    renderNoteV2({
      type: "note",
      content: "See [the report](https://example.com/report) for detail.",
      category: "insight",
      collapsed: false,
    });
    const link = screen.getByRole("link", { name: "the report" });
    fireEvent.click(link);
    expect(openSourceInPaneMock).toHaveBeenCalledWith("https://example.com/report");
    // The click must not have bubbled into InteractiveRow's click-to-edit
    // handler — no textarea should mount.
    expect(screen.queryByLabelText("Note content")).toBeNull();
  });

  it("the rendered link does not carry a raw same-tab href fallback that beats the click handler", () => {
    renderNoteV2({
      type: "note",
      content: "See [the report](https://example.com/report) for detail.",
      category: "insight",
      collapsed: false,
    });
    const link = screen.getByRole("link", { name: "the report" }) as HTMLAnchorElement;
    // target=_blank is a graceful-degradation fallback only (middle-click,
    // JS disabled) — the primary path is the onClick interception above.
    expect(link.target).toBe("_blank");
  });

  it("clicking a link in a Moe research-report artifact note also opens the Sources panel", () => {
    renderNoteV2({
      type: "note",
      content: "## Sources\n\n- [Amazon 2024 10-K](https://example.com/amzn-10k)",
      category: "insight",
      collapsed: false,
      aiProvenance: {
        skillRunId: "11111111-2222-3333-4444-555555555555",
        skillName: "research",
        title: "Retail giants",
        costUsd: 0.05,
        durationMs: 900,
        modelId: "claude-sonnet-4-6",
        completedAt: "2026-05-08T12:00:00.000Z",
      },
    });
    const link = screen.getByRole("link", { name: "Amazon 2024 10-K" });
    fireEvent.click(link);
    expect(openSourceInPaneMock).toHaveBeenCalledWith("https://example.com/amzn-10k");
  });
});

describe("NoteBlockNode — a shared note's words, live", () => {
  const { saveSharedNow: realSaveSharedNow } = useCanvasStore.getState();
  afterEach(() => useCanvasStore.setState({ saveSharedNow: realSaveSharedNow }));

  it("leaving the note's editor asks the store to save my shared block now", () => {
    const saveSharedNow = vi.fn();
    useCanvasStore.setState({ saveSharedNow });
    renderNoteV2({ type: "note", content: "Last words", category: "insight", collapsed: false });
    fireEvent.click(screen.getByText("Last words"));
    const textarea = screen.getByLabelText("Note content");
    fireEvent.blur(textarea);
    expect(saveSharedNow).toHaveBeenCalledWith("note-1");
    expect(screen.queryByLabelText("Note content")).toBeNull();
  });
});
