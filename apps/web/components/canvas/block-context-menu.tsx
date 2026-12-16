"use client";

import { useEffect, useState } from "react";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCanvasHistory } from "@/lib/use-canvas-history";
import { useDeleteBlocks } from "@/lib/use-delete-blocks";
import { copyBlockToClipboard } from "@/components/canvas/nodes/_block-shared/block-shell";
import { InteractiveRow } from "@simplesurface/ui";
import { OwnBlockMenuItems, SharedBlockMenu } from "@/components/collab/block-menu-items";
import { asAnalystCopy, type BlockTag, type CanvasBlock } from "@simplesurface/shared";

const ALL_TAGS: { id: BlockTag; label: string; color: string }[] = [
  { id: "draft", label: "Draft", color: "var(--color-ink-light)" },
  { id: "verified", label: "Verified", color: "var(--color-semantic-success)" },
  { id: "needs-review", label: "Needs Review", color: "var(--color-semantic-warning)" },
  { id: "client-ready", label: "Client-Ready", color: "var(--color-semantic-info)" },
  { id: "stale", label: "Stale", color: "var(--color-semantic-error)" },
];

interface BlockContextMenuProps {
  /** Right-click viewport X — fallback when DOM anchor is missing. */
  x: number;
  /** Right-click viewport Y — fallback when DOM anchor is missing. */
  y: number;
  nodeId: string;
  onClose: () => void;
}

export function BlockContextMenu({ x, y, nodeId, onClose }: BlockContextMenuProps) {
  const blocks = useCanvasStore((s) => s.blocks);
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  const addBlock = useCanvasStore((s) => s.addBlock);
  const { takeSnapshot } = useCanvasHistory();
  const { deleteBlocks } = useDeleteBlocks();

  const block = blocks.find((b) => b.id === nodeId);
  // K4 — someone else's shared block on my canvas: only what leaves its words alone.
  const foreign = useCanvasStore((s) => s.foreignIds.includes(nodeId));

  // Sprint 17.8 #1 — DOM-anchored positioning.
  //
  // Pre-17.8 the menu used the right-click cursor (x, y) verbatim.
  // That coord went stale on any layout shift (drag, resize, doc
  // panel toggle), leaving the menu floating over the wrong block.
  // Pan/zoom is handled upstream (canvas-area #3 dismiss-on-move);
  // this hook handles the remaining cases by anchoring to the
  // block's actual DOM rect. Falls back to the cursor coords when
  // the React Flow node isn't yet in the DOM (mount race).
  const [anchorPos, setAnchorPos] = useState<{ x: number; y: number }>({ x, y });
  useEffect(() => {
    const measure = () => {
      const node = document.querySelector(
        `.react-flow__node[data-id="${nodeId}"]`
      ) as HTMLElement | null;
      if (!node) return; // keep cursor fallback
      const r = node.getBoundingClientRect();
      // Anchor to block top-right with a small gutter so the menu
      // doesn't overlap the block itself.
      setAnchorPos({ x: r.right + 4, y: r.top });
    };
    measure();
    window.addEventListener("resize", measure);
    const node = document.querySelector(
      `.react-flow__node[data-id="${nodeId}"]`
    ) as HTMLElement | null;
    let ro: ResizeObserver | null = null;
    if (node && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(node);
    }
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [nodeId, x, y]);

  // Escape closes the menu — expected a11y behavior. We attach at
  // window level so the key is picked up regardless of which child
  // currently has focus. Hook must be called unconditionally (before
  // the early-return for a missing block) to satisfy Rules of Hooks.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Sprint 17.8 #1 — blur + route-change dismissal.
  // Window blur (alt-tab, click into devtools, focus another app)
  // and any history navigation should drop the popover. Without this
  // an orphaned menu lingers visible across SPA route changes.
  useEffect(() => {
    const onBlur = () => onClose();
    const onPopState = () => onClose();
    window.addEventListener("blur", onBlur);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("popstate", onPopState);
    };
  }, [onClose]);

  // Sprint 22 (C1) — dismiss on wheel/scroll. Pre-22 the menu stayed
  // anchored to its DOM block via the ResizeObserver above, but if
  // the user wheel-scrolled (canvas zoom, page scroll, trackpad
  // gesture) the menu drifted relative to the cursor + blocks. The
  // simpler UX is "scrolling means the user wants to interact with
  // something else — close the menu." Fires on wheel + scroll
  // (keyboard arrow scroll + native scroll bars).
  useEffect(() => {
    const onWheel = () => onClose();
    const onScroll = () => onClose();
    // capture: true on wheel so canvas-area's pan/zoom handler doesn't
    // stopPropagation before our listener fires.
    window.addEventListener("wheel", onWheel, { capture: true, passive: true });
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener("wheel", onWheel, { capture: true });
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [onClose]);

  if (!block) return null;
  if (foreign) return <SharedBlockMenu x={x} y={y} blockId={nodeId} onClose={onClose} />;

  const tags = block.tags || [];
  const isLocked = block.locked || false;

  function handleDuplicate() {
    takeSnapshot();
    const now = new Date().toISOString();
    // C2 — the copy is the analyst's, not Moe's.
    const newBlock: CanvasBlock = {
      ...asAnalystCopy(block!),
      id: crypto.randomUUID(),
      x: block!.x + 20,
      y: block!.y + 20,
      createdAt: now,
      updatedAt: now,
    };
    addBlock(newBlock);
    onClose();
  }

  function handleDelete() {
    // Routes through the shared delete path (snapshot + remove + the
    // unified "Deleted block — Undo" toast) so every delete surface
    // behaves identically. See use-delete-blocks.ts.
    deleteBlocks([nodeId]);
    onClose();
  }

  function handleToggleLock() {
    updateBlock(nodeId, { locked: !isLocked });
    onClose();
  }

  function handleToggleTag(tagId: BlockTag) {
    const current = [...tags];
    const idx = current.indexOf(tagId);
    if (idx >= 0) {
      current.splice(idx, 1);
    } else {
      current.push(tagId);
    }
    updateBlock(nodeId, { tags: current });
  }

  // Clamp menu position so it stays within viewport. anchorPos is
  // re-measured by the DOM-anchor effect above; falls back to the
  // right-click cursor coords on first render.
  const MENU_HEIGHT_ESTIMATE = 320; // approximate max height of fully expanded menu
  const MENU_WIDTH = 180;
  const clampedY = Math.min(
    anchorPos.y,
    (typeof window !== "undefined" ? window.innerHeight : 800) - MENU_HEIGHT_ESTIMATE
  );
  const clampedX = Math.min(
    anchorPos.x,
    (typeof window !== "undefined" ? window.innerWidth : 1200) - MENU_WIDTH - 8
  );

  const menuStyle: React.CSSProperties = {
    position: "fixed",
    left: Math.max(4, clampedX),
    top: Math.max(4, clampedY),
    zIndex: 9999,
    background: "var(--color-menu-bg)",
    border: "1px solid var(--color-block-border)",
    borderRadius: 4,
    padding: 4,
    minWidth: MENU_WIDTH,
    maxHeight: "calc(100vh - 16px)",
    overflowY: "auto",
    boxShadow: "var(--shadow-elevation-1)",
    fontFamily: '"Inter", sans-serif',
    fontSize: 13,
  };

  const itemStyle: React.CSSProperties = {
    padding: "6px 12px",
    cursor: "pointer",
    borderRadius: 2,
    color: "var(--color-ink-dark)",
    display: "flex",
    alignItems: "center",
    gap: 8,
  };

  return (
    <>
      {/* Click-outside scrim. role=presentation keeps it invisible to AT;
          Escape handled at document level by the caller (canvas-area). */}
      <div
        role="presentation"
        style={{ position: "fixed", inset: 0, zIndex: 9998 }}
        onClick={onClose}
      />

      <div role="menu" aria-label="Block actions" style={menuStyle}>
        {/* 2026-05-15 — Copy restored. The legacy BlockFrame's Copy
            button retired during the Phase 3 BlockShell migration,
            and the spec said "copy lives in the right-click menu" —
            but the menu never got the entry. Restoring here so the
            menu path matches the floating-panel slot and the
            Cmd/Ctrl+C keyboard shortcut; all three route through
            copyBlockToClipboard. */}
        <InteractiveRow
          role="menuitem"
          style={itemStyle}
          data-testid="block-context-menu-copy"
          onClick={() => {
            void copyBlockToClipboard(block ?? null);
            onClose();
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          Copy to clipboard
        </InteractiveRow>
        <InteractiveRow
          role="menuitem"
          style={itemStyle}
          onClick={handleDuplicate}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          Duplicate
        </InteractiveRow>

        {/* K1 — collaboration: Share / Unshare and Note (switch on, more than one person). */}
        <OwnBlockMenuItems blockId={nodeId} itemStyle={itemStyle} onClose={onClose} />
        <div
          style={{
            padding: "4px 12px",
            fontSize: 11,
            color: "var(--color-ink-light)",
            fontWeight: 600,
          }}
        >
          Tags
        </div>
        {ALL_TAGS.map((tag) => (
          <InteractiveRow
            role="menuitemcheckbox"
            aria-checked={tags.includes(tag.id)}
            key={tag.id}
            style={{ ...itemStyle, fontSize: 12, paddingLeft: 20 }}
            onClick={() => handleToggleTag(tag.id)}
            onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: tag.color,
              }}
            />
            {tag.label}
            {tags.includes(tag.id) && <span style={{ marginLeft: "auto", fontSize: 14 }}>✓</span>}
          </InteractiveRow>
        ))}

        <div style={{ height: 1, background: "var(--color-block-border)", margin: "4px 0" }} />

        <InteractiveRow
          role="menuitem"
          style={itemStyle}
          onClick={handleToggleLock}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          {isLocked ? "🔓 Unlock" : "🔒 Lock"}
        </InteractiveRow>

        <div style={{ height: 1, background: "var(--color-block-border)", margin: "4px 0" }} />

        <InteractiveRow
          role="menuitem"
          style={{ ...itemStyle, color: "var(--color-semantic-error)" }}
          onClick={handleDelete}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-delete-hover)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          Delete
        </InteractiveRow>
      </div>
    </>
  );
}
