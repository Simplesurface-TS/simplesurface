"use client";

/**
 * Group block — Phase 3 (BlockShell migration).
 *
 * Spec ref: `docs/CANVAS_BLOCK_SHELL_SPEC.md` §§ 2, 5; audit §1.6.
 *
 * Phase 3 wraps the group node in BlockShell so the canvas finally has
 * a first-class "Ask Moe" affordance for groups (audit §1.6 gap). The
 * group body keeps its label row + chevron, just minus the bespoke
 * drag region: pointer-down anywhere inside the body now resolves to a
 * selection click, while the Grip slot is the only drag entry.
 *
 * Floating panel: drag / expand / Moe / delete — no per-block extras
 * (the body's label edit is its own affordance).
 */

import { memo, useState, useCallback, useEffect, useMemo, useRef, type CSSProperties } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { InteractiveRow } from "@simplesurface/ui";
import type { GroupBlockData, BlockTag } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { TagPills, LockIndicator } from "./shared";
import { BlockShell } from "./_block-shared/block-shell";

interface GroupBlockNodeData {
  blockData: GroupBlockData;
  tags: BlockTag[];
  locked: boolean;
  width: number;
  height: number;
  [key: string]: unknown;
}

export const GroupBlockNode = memo(function GroupBlockNode({ id, data, selected }: NodeProps) {
  const { blockData, tags, locked, width, height } = data as GroupBlockNodeData;
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  // Subscribe to the full block list and derive the children locally
  // — zustand's default equality is reference, so a selector that
  // returns `.filter(...)` mints a new array every tick and forces
  // an infinite re-render. The full-list subscription is the same
  // shape the canvas-store useSyncExternalStore expects.
  const allBlocks = useCanvasStore((s) => s.blocks);
  const children = useMemo(() => allBlocks.filter((b) => b.parentId === id), [allBlocks, id]);
  const [isEditingLabel, setIsEditingLabel] = useState(false);
  const labelInputRef = useRef<HTMLInputElement>(null);

  const { label, collapsed } = blockData;
  const childCount = children.length;

  // Programmatic focus replaces autoFocus (avoids a11y warning;
  // screen readers announce the field only when it actually mounts).
  useEffect(() => {
    if (isEditingLabel) {
      requestAnimationFrame(() => labelInputRef.current?.focus());
    }
  }, [isEditingLabel]);

  const handleToggleCollapse = useCallback(() => {
    updateBlock(id, {
      data: { ...blockData, collapsed: !collapsed },
    });
  }, [id, blockData, collapsed, updateBlock]);

  const handleLabelChange = useCallback(
    (newLabel: string) => {
      updateBlock(id, {
        data: { ...blockData, label: newLabel },
      });
    },
    [id, blockData, updateBlock]
  );

  // Moe-prefill label: group name + child count so the analyst can see
  // what they're handing to Moe without opening Moe first.
  const moeLabel = label
    ? `Group — "${label}" (${childCount} child${childCount === 1 ? "" : "ren"})`
    : `Group — ${childCount} child${childCount === 1 ? "" : "ren"}`;

  return (
    <BlockShell
      blockId={id}
      blockType="group"
      selected={!!selected}
      locked={locked}
      moeLabel={moeLabel}
      // The group body owns double-click for label edit; opt out of
      // the shell's default double-click-to-expand fallback.
      doubleClickToExpand={false}
    >
      <div
        data-testid="group-block-node"
        className="nodrag nopan"
        style={{
          width: width || 400,
          height: collapsed ? 44 : height || 300,
          border: "1px dashed var(--color-block-border)",
          borderRadius: 4,
          overflow: "hidden",
          position: "relative",
          background: "var(--color-group-body-bg)",
          // Selection register: 2px ink outline via box-shadow so the
          // border itself doesn't shift on select (spec §2.3).
          ...(selected
            ? ({
                outline: "2px solid var(--color-accent-amber)",
                outlineOffset: -1,
              } as CSSProperties)
            : null),
        }}
      >
        {locked && <LockIndicator />}

        {/* Title bar — label + chevron. Drag is the Grip slot only. */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 12px",
            background: "var(--color-block-header-bg)",
            borderBottom: collapsed ? "none" : "1px dashed var(--color-block-border)",
            minHeight: 44,
          }}
        >
          <button
            onClick={handleToggleCollapse}
            aria-label={collapsed ? "Expand group" : "Collapse group"}
            className="nodrag nopan"
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              padding: 0,
              color: "var(--color-ink-medium)",
              display: "flex",
              alignItems: "center",
            }}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
          </button>

          {isEditingLabel && !locked ? (
            <input
              ref={labelInputRef}
              className="nodrag nopan"
              aria-label="Group label"
              defaultValue={label}
              onChange={(e) => handleLabelChange(e.target.value)}
              onBlur={() => setIsEditingLabel(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter") setIsEditingLabel(false);
              }}
              style={{
                flex: 1,
                fontFamily: "var(--font-display)",
                fontSize: 16,
                color: "var(--color-ink-black)",
                background: "transparent",
                border: "none",
                outline: "none",
              }}
            />
          ) : (
            <InteractiveRow
              role="button"
              aria-label="Rename group (double-click or press Enter)"
              tabIndex={locked ? -1 : 0}
              disabled={locked}
              onClick={() => !locked && setIsEditingLabel(true)}
              onDoubleClick={() => !locked && setIsEditingLabel(true)}
              style={{
                flex: 1,
                fontFamily: "var(--font-display)",
                fontSize: 16,
                color: "var(--color-ink-black)",
                cursor: locked ? "default" : "text",
              }}
            >
              {label || "Group"}
            </InteractiveRow>
          )}

          {collapsed && (
            <span
              data-testid="group-block-child-count"
              style={{
                fontSize: 12,
                color: "var(--color-ink-light)",
                fontFamily: '"Inter", sans-serif',
              }}
            >
              {childCount} block{childCount === 1 ? "" : "s"}
            </span>
          )}
        </div>

        {/* Tags */}
        {!collapsed && tags.length > 0 && (
          <div style={{ padding: "4px 12px" }}>
            <TagPills tags={tags} />
          </div>
        )}

        <Handle
          type="source"
          position={Position.Right}
          className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
        />
        <Handle
          type="target"
          position={Position.Left}
          className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
        />
      </div>
    </BlockShell>
  );
});
