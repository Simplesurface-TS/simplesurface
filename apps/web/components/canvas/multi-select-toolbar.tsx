"use client";

import {
  AlignStartVertical,
  AlignCenterVertical,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignEndHorizontal,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
  Group,
  Trash2,
} from "lucide-react";
import type { Node } from "@xyflow/react";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCanvasHistory } from "@/lib/use-canvas-history";
import { tidyPositions, type TidyLayout } from "@/lib/canvas-tidy";
import { toast } from "@simplesurface/ui";
import { MoeIcon } from "@/components/icons/moe-icon";
import type { CanvasBlock, GroupBlockData } from "@simplesurface/shared";
import { FOCUS_CANVAS_ASK_EVENT } from "./canvas-ask-box";

interface MultiSelectToolbarProps {
  selectedNodes: Node[];
  onUpdatePositions: (updates: Array<{ id: string; x: number; y: number }>) => void;
  /**
   * Inc 8.3 — deletion is owned by the parent (canvas-area) so the
   * multi-block trash button shares the SAME confirm dialog + undo
   * path as keyboard Delete. The toolbar just reports which blocks to
   * delete; the parent runs the ≥2-block confirm then deleteBlocks.
   */
  onRequestDelete: (ids: string[]) => void;
}

export function MultiSelectToolbar({
  selectedNodes,
  onUpdatePositions,
  onRequestDelete,
}: MultiSelectToolbarProps) {
  const setBlocks = useCanvasStore((s) => s.setBlocks);
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  const blocks = useCanvasStore((s) => s.blocks);
  const { takeSnapshot, undo } = useCanvasHistory();

  if (selectedNodes.length < 2) return null;

  // Calculate bounding box of selection
  const blockById = new Map(blocks.map((block) => [block.id, block]));
  const selectedIdSet = new Set(selectedNodes.map((node) => node.id));
  const selectedRootNodes = selectedNodes.filter((node) => {
    let parentId = blockById.get(node.id)?.parentId;
    const visited = new Set<string>();
    while (parentId && !visited.has(parentId)) {
      if (selectedIdSet.has(parentId)) return false;
      visited.add(parentId);
      parentId = blockById.get(parentId)?.parentId;
    }
    return true;
  });
  const positions = selectedNodes.map((node) => {
    const block = blockById.get(node.id);
    const position = block ? getBlockAbsolutePosition(block, blockById) : node.position;
    return {
      x: position.x,
      y: position.y,
      w: block?.width ?? (node.style?.width as number) ?? 300,
      h: block?.height ?? (node.style?.height as number) ?? 150,
    };
  });
  const minX = Math.min(...positions.map((p) => p.x));
  const minY = Math.min(...positions.map((p) => p.y));
  const maxX = Math.max(...positions.map((p) => p.x + p.w));
  const maxY = Math.max(...positions.map((p) => p.y + p.h));
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  const align = (dir: string) => {
    const updates: Array<{ id: string; x: number; y: number }> = [];
    takeSnapshot();
    for (const node of selectedNodes) {
      const block = blockById.get(node.id);
      if (!block) continue;
      const absolutePosition = getBlockAbsolutePosition(block, blockById);
      const parentPosition = block.parentId
        ? getBlockAbsolutePosition(blockById.get(block.parentId), blockById)
        : { x: 0, y: 0 };
      const w = block.width;
      const h = block.height;
      let absoluteX = absolutePosition.x;
      let absoluteY = absolutePosition.y;
      switch (dir) {
        case "left":
          absoluteX = minX;
          break;
        case "centerH":
          absoluteX = centerX - w / 2;
          break;
        case "right":
          absoluteX = maxX - w;
          break;
        case "top":
          absoluteY = minY;
          break;
        case "centerV":
          absoluteY = centerY - h / 2;
          break;
        case "bottom":
          absoluteY = maxY - h;
          break;
      }
      const x = Math.round(absoluteX - parentPosition.x);
      const y = Math.round(absoluteY - parentPosition.y);
      updates.push({ id: node.id, x, y });
      updateBlock(node.id, { x, y });
    }
    onUpdatePositions(updates);
  };

  /** C3 — one click lines the selection up into a row or a column; one Undo puts it back. No model call. */
  const tidy = (layout: TidyLayout) => {
    const rects = selectedRootNodes
      .map((node) => blockById.get(node.id))
      .filter((block): block is CanvasBlock => Boolean(block))
      .map((block) => ({
        id: block.id,
        ...getBlockAbsolutePosition(block, blockById),
        width: block.width,
        height: block.height,
      }));
    if (rects.length < 2) return;
    takeSnapshot();
    const updates = tidyPositions(rects, layout).map(({ id, x, y }) => {
      const parentId = blockById.get(id)?.parentId;
      const parent = parentId
        ? getBlockAbsolutePosition(blockById.get(parentId), blockById)
        : { x: 0, y: 0 };
      const at = { id, x: x - parent.x, y: y - parent.y };
      updateBlock(id, { x: at.x, y: at.y });
      return at;
    });
    onUpdatePositions(updates);
    toast(`Lined up ${updates.length} blocks`, {
      action: { label: "Undo", onClick: () => undo() },
    });
  };

  const handleGroup = () => {
    if (selectedRootNodes.length < 2) return;
    const groupId = crypto.randomUUID();
    const now = new Date().toISOString();
    const padding = 20;
    const headerHeight = 44;
    const selectedIds = selectedRootNodes.map((node) => node.id);
    const groupedIdSet = new Set(selectedIds);
    const selectedBlocks = selectedIds
      .map((id) => blockById.get(id))
      .filter((block): block is CanvasBlock => Boolean(block));
    const rootPositions = selectedBlocks.map((block) => {
      const position = getBlockAbsolutePosition(block, blockById);
      return { block, ...position };
    });
    const rootMinX = Math.min(...rootPositions.map((item) => item.x));
    const rootMinY = Math.min(...rootPositions.map((item) => item.y));
    const rootMaxX = Math.max(...rootPositions.map((item) => item.x + item.block.width));
    const rootMaxY = Math.max(...rootPositions.map((item) => item.y + item.block.height));
    const parentIds = new Set(selectedBlocks.map((block) => block.parentId ?? null));
    const commonParentId = parentIds.size === 1 ? selectedBlocks[0]?.parentId : undefined;
    const parentAbsolutePosition = commonParentId
      ? getBlockAbsolutePosition(blockById.get(commonParentId), blockById)
      : { x: 0, y: 0 };
    const groupAbsoluteX = rootMinX - padding;
    const groupAbsoluteY = rootMinY - padding - headerHeight;

    const groupBlock: CanvasBlock = {
      id: groupId,
      type: "group",
      x: Math.round(groupAbsoluteX - parentAbsolutePosition.x),
      y: Math.round(groupAbsoluteY - parentAbsolutePosition.y),
      width: rootMaxX - rootMinX + padding * 2,
      height: rootMaxY - rootMinY + padding * 2 + headerHeight,
      data: {
        type: "group",
        label: "Group",
        collapsed: false,
        childIds: selectedIds,
      } as GroupBlockData,
      parentId: commonParentId,
      tags: [],
      locked: false,
      createdAt: now,
      updatedAt: now,
    };

    const currentBlocks = useCanvasStore.getState().blocks;
    const firstSelectedIndex = currentBlocks.findIndex((block) => groupedIdSet.has(block.id));
    const groupedBlocks = currentBlocks.map((block) => {
      if (
        block.data.type === "group" &&
        selectedBlocks.some((child) => child.parentId === block.id)
      ) {
        const remainingChildIds = block.data.childIds.filter((id) => !groupedIdSet.has(id));
        const childIds =
          block.id === commonParentId ? [...remainingChildIds, groupId] : remainingChildIds;
        return { ...block, data: { ...block.data, childIds }, updatedAt: now };
      }
      if (!groupedIdSet.has(block.id)) return block;
      const absolutePosition = getBlockAbsolutePosition(block, blockById);
      return {
        ...block,
        parentId: groupId,
        x: Math.round(absolutePosition.x - groupAbsoluteX),
        y: Math.round(absolutePosition.y - groupAbsoluteY),
        updatedAt: now,
      };
    });
    const insertAt = firstSelectedIndex >= 0 ? firstSelectedIndex : groupedBlocks.length;
    takeSnapshot();
    setBlocks([...groupedBlocks.slice(0, insertAt), groupBlock, ...groupedBlocks.slice(insertAt)]);
  };

  const handleDelete = () => {
    // Hand the selection to the parent, which runs the ≥2-block
    // confirm and then the shared deleteBlocks path (one snapshot +
    // one "Deleted N blocks — Undo" toast).
    onRequestDelete(selectedNodes.map((n) => n.id));
  };

  /** C3 — the Moe button points at the "Ask Moe" box beside the selection: the box takes the focus. */
  const handleAskMoe = () => window.dispatchEvent(new Event(FOCUS_CANVAS_ASK_EVENT));

  const btnStyle: React.CSSProperties = {
    width: 28,
    height: 28,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    border: "none",
    background: "transparent",
    cursor: "pointer",
    borderRadius: 4,
    color: "var(--color-ink-medium)",
  };

  return (
    <div
      style={{
        background: "var(--color-block-bg)",
        border: "1px solid var(--color-block-border)",
        borderRadius: 4,
        padding: 4,
        display: "flex",
        alignItems: "center",
        gap: 2,
        boxShadow: "var(--shadow-elevation-2)",
      }}
    >
      <button
        style={btnStyle}
        onClick={() => align("left")}
        title="Align left"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <AlignStartVertical size={14} />
      </button>
      <button
        style={btnStyle}
        onClick={() => align("centerH")}
        title="Align center (horizontal)"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <AlignCenterVertical size={14} />
      </button>
      <button
        style={btnStyle}
        onClick={() => align("right")}
        title="Align right"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <AlignEndVertical size={14} />
      </button>
      <div
        style={{ width: 1, height: 18, background: "var(--color-block-divider)", margin: "0 2px" }}
      />
      <button
        style={btnStyle}
        onClick={() => align("top")}
        title="Align top"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <AlignStartHorizontal size={14} />
      </button>
      <button
        style={btnStyle}
        onClick={() => align("centerV")}
        title="Align center (vertical)"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <AlignCenterHorizontal size={14} />
      </button>
      <button
        style={btnStyle}
        onClick={() => align("bottom")}
        title="Align bottom"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <AlignEndHorizontal size={14} />
      </button>
      <div
        style={{ width: 1, height: 18, background: "var(--color-block-divider)", margin: "0 2px" }}
      />
      <button
        style={btnStyle}
        onClick={() => tidy("row")}
        title="Tidy into a row"
        aria-label="Tidy into a row"
        data-testid="multi-select-tidy-row"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <AlignHorizontalDistributeCenter size={14} />
      </button>
      <button
        style={btnStyle}
        onClick={() => tidy("column")}
        title="Tidy into a column"
        aria-label="Tidy into a column"
        data-testid="multi-select-tidy-column"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <AlignVerticalDistributeCenter size={14} />
      </button>
      <div
        style={{ width: 1, height: 18, background: "var(--color-block-divider)", margin: "0 2px" }}
      />
      {/* C3 — takes the analyst to the "Ask Moe" box beside the selection. */}
      <button
        style={btnStyle}
        onClick={handleAskMoe}
        title={`Ask Moe about ${selectedNodes.length} blocks`}
        aria-label={`Ask Moe about ${selectedNodes.length} blocks`}
        data-testid="multi-select-ask-moe"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <MoeIcon size={14} />
      </button>
      <button
        style={btnStyle}
        onClick={handleGroup}
        title="Group blocks"
        aria-label="Group blocks"
        data-testid="multi-select-group"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <Group size={14} />
      </button>
      <button
        style={{ ...btnStyle, color: "var(--color-semantic-error)" }}
        onClick={handleDelete}
        title="Delete"
        aria-label={`Delete ${selectedNodes.length} blocks`}
        data-testid="multi-select-delete"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-delete-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

function getBlockAbsolutePosition(
  block: CanvasBlock | undefined,
  blockById: Map<string, CanvasBlock>
): { x: number; y: number } {
  if (!block) return { x: 0, y: 0 };

  let x = block.x;
  let y = block.y;
  let parentId = block.parentId;
  const visited = new Set<string>();
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = blockById.get(parentId);
    if (!parent) break;
    x += parent.x;
    y += parent.y;
    parentId = parent.parentId;
  }
  return { x, y };
}
