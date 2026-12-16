// @vitest-environment jsdom

/**
 * Sprint 38B — TableBlockNode render contract.
 *
 * Pins the V2 redesign:
 *   - Title row above the column header (BlockHeader). Suppressed
 *     when AIProvenance shell wraps.
 *   - SWOT grid: 4 quadrant cards, 8px gap, 5% category tint per card,
 *     1px parchment border per card, no semantic-color borders.
 *   - Sort chevron: fixed 14px slot per column.
 *   - Lucide X for delete-row / delete-column (no emoji ✕).
 *   - Hover-revealed bottom-edge add-row + right-edge add-col.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { CanvasBlock, TableBlockData } from "@simplesurface/shared";

vi.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  NodeResizer: () => null,
}));

// Citation-Parity M2 — useCreateSourceFromUrl reaches out to the
// network in production; mocking keeps the test in-process and the
// component-render tests deterministic.
vi.mock("@/components/citation/hooks/useCreateSourceFromUrl", () => ({
  useCreateSourceFromUrl: () => ({ create: vi.fn(), pending: false }),
}));

import { TableBlockNode, renderCellMarkdown } from "../table-block-node";
import { useCanvasStore } from "@/lib/canvas-store";

afterEach(() => {
  cleanup();
  // Reset canvas-store workspaceId so M2 affordance tests can set
  // it deterministically per test.
  useCanvasStore.setState({ workspaceId: null });
});

function renderTable(blockData: TableBlockData, locked = false) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props: any = {
    id: "tbl-1",
    selected: false,
    data: { blockData, tags: [], locked, width: 480, height: 240 },
  };
  return render(<TableBlockNode {...props} />);
}

describe("renderCellMarkdown — inline emphasis in table cells", () => {
  it("bolds **text** and italicises *text*", () => {
    render(<span data-testid="c">{renderCellMarkdown("**ACCELERATING**")}</span>);
    const cell = screen.getByTestId("c");
    expect(cell.querySelector("strong")?.textContent).toBe("ACCELERATING");
    expect(cell.textContent).toBe("ACCELERATING");
    expect(cell.textContent).not.toContain("*");
  });

  it("italicises *text*", () => {
    render(<span data-testid="c">{renderCellMarkdown("*hedged*")}</span>);
    expect(screen.getByTestId("c").querySelector("em")?.textContent).toBe("hedged");
  });

  it("preserves surrounding text around the emphasis", () => {
    render(<span data-testid="c">{renderCellMarkdown("up **12%** YoY")}</span>);
    const cell = screen.getByTestId("c");
    expect(cell.textContent).toBe("up 12% YoY");
    expect(cell.querySelector("strong")?.textContent).toBe("12%");
  });

  it("leaves plain text and unterminated markers verbatim", () => {
    expect(renderCellMarkdown("plain text")).toBe("plain text");
    expect(renderCellMarkdown("**unterminated")).toBe("**unterminated");
    expect(renderCellMarkdown("2 * 3")).toBe("2 * 3");
    expect(renderCellMarkdown("")).toBe("");
  });

  it("does not interpret HTML — React escaping is the XSS guard", () => {
    render(<span data-testid="c">{renderCellMarkdown("**<img src=x onerror=alert(1)>**")}</span>);
    const cell = screen.getByTestId("c");
    expect(cell.querySelector("img")).toBeNull();
    expect(cell.querySelector("strong")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("formats a cell already PERSISTED with raw markdown (no migration needed)", () => {
    renderTable({
      type: "table",
      title: "Signals",
      columns: [{ id: "c1", name: "Acceleration Signal", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "**ACCELERATING**" } }],
    });
    // The stored cell keeps its raw asterisks; the RENDER must not show them.
    expect(screen.queryByText("**ACCELERATING**")).toBeNull();
    expect(screen.getByText("ACCELERATING").tagName).toBe("STRONG");
  });

  // Hyperlinks sprint — [label](url) alongside the existing bold/italic.
  it("renders a markdown link [label](url) as an anchor", () => {
    render(
      <span data-testid="c">{renderCellMarkdown("[Amazon 2024](https://amazon.com/2024)")}</span>
    );
    const anchor = screen.getByTestId("c").querySelector("a")!;
    expect(anchor).toBeTruthy();
    expect(anchor.getAttribute("href")).toBe("https://amazon.com/2024");
    expect(anchor.textContent).toBe("Amazon 2024");
  });

  it("composes bold and a link in the same cell", () => {
    render(
      <span data-testid="c">
        {renderCellMarkdown("**Hot** lead: [profile](https://example.com/x)")}
      </span>
    );
    const cell = screen.getByTestId("c");
    expect(cell.querySelector("strong")?.textContent).toBe("Hot");
    const anchor = cell.querySelector("a")!;
    expect(anchor.getAttribute("href")).toBe("https://example.com/x");
    expect(anchor.textContent).toBe("profile");
  });

  it("falls back to verbatim text for a malformed/unterminated link", () => {
    expect(renderCellMarkdown("[broken](https://example.com")).toBe("[broken](https://example.com");
    expect(renderCellMarkdown("[no url here]")).toBe("[no url here]");
  });

  it("leaves a malformed link untouched alongside a valid emphasis match in the same cell", () => {
    render(<span data-testid="c">{renderCellMarkdown("**Bold** and [broken link")}</span>);
    const cell = screen.getByTestId("c");
    expect(cell.querySelector("strong")?.textContent).toBe("Bold");
    expect(cell.textContent).toBe("Bold and [broken link");
  });
});

describe("TableBlockNode — url column type", () => {
  it("url column renders an anchor with correct href, target, rel", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Link", type: "url" }],
      rows: [{ id: "r1", cells: { c1: "https://example.com/page" } }],
    });
    const anchor = screen.getByRole("link", { name: "https://example.com/page" });
    expect(anchor.getAttribute("href")).toBe("https://example.com/page");
    expect(anchor.getAttribute("target")).toBe("_blank");
    expect(anchor.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("url column with non-URL text renders plain, no anchor", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Link", type: "url" }],
      rows: [{ id: "r1", cells: { c1: "N/A" } }],
    });
    expect(screen.getByText("N/A")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("url column with an empty cell renders empty, not a dead anchor", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Link", type: "url" }],
      rows: [{ id: "r1", cells: { c1: "" } }],
    });
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("TableBlockNode — flat layout", () => {
  it("renders the BlockHeader with the title above the column row", () => {
    renderTable({
      type: "table",
      title: "Acme metrics Q1",
      columns: [{ id: "c1", name: "Name", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Foo" } }],
    });
    expect(screen.getByTestId("block-header").textContent).toContain("Acme metrics Q1");
  });

  it("uses the italic-Newsreader placeholder when title is undefined", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Name", type: "text" }],
      rows: [],
    });
    const header = screen.getByTestId("block-header");
    // Placeholder copy is "Untitled table".
    expect(header.textContent).toContain("Untitled table");
  });

  it("explains how to add rows when an unlocked table is empty", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Name", type: "text" }],
      rows: [],
    });

    expect(screen.getByText("No rows yet. Use the pencil to add rows or columns.")).toBeTruthy();
  });

  it("reserves a 14px sort chevron slot regardless of sort state", () => {
    renderTable({
      type: "table",
      columns: [
        { id: "c1", name: "Foo", type: "text" },
        { id: "c2", name: "Bar", type: "text" },
      ],
      rows: [{ id: "r1", cells: { c1: "x", c2: "y" } }],
      // No sort active — slot should still render.
    });
    const slots = screen.getAllByTestId("table-col-sort-slot");
    expect(slots.length).toBe(2);
    for (const slot of slots) {
      // Inline width assertion — the slot reserves 14px.
      expect(slot.style.width).toBe("14px");
      expect(slot.style.height).toBe("14px");
    }
  });

  it("renders a Lucide X (not emoji) for delete-column once edit-mode is on", () => {
    renderTable({
      type: "table",
      columns: [
        { id: "c1", name: "Foo", type: "text" },
        { id: "c2", name: "Bar", type: "text" },
      ],
      rows: [{ id: "r1", cells: { c1: "x", c2: "y" } }],
    });
    // Phase 3 — per-col delete is edit-mode gated. Flip the toggle.
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    const headers = screen.getAllByTestId(/table-col-header-/);
    const deletes = headers
      .map((h) => within(h).queryByRole("button", { name: "Delete column" }))
      .filter(Boolean);
    expect(deletes.length).toBeGreaterThan(0);
    // The button should contain an SVG (Lucide X), not the emoji "✕".
    const btn = deletes[0]!;
    expect(btn!.querySelector("svg")).toBeTruthy();
    expect(btn!.textContent).not.toContain("✕");
  });

  // Phase 3 — add-row / add-col / per-row X / per-col X are now gated
  // behind an explicit edit-mode toggle (audit Cross-cutting A
  // "hover surface declutter"). Read-only is the default; clicking
  // the BlockShell `edit` slot flips edit mode on.
  it("hides the add-row affordance by default (edit-mode gated)", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Foo", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "x" } }],
    });
    expect(screen.queryByTestId("table-add-row")).toBeNull();
  });

  it("surfaces the add-row affordance after toggling edit mode", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Foo", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "x" } }],
    });
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    const btn = screen.getByTestId("table-add-row");
    expect(btn).toBeTruthy();
  });

  it("hides the add-column affordance by default (edit-mode gated)", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Foo", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "x" } }],
    });
    expect(screen.queryByTestId("table-add-col")).toBeNull();
  });

  it("surfaces the add-column affordance after toggling edit mode", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Foo", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "x" } }],
    });
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    const btn = screen.getByTestId("table-add-col");
    expect(btn).toBeTruthy();
  });

  // ── Citation-Parity M2 — analyst cite affordances ───────────────
  //
  // The picker popover + creation mutation are tested in
  // source-picker-popover.test.tsx + the mint hook in its own file.
  // Here we pin the table-block-node's surface contract: which
  // buttons render under which (edit-mode, has-citation, has-md-link)
  // combinations, and that clicking them invokes the underlying
  // updateBlock pattern. We mock the canvas-store so the test stays
  // in-process without spinning up a real Zustand instance.

  it("[M2] empty citation cell renders '+ cite' in edit mode (and not in read-only)", () => {
    useCanvasStore.setState({ workspaceId: "ws-1" });
    renderTable({
      type: "table",
      columns: [
        { id: "p", name: "Player", type: "text" },
        { id: "src", name: "Sources", type: "citation" },
      ],
      rows: [{ id: "r1", cells: { p: "Amazon", src: "" } }],
    });
    // Read-only: no + cite button.
    expect(screen.queryByTestId("table-cell-add-citation")).toBeNull();
    // Flip edit mode → button appears.
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    expect(screen.getByTestId("table-cell-add-citation")).toBeTruthy();
  });

  it("[M2] populated citation cell shows the remove-citation button in edit mode", () => {
    renderTable({
      type: "table",
      columns: [
        { id: "p", name: "Player", type: "text" },
        { id: "src", name: "Sources", type: "citation" },
      ],
      rows: [
        {
          id: "r1",
          cells: { p: "Amazon", src: "" },
          citations: {
            src: {
              sourceId: "11111111-1111-1111-1111-111111111111",
              sourceUrl: "https://amazon.com",
              sourceTitle: "Amazon",
              rank: 1,
            },
          },
        },
      ],
    });
    // Read-only: no remove button (clean pill).
    expect(screen.queryByTestId("table-cell-remove-citation")).toBeNull();
    // Edit mode: remove button surfaces alongside the pill.
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    expect(screen.getByTestId("table-cell-remove-citation")).toBeTruthy();
  });

  it("[M2] surfaces the 'convert to citations' button on text columns with markdown URLs", () => {
    useCanvasStore.setState({ workspaceId: "ws-1" });
    renderTable({
      type: "table",
      columns: [
        { id: "p", name: "Player", type: "text" },
        { id: "src", name: "Sources", type: "text" },
      ],
      rows: [
        {
          id: "r1",
          cells: {
            p: "Amazon",
            src: "[Amazon 2024 Annual](https://amazon.com/2024-annual)",
          },
        },
      ],
    });
    // Read-only: no convert button.
    expect(screen.queryByTestId("table-col-convert-citations")).toBeNull();
    // Edit mode: button surfaces.
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    const headers = screen.getAllByTestId(/table-col-header-/);
    const srcHeader = headers.find((h) => h.getAttribute("data-testid") === "table-col-header-src");
    expect(srcHeader).toBeTruthy();
    expect(within(srcHeader!).getByTestId("table-col-convert-citations")).toBeTruthy();
  });

  it("[M2] omits the convert button when no row has a markdown-URL cell", () => {
    renderTable({
      type: "table",
      columns: [
        { id: "p", name: "Player", type: "text" },
        { id: "src", name: "Sources", type: "text" },
      ],
      rows: [{ id: "r1", cells: { p: "Amazon", src: "plain text only" } }],
    });
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    expect(screen.queryByTestId("table-col-convert-citations")).toBeNull();
  });

  it("[M2] omits the convert button on citation-typed columns (already converted)", () => {
    renderTable({
      type: "table",
      columns: [
        { id: "p", name: "Player", type: "text" },
        { id: "src", name: "Sources", type: "citation" },
      ],
      // citation cell, but still contains a stray markdown URL in the
      // cell text — convert is a no-op here (column already
      // citation-typed) and we shouldn't surface the button.
      rows: [
        {
          id: "r1",
          cells: { p: "x", src: "[Walmart](https://walmart.com)" },
        },
      ],
    });
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    expect(screen.queryByTestId("table-col-convert-citations")).toBeNull();
  });

  it("hides the analyst title row when wrapped in AIProvenance", () => {
    renderTable({
      type: "table",
      title: "Should not show",
      columns: [{ id: "c1", name: "Foo", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "x" } }],
      aiProvenance: {
        skillRunId: "11111111-2222-3333-4444-555555555555",
        skillName: "research",
        title: "Provenance title",
        costUsd: 0.05,
        durationMs: 1000,
      },
    });
    // The BlockHeader test-id should NOT appear when AIProvenance
    // suppresses it.
    expect(screen.queryByTestId("block-header")).toBeNull();
    // The provenance shell title bar IS present.
    expect(screen.getByTestId("ai-provenance-title").textContent).toBe("Provenance title");
  });
});

describe("TableBlockNode — SWOT grid quadrants", () => {
  const swotData: TableBlockData = {
    type: "table",
    columns: [
      { id: "quadrant", name: "Quadrant", type: "text" },
      { id: "bullet", name: "Bullet", type: "text" },
    ],
    rows: [
      { id: "r1", cells: { quadrant: "strengths", bullet: "Brand recognition" } },
      { id: "r2", cells: { quadrant: "weaknesses", bullet: "Margin compression" } },
      { id: "r3", cells: { quadrant: "opportunities", bullet: "EV market growth" } },
      { id: "r4", cells: { quadrant: "threats", bullet: "China entrants" } },
    ],
    dataLayout: "grid",
    gridConfig: {
      rows: 2,
      cols: 2,
      groupColId: "quadrant",
      groups: [
        { key: "strengths", title: "Strengths", position: 0 },
        { key: "weaknesses", title: "Weaknesses", position: 1 },
        { key: "opportunities", title: "Opportunities", position: 2 },
        { key: "threats", title: "Threats", position: 3 },
      ],
    },
  };

  it("renders 4 quadrant cards", () => {
    renderTable(swotData);
    const cells = screen.getAllByTestId("table-grid-cell");
    expect(cells.length).toBe(4);
  });

  it("renders an 8px gap between quadrants (Q8 budget)", () => {
    renderTable(swotData);
    const grid = screen.getByTestId("table-grid-layout");
    expect(grid.style.gap).toBe("8px");
  });

  it("applies a 5% category tint per quadrant (success / warning / info / error)", () => {
    renderTable(swotData);
    const cells = screen.getAllByTestId("table-grid-cell");
    const byKey = new Map<string, HTMLElement>();
    for (const cell of cells) {
      byKey.set(cell.getAttribute("data-group-key") ?? "", cell);
    }
    const strengths = byKey.get("strengths")!;
    const weaknesses = byKey.get("weaknesses")!;
    const opportunities = byKey.get("opportunities")!;
    const threats = byKey.get("threats")!;

    expect(strengths.style.background).toContain("--color-semantic-success");
    expect(strengths.style.background).toContain("5%");
    expect(weaknesses.style.background).toContain("--color-semantic-warning");
    expect(weaknesses.style.background).toContain("5%");
    expect(opportunities.style.background).toContain("--color-semantic-info");
    expect(opportunities.style.background).toContain("5%");
    expect(threats.style.background).toContain("--color-semantic-error");
    expect(threats.style.background).toContain("5%");
  });

  it("renders 1px parchment card frames (NOT semantic-color borders)", () => {
    renderTable(swotData);
    const cells = screen.getAllByTestId("table-grid-cell");
    for (const cell of cells) {
      // Q8 — soft variant: parchment border, NOT semantic-color.
      expect(cell.style.border).toContain("1px");
      expect(cell.style.border).toContain("--color-block-border");
      // Confirm no semantic-color border slipped in.
      expect(cell.style.border).not.toContain("--color-semantic-");
    }
  });

  it("renders eyebrow titles in semantic colors", () => {
    renderTable(swotData);
    const titles = screen.getAllByTestId("table-grid-cell-title");
    const eyebrowColors = titles.map((t) => t.getAttribute("data-eyebrow-color"));
    expect(eyebrowColors).toContain("success");
    expect(eyebrowColors).toContain("warning");
    expect(eyebrowColors).toContain("info");
    expect(eyebrowColors).toContain("error");
  });
});

// Live-reported pain point: a table clips to its stored width/height
// (scrollable, not silently cut off) — forcing a scroll to see every row
// and column. Double-clicking the title bar toggles `blockData.revealed`,
// which auto-grows the box (capped) and un-clamps the ellipsis-truncated
// column headers — distinct from the existing viewport-zoom "Focus on
// canvas" (which just pans/zooms, no size change).
describe("TableBlockNode — reveal", () => {
  const NOW = new Date().toISOString();

  // These three tests mutate the store via handleToggleReveal, which
  // reads/writes through useCanvasStore.updateBlock — seed a matching
  // block record so the update round-trips (the other describe blocks in
  // this file render without seeding since they only assert on render
  // output, never on a store mutation).
  function seedBlock(data: TableBlockData) {
    const block: CanvasBlock = {
      id: "tbl-1",
      type: "table",
      x: 0,
      y: 0,
      width: 480,
      height: 240,
      data,
      tags: [],
      locked: false,
      createdAt: NOW,
      updatedAt: NOW,
    };
    useCanvasStore.setState({ blocks: [block] });
  }

  it("un-revealed: fills its block (TR-11), ellipsis-truncated column headers", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Company", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Shimla Hills" } }],
    });
    const card = screen.getByTestId("table-block-node");
    // The node carries the stored height (canvas-sync); the card fills it so nothing runs past the resize frame.
    expect(card.style.height).toBe("100%");
    const header = screen.getByText("Company").closest("th")!;
    expect(header.style.maxWidth).not.toBe("none");
    expect(header.style.textOverflow).toBe("ellipsis");
  });

  it("revealed: maxHeight cap instead of a fixed height, headers no longer clamped", () => {
    renderTable({
      type: "table",
      columns: [{ id: "c1", name: "Company", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Shimla Hills" } }],
      revealed: true,
    });
    const card = screen.getByTestId("table-block-node");
    expect(card.style.height).toBe("");
    expect(card.style.maxHeight).toBe("720px");
    const header = screen.getByText("Company").closest("th")!;
    expect(header.style.maxWidth).toBe("none");
    expect(header.style.overflow).toBe("visible");
  });

  it("double-clicking the title-bar area toggles revealed on (not the column header)", () => {
    const data: TableBlockData = {
      type: "table",
      columns: [{ id: "c1", name: "Company", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Shimla Hills" } }],
    };
    seedBlock(data);
    renderTable(data);
    fireEvent.doubleClick(screen.getByTestId("block-header").parentElement!);
    const updated = useCanvasStore.getState().blocks.find((b) => b.id === "tbl-1");
    expect((updated?.data as TableBlockData).revealed).toBe(true);
  });

  it("double-clicking a column header still opens rename, not reveal", () => {
    const data: TableBlockData = {
      type: "table",
      columns: [{ id: "c1", name: "Company", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Shimla Hills" } }],
    };
    seedBlock(data);
    renderTable(data);
    fireEvent.doubleClick(screen.getByText("Company").closest("th")!);
    expect(screen.getByDisplayValue("Company")).toBeTruthy();
    const updated = useCanvasStore.getState().blocks.find((b) => b.id === "tbl-1");
    expect((updated?.data as TableBlockData).revealed ?? false).toBe(false);
  });

  it("clicking the RevealToggleButton toggles revealed (keyboard/screen-reader-accessible path)", () => {
    const data: TableBlockData = {
      type: "table",
      columns: [{ id: "c1", name: "Company", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Shimla Hills" } }],
    };
    seedBlock(data);
    renderTable(data);
    fireEvent.click(screen.getByTestId("reveal-toggle-button"));
    const updated = useCanvasStore.getState().blocks.find((b) => b.id === "tbl-1");
    expect((updated?.data as TableBlockData).revealed).toBe(true);
  });

  it("double-clicking the AIProvenanceShell title bar toggles revealed for a skill-run table", () => {
    const data: TableBlockData = {
      type: "table",
      columns: [{ id: "c1", name: "Company", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Shimla Hills" } }],
      aiProvenance: {
        skillRunId: "11111111-2222-3333-4444-555555555555",
        skillName: "research",
        title: "Certification & White-Label Capability Matrix",
        costUsd: 0.03,
        durationMs: 800,
      },
    };
    seedBlock(data);
    renderTable(data);
    fireEvent.doubleClick(screen.getByTestId("ai-provenance-title-bar"));
    const updated = useCanvasStore.getState().blocks.find((b) => b.id === "tbl-1");
    expect((updated?.data as TableBlockData).revealed).toBe(true);
  });
});

describe("TableBlockNode — a source on a figure (C4)", () => {
  const cited = {
    sourceId: "src-1",
    sourceUrl: "https://www.zepto.com/annual-report",
    sourceTitle: "Zepto annual report",
    rank: 1,
    excerpt: "Zepto GOV reached $3.5 billion.",
  };

  it("shows a small marker beside the figure, and click shows the quote", () => {
    renderTable({
      type: "table",
      columns: [
        { id: "co", name: "Company", type: "text" },
        { id: "gov", name: "GOV", type: "currency" },
      ],
      rows: [
        { id: "r1", cells: { co: "Zepto", gov: "3.5" }, citations: { gov: cited } },
        { id: "r2", cells: { co: "Blinkit", gov: "4.1" } },
      ],
    });
    const markers = screen.getAllByTestId("cell-source-marker");
    expect(markers).toHaveLength(1);
    fireEvent.click(markers[0]!);
    expect(screen.getByTestId("cell-source-quote").textContent).toContain(
      "Zepto GOV reached $3.5 billion."
    );
  });
});
