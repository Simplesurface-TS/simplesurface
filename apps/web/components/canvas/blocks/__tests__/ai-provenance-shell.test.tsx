// @vitest-environment jsdom

/**
 * AIProvenanceShell — unified provenance chrome (Inc 8.2).
 *
 * Acceptance bar:
 *   skill-run mode:
 *     - Title bar renders skill badge + title
 *     - Footer renders cost + duration + model + sources
 *     - Sources chip suppressed when sourcesScraped is 0/undefined
 *     - Feedback row hidden when workspaceId is absent (shared/exported view)
 *     - Locked blocks suppress rerun + feedback affordances
 *     - Calibrated confidence badge (Inc 8.1) + verified-source relabel
 *     - 'high' capped to 'med' pre-calibration (never an un-earned green chip)
 *   moe-spawn mode (folded in from the retired MoeProvenanceStrip):
 *     - MOE eyebrow + Find in chat button; optional title
 *     - Find in chat → openMoeWithContext with the {runId, sequenceNum} navHint
 *     - No cost/footer/feedback chrome (absent, not stubbed)
 *     - Confidence badge renders here too when verification is present
 *   - Child slot renders verbatim in both modes
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// PR-DEL — the skills system was removed, so the shell's skill-run mode is
// now a STATIC read-only metadata strip: no fetchSkillRunDetail hydration,
// no RerunSkillButton, no feedback row. (The old skills-api + rerun-skill-button
// mocks were dropped with those modules.)

// The shell reads `openMoeWithContext` from the workspace store for the
// moe-spawn "Find in chat" navigation. Mock it so we can assert the call shape.
const openMoeWithContextMock = vi.fn();
vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: (
    selector: (s: { openMoeWithContext: typeof openMoeWithContextMock }) => unknown
  ) => selector({ openMoeWithContext: openMoeWithContextMock }),
}));

import { AIProvenanceShell, type BlockProvenance } from "../ai-provenance-shell";
import { useCanvasStore } from "@/lib/canvas-store";

beforeEach(() => {
  openMoeWithContextMock.mockReset();
});

afterEach(() => {
  cleanup();
  // Reset the canvas store's workspaceId between tests so the
  // workspace-gated affordances render only in the tests that opt in.
  useCanvasStore.setState({ workspaceId: null });
});

function setWorkspace(id: string | null) {
  useCanvasStore.setState({ workspaceId: id });
}

/** Build a skill-run provenance with overridable fields. */
function skillRun(
  over: Partial<Extract<BlockProvenance, { kind: "skill-run" }>> = {}
): BlockProvenance {
  return {
    kind: "skill-run",
    runId: "r1",
    skillName: "research",
    costUsd: 0,
    durationMs: 0,
    ...over,
  };
}

describe("AIProvenanceShell — skill-run mode", () => {
  it("renders the skill badge and title in the metadata strip", () => {
    render(
      <AIProvenanceShell
        blockId="b1"
        title="EV charging — India"
        provenance={skillRun({ costUsd: 0.12, durationMs: 18000, modelId: "claude-sonnet-4-6" })}
      >
        <div data-testid="child">child</div>
      </AIProvenanceShell>
    );

    expect(screen.getByText("Research result")).toBeTruthy();
    expect(screen.getByTestId("ai-provenance-title").textContent).toBe("EV charging — India");
    expect(screen.getByTestId("child")).toBeTruthy();
  });

  it("renders skill badge variants for market-sizing and SWOT", () => {
    const { rerender } = render(
      <AIProvenanceShell
        blockId="b1"
        title="x"
        provenance={skillRun({ skillName: "market-sizing" })}
      >
        <div />
      </AIProvenanceShell>
    );
    expect(screen.getByText("Market sizing")).toBeTruthy();

    rerender(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun({ skillName: "swot" })}>
        <div />
      </AIProvenanceShell>
    );
    expect(screen.getByText("SWOT")).toBeTruthy();
  });

  it("renders duration and model without customer-visible cost", () => {
    render(
      <AIProvenanceShell
        blockId="b1"
        title="x"
        provenance={skillRun({ costUsd: 0.12, durationMs: 18432, modelId: "claude-sonnet-4-6" })}
      >
        <div />
      </AIProvenanceShell>
    );

    const meta = screen.getByTestId("ai-provenance-meta");
    expect(meta.textContent).not.toContain("₹");
    expect(meta.textContent).toContain("18.4s");
    expect(screen.queryByTestId("ai-provenance-model")).toBeNull();
  });

  it("renders the sources-scraped chip only when count is positive", () => {
    const { rerender } = render(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun({ sourcesScraped: 5 })}>
        <div />
      </AIProvenanceShell>
    );
    expect(screen.getByTestId("ai-provenance-sources-scraped").textContent).toMatch(/5 sources/);

    rerender(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun({ sourcesScraped: 0 })}>
        <div />
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("ai-provenance-sources-scraped")).toBeNull();

    rerender(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun()}>
        <div />
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("ai-provenance-sources-scraped")).toBeNull();
  });

  // PR-DEL — skill rerun + narration were removed, so the sources chip is
  // now a static, non-interactive span in every context (even with a
  // workspaceId + runId present).
  it("renders the sources chip as a non-interactive span even with workspaceId + runId", () => {
    setWorkspace("ws-1");
    render(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun({ sourcesScraped: 3 })}>
        <div />
      </AIProvenanceShell>
    );
    const chip = screen.getByTestId("ai-provenance-sources-scraped");
    expect(chip.tagName).toBe("SPAN");
  });

  it("renders the sources chip as a non-interactive span on shared/exported views", () => {
    setWorkspace(null); // no workspaceId — export / share context
    render(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun({ sourcesScraped: 3 })}>
        <div />
      </AIProvenanceShell>
    );
    const chip = screen.getByTestId("ai-provenance-sources-scraped");
    expect(chip.tagName).toBe("SPAN");
  });

  it("does NOT render the rerun + feedback affordances (removed in PR-DEL) even with workspaceId", () => {
    setWorkspace("ws-1");
    render(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun()}>
        <div />
      </AIProvenanceShell>
    );
    // Skill rerun + feedback retired with the skills system — the skill-run
    // strip is read-only now, in every context.
    expect(screen.queryByTestId("rerun-skill-button-stub")).toBeNull();
    expect(screen.queryByTestId("ai-provenance-feedback")).toBeNull();
  });

  it("hides the rerun + feedback affordances when workspaceId is absent (export view)", () => {
    setWorkspace(null);
    render(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun()}>
        <div />
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("rerun-skill-button-stub")).toBeNull();
    expect(screen.queryByTestId("ai-provenance-feedback")).toBeNull();
  });

  it("hides the rerun + feedback affordances when locked is true", () => {
    setWorkspace("ws-1");
    render(
      <AIProvenanceShell blockId="b1" title="x" locked provenance={skillRun()}>
        <div />
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("rerun-skill-button-stub")).toBeNull();
    expect(screen.queryByTestId("ai-provenance-feedback")).toBeNull();
  });

  // ── Trust spine (Moe UX audit): confidence TIER badge REMOVED ──
  // The canvas no longer renders a confidence tier (High/Grounded/Tentative
  // + an "Xg/Y" density). It was self-undercutting (capped so it could never
  // say "High", and "Tentative · 0/3" sat beside "2 verified" — a visible
  // contradiction, F39/F161). The analyst verifies trust by reading the
  // SOURCES, not a computed label. Lock it in: even with a full verification
  // payload (incl. confidence:'high'), no tier badge / tier words render.
  it("renders NO confidence tier badge, even with a full verification payload", () => {
    render(
      <AIProvenanceShell
        blockId="b1"
        title="x"
        provenance={skillRun({
          verification: {
            confidence: "high",
            verifiedSourceCount: 9,
            itemsGrounded: 6,
            itemsTotal: 8,
          },
        })}
      >
        <div />
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("ai-provenance-confidence")).toBeNull();
    // The coarse tier words must not leak anywhere in the chrome.
    expect(screen.queryByText(/Grounded|Tentative|High confidence/)).toBeNull();
  });

  it("the sources chip reads verification.verifiedSourceCount, not the separate sourcesScraped field", () => {
    setWorkspace("ws-1");
    render(
      <AIProvenanceShell
        blockId="b1"
        title="x"
        provenance={skillRun({
          sourcesScraped: 3, // a deliberately-different value to prove the chip ignores it
          verification: {
            confidence: "med",
            verifiedSourceCount: 9,
            itemsGrounded: 6,
            itemsTotal: 8,
          },
        })}
      >
        <div />
      </AIProvenanceShell>
    );
    const chip = screen.getByTestId("ai-provenance-sources-scraped");
    expect(chip.textContent).toMatch(/9 sources/);
    expect(chip.textContent).not.toMatch(/verified/);
    expect(chip.textContent).not.toMatch(/3/);
  });

  it("renders the child slot verbatim", () => {
    render(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun()}>
        <div data-testid="provenance-child">hello provenance child</div>
      </AIProvenanceShell>
    );
    expect(screen.getByTestId("provenance-child").textContent).toBe("hello provenance child");
  });

  // "Reveal" — the shell owns no reveal state itself; it just forwards a
  // double-click on its own title bar to the consumer (table/note block),
  // which owns the actual revealed flag + sizing.
  it("calls onTitleBarDoubleClick when the title bar is double-clicked", () => {
    const onTitleBarDoubleClick = vi.fn();
    render(
      <AIProvenanceShell
        blockId="b1"
        title="x"
        provenance={skillRun()}
        onTitleBarDoubleClick={onTitleBarDoubleClick}
      >
        <div />
      </AIProvenanceShell>
    );
    fireEvent.doubleClick(screen.getByTestId("ai-provenance-title-bar"));
    expect(onTitleBarDoubleClick).toHaveBeenCalledTimes(1);
  });

  it("double-clicking the title bar is a no-op when onTitleBarDoubleClick is omitted", () => {
    render(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun()}>
        <div />
      </AIProvenanceShell>
    );
    expect(() =>
      fireEvent.doubleClick(screen.getByTestId("ai-provenance-title-bar"))
    ).not.toThrow();
  });

  it("omits the RevealToggleButton when onTitleBarDoubleClick is not provided", () => {
    render(
      <AIProvenanceShell blockId="b1" title="x" provenance={skillRun()}>
        <div />
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("reveal-toggle-button")).toBeNull();
  });

  it("renders a clickable RevealToggleButton reflecting the revealed prop", () => {
    const onTitleBarDoubleClick = vi.fn();
    const { rerender } = render(
      <AIProvenanceShell
        blockId="b1"
        title="x"
        provenance={skillRun()}
        onTitleBarDoubleClick={onTitleBarDoubleClick}
        revealed={false}
      >
        <div />
      </AIProvenanceShell>
    );
    expect(screen.getByRole("button", { name: "Reveal all content" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("reveal-toggle-button"));
    expect(onTitleBarDoubleClick).toHaveBeenCalledTimes(1);

    rerender(
      <AIProvenanceShell
        blockId="b1"
        title="x"
        provenance={skillRun()}
        onTitleBarDoubleClick={onTitleBarDoubleClick}
        revealed={true}
      >
        <div />
      </AIProvenanceShell>
    );
    expect(screen.getByRole("button", { name: "Collapse to fixed size" })).toBeTruthy();
  });
});

describe("AIProvenanceShell — moe-spawn mode", () => {
  const moeSpawn = (
    over: Partial<Extract<BlockProvenance, { kind: "moe-spawn" }>> = {}
  ): BlockProvenance => ({
    kind: "moe-spawn",
    sessionId: "sess-1",
    sourceMessageSequenceNum: 3,
    ...over,
  });

  it("renders the MOE eyebrow + Find in chat button + child", () => {
    render(
      <AIProvenanceShell blockId="b-1" provenance={moeSpawn()}>
        <div data-testid="child">child body</div>
      </AIProvenanceShell>
    );
    expect(screen.getByTestId("ai-provenance-shell")).toBeTruthy();
    expect(screen.getByTestId("ai-provenance-title-bar").textContent).toContain("Moe");
    expect(screen.getByTestId("ai-provenance-ask-moe").textContent).toBe("Find in chat");
    expect(screen.getByTestId("child")).toBeTruthy();
  });

  it("renders the title when provided, omits the title element otherwise", () => {
    const { rerender } = render(
      <AIProvenanceShell blockId="b-1" title="Quick-commerce competitors" provenance={moeSpawn()}>
        <span>child</span>
      </AIProvenanceShell>
    );
    expect(screen.getByTestId("ai-provenance-title").textContent).toBe(
      "Quick-commerce competitors"
    );

    rerender(
      <AIProvenanceShell blockId="b-1" provenance={moeSpawn()}>
        <span>child</span>
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("ai-provenance-title")).toBeNull();
  });

  it("Find in chat click calls openMoeWithContext with the navHint", () => {
    render(
      <AIProvenanceShell
        blockId="b-1"
        title="Block title"
        provenance={moeSpawn({ sessionId: "sess-uuid-123", sourceMessageSequenceNum: 7 })}
      >
        <span>child</span>
      </AIProvenanceShell>
    );
    fireEvent.click(screen.getByTestId("ai-provenance-ask-moe"));
    expect(openMoeWithContextMock).toHaveBeenCalledWith(
      { source: "block", blockId: "b-1", label: "Block title" },
      undefined,
      { runId: "sess-uuid-123", sequenceNum: 7 }
    );
  });

  it("Find in chat click passes empty label when no title set", () => {
    render(
      <AIProvenanceShell
        blockId="b-1"
        provenance={moeSpawn({ sessionId: "sess-uuid-123", sourceMessageSequenceNum: 7 })}
      >
        <span>child</span>
      </AIProvenanceShell>
    );
    fireEvent.click(screen.getByTestId("ai-provenance-ask-moe"));
    expect(openMoeWithContextMock).toHaveBeenCalledWith(
      { source: "block", blockId: "b-1", label: "" },
      undefined,
      { runId: "sess-uuid-123", sequenceNum: 7 }
    );
  });

  it("does NOT render the skill-run footer/feedback chrome (absent, not stubbed)", () => {
    setWorkspace("ws-1");
    render(
      <AIProvenanceShell blockId="b-1" title="x" provenance={moeSpawn()}>
        <span>child</span>
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("ai-provenance-meta")).toBeNull();
    expect(screen.queryByTestId("ai-provenance-feedback")).toBeNull();
    expect(screen.queryByTestId("rerun-skill-button-stub")).toBeNull();
  });

  // Trust spine (Moe UX audit): the confidence tier badge was removed — a
  // moe-spawn block carrying verification renders no tier badge.
  it("renders NO confidence tier badge even when a moe-spawn block carries verification", () => {
    render(
      <AIProvenanceShell
        blockId="b-1"
        title="x"
        provenance={moeSpawn({
          verification: {
            confidence: "med",
            verifiedSourceCount: 4,
            itemsGrounded: 3,
            itemsTotal: 4,
          },
        })}
      >
        <span>child</span>
      </AIProvenanceShell>
    );
    expect(screen.queryByTestId("ai-provenance-confidence")).toBeNull();
  });

  it("renders a clickable RevealToggleButton in moe-spawn mode too", () => {
    const onTitleBarDoubleClick = vi.fn();
    render(
      <AIProvenanceShell
        blockId="b-1"
        provenance={moeSpawn()}
        onTitleBarDoubleClick={onTitleBarDoubleClick}
        revealed={false}
      >
        <span>child</span>
      </AIProvenanceShell>
    );
    fireEvent.click(screen.getByTestId("reveal-toggle-button"));
    expect(onTitleBarDoubleClick).toHaveBeenCalledTimes(1);
  });

  it("calls onTitleBarDoubleClick when the moe-spawn title bar is double-clicked", () => {
    const onTitleBarDoubleClick = vi.fn();
    render(
      <AIProvenanceShell
        blockId="b-1"
        provenance={moeSpawn()}
        onTitleBarDoubleClick={onTitleBarDoubleClick}
      >
        <span>child</span>
      </AIProvenanceShell>
    );
    fireEvent.doubleClick(screen.getByTestId("ai-provenance-title-bar"));
    expect(onTitleBarDoubleClick).toHaveBeenCalledTimes(1);
  });
});

describe("AIProvenanceShell: a long title never widens its block (H7)", () => {
  // jsdom lays nothing out: the single column, not the content, must set the width, and the title must be free to shrink.
  const long = "A lighthouse at dusk on a rocky headland with gulls circling above the bay ".repeat(
    3
  );
  it.each([
    ["moe-spawn", { kind: "moe-spawn", sessionId: "r", sourceMessageSequenceNum: 1 } as const],
    ["skill-run", skillRun()],
  ])("%s", (_name, provenance) => {
    render(
      <AIProvenanceShell blockId="b1" title={long} provenance={provenance}>
        <div />
      </AIProvenanceShell>
    );
    const shell = screen.getByTestId("ai-provenance-shell");
    expect(shell.style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    expect(shell.style.width).toBe("100%");
    expect(screen.getByTestId("ai-provenance-title-bar").style.minWidth).toBe("0px");
    const title = screen.getByTestId("ai-provenance-title");
    expect(title.style.minWidth).toBe("0px");
    expect(title.style.overflow).toBe("hidden");
    expect(title.style.whiteSpace).toBe("nowrap");
  });
});
