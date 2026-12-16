/**
 * Sprint 9 — canvas-sync mapping tests.
 *
 * `blocksToNodes` is the narrow bridge between our CanvasBlock shape
 * and the ReactFlow Node shape. If it drops fields the node
 * components read (sourceIds → BlockSourcesBadge, locked →
 * draggable=false, parentId → group nesting, etc.) those features
 * silently break. These tests pin the mapping.
 */

import { describe, expect, it } from "vitest";
import type { CanvasBlock, CanvasConnection } from "@simplesurface/shared";
import { blocksToNodes, connectionsToEdges, nodeTypeToBlockType } from "../canvas-sync";

function block(overrides: Partial<CanvasBlock> = {}): CanvasBlock {
  const now = new Date().toISOString();
  return {
    id: "b1",
    type: "note",
    x: 100,
    y: 200,
    width: 240,
    height: 160,
    data: { type: "note", content: "", category: "insight", collapsed: false },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("blocksToNodes", () => {
  it("maps each block type to its ReactFlow node type", () => {
    const blocks: CanvasBlock[] = [
      block({
        id: "txt",
        type: "text",
        data: { type: "text", content: "" },
      }),
      block({
        id: "tbl",
        type: "table",
        data: { type: "table", columns: [], rows: [] },
      }),
      block({ id: "nt", type: "note" }),
      // Sprint 12.6 (D2.9): the file-block fixture was retired with
      // FileBlockNode. Files live in the sidebar only post-12.6.
      block({
        id: "g",
        type: "group",
        data: { type: "group", label: "Group", collapsed: false, childIds: [] },
      }),
      block({
        id: "rp",
        type: "researchPrompt",
        data: {
          type: "researchPrompt",
          prompt: "",
          status: "idle",
          resultBlockIds: [],
        },
      }),
    ];
    const nodes = blocksToNodes(blocks);
    expect(nodes.map((n) => n.type)).toEqual([
      "textBlock",
      "tableBlock",
      "noteBlock",
      // Sprint 12.6 (D2.9): "fileBlock" entry retired with FileBlockNode.
      "groupBlock",
      "researchPromptBlock",
    ]);
  });

  it("threads position (x/y), width, height, tags, and sourceIds into node.data", () => {
    const b = block({
      id: "b1",
      type: "text",
      data: { type: "text", content: "" },
      x: 42,
      y: 99,
      width: 300,
      height: 200,
      tags: ["draft"],
      sourceIds: ["s1", "s2"],
    });
    const [n] = blocksToNodes([b]);
    expect(n.id).toBe("b1");
    expect(n.position).toEqual({ x: 42, y: 99 });
    // ReactFlow consumes width via both data.* (for node internals)
    // and style.width (for layout); both must be present so
    // node components size correctly.
    expect((n.data as { width: number }).width).toBe(300);
    expect((n.data as { height: number }).height).toBe(200);
    expect((n.style as { width: number } | undefined)?.width).toBe(300);
    expect((n.style as { height: number } | undefined)?.height).toBe(200);
    expect((n.data as { tags: string[] }).tags).toEqual(["draft"]);
    expect((n.data as { sourceIds: string[] }).sourceIds).toEqual(["s1", "s2"]);
  });

  it("defaults sourceIds to [] when the block has none", () => {
    const b = block({ id: "b1" });
    const [n] = blocksToNodes([b]);
    expect((n.data as { sourceIds: string[] }).sourceIds).toEqual([]);
  });

  it("sets draggable=false when the block is locked", () => {
    const [unlocked] = blocksToNodes([block({ id: "u", locked: false })]);
    const [locked] = blocksToNodes([block({ id: "l", locked: true })]);
    expect(unlocked.draggable).toBe(true);
    expect(locked.draggable).toBe(false);
  });

  it("forwards parentId so group nesting works", () => {
    const [n] = blocksToNodes([block({ id: "b1", parentId: "grp-1" })]);
    expect(n.parentId).toBe("grp-1");
    expect(n.extent).toBe("parent");
    expect(n.expandParent).toBe(true);
    expect(n.zIndex).toBe(1);
  });

  it("orders parent groups before their children for React Flow nesting", () => {
    const nodes = blocksToNodes([
      block({ id: "child", parentId: "grp" }),
      block({
        id: "grp",
        type: "group",
        data: { type: "group", label: "G", collapsed: false, childIds: ["child"] },
      }),
    ]);
    expect(nodes.map((n) => n.id)).toEqual(["grp", "child"]);
    expect(nodes[0]?.zIndex).toBe(0);
    expect(nodes[1]?.extent).toBe("parent");
  });

  it("sizes resizable blocks to their stored height and lets the rest size to their content", () => {
    const table = (revealed: boolean) =>
      block({
        id: "t",
        type: "table",
        height: 280,
        data: { type: "table", title: "T", columns: [], rows: [], revealed },
      });
    const [note] = blocksToNodes([block({ id: "n" })]);
    const [fixedTable] = blocksToNodes([table(false)]);
    const [revealedTable] = blocksToNodes([table(true)]);
    const [grp] = blocksToNodes([
      block({
        id: "g",
        type: "group",
        data: { type: "group", label: "G", collapsed: true, childIds: [] },
      }),
    ]);
    // TR-11: a node drawn at its stored height is only right when the content fills it; notes and revealed tables
    // grow with their content, so a fixed node height would leave the content hanging below the frame.
    expect((note.style as { height?: number }).height).toBeUndefined();
    expect((fixedTable.style as { height: number }).height).toBe(280);
    expect((revealedTable.style as { height?: number }).height).toBeUndefined();
    expect((grp.style as { height: number }).height).toBe(44);
  });

  it("hides every descendant of a collapsed group, including nested descendants", () => {
    const nodes = blocksToNodes([
      block({
        id: "outer",
        type: "group",
        data: { type: "group", label: "Outer", collapsed: true, childIds: ["inner"] },
      }),
      block({
        id: "inner",
        type: "group",
        parentId: "outer",
        data: { type: "group", label: "Inner", collapsed: false, childIds: ["leaf"] },
      }),
      block({ id: "leaf", parentId: "inner" }),
      block({ id: "sibling" }),
    ]);

    expect(nodes.find((node) => node.id === "outer")?.hidden).toBe(false);
    expect(nodes.find((node) => node.id === "inner")?.hidden).toBe(true);
    expect(nodes.find((node) => node.id === "leaf")?.hidden).toBe(true);
    expect(nodes.find((node) => node.id === "sibling")?.hidden).toBe(false);
  });

  it("falls back to textBlock on an unknown block type (defense-in-depth)", () => {
    // Cast through unknown so the test expresses the "corrupt saved
    // state" scenario without TypeScript rejecting it.
    const b = block({ id: "x" });
    (b.data as unknown as { type: string }).type = "mysterious-kind";
    const [n] = blocksToNodes([b]);
    expect(n.type).toBe("textBlock");
  });

  it("attaches React Flow's per-node `dragHandle` selector to every node", () => {
    // Background: React Flow's drag filter walks UP the DOM from
    // `pointerdown.target` calling `closest('.nodrag')` — if any
    // ancestor matches, the drag is suppressed. BlockShell's
    // FloatingPanel root previously carried `nodrag`, so pointer-down
    // on the Grip (which lives INSIDE that panel) hit the nodrag
    // ancestor and the drag aborted. The fix opts in to xyflow's
    // positive-match `dragHandle`: with this set, drag-starts ONLY
    // originate from elements matching the selector, and the
    // nodrag-ancestor walk is neutralized. If the dragHandle disappears
    // from a node returned here, drag-on-Grip regresses.
    const blocks = [
      block({ id: "a", type: "text", data: { type: "text", content: "" } }),
      block({ id: "b", type: "note" }),
      block({
        id: "c",
        type: "group",
        data: { type: "group", label: "G", collapsed: false, childIds: [] },
      }),
    ];
    const nodes = blocksToNodes(blocks);
    for (const node of nodes) {
      expect(node.dragHandle).toBe(".block-shell-drag-handle");
    }
  });

  it("dragHandle is set even on locked blocks (locked just flips `draggable:false`)", () => {
    const [n] = blocksToNodes([block({ id: "l", locked: true })]);
    expect(n.dragHandle).toBe(".block-shell-drag-handle");
    expect(n.draggable).toBe(false);
  });
});

describe("connectionsToEdges", () => {
  it("maps fromBlockId/toBlockId to source/target and preserves label", () => {
    const conns: CanvasConnection[] = [
      { id: "c1", fromBlockId: "a", toBlockId: "b", label: "drives" },
    ];
    const [e] = connectionsToEdges(conns);
    expect(e.id).toBe("c1");
    expect(e.source).toBe("a");
    expect(e.target).toBe("b");
    expect(e.label).toBe("drives");
  });

  it("renders an empty-string label when the connection has none", () => {
    const [e] = connectionsToEdges([{ id: "c1", fromBlockId: "a", toBlockId: "b" }]);
    expect(e.label).toBe("");
  });
});

describe("nodeTypeToBlockType", () => {
  it("is the inverse of blocksToNodes's type mapping", () => {
    expect(nodeTypeToBlockType("textBlock")).toBe("text");
    expect(nodeTypeToBlockType("tableBlock")).toBe("table");
    expect(nodeTypeToBlockType("noteBlock")).toBe("note");
    expect(nodeTypeToBlockType("fileBlock")).toBe("file");
    expect(nodeTypeToBlockType("groupBlock")).toBe("group");
    expect(nodeTypeToBlockType("researchPromptBlock")).toBe("researchPrompt");
  });

  it("falls back to text on unknown", () => {
    expect(nodeTypeToBlockType("foo")).toBe("text");
  });
});
