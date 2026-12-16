// @vitest-environment jsdom

/**
 * C3 — the "Ask Moe" box beside the selection, on the real canvas (CanvasArea + React Flow): it opens when blocks are
 * selected, says how many, sends the ask with every selected block, shows a plan before changing more than one block,
 * and a draft carries Keep / Edit / Discard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { blockHash, type CanvasBlock, type NoteBlockData } from "@simplesurface/shared";

const runs: Array<Record<string, (...args: never[]) => void> & Record<string, unknown>> = [];
vi.mock("@/lib/moe-run", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runMoe: vi.fn((opts: Record<string, (...args: never[]) => void> & Record<string, unknown>) => {
    runs.push(opts);
    return () => {};
  }),
}));

import { CanvasArea } from "@/components/workspace/canvas-area";
import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useCanvasAsk } from "@/lib/canvas-ask";
import { useMoeCanvasChanges } from "@/lib/moe-canvas-changes";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const NOW = "2026-10-28T00:00:00.000Z";
const note = (id: string, x: number, title: string, over: Partial<CanvasBlock> = {}): CanvasBlock =>
  ({
    id,
    type: "note",
    x,
    y: 100,
    width: 300,
    height: 140,
    data: {
      type: "note",
      content: `A long note on ${title}.`,
      category: "insight",
      collapsed: false,
      title,
    },
    tags: [],
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  }) as CanvasBlock;

function renderCanvas(blocks: CanvasBlock[]) {
  useCanvasStore.setState({
    workspaceId: null,
    blocks,
    connections: [],
    pendingFocusBlockId: null,
    deletedBlockIds: [],
  });
  return render(
    <ReactFlowProvider>
      <CanvasArea workspaceName="Test WS" workspaceId="ws-1" />
    </ReactFlowProvider>
  );
}

/** Selects blocks through React Flow's own click path; Shift held adds to the selection (the canvas's setting). */
function select(...ids: string[]) {
  ids.forEach((id, i) => {
    if (i > 0) fireEvent.keyDown(document, { key: "Shift", code: "ShiftLeft", shiftKey: true });
    fireEvent.click(screen.getByTestId(`rf__node-${id}`), { shiftKey: i > 0 });
    if (i > 0) fireEvent.keyUp(document, { key: "Shift", code: "ShiftLeft" });
  });
}

const run = () => runs[runs.length - 1]!;

/** Opens the box from the selected block's Moe chip, and gives back its input. */
async function openAsk(placeholder: string) {
  fireEvent.click(await screen.findByTestId("canvas-ask-chip"));
  return screen.findByPlaceholderText(placeholder);
}

beforeEach(() => {
  runs.length = 0;
  Element.prototype.scrollIntoView = vi.fn();
  useCanvasAsk.setState({ ask: null });
  useMoeCanvasChanges.setState({ batches: {} });
  useWorkspaceStore.setState({
    fullScreenEditor: false,
    canvasVisible: true,
    docPanelOpen: false,
    moePanelOpen: false,
  });
});

afterEach(() => {
  cleanup();
  useCanvasStore.setState({ blocks: [], connections: [], pendingFocusBlockId: null });
});

describe("the Ask Moe box beside the selection", () => {
  it("opens beside the selected blocks and says how many it is about", async () => {
    renderCanvas([note("a", 0, "pricing"), note("b", 400, "risks"), note("c", 800, "hiring")]);
    expect(screen.queryByTestId("canvas-ask-box")).toBeNull();
    select("a");
    expect(await openAsk("Ask Moe about 1 block")).toBeTruthy();
    select("a", "b");
    expect(await openAsk("Ask Moe about 2 blocks")).toBeTruthy();
  });

  // Live, 17 Nov — the box no longer opens under every block clicked: a small Moe chip shows on the selection.
  it("a selected block shows only a small Moe chip until it is asked for", async () => {
    renderCanvas([note("a", 0, "pricing"), note("b", 400, "risks")]);
    select("a");
    const chip = await screen.findByTestId("canvas-ask-chip");
    expect(chip.getAttribute("aria-label")).toBe("Ask Moe about 1 block");
    expect(screen.queryByTestId("canvas-ask-box")).toBeNull();
    expect(screen.queryByTestId("canvas-ask-input")).toBeNull();

    fireEvent.click(chip);
    const input = await screen.findByTestId("canvas-ask-input");
    await waitFor(() => expect(document.activeElement).toBe(input));

    // Escape on an empty box gives the chip back.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(await screen.findByTestId("canvas-ask-chip")).toBeTruthy();
    // Another selection starts with the chip again.
    fireEvent.click(screen.getByTestId("canvas-ask-chip"));
    await screen.findByTestId("canvas-ask-input");
    select("b");
    expect(await screen.findByTestId("canvas-ask-chip")).toBeTruthy();
  });

  it('"/" on the canvas opens the box for the selection, and is not typed into it', async () => {
    renderCanvas([note("a", 0, "pricing")]);
    select("a");
    await screen.findByTestId("canvas-ask-chip");
    const slash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(slash);
    });
    expect(slash.defaultPrevented).toBe(true);
    const input = (await screen.findByTestId("canvas-ask-input")) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value).toBe("");
  });

  it('"/" with nothing selected does nothing', async () => {
    renderCanvas([note("a", 0, "pricing")]);
    const slash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(slash);
    });
    expect(slash.defaultPrevented).toBe(false);
    expect(screen.queryByTestId("canvas-ask-input")).toBeNull();
  });

  it("sends the question with every selected block", async () => {
    renderCanvas([note("a", 0, "pricing"), note("b", 400, "risks"), note("c", 800, "hiring")]);
    select("a", "b", "c");
    const input = await openAsk("Ask Moe about 3 blocks");
    fireEvent.change(input, { target: { value: "compare these" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(run()).toMatchObject({
      prompt: "compare these",
      canvasAsk: { blockIds: ["a", "b", "c"] },
    });
    expect(await screen.findByText("Moe is working on it…")).toBeTruthy();
  });

  it("shows the plan first when Moe would change two blocks, and changes them on Go ahead", async () => {
    renderCanvas([note("a", 0, "pricing"), note("b", 400, "risks")]);
    select("a", "b");
    const input = await openAsk("Ask Moe about 2 blocks");
    fireEvent.change(input, { target: { value: "shorten both" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(runs).toHaveLength(1));
    const hash = (id: string) =>
      blockHash(useCanvasStore.getState().blocks.find((b) => b.id === id)!);
    act(() => {
      for (const id of ["a", "b"])
        run().onCanvasBlockChanged!({
          blockId: id,
          action: "edit",
          blockType: "note",
          expectHash: hash(id),
          content: { text: "Short." },
          sessionId: "run-1",
          sourceMessageSequenceNum: 2,
        } as never);
      run().onRunCompleted!({} as never);
    });
    expect(screen.getByTestId("canvas-ask-plan").textContent).toContain(
      "Moe will: rewrite “pricing”, rewrite “risks”."
    );
    const contents = () =>
      useCanvasStore.getState().blocks.map((b) => (b.data as NoteBlockData).content);
    expect(contents()).toEqual(["A long note on pricing.", "A long note on risks."]);

    fireEvent.click(screen.getByTestId("canvas-ask-plan-approve"));
    expect(contents()).toEqual(["Short.", "Short."]);
    // The usual Keep / Undo line, counted in blocks.
    expect(screen.getByTestId("moe-canvas-changes-undo").textContent).toBe("Undo Moe's 2 changes");
  });
});

describe("a draft on the canvas", () => {
  const draft = () =>
    note("d", 400, "comparison", {
      data: {
        type: "note",
        content: "Pricing leads.",
        category: "insight",
        collapsed: false,
        title: "comparison",
        sessionId: "run-1",
      } as NoteBlockData,
      ask: { by: "user-7", draft: true },
    });

  it("Keep keeps it, and still records who asked", () => {
    renderCanvas([note("a", 0, "pricing"), draft()]);
    fireEvent.click(screen.getByTestId("block-draft-keep"));
    expect(useCanvasStore.getState().blocks.find((b) => b.id === "d")!.ask).toEqual({
      by: "user-7",
    });
    expect(screen.queryByTestId("block-draft-bar")).toBeNull();
  });

  it("Discard removes it for good (a reload does not bring it back)", () => {
    renderCanvas([note("a", 0, "pricing"), draft()]);
    fireEvent.click(screen.getByTestId("block-draft-discard"));
    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual(["a"]);
    expect(useCanvasStore.getState().deletedBlockIds).toContain("d");
  });

  it("Edit opens it for editing before keeping", async () => {
    renderCanvas([note("a", 0, "pricing"), draft()]);
    fireEvent.click(screen.getByTestId("block-draft-edit"));
    // Still a draft: the analyst keeps it when done.
    expect(screen.getByTestId("block-draft-bar")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByTestId("rf__node-d").querySelector("textarea, [contenteditable='true']")
      ).not.toBeNull()
    );
  });
});
