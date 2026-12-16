"use client";

/**
 * Collaboration V1 (K1 shell, K4 wired): what the canvas gains. The Shared list, a panel beside the canvas (every
 * block shared in the workspace, newest first, "On my canvas" or "Put on canvas", drag a row in, and the author's or
 * owner's Unshare), and the "Show:" avatars that hide or show a person's shared blocks on your canvas. Real data
 * (lib/collab/shared.ts).
 *
 * Collaboration S3: the Shared list is a popover on its top-bar button, drawn over the page (a portal), not a panel
 * inside the canvas: a narrow canvas (the chat wide, a phone) can no longer squeeze or hide it. Its width is
 * min(360 px, the window less 16 px a side), never under min(320 px, the window less 32 px).
 */

import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Panel, cn } from "@simplesurface/ui";
import type { SharedBlockEntry } from "@simplesurface/shared";
import { blockMadeByMoe } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCollabTeam } from "@/lib/collab/people";
import { COLLAB_DRAG_TYPE, clockOf, useSharedStore } from "@/lib/collab/shared";
import type { Collab, CollabT } from "@/lib/collab/use-collab";
import { CollabAvatar } from "./parts";

/** A person as the viewer reads them: "Priya", "Arjun (you)", "Rahul (no longer here)". */
export function personLabel(
  t: CollabT,
  me: string | null | undefined,
  who: { id: string; name: string; here?: boolean }
): string {
  if (who.id === me) return t("you", { name: who.name });
  if (who.here === false) return t("gone", { name: who.name });
  return who.name;
}

/** A shared block's title for the list: its title, else its first words. */
export function blockTitle(b: SharedBlockEntry["block"]): string {
  const d = b.data as { title?: string; content?: string; label?: string };
  const plain = (d.content ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return d.title || d.label || plain.slice(0, 60) || b.type;
}

export function CollabCanvasOverlay({ collab }: { collab: Collab }) {
  const team = useCollabTeam();
  if (!team) return null;
  return (
    <>
      <ShowStrip collab={collab} />
      <SharedListPanel collab={collab} />
    </>
  );
}

function ShowStrip({ collab }: { collab: Collab }) {
  const { t } = collab;
  const s = useSharedStore();
  const placed = new Set(s.placements.map((p) => p.id));
  const authors = new Map<string, SharedBlockEntry>();
  for (const b of s.blocks)
    if (b.authorId !== s.me?.id && placed.has(b.blockId) && !authors.has(b.authorId))
      authors.set(b.authorId, b);
  if (!authors.size) return null;
  const hiddenOf = (authorId: string) => {
    const theirs = new Set(s.blocks.filter((b) => b.authorId === authorId).map((b) => b.blockId));
    const ps = s.placements.filter((p) => theirs.has(p.id));
    return ps.length > 0 && ps.every((p) => p.hidden);
  };
  return (
    <div
      data-testid="collab-show-strip"
      className="absolute left-3 top-14 z-20 flex items-center gap-1 rounded-md border border-paper-parchment bg-paper-white px-2 py-1 text-[12px] text-ink-medium shadow-elevation-1"
    >
      <span>{t("show")}</span>
      {[...authors.values()].map((e) => {
        const name = personLabel(t, s.me?.id, {
          id: e.authorId,
          name: e.authorName,
          here: e.authorHere,
        });
        const on = !hiddenOf(e.authorId);
        return (
          <button
            key={e.authorId}
            type="button"
            data-testid="collab-show-toggle"
            aria-pressed={on}
            title={on ? t("hide_person", { name }) : t("show_person", { name })}
            aria-label={on ? t("hide_person", { name }) : t("show_person", { name })}
            onClick={() => void s.toggleHidden(e.authorId)}
            className="relative cursor-pointer rounded-full border-0 bg-transparent p-0"
          >
            <CollabAvatar id={e.authorId} name={e.authorName} size="sm" dim={!on} />
            {on ? null : (
              <span className="absolute left-0.5 right-0.5 top-1/2 -rotate-45 border-t-2 border-ink-medium" />
            )}
          </button>
        );
      })}
    </div>
  );
}

/** The popover's place: under the Shared button, right edges together, inside 16 px gutters (S3). */
export function sharedPopoverBox(
  anchor: { bottom: number; right: number } | null,
  viewport: { width: number; height: number }
): { top: number; left: number; width: number; maxHeight: number } {
  const GUTTER = 16;
  const width = Math.max(0, Math.min(360, viewport.width - GUTTER * 2));
  const top = anchor ? anchor.bottom + 6 : 56;
  const right = anchor ? anchor.right : viewport.width - GUTTER;
  const left = Math.min(
    Math.max(right - width, GUTTER),
    Math.max(GUTTER, viewport.width - GUTTER - width)
  );
  return { top, left, width, maxHeight: Math.max(160, viewport.height - top - GUTTER) };
}

/** Where the popover goes now; again when the window changes size. */
function useSharedPopoverBox(open: boolean) {
  const [box, setBox] = useState<ReturnType<typeof sharedPopoverBox> | null>(null);
  useLayoutEffect(() => {
    if (!open || typeof window === "undefined") return;
    const place = () => {
      const button = document.querySelector('[data-testid="collab-shared-button"]');
      const r = button?.getBoundingClientRect();
      setBox(
        sharedPopoverBox(r ? { bottom: r.bottom, right: r.right } : null, {
          width: window.innerWidth,
          height: window.innerHeight,
        })
      );
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  return box;
}

function SharedListPanel({ collab }: { collab: Collab }) {
  const { t } = collab;
  const s = useSharedStore();
  const canvasBlocks = useCanvasStore((c) => c.blocks);
  const foreignIds = useCanvasStore((c) => c.foreignIds);
  const open = s.open;
  const setOpen = s.setOpen;
  const box = useSharedPopoverBox(open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open || typeof document === "undefined") return null;
  const me = s.me?.id;
  const owner = s.me?.role === "owner";
  const onMine = new Set(canvasBlocks.map((b) => b.id));
  const shown = new Set(foreignIds);
  const placed = new Map(s.placements.map((p) => [p.id, p]));

  return createPortal(
    <Panel
      data-testid="collab-shared-panel"
      aria-label={t("shared_title")}
      // Over the page, anchored to its button (S3); above the canvas's floating controls, below dialogs.
      className="fixed z-40 flex min-w-[min(320px,calc(100vw-32px))] flex-col overflow-hidden rounded-lg bg-block-bg p-0 shadow-elevation-2"
      style={
        box
          ? { top: box.top, left: box.left, width: box.width, maxHeight: box.maxHeight }
          : { top: 56, right: 16, width: "min(360px, calc(100vw - 32px))" }
      }
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 border-b border-paper-sand px-3.5 py-2.5">
        <h2 className="m-0 font-display text-[14px] font-semibold text-ink-black">
          {t("shared_title")}
        </h2>
        <span className="flex items-center gap-2">
          <span className="text-[12px] text-ink-medium">{t("newest_first")}</span>
          <button
            type="button"
            data-testid="collab-shared-close"
            aria-label={t("shared_close")}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
            className="flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand"
          >
            <X size={14} />
          </button>
        </span>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-3.5 py-0.5"
        data-testid="collab-shared-list"
      >
        {s.blocks.length === 0 ? (
          <p className="py-2 text-[12px] text-ink-medium">{t("nothing_shared")}</p>
        ) : (
          s.blocks.map((r) => {
            const mine = r.authorId === me;
            const p = placed.get(r.blockId);
            const onCanvas = mine ? onMine.has(r.blockId) : !!p && p.sharedAt === r.sharedAt;
            const hidden = !mine && onCanvas && !!p?.hidden && !shown.has(r.blockId);
            const isNew = s.fresh.includes(r.blockId);
            const who = personLabel(t, me, {
              id: r.authorId,
              name: r.authorName,
              here: r.authorHere,
            });
            const byMoe = r.block.ask?.by || blockMadeByMoe(r.block);
            const edited = r.version > 1 && r.updatedAt !== r.sharedAt;
            return (
              // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- dragging is the pointer shortcut; Put on canvas is the keyboard path
              <div
                key={r.blockId}
                data-testid="collab-shared-row"
                data-block={r.blockId}
                draggable={!onCanvas}
                onDragStart={(e) => {
                  e.dataTransfer.setData(COLLAB_DRAG_TYPE, r.blockId);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                className={cn(
                  "flex items-start gap-2 border-t border-paper-sand py-2.5 first:border-t-0",
                  !onCanvas && "cursor-grab"
                )}
              >
                <CollabAvatar id={r.authorId} name={r.authorName} size="sm" className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <b className="block truncate text-[13px] font-medium text-ink-black">
                    {isNew ? (
                      <span
                        data-testid="collab-new-dot"
                        className="mr-1 inline-block h-[7px] w-[7px] rounded-full bg-accent-amber-muted align-[1px]"
                      />
                    ) : null}
                    {blockTitle(r.block)}
                  </b>
                  <span className="text-[11.5px] text-ink-medium">
                    {byMoe ? t("moe_for", { name: who }) : who} · {clockOf(r.sharedAt)}
                    {edited ? ` · ${t("edited_at", { time: clockOf(r.updatedAt) })}` : ""}
                    {hidden ? ` · ${t("hidden")}` : ""}
                  </span>
                  {mine || owner ? (
                    <button
                      type="button"
                      data-testid="collab-list-unshare"
                      onClick={() => void s.unshare(r.blockId)}
                      className="ml-2 cursor-pointer border-0 bg-transparent p-0 text-[11.5px] font-medium text-semantic-error hover:underline"
                    >
                      {t("unshare")}
                    </button>
                  ) : null}
                </div>
                {onCanvas ? (
                  <span className="whitespace-nowrap text-[11.5px] font-semibold leading-[26px] text-semantic-success">
                    {t("on_my_canvas")}
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="collab-put-on-canvas"
                    onClick={() => void s.pull(r.blockId)}
                    className="h-[26px] cursor-pointer whitespace-nowrap rounded-md border border-paper-parchment bg-paper-white px-2 text-[12px] font-medium text-ink-black hover:bg-paper-sand"
                  >
                    {t("put_on_canvas")}
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </Panel>,
    document.body
  );
}
