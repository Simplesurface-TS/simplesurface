// @vitest-environment jsdom

/**
 * Sprint 38B — TextBlockNode render contract.
 *
 * Pins the V2 redesign behaviours:
 *   - Reading mode renders static prose; clicking it switches to edit
 *     mode and the editor mounts.
 *   - The Q4 contract: cursor lands at the click coord via Tiptap's
 *     `posAtCoords` + `setTextSelection`. We exercise the pure helper
 *     `placeCursorAtCoord` so the assertion doesn't depend on JSDOM
 *     layout (which doesn't compute screen coords).
 *   - Title row mounts above the editor with the Moe-suggested
 *     placeholder when title is undefined.
 *   - The shared <BlockCard> + <BlockHeader> primitives are wired in.
 *   - Caption renders as the new meta-row text style when present.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import type { CanvasBlock, TextBlockData } from "@simplesurface/shared";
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

import { TextBlockNode, placeCursorAtCoord } from "../text-block-node";

const NOW = new Date().toISOString();

beforeEach(() => {
  // BlockShell subscribes to a single block id via the canvas store;
  // seed the store so the shell finds the record.
  const block: CanvasBlock = {
    id: "txt-1",
    type: "text",
    x: 0,
    y: 0,
    width: 360,
    height: 120,
    data: { type: "text", content: "" },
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

function renderTextV2(blockData: TextBlockData, opts?: { selected?: boolean; locked?: boolean }) {
  // Sync the seeded block's data to the test's blockData so useBlock
  // returns matching content (otherwise the shell sees the empty
  // template seeded in beforeEach).
  useCanvasStore.setState((s) => ({
    blocks: s.blocks.map((b) =>
      b.id === "txt-1" ? { ...b, data: blockData, locked: opts?.locked ?? false } : b
    ),
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props: any = {
    id: "txt-1",
    selected: opts?.selected ?? false,
    data: { blockData, tags: [], locked: opts?.locked ?? false, width: 360, height: 120 },
  };
  return render(<TextBlockNode {...props} />);
}

describe("TextBlockNode — frame + header", () => {
  it("wraps content in a <BlockCard> with the block-card class", () => {
    renderTextV2({ type: "text", content: "<p>EV charging India</p>" });
    // The TextBlockNode mounts <BlockCard> with its own data-testid
    // override ("text-block-node"), but the block-card class still
    // applies (BlockCard always concatenates it).
    const card = screen.getByTestId("text-block-node");
    expect(card.className).toContain("block-card");
  });

  it("applies the block-selected class when selected", () => {
    renderTextV2({ type: "text", content: "<p>EV charging India</p>" }, { selected: true });
    const card = screen.getByTestId("text-block-node");
    expect(card.className).toContain("block-selected");
  });

  it("renders a BlockHeader with the title when set", () => {
    renderTextV2({ type: "text", content: "<p>...</p>", title: "EV charging India thesis" });
    // BlockHeader renders the title inside a button (when editable).
    const header = screen.getByTestId("block-header");
    expect(header.textContent).toContain("EV charging India thesis");
  });

  it("uses the Moe-suggested title as placeholder when title is undefined", () => {
    renderTextV2({
      type: "text",
      content: "<p>EV charging adoption in India hit a record in 2024.</p>",
    });
    const header = screen.getByTestId("block-header");
    // The suggestion is derived from the first sentence, ellipsis-trimmed.
    expect(header.textContent).toContain("EV charging adoption in India");
  });
});

describe("TextBlockNode — Phase 2 BlockShell migration", () => {
  it("wraps the card body in nodrag nopan so click events never start a drag", () => {
    renderTextV2({ type: "text", content: "<p>Hello</p>" });
    const card = screen.getByTestId("text-block-node");
    expect(card.className).toContain("nodrag");
    expect(card.className).toContain("nopan");
  });

  it("the Grip slot is the only drag handle (no nodrag on it)", () => {
    renderTextV2({ type: "text", content: "<p>Hello</p>" });
    const drag = screen.getByTestId("block-shell-slot-drag");
    expect(drag.className).not.toContain("nodrag");
  });

  it("double-click on static prose enters edit mode (P0.2 fallback)", () => {
    renderTextV2({ type: "text", content: "<p>Double click me</p>" });
    fireEvent.doubleClick(screen.getByTestId("text-block-static-prose"));
    const proseMirrors = document.querySelectorAll(".ProseMirror");
    expect(proseMirrors.length).toBeGreaterThan(0);
  });
});

describe("TextBlockNode — reading mode", () => {
  it("renders static prose by default (not the Tiptap editor)", () => {
    renderTextV2({ type: "text", content: "<p>Hello world</p>" });
    expect(screen.getByTestId("text-block-static-prose")).toBeTruthy();
    // Tiptap's EditorContent root carries `class="ProseMirror"`. The
    // V2 reading mode does NOT mount Tiptap — verify by absence.
    const proseMirrors = document.querySelectorAll(".ProseMirror");
    expect(proseMirrors.length).toBe(0);
  });

  it("renders an empty-state placeholder when content is blank", () => {
    renderTextV2({ type: "text", content: "" });
    expect(screen.getByTestId("text-block-empty-prose")).toBeTruthy();
  });

  it("switches into editing mode on click of the static prose", () => {
    renderTextV2({ type: "text", content: "<p>Click me to edit</p>" });
    const prose = screen.getByTestId("text-block-static-prose");
    fireEvent.click(prose);
    // After click, Tiptap is mounted — its EditorContent renders a div
    // with .ProseMirror.
    const proseMirrors = document.querySelectorAll(".ProseMirror");
    expect(proseMirrors.length).toBeGreaterThan(0);
  });
});

describe("TextBlockNode — P0 regression: editor must be EDITABLE after click", () => {
  // Pins the 2026-05-13 P0 regression: ".ProseMirror element mounting"
  // is not the same as "the user can actually type". Tiptap React's
  // useEditor hook preserves `editor.isEditable` across rerenders even
  // when the `editable` option changes (see EditorInstanceManager.onRender
  // forcing `editable: editor.isEditable` in setOptions). The editor is
  // created with editable=false (because `editing` starts false), so
  // without an explicit `tiptap.setEditable(true)` sync the static
  // prose -> Tiptap transition mounts a READ-ONLY editor: ProseMirror
  // renders, the .ProseMirror class is present, but contenteditable
  // stays "false" and keystrokes go nowhere.
  //
  // These tests pin the user-visible contract: after click, the
  // mounted ProseMirror is contenteditable="true".

  function getProseMirror(): HTMLElement | null {
    return document.querySelector<HTMLElement>(".ProseMirror");
  }

  it("ProseMirror is contenteditable=true after clicking static prose", () => {
    renderTextV2({ type: "text", content: "<p>Click me to edit</p>" });
    fireEvent.click(screen.getByTestId("text-block-static-prose"));
    const pm = getProseMirror();
    expect(pm).not.toBeNull();
    // The contract that broke. Without the setEditable sync this is
    // "false" — Tiptap mounts the read-only DOM.
    expect(pm?.getAttribute("contenteditable")).toBe("true");
  });

  it("ProseMirror is contenteditable=true after clicking the floating Edit slot", () => {
    renderTextV2({ type: "text", content: "<p>Edit-button me</p>" }, { selected: true });
    // The Edit slot in BlockShell's floating panel routes to
    // text-block-node's onEditSlot handler, which sets editing=true.
    // Same code path as the static-prose click, different surface —
    // the user-reported bug hit BOTH, so we pin both.
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    const pm = getProseMirror();
    expect(pm).not.toBeNull();
    expect(pm?.getAttribute("contenteditable")).toBe("true");
  });

  it("ProseMirror is contenteditable=true after clicking on the empty-state prose", () => {
    // Empty-state branch is a different element + handler chain. Same
    // editable-state-sync bug would bite there too.
    renderTextV2({ type: "text", content: "" });
    fireEvent.click(screen.getByTestId("text-block-empty-prose"));
    const pm = getProseMirror();
    expect(pm).not.toBeNull();
    expect(pm?.getAttribute("contenteditable")).toBe("true");
  });

  it("ProseMirror stays contenteditable=false when the block is locked", () => {
    // Negative case — locked text-blocks must NOT become editable on
    // click. Pins the locked-block contract alongside the regression.
    renderTextV2(
      { type: "text", content: "<p>Locked content</p>" },
      { locked: true, selected: true }
    );
    // Locked blocks render static prose with cursor: default; clicking
    // is wired through but the handler bails on `if (locked) return`.
    // Even if the click reached the editing-toggle, the editable sync
    // gates on `!locked && editing` so the editor stays read-only.
    fireEvent.click(screen.getByTestId("text-block-static-prose"));
    const pm = getProseMirror();
    // Reading mode persists — no editor mount expected.
    if (pm) {
      expect(pm.getAttribute("contenteditable")).toBe("false");
    } else {
      // Acceptable outcome: Tiptap simply wasn't promoted past static
      // prose because the handler bailed. Either branch is correct
      // contract for locked blocks.
      expect(screen.getByTestId("text-block-static-prose")).toBeTruthy();
    }
  });
});

describe("TextBlockNode — a shared block's words, live", () => {
  const { updateBlock: realUpdateBlock, saveSharedNow: realSaveSharedNow } =
    useCanvasStore.getState();
  afterEach(() => {
    useCanvasStore.setState({ updateBlock: realUpdateBlock, saveSharedNow: realSaveSharedNow });
  });

  /** The live Tiptap editor behind the mounted ProseMirror (Tiptap hangs it on the view's DOM). */
  function editorOf(): Editor {
    const pm = document.querySelector(".ProseMirror") as (HTMLElement & { editor?: Editor }) | null;
    if (!pm?.editor) throw new Error("no editor mounted");
    return pm.editor;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props = (content: string): any => ({
    id: "txt-1",
    selected: false,
    data: {
      blockData: { type: "text", content },
      tags: [],
      locked: false,
      width: 360,
      height: 120,
    },
  });

  it("a change that leaves the words as they were sends nothing; a real one sends once", () => {
    const updateBlock = vi.fn();
    useCanvasStore.setState({ updateBlock });
    renderTextV2({ type: "text", content: "<p>Same words</p>" });
    fireEvent.click(screen.getByTestId("text-block-static-prose"));
    const editor = editorOf();

    editor.commands.setContent("<p>Same words</p>");
    expect(updateBlock).not.toHaveBeenCalled();

    editor.commands.insertContentAt(editor.state.doc.content.size - 1, "!");
    expect(updateBlock).toHaveBeenCalledTimes(1);
    expect(updateBlock.mock.calls[0]![1].data.content).toBe("<p>Same words!</p>");
  });

  it("a change arriving while I type never replaces my words or moves my cursor", () => {
    const { rerender } = renderTextV2({ type: "text", content: "<p>Mine</p>" });
    fireEvent.click(screen.getByTestId("text-block-static-prose"));
    const editor = editorOf();
    editor.commands.setTextSelection(3);

    rerender(<TextBlockNode {...props("<p>From another tab</p>")} />);

    expect(editor.getHTML()).toBe("<p>Mine</p>");
    expect(editor.state.selection.from).toBe(3);
  });

  it("a change arriving while nobody types shows, and is not sent back as an edit", () => {
    const updateBlock = vi.fn();
    useCanvasStore.setState({ updateBlock });
    const { rerender } = renderTextV2({ type: "text", content: "<p>Before</p>" });
    fireEvent.click(screen.getByTestId("text-block-static-prose"));
    const editor = editorOf();
    fireEvent.blur(editor.view.dom);

    rerender(<TextBlockNode {...props("<p>After, by the author</p>")} />);

    expect(editor.getHTML()).toBe("<p>After, by the author</p>");
    expect(updateBlock).not.toHaveBeenCalled();
  });

  it("leaving the editor asks the store to save my shared block now", () => {
    const saveSharedNow = vi.fn();
    useCanvasStore.setState({ saveSharedNow });
    renderTextV2({ type: "text", content: "<p>Last words</p>" });
    fireEvent.click(screen.getByTestId("text-block-static-prose"));
    fireEvent.blur(editorOf().view.dom);
    expect(saveSharedNow).toHaveBeenCalledWith("txt-1");
  });
});

describe("TextBlockNode — Q4 cursor placement contract", () => {
  it("placeCursorAtCoord with null coord falls back to start (NOT end)", () => {
    const focus = vi.fn().mockReturnValue(true);
    const setTextSelection = vi.fn().mockReturnValue(true);
    // Simulate Tiptap editor surface for the contract test. The fake
    // editor records what commands were called.
    const fakeEditor = {
      view: { posAtCoords: vi.fn() },
      commands: {
        focus: (where?: unknown) => {
          focus(where);
          return true;
        },
        setTextSelection: (pos: number) => {
          setTextSelection(pos);
          return true;
        },
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    placeCursorAtCoord(fakeEditor, null);
    expect(focus).toHaveBeenCalledWith("start");
    expect(setTextSelection).not.toHaveBeenCalled();
  });

  it("placeCursorAtCoord uses posAtCoords to set the cursor when coord resolves", () => {
    const focus = vi.fn().mockReturnValue(true);
    const setTextSelection = vi.fn().mockReturnValue(true);
    const posAtCoords = vi.fn().mockReturnValue({ pos: 17, inside: 1 });
    const fakeEditor = {
      view: { posAtCoords },
      commands: {
        focus: (where?: unknown) => {
          focus(where);
          return true;
        },
        setTextSelection: (pos: number) => {
          setTextSelection(pos);
          return true;
        },
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    placeCursorAtCoord(fakeEditor, { x: 50, y: 30 });
    expect(posAtCoords).toHaveBeenCalledWith({ left: 50, top: 30 });
    expect(setTextSelection).toHaveBeenCalledWith(17);
    expect(focus).toHaveBeenCalled();
    // Critical: focus was NOT called with "end" — that would be the
    // win-evaporates path the locked spec calls out.
    expect(focus).not.toHaveBeenCalledWith("end");
  });

  it("placeCursorAtCoord falls back to start when posAtCoords returns null", () => {
    const focus = vi.fn().mockReturnValue(true);
    const setTextSelection = vi.fn().mockReturnValue(true);
    const fakeEditor = {
      view: { posAtCoords: vi.fn().mockReturnValue(null) },
      commands: {
        focus: (where?: unknown) => {
          focus(where);
          return true;
        },
        setTextSelection: (pos: number) => {
          setTextSelection(pos);
          return true;
        },
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    placeCursorAtCoord(fakeEditor, { x: 999, y: 999 });
    expect(focus).toHaveBeenCalledWith("start");
    expect(setTextSelection).not.toHaveBeenCalled();
  });
});

describe("TextBlockNode — caption", () => {
  it("renders the caption with the new meta-row class when present", () => {
    renderTextV2({ type: "text", content: "<p>Hi</p>", caption: "Page 3 · acme-10k.pdf" });
    const cap = screen.getByTestId("text-block-caption");
    expect(cap.textContent).toBe("Page 3 · acme-10k.pdf");
    expect(cap.className).toContain("text-block-meta");
  });

  it("does not render a caption element when caption is absent", () => {
    renderTextV2({ type: "text", content: "<p>Hi</p>" });
    expect(screen.queryByTestId("text-block-caption")).toBeNull();
  });
});

describe("TextBlockNode — Sprint 39A aiProvenance", () => {
  const NOW = "2026-05-08T12:00:00.000Z";
  const PROV: TextBlockData["aiProvenance"] = {
    skillRunId: "11111111-2222-3333-4444-555555555555",
    skillName: "research",
    title: "EV charging — India brief",
    costUsd: 0.04,
    durationMs: 1200,
    modelId: "claude-sonnet-4-6",
    completedAt: NOW,
  };

  it("wraps content in <AIProvenanceShell> when aiProvenance is present", () => {
    renderTextV2({
      type: "text",
      content: "<p>Generated thesis</p>",
      title: "Should-be-hidden",
      aiProvenance: PROV,
    });
    // Shell mounts its own title bar with the provenance title.
    expect(screen.getByTestId("ai-provenance-shell")).toBeTruthy();
    expect(screen.getByTestId("ai-provenance-title").textContent).toBe("EV charging — India brief");
  });

  it("suppresses the in-block BlockHeader when wrapped (title-stutter fix)", () => {
    renderTextV2({
      type: "text",
      content: "<p>Generated thesis</p>",
      title: "Should-be-hidden",
      aiProvenance: PROV,
    });
    // The shell's title is the only title — the inner BlockHeader
    // must NOT render or it would stutter.
    expect(screen.queryByTestId("block-header")).toBeNull();
  });

  it("renders the BlockHeader (and no shell) when aiProvenance is absent", () => {
    renderTextV2({
      type: "text",
      content: "<p>Hi</p>",
      title: "Analyst-set title",
    });
    expect(screen.queryByTestId("ai-provenance-shell")).toBeNull();
    expect(screen.getByTestId("block-header").textContent).toContain("Analyst-set title");
  });
});

// An answer put on the canvas from the chat: Moe's answer block, its header said once.
describe("TextBlockNode — a Moe answer block", () => {
  const ANSWER = {
    type: "text",
    content: "<p>Acme leads the market.</p>",
    title: "Who leads the market?",
    sessionId: "r1",
    sourceMessageSequenceNum: 2,
  } as TextBlockData;

  it("has one header — Moe, the question, Find in chat — and no second Moe tag over it", () => {
    renderTextV2(ANSWER);
    const bars = screen.getAllByTestId("ai-provenance-title-bar");
    expect(bars).toHaveLength(1);
    expect(screen.getByTestId("ai-provenance-title").textContent).toBe("Who leads the market?");
    expect(screen.getByTestId("ai-provenance-ask-moe")).toBeTruthy();
    // The block shell's own "Moe" chip would sit on top of the header's Moe label.
    expect(screen.queryByTestId("block-moe-chip")).toBeNull();
    expect(screen.getAllByText("Moe", { exact: true })).toHaveLength(1);
  });

  it("keeps the small Moe chip on a Moe block that has no header to say it", () => {
    const { sourceMessageSequenceNum: _seq, ...noHeader } = ANSWER;
    renderTextV2(noHeader as TextBlockData);
    expect(screen.queryByTestId("ai-provenance-title-bar")).toBeNull();
    expect(screen.getByTestId("block-moe-chip")).toBeTruthy();
  });
});

// Sprint M3-B (B1) — a link rendered inside the static-HTML prose (a
// Moe-converted `[label](url)` citation, or a user-typed Tiptap link)
// opens the Sources panel instead of a new tab or click-to-edit.
describe("TextBlockNode — Sprint M3-B (B1): links open the Sources panel", () => {
  it("clicking a link opens the Sources panel instead of entering edit mode", () => {
    renderTextV2({
      type: "text",
      content: '<p>See <a href="https://example.com/report">the report</a>.</p>',
    });
    const link = screen.getByRole("link", { name: "the report" });
    fireEvent.click(link);
    expect(openSourceInPaneMock).toHaveBeenCalledWith("https://example.com/report");
    // Edit mode must NOT engage — no ProseMirror mount.
    expect(document.querySelectorAll(".ProseMirror").length).toBe(0);
  });

  it("clicking prose text (not a link) still enters edit mode as before", () => {
    renderTextV2({
      type: "text",
      content: '<p>See <a href="https://example.com/report">the report</a> for detail.</p>',
    });
    fireEvent.click(screen.getByTestId("text-block-static-prose"));
    expect(openSourceInPaneMock).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".ProseMirror").length).toBeGreaterThan(0);
  });

  it("a Moe-spawned [label](url) citation renders as a real, clickable anchor", () => {
    // Mirrors what canvas-block-spawn-handler.ts's textToTiptapHtml now
    // produces for a spawned text block containing a markdown citation.
    renderTextV2({
      type: "text",
      content:
        '<p>Revenue grew 20% <a href="https://example.com/10k" target="_blank" rel="noopener noreferrer" class="underline text-accent-amber-dark">[1]</a> last year.</p>',
    });
    const link = screen.getByRole("link", { name: "[1]" });
    fireEvent.click(link);
    expect(openSourceInPaneMock).toHaveBeenCalledWith("https://example.com/10k");
  });
});
