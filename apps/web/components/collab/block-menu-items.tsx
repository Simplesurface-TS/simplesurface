"use client";

/**
 * Collaboration V1 (K1 shell, K4 wired): the block context menu's collaboration items. On your own block: Share or
 * Unshare, and Note. On someone else's shared block: Note, Make a copy, Remove from my canvas, and the owner's
 * Unshare — nothing that changes its words.
 */

import type { CSSProperties } from "react";
import { InteractiveRow, toast } from "@simplesurface/ui";
import type { CanvasBlock } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCollabTeam } from "@/lib/collab/people";
import { canEditHere, entryOf, useSharedStore } from "@/lib/collab/shared";
import { useCollab } from "@/lib/collab/use-collab";

interface Item {
  key: string;
  label: string;
  run: () => void;
  bad?: boolean;
}

function Rows({
  items,
  itemStyle,
  onClose,
}: {
  items: Item[];
  itemStyle: CSSProperties;
  onClose: () => void;
}) {
  return (
    <>
      {items.map((it) => (
        <InteractiveRow
          key={it.key}
          role="menuitem"
          data-testid={`collab-menu-${it.key}`}
          style={{ ...itemStyle, ...(it.bad ? { color: "var(--color-semantic-error)" } : {}) }}
          onClick={() => {
            it.run();
            onClose();
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          {it.label}
        </InteractiveRow>
      ))}
    </>
  );
}

/** A private note on my own unshared block: a note block of mine beside it, as notes are today. */
function privateNoteBeside(blockId: string) {
  const c = useCanvasStore.getState();
  const b = c.blocks.find((x) => x.id === blockId);
  if (!b) return;
  const now = new Date().toISOString();
  const note: CanvasBlock = {
    id: crypto.randomUUID(),
    type: "note",
    x: Math.round(b.x + b.width + 24),
    y: Math.round(b.y),
    width: 240,
    height: 160,
    data: { type: "note", content: "", category: "insight", collapsed: false },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
  };
  c.addBlock(note);
  c.focusBlock(note.id);
}

/** Your own block: Share / Unshare and Note, then a divider. Nothing while off or solo. */
export function OwnBlockMenuItems({
  blockId,
  itemStyle,
  onClose,
}: {
  blockId: string;
  itemStyle: CSSProperties;
  onClose: () => void;
}) {
  const collab = useCollab();
  const team = useCollabTeam();
  const s = useSharedStore();
  if (!collab || !team || !s.me) return null;
  const { t } = collab;
  const shared = !!entryOf(s, blockId);
  const items: Item[] = [];
  if (canEditHere(s))
    items.push(
      shared
        ? { key: "unshare", label: t("unshare"), run: () => void s.unshare(blockId) }
        : {
            key: "share",
            label: t("share"),
            run: () =>
              void s.share([blockId]).then((ok) => {
                if (ok) toast(t("shared_done"));
              }),
          }
    );
  items.push({
    key: "note",
    label: t("note"),
    run: () => (shared ? s.setNoting(blockId) : privateNoteBeside(blockId)),
  });
  return (
    <>
      <Rows items={items} itemStyle={itemStyle} onClose={onClose} />
      <div style={{ height: 1, background: "var(--color-block-border)", margin: "4px 0" }} />
    </>
  );
}

/** Someone else's shared block on my canvas: its whole menu. */
export function SharedBlockMenu({
  x,
  y,
  blockId,
  onClose,
}: {
  x: number;
  y: number;
  blockId: string;
  onClose: () => void;
}) {
  const collab = useCollab();
  const s = useSharedStore();
  if (!collab || !s.me) return null;
  const { t } = collab;
  const items: Item[] = [{ key: "note", label: t("note"), run: () => s.setNoting(blockId) }];
  if (canEditHere(s))
    items.push({ key: "copy", label: t("make_copy"), run: () => void s.copy(blockId) });
  items.push({
    key: "remove",
    label: t("remove_from_canvas"),
    run: () => useCanvasStore.getState().removeBlock(blockId),
  });
  if (s.me.role === "owner" && entryOf(s, blockId))
    items.push({
      key: "owner-unshare",
      label: t("unshare"),
      run: () => void s.unshare(blockId),
      bad: true,
    });
  const itemStyle: CSSProperties = {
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
      <div
        role="presentation"
        style={{ position: "fixed", inset: 0, zIndex: 9998 }}
        onClick={onClose}
      />
      <div
        role="menu"
        aria-label="Block actions"
        data-testid="collab-shared-block-menu"
        style={{
          position: "fixed",
          left: Math.max(
            4,
            Math.min(x, (typeof window !== "undefined" ? window.innerWidth : 1200) - 200)
          ),
          top: Math.max(4, y),
          zIndex: 9999,
          background: "var(--color-menu-bg)",
          border: "1px solid var(--color-block-border)",
          borderRadius: 4,
          padding: 4,
          minWidth: 180,
          boxShadow: "var(--shadow-elevation-1)",
          fontFamily: '"Inter", sans-serif',
          fontSize: 13,
        }}
      >
        <Rows items={items} itemStyle={itemStyle} onClose={onClose} />
      </div>
    </>
  );
}
