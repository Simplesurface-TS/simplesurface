"use client";

import { create } from "zustand";
import { apiFetch } from "./api";
import { isRateLimitRefusal, readRetryWaitOf } from "./api-read";
import {
  isGhostBlockType,
  type CanvasBlock,
  type CanvasConnection,
  type CanvasPlacement,
  type SharedBlockEntry,
  type ViewportState,
} from "@simplesurface/shared";

/**
 * K4 — whose a block is. `me` may change a block they made, or one Moe made for them (`ask.by`); a block that names
 * neither is the canvas owner's own (every block saved before K4). Everything else on the canvas is someone else's
 * shared block: it renders locked, keeps its words, and only its place on MY canvas moves.
 */
export function mayChange(block: Pick<CanvasBlock, "author" | "ask">, me: string | null): boolean {
  if (block.author) return block.author === me;
  if (block.ask?.by) return block.ask.by === me;
  return true;
}

/** Geometry is the only thing of someone else's shared block I change: its place and size on my canvas. */
const PLACEMENT_KEYS = new Set(["x", "y", "width", "height"]);

/**
 * Sprint 12.5: terminal-state fetchStatus replaces the implicit
 * "blocks.length === 0 && saveError === null" combo as the source of
 * truth for "is the canvas done loading?" Used by the workspace empty-
 * state picker to fail OPEN — render the picker (or the error banner
 * from 3.2) once both this and document-store leave "loading", rather
 * than waiting for "ok" which would hang the UI on a fetch failure.
 */
export type CanvasFetchStatus = "idle" | "loading" | "ok" | "error";

/**
 * Block types that no longer have a renderer (the shared list of types, CANVAS_BLOCK_TYPES, names none for them).
 * Old canvases may still hold rows of these types; they are dropped when the canvas loads so they are not drawn,
 * counted or sent back on save. (The server schema still accepts them on read, so old rows never fail validation.)
 */
function dropGhostBlocks(
  blocks: CanvasBlock[],
  connections: CanvasConnection[]
): { blocks: CanvasBlock[]; connections: CanvasConnection[] } {
  const isGhost = (b: CanvasBlock) =>
    isGhostBlockType(b.type) || isGhostBlockType(b.data?.type ?? "");
  if (!blocks.some(isGhost)) return { blocks, connections };
  const ghostIds = new Set(blocks.filter(isGhost).map((b) => b.id));
  return {
    blocks: blocks.filter((b) => !ghostIds.has(b.id)),
    connections: connections.filter(
      (c) => !ghostIds.has(c.fromBlockId) && !ghostIds.has(c.toBlockId)
    ),
  };
}

interface CanvasStoreState {
  workspaceId: string | null;
  blocks: CanvasBlock[];
  connections: CanvasConnection[];
  viewport: ViewportState;
  /**
   * Issue #2 — ids of blocks the analyst deliberately DELETED, persisted with
   * the canvas so they survive a reload.
   *
   * `blocks` alone can't carry this: the reload-reconcile replays a run's
   * durable spawn artifacts precisely to recover blocks that were never
   * autosaved, so "not in blocks" is ambiguous between "deleted" and "not saved
   * yet". The spawn handler (the single choke point every replay path funnels
   * through) skips any spawn whose id is tombstoned here. Restoring a block
   * (undo) clears its tombstone.
   */
  deletedBlockIds: string[];
  /**
   * Issue #10 — ids tombstoned / un-tombstoned (undo) since the last
   * successful save, sent as explicit deltas on every save instead of the
   * old full-snapshot `deletedBlockIds` field. Cleared ONLY when a save
   * actually succeeds (first attempt OR conflict-retry) — a failed save
   * (network error, or a conflict whose retry ALSO conflicts) must retain
   * them so the next attempt still carries the un-persisted changes.
   */
  pendingTombstoneAdds: string[];
  pendingTombstoneRemoves: string[];
  version: number;
  isDirty: boolean;
  isSaving: boolean;
  lastSavedAt: Date | null;
  saveError: string | null;
  blockCount: number;
  /** Sprint 12.5 — terminal-state load gate; see CanvasFetchStatus. */
  fetchStatus: CanvasFetchStatus;
  /**
   * Sprint 17.8 #4 — block id the canvas should center + select on
   * its next node-sync pass. Set by callers that just created a
   * block (palette, SSE result spawn). Consumed (cleared) by the
   * canvas-area effect after the viewport pan + selection lands.
   */
  pendingFocusBlockId: string | null;
  /**
   * C2 — the blocks selected on the canvas right now. Sent with each Moe message: Moe may change one of the analyst's
   * blocks only when the message selects it or names it. Not saved.
   */
  selectedBlockIds: string[];
  setSelectedBlockIds: (ids: string[]) => void;

  /** K4 — the signed-in person's user id (from GET /canvas): the author stamped on every new block. */
  me: string | null;
  /**
   * K4 — ids of the blocks on this canvas that are other people's shared blocks (from the Shared list and my
   * placements). They live in `blocks` so the real renderers draw them, but they are never saved with the canvas:
   * their place is a placement, written through the placement routes.
   */
  foreignIds: string[];
  /**
   * My own blocks that are in the Shared list (from `setForeign`). An edit to one saves after SHARED_SAVE_MS, not
   * SAVE_MS, so it shows on the other canvases within about a second.
   */
  ownSharedIds: string[];
  /** Leaving the editor of one of my shared blocks: save now, so the last keystrokes go out. */
  saveSharedNow: (blockId: string) => void;
  /** K4 — put the Shared list's blocks I placed on the canvas (replaces the previous set). */
  setForeign: (entries: SharedBlockEntry[], placements: CanvasPlacement[]) => void;
  /** K4 — a placement change to write (debounced by the shared store). Set by the collaboration wiring. */
  onPlacementChange:
    | ((p: { id: string; x: number; y: number; w: number; h: number }) => void)
    | null;
  /** K4 — someone else's block left my canvas (delete, or Ctrl+A then Delete): back to the Shared list. */
  onForeignRemoved: ((ids: string[]) => void) | null;

  loadCanvas: (workspaceId: string) => Promise<void>;
  /** `afterBusy`: this is the one save after a 429's wait (internal; never retried again). */
  saveCanvas: (opts?: { keepalive?: boolean; afterBusy?: boolean }) => Promise<void>;
  /**
   * Go-live hardening — flush any pending debounced save NOW.
   *
   * `markDirty` schedules a debounced save; if the user navigates
   * away or closes the tab inside that window, the timer would be
   * cleared by `reset()` and the edit lost. `flushPendingSave` cancels
   * the debounce and persists immediately. Pass `keepalive` from
   * unload handlers so the request survives the document teardown.
   * No-op when not dirty / already saving / no workspace.
   */
  flushPendingSave: (opts?: { keepalive?: boolean }) => Promise<void>;
  setBlocks: (blocks: CanvasBlock[]) => void;
  addBlock: (block: CanvasBlock) => void;
  updateBlock: (blockId: string, updates: Partial<CanvasBlock>) => void;
  removeBlock: (blockId: string) => void;
  setViewport: (viewport: ViewportState) => void;
  addConnection: (conn: CanvasConnection) => void;
  removeConnection: (connId: string) => void;
  updateConnectionLabel: (connId: string, label: string) => void;
  /** `soon`: one of my shared blocks changed (save after SHARED_SAVE_MS instead of SAVE_MS). */
  markDirty: (soon?: boolean) => void;
  reset: () => void;
  /**
   * Sprint 18.1 — atomic-swap helper for the trust contract (A3).
   * Removes the listed result blocks (and any connections touching
   * them) and appends a new result block + optional new connection
   * in a single Zustand `set()` call. Used by the rerun affordance
   * so a re-run can never leave the canvas half-swapped.
   */
  replaceResultBlocks: (
    oldBlockIds: string[],
    newBlock: CanvasBlock,
    newConnection?: CanvasConnection
  ) => void;
  /** Sprint 17.8 #4 — request center+select on the given block. */
  focusBlock: (blockId: string) => void;
  /** Sprint 17.8 #4 — clear the pending focus once the canvas applies it. */
  consumeFocusBlock: () => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** The canvas saves this long after the last edit. */
export const SAVE_MS = 2000;
/**
 * An edit to one of my shared blocks saves this long after the last keystroke: one save per pause in the typing, and
 * the change shows on the other canvases within about a second (the PRD's Canvas line).
 */
export const SHARED_SAVE_MS = 500;
/** A shared block's edit is waiting: a later edit (a pan, say) must not push its save back to SAVE_MS. */
let soonPending = false;
/**
 * Typing without a pause in one of my shared blocks still sends its words at least this often: a second timer starts
 * on the first such edit, later edits do not reset it, and any save that starts clears it. About 60 writes a minute
 * at most while typing, against the 120 a minute each person may make.
 */
export const SHARED_MAX_WAIT_MS = 1000;
let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
function clearMaxWait() {
  if (maxWaitTimer) clearTimeout(maxWaitTimer);
  maxWaitTimer = null;
}
/**
 * H4 — counts edits (every markDirty). A save remembers the count it sent, so an edit made while the save was on its
 * way keeps the canvas dirty (its own debounced save follows) instead of being marked saved with the rest.
 */
let editSeq = 0;

/**
 * H4 — two tabs of the same person must not wipe Moe's work. When this tab's save loses the version race (409: the
 * other tab saved first, say with a block Moe placed there, or a change Moe made there), this tab's canvas and the
 * newer one are merged before the save is sent again, rather than this tab's array overwriting it:
 *
 * - a block on both: the one changed last wins (`updatedAt`; a tie keeps this tab's);
 * - a block only in the newer canvas (placed in the other tab): kept, unless this tab deleted it;
 * - a block only in this tab (made here): kept, unless the newer canvas deleted it and this tab did not restore it;
 * - connections: this tab's, then the newer canvas's, each kept while both its ends are on the merged canvas.
 *
 * `theirs.deletedBlockIds` is the newer canvas's tombstone list; `mine.deletedBlockIds` this tab's, and
 * `mine.restored` the ids this tab restored (undo) since its last save.
 */
export function mergeCanvases(
  mine: {
    blocks: CanvasBlock[];
    connections: CanvasConnection[];
    deletedBlockIds: readonly string[];
    restored: readonly string[];
  },
  theirs: {
    blocks: CanvasBlock[];
    connections: CanvasConnection[];
    deletedBlockIds?: readonly string[];
  }
): { blocks: CanvasBlock[]; connections: CanvasConnection[] } {
  const theirsById = new Map(theirs.blocks.map((b) => [b.id, b]));
  const mineIds = new Set(mine.blocks.map((b) => b.id));
  const iDeleted = new Set(mine.deletedBlockIds);
  const theyDeleted = new Set(theirs.deletedBlockIds ?? []);
  const restored = new Set(mine.restored);
  const blocks: CanvasBlock[] = [];
  for (const b of mine.blocks) {
    const other = theirsById.get(b.id);
    if (other) blocks.push((other.updatedAt ?? "") > (b.updatedAt ?? "") ? other : b);
    else if (!theyDeleted.has(b.id) || restored.has(b.id)) blocks.push(b);
  }
  for (const b of theirs.blocks) if (!mineIds.has(b.id) && !iDeleted.has(b.id)) blocks.push(b);
  const present = new Set(blocks.map((b) => b.id));
  const connections: CanvasConnection[] = [];
  const seen = new Set<string>();
  for (const c of [...mine.connections, ...theirs.connections]) {
    if (seen.has(c.id) || !present.has(c.fromBlockId) || !present.has(c.toBlockId)) continue;
    seen.add(c.id);
    connections.push(c);
  }
  return { blocks, connections };
}

/**
 * K4 — a block new to my canvas names its maker: Moe's names the asker (`ask.by`), anything else me — a duplicate or
 * a paste of someone else's block included (it is my copy now).
 */
function stampAuthor(block: CanvasBlock, me: string | null): CanvasBlock {
  const author = block.ask?.by ?? me ?? block.author;
  return author && author !== block.author ? { ...block, author } : block;
}

/** K4 — what my canvas saves: my own blocks, and the connections that touch none of someone else's. */
function ownPart(s: Pick<CanvasStoreState, "blocks" | "connections" | "foreignIds">): {
  blocks: CanvasBlock[];
  connections: CanvasConnection[];
} {
  if (!s.foreignIds.length) return { blocks: s.blocks, connections: s.connections };
  const foreign = new Set(s.foreignIds);
  return {
    blocks: s.blocks.filter((b) => !foreign.has(b.id)),
    connections: s.connections.filter(
      (c) => !foreign.has(c.fromBlockId) && !foreign.has(c.toBlockId)
    ),
  };
}

/**
 * Issue #2 — upper bound on this TAB's local delete-tombstone list.
 *
 * Issue #10 — the server now prunes its own copy on a clock
 * (TOMBSTONE_PRUNE_MS, apps/api/src/lib/canvas-tombstones.ts), which is the
 * PRIMARY bound now. This count-based cap stays as a secondary, local-only
 * backstop against a single tab's in-memory list growing unbounded within
 * one long-lived session before its next successful save (e.g. a burst
 * delete while offline) — a different failure mode than "the persisted
 * column grows forever", which #10 already closes server-side.
 */
export const MAX_DELETED_BLOCK_IDS = 200;

/** Append ids to the tombstone list, de-duped and capped (oldest evicted). */
function addTombstones(existing: string[], ids: string[]): string[] {
  const next = existing.filter((id) => !ids.includes(id));
  next.push(...ids);
  return next.length > MAX_DELETED_BLOCK_IDS ? next.slice(-MAX_DELETED_BLOCK_IDS) : next;
}

/**
 * Record ids as newly tombstoned: add to the pending-add set (deduped), and
 * cancel any pending-remove for the same id — a delete immediately following
 * an unsaved undo of the SAME id should just look like "nothing changed",
 * not "add then remove".
 */
function markPendingAdd(
  pendingAdds: string[],
  pendingRemoves: string[],
  ids: string[]
): { adds: string[]; removes: string[] } {
  return {
    adds: [...pendingAdds.filter((id) => !ids.includes(id)), ...ids],
    removes: pendingRemoves.filter((id) => !ids.includes(id)),
  };
}

/** Symmetric to markPendingAdd, for undo (an id becoming un-tombstoned). */
function markPendingRemove(
  pendingAdds: string[],
  pendingRemoves: string[],
  ids: string[]
): { adds: string[]; removes: string[] } {
  return {
    adds: pendingAdds.filter((id) => !ids.includes(id)),
    removes: [...pendingRemoves.filter((id) => !ids.includes(id)), ...ids],
  };
}

export const useCanvasStore = create<CanvasStoreState>()((set, get) => ({
  workspaceId: null,
  blocks: [],
  connections: [],
  viewport: { zoom: 1, panX: 0, panY: 0 },
  deletedBlockIds: [],
  pendingTombstoneAdds: [],
  pendingTombstoneRemoves: [],
  version: 0,
  isDirty: false,
  isSaving: false,
  lastSavedAt: null,
  saveError: null,
  blockCount: 0,
  fetchStatus: "idle",
  pendingFocusBlockId: null,
  selectedBlockIds: [],
  me: null,
  foreignIds: [],
  ownSharedIds: [],
  onPlacementChange: null,
  onForeignRemoved: null,

  setForeign: (entries, placements) => {
    set((s) => {
      const me = s.me;
      const byId = new Map(entries.map((e) => [e.blockId, e]));
      const wasForeign = new Set(s.foreignIds);
      const own = s.blocks.filter((b) => !wasForeign.has(b.id));
      const ownIds = new Set(own.map((b) => b.id));
      const foreign: CanvasBlock[] = [];
      for (const p of placements) {
        const e = byId.get(p.id);
        // A placement belongs to one sharing: after an unshare and a share again it is stale until pulled again.
        if (!e || e.authorId === me || e.sharedAt !== p.sharedAt || p.hidden || ownIds.has(p.id))
          continue;
        const block: CanvasBlock = {
          ...e.block,
          author: e.authorId,
          x: p.x,
          y: p.y,
          width: p.w,
          height: p.h,
          locked: false,
        };
        delete block.parentId;
        foreign.push(block);
      }
      const ids = new Set(foreign.map((b) => b.id));
      // Links travel with a share only when both their ends are on my canvas as shared blocks.
      const ownConns = s.connections.filter(
        (c) => !wasForeign.has(c.fromBlockId) && !wasForeign.has(c.toBlockId)
      );
      const taken = new Set(ownConns.map((c) => c.id));
      const links = entries
        .flatMap((e) => e.links)
        .filter((l) => ids.has(l.fromBlockId) && ids.has(l.toBlockId) && !taken.has(l.id));
      const blocks = [...own, ...foreign];
      return {
        blocks,
        blockCount: blocks.length,
        foreignIds: [...ids],
        ownSharedIds: entries.filter((e) => e.authorId === me).map((e) => e.blockId),
        connections: [...ownConns, ...links],
      };
    });
  },

  setSelectedBlockIds: (ids) => {
    const now = get().selectedBlockIds;
    if (now.length === ids.length && now.every((id, i) => id === ids[i])) return;
    set({ selectedBlockIds: ids });
  },

  loadCanvas: async (workspaceId: string) => {
    // Sprint 9 audit: pre-9 this short-circuited on the Sprint-7
    // auth-store compat shim, which always returns token=null.
    // Canvas rehydration was silently broken for the whole
    // post-Sprint-7 window. `apiFetch` now reads the live Clerk
    // session token internally, so the token gate was never
    // protecting anything useful — deleted.
    //
    // Sprint 12.5: track fetchStatus so the workspace empty-state
    // can wait for terminal load before rendering the picker — and
    // surface error state to the auth banner from 3.2 rather than
    // showing an empty canvas-with-no-explanation.
    set({ fetchStatus: "loading" });
    try {
      const data = await apiFetch<{
        workspaceId: string;
        blocks: CanvasBlock[];
        connections: CanvasConnection[];
        viewport: ViewportState;
        deletedBlockIds?: string[];
        version: number;
        updatedAt: string | null;
        userId?: string;
      }>(`/workspaces/${workspaceId}/canvas`);

      const { blocks: loadedBlocks, connections: loadedConnections } = dropGhostBlocks(
        data.blocks || [],
        data.connections || []
      );

      set({
        workspaceId,
        blocks: loadedBlocks,
        connections: loadedConnections,
        viewport: data.viewport || { zoom: 1, panX: 0, panY: 0 },
        deletedBlockIds: data.deletedBlockIds || [],
        // Issue #10 — a fresh load has nothing un-persisted; any pending
        // deltas belong to whatever workspace was open before this mount.
        pendingTombstoneAdds: [],
        pendingTombstoneRemoves: [],
        version: data.version || 0,
        isDirty: false,
        saveError: null,
        blockCount: loadedBlocks.length,
        lastSavedAt: data.updatedAt ? new Date(data.updatedAt) : null,
        fetchStatus: "ok",
        me: data.userId ?? null,
        foreignIds: [],
        ownSharedIds: [],
      });
    } catch (err) {
      set({
        workspaceId,
        blocks: [],
        connections: [],
        viewport: { zoom: 1, panX: 0, panY: 0 },
        deletedBlockIds: [],
        pendingTombstoneAdds: [],
        pendingTombstoneRemoves: [],
        version: 0,
        isDirty: false,
        saveError: err instanceof Error ? err.message : "Failed to load canvas",
        blockCount: 0,
        fetchStatus: "error",
      });
    }
  },

  saveCanvas: async (opts = {}) => {
    const { workspaceId, viewport, version, isSaving } = get();
    // K4 — other people's shared blocks are never saved with my canvas (their place is a placement).
    const { blocks, connections } = ownPart(get());
    // Sprint 9 audit: same fix as loadCanvas — the token guard
    // was a false safety net under the Sprint-7 compat shim.
    // Retain the `workspaceId` + `isSaving` checks (they protect
    // the fresh-mount + in-flight cases).
    if (!workspaceId || isSaving) return;

    // Go-live hardening — `keepalive` lets a save fired from an unload
    // / pagehide handler complete after the document starts tearing
    // down (the browser keeps keepalive requests alive past unload).
    // Caveat: browsers cap the TOTAL in-flight keepalive body at ~64KB;
    // a very large canvas could exceed that and the unload PUT would
    // fail. This is still strictly better than the pre-fix behavior
    // (the edit was ALWAYS lost on fast unload). The in-SPA-navigation
    // path flushes against a live document with no such cap, so this
    // only bites a >64KB canvas closed via hard tab-close mid-debounce.
    const keepalive = opts.keepalive ?? false;

    set({ isSaving: true, saveError: null });
    // This save carries every edit so far: the typing's max wait starts again with the next one.
    clearMaxWait();

    // Issue #10 — send explicit tombstone DELTAS, never the old full
    // snapshot. Captured once at the top of this attempt (not re-read via
    // get() later) so the retry branch below sends the SAME deltas as the
    // first attempt, not a value that changed mid-flight.
    const deletedBlockIdsAdded = get().pendingTombstoneAdds;
    const deletedBlockIdsRemoved = get().pendingTombstoneRemoves;
    // H4 — the edits this attempt carries: one made while it is on its way keeps the canvas dirty.
    const sentSeq = editSeq;

    try {
      const newVersion = version + 1;
      await apiFetch(`/workspaces/${workspaceId}/canvas`, {
        method: "PUT",
        keepalive,
        body: JSON.stringify({
          blocks,
          connections,
          viewport,
          deletedBlockIdsAdded,
          deletedBlockIdsRemoved,
          version: newVersion,
        }),
      });

      set({
        version: newVersion,
        isDirty: editSeq !== sentSeq,
        isSaving: false,
        lastSavedAt: new Date(),
        // Issue #10 — filter out only what THIS attempt sent, not a blind
        // clear-to-[]: a delete/undo the user makes while this PUT is
        // in-flight (the await above) lands in pendingTombstone* via its
        // own set() call and must survive this success handler, exactly
        // like the retry branch below already does.
        pendingTombstoneAdds: get().pendingTombstoneAdds.filter(
          (id) => !deletedBlockIdsAdded.includes(id)
        ),
        pendingTombstoneRemoves: get().pendingTombstoneRemoves.filter(
          (id) => !deletedBlockIdsRemoved.includes(id)
        ),
      });
      saveWhatCameDuring(workspaceId);
    } catch (err: unknown) {
      // Collaboration S2: asked too often. Wait as long as the server asked, then save once more (with whatever the
      // canvas holds by then) before saying the save failed. Not from an unload: the page is going away.
      if (isRateLimitRefusal(err) && !opts.afterBusy && !keepalive) {
        set({ isSaving: false });
        await new Promise<void>((resolve) => setTimeout(resolve, readRetryWaitOf(err) ?? 0));
        if (get().workspaceId !== workspaceId) return;
        return get().saveCanvas({ ...opts, afterBusy: true });
      }
      const isConflict =
        err instanceof Error &&
        (err.message.includes("Version conflict") || err.message.includes("409"));
      if (isConflict && workspaceId) {
        try {
          const data = await apiFetch<{
            version: number;
            blocks: CanvasBlock[];
            connections: CanvasConnection[];
            viewport: ViewportState;
            deletedBlockIds?: string[];
          }>(`/workspaces/${workspaceId}/canvas`);

          const serverVersion = data.version || 0;
          const retryVersion = serverVersion + 1;

          // H4 — merge the newer canvas in (a block Moe placed, or a change Moe made, in another tab survives), show
          // the merged canvas here too, and save that.
          const now = get();
          const own = ownPart(now);
          const merged = mergeCanvases(
            {
              ...own,
              deletedBlockIds: [...now.deletedBlockIds, ...now.pendingTombstoneAdds],
              restored: now.pendingTombstoneRemoves,
            },
            {
              ...dropGhostBlocks(data.blocks || [], data.connections || []),
              deletedBlockIds: data.deletedBlockIds,
            }
          );
          const foreign = new Set(now.foreignIds);
          const kept = new Set(merged.blocks.map((b) => b.id));
          const theirDeletes = (data.deletedBlockIds ?? []).filter((id) => !kept.has(id));
          set((st) => {
            const blocksNow = [...merged.blocks, ...st.blocks.filter((b) => foreign.has(b.id))];
            return {
              blocks: blocksNow,
              blockCount: blocksNow.length,
              connections: [
                ...merged.connections,
                ...st.connections.filter(
                  (c) => foreign.has(c.fromBlockId) || foreign.has(c.toBlockId)
                ),
              ],
              deletedBlockIds: addTombstones(
                st.deletedBlockIds,
                theirDeletes.filter((id) => !st.deletedBlockIds.includes(id))
              ),
            };
          });
          const retrySeq = editSeq;

          await apiFetch(`/workspaces/${workspaceId}/canvas`, {
            method: "PUT",
            keepalive,
            body: JSON.stringify({
              ...merged,
              viewport: get().viewport,
              // Issue #10 — the SAME deltas as the first attempt, not
              // whatever get().pendingTombstone* holds now (which could
              // already include newer, not-yet-attempted changes). The
              // server merges these against its OWN current tombstone
              // state (fetched inside the request, not the `data` GET
              // above — that response doesn't carry deletedBlockIds),
              // so it's safe regardless of what changed server-side
              // since this tab last saved.
              deletedBlockIdsAdded,
              deletedBlockIdsRemoved,
              version: retryVersion,
            }),
          });

          set({
            version: retryVersion,
            isDirty: editSeq !== retrySeq,
            isSaving: false,
            lastSavedAt: new Date(),
            // Issue #10 — clear only the deltas THIS attempt sent. If
            // newer deletes/undos landed on pendingTombstone* while this
            // retry was in flight, filter them back out rather than
            // wiping the whole array (which condition 3's double-conflict
            // test locks: a delta lost to a failed save must not vanish,
            // and a delta from an EARLIER save must not replay into a
            // LATER one).
            pendingTombstoneAdds: get().pendingTombstoneAdds.filter(
              (id) => !deletedBlockIdsAdded.includes(id)
            ),
            pendingTombstoneRemoves: get().pendingTombstoneRemoves.filter(
              (id) => !deletedBlockIdsRemoved.includes(id)
            ),
          });
          saveWhatCameDuring(workspaceId);
          return;
        } catch {
          // Retry failed — pendingTombstone* deliberately untouched, so
          // the next save attempt still carries these deltas.
        }
      }

      set({
        isSaving: false,
        saveError: err instanceof Error ? err.message : "Save failed",
      });
    }
  },

  setBlocks: (blocks) => {
    // Issue #2 — a block that is back on the canvas is, by definition, not
    // deleted. Undo restores blocks through here (`use-canvas-history`
    // applySnapshot → setBlocks), so clearing the tombstone for every id
    // present in the incoming list is what makes undo-of-a-delete stick
    // across a reload instead of being re-suppressed forever.
    set((s) => {
      // K4 — someone else's shared block keeps its words and its place here (undo, Moe's changes and grouping
      // reach only my own blocks); a block new to the canvas is mine.
      const foreign = new Set(s.foreignIds);
      const known = new Set(s.blocks.map((b) => b.id));
      if (foreign.size || s.me)
        blocks = [
          ...blocks
            .filter((b) => !foreign.has(b.id))
            .map((b) => (known.has(b.id) ? b : stampAuthor(b, s.me)))
            // A group of mine never holds someone else's block (it stays where it is on my canvas).
            .map((b) =>
              b.data.type === "group" && b.data.childIds.some((id) => foreign.has(id))
                ? {
                    ...b,
                    data: { ...b.data, childIds: b.data.childIds.filter((id) => !foreign.has(id)) },
                  }
                : b
            ),
          ...s.blocks.filter((b) => foreign.has(b.id)),
        ];
      const present = new Set(blocks.map((b) => b.id));
      const restoredIds = s.deletedBlockIds.filter((id) => present.has(id));
      const { adds, removes } = restoredIds.length
        ? markPendingRemove(s.pendingTombstoneAdds, s.pendingTombstoneRemoves, restoredIds)
        : { adds: s.pendingTombstoneAdds, removes: s.pendingTombstoneRemoves };
      return {
        blocks,
        blockCount: blocks.length,
        deletedBlockIds: s.deletedBlockIds.filter((id) => !present.has(id)),
        pendingTombstoneAdds: adds,
        pendingTombstoneRemoves: removes,
      };
    });
    get().markDirty();
  },

  addBlock: (block) => {
    set((s) => ({
      blocks: [...s.blocks, stampAuthor(block, s.me)],
      blockCount: s.blocks.length + 1,
    }));
    get().markDirty();
  },

  updateBlock: (blockId, updates) => {
    const s0 = get();
    if (s0.foreignIds.includes(blockId)) {
      // K4 — someone else's shared block: only its place and size on my canvas change, and they go to my placement.
      const geometry = Object.fromEntries(
        Object.entries(updates).filter(([k]) => PLACEMENT_KEYS.has(k))
      ) as Partial<CanvasBlock>;
      if (!Object.keys(geometry).length) return;
      set((s) => ({
        blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, ...geometry } : b)),
      }));
      const b = get().blocks.find((x) => x.id === blockId);
      if (b) s0.onPlacementChange?.({ id: b.id, x: b.x, y: b.y, w: b.width, h: b.height });
      return;
    }
    set((s) => ({
      blocks: s.blocks.map((b) =>
        b.id === blockId ? { ...b, ...updates, updatedAt: new Date().toISOString() } : b
      ),
    }));
    get().markDirty(s0.ownSharedIds.includes(blockId));
  },

  removeBlock: (blockId) => {
    const s0 = get();
    if (s0.foreignIds.includes(blockId)) {
      // K4 — someone else's shared block leaves MY canvas only: back to the Shared list, never deleted, no tombstone.
      set((s) => {
        const blocks = s.blocks.filter((b) => b.id !== blockId);
        return {
          blocks,
          blockCount: blocks.length,
          foreignIds: s.foreignIds.filter((id) => id !== blockId),
          connections: s.connections.filter(
            (c) => c.fromBlockId !== blockId && c.toBlockId !== blockId
          ),
        };
      });
      s0.onForeignRemoved?.([blockId]);
      return;
    }
    set((s) => {
      const removedBlock = s.blocks.find((b) => b.id === blockId);
      const now = new Date().toISOString();
      const nextBlocks = s.blocks
        .filter((b) => b.id !== blockId)
        .map((b) => {
          if (b.parentId !== blockId || !removedBlock) return b;
          const unparented: CanvasBlock = {
            ...b,
            x: removedBlock.x + b.x,
            y: removedBlock.y + b.y,
            updatedAt: now,
          };
          delete unparented.parentId;
          return unparented;
        });

      const { adds, removes } = markPendingAdd(s.pendingTombstoneAdds, s.pendingTombstoneRemoves, [
        blockId,
      ]);

      return {
        blocks: nextBlocks,
        blockCount: nextBlocks.length,
        // Issue #2 — record the delete as an explicit intent. Absence from
        // `blocks` is not enough: the reload-reconcile replays a run's spawn
        // artifacts precisely to recover blocks that were never autosaved, so
        // it cannot read "missing" as "deleted" without resurrecting this one.
        deletedBlockIds: addTombstones(s.deletedBlockIds, [blockId]),
        pendingTombstoneAdds: adds,
        pendingTombstoneRemoves: removes,
        // Also remove connections referencing this block
        connections: s.connections.filter(
          (c) => c.fromBlockId !== blockId && c.toBlockId !== blockId
        ),
      };
    });
    get().markDirty();
  },

  // Sprint 18.1 — atomic helper for the trust contract (A3).
  //
  // When a Research/MarketSizing/SWOT skill is re-run via the result
  // block's Rerun button, the new result must REPLACE the old result
  // in the same React-state tick. Sequencing removeBlock() then
  // addBlock() works but produces two state updates and (critically)
  // two markDirty calls — which means two debounce-overlapping save
  // cycles. The first save can land mid-swap and persist a state
  // where the old result is gone but the new one isn't yet there;
  // a reload between the two saves shows an orphaned prompt.
  //
  // This helper does both in a single set() so the canvas state is
  // either fully old OR fully new — never half-swapped. Callers that
  // need a synchronous on-disk persist can `await get().saveCanvas()`
  // immediately after.
  replaceResultBlocks: (oldBlockIds, newBlock, newConnection) => {
    set((s) => {
      const oldIdSet = new Set(oldBlockIds);
      const filteredBlocks = s.blocks.filter((b) => !oldIdSet.has(b.id));
      // Drop any connections that pointed to/from removed result
      // blocks. The new connection (if provided) is added back below.
      const filteredConns = s.connections.filter(
        (c) => !oldIdSet.has(c.fromBlockId) && !oldIdSet.has(c.toBlockId)
      );
      const { adds, removes } = markPendingAdd(
        s.pendingTombstoneAdds,
        s.pendingTombstoneRemoves,
        oldBlockIds
      );
      return {
        blocks: [...filteredBlocks, newBlock],
        blockCount: filteredBlocks.length + 1,
        // Issue #2 — a rerun retires the old result block by user intent, the
        // same as a delete. Without a tombstone the reconcile would replay the
        // superseded result back onto the canvas next to its replacement.
        deletedBlockIds: addTombstones(s.deletedBlockIds, oldBlockIds),
        pendingTombstoneAdds: adds,
        pendingTombstoneRemoves: removes,
        connections: newConnection ? [...filteredConns, newConnection] : filteredConns,
      };
    });
    get().markDirty();
  },

  setViewport: (viewport) => {
    set({ viewport });
    get().markDirty();
  },

  addConnection: (conn) => {
    set((s) => ({
      connections: [...s.connections, conn],
    }));
    get().markDirty();
  },

  removeConnection: (connId) => {
    set((s) => ({
      connections: s.connections.filter((c) => c.id !== connId),
    }));
    get().markDirty();
  },

  updateConnectionLabel: (connId, label) => {
    set((s) => ({
      connections: s.connections.map((c) => (c.id === connId ? { ...c, label } : c)),
    }));
    get().markDirty();
  },

  markDirty: (soon = false) => {
    editSeq++;
    set({ isDirty: true });

    if (soon) soonPending = true;
    if (soon && !maxWaitTimer)
      maxWaitTimer = setTimeout(() => {
        maxWaitTimer = null;
        // This save carries the pause's edits too: no second save for the same words.
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = null;
        soonPending = false;
        void get().saveCanvas();
      }, SHARED_MAX_WAIT_MS);
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(
      () => {
        saveTimer = null;
        soonPending = false;
        void get().saveCanvas();
      },
      soonPending ? SHARED_SAVE_MS : SAVE_MS
    );
  },

  flushPendingSave: async (opts = {}) => {
    // Cancel the pending debounce so it can't fire a duplicate save
    // after this one, then persist immediately if there's anything
    // dirty. Reads live state at call time, so it must run BEFORE
    // reset() wipes the store on unmount. A save already on its way
    // takes what is still dirty when it lands (saveWhatCameDuring).
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    soonPending = false;
    clearMaxWait();
    const { isDirty, workspaceId } = get();
    if (!isDirty || !workspaceId) return;
    await get().saveCanvas(opts);
  },

  saveSharedNow: (blockId) => {
    if (soonPending && get().ownSharedIds.includes(blockId)) void get().flushPendingSave();
  },

  focusBlock: (blockId) => {
    set({ pendingFocusBlockId: blockId });
  },

  consumeFocusBlock: () => {
    set({ pendingFocusBlockId: null });
  },

  reset: () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    soonPending = false;
    clearMaxWait();
    set({
      workspaceId: null,
      blocks: [],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      // Tombstones are per-canvas — carrying them across a workspace switch
      // would be a leak. `loadCanvas` refills them for the new workspace.
      deletedBlockIds: [],
      pendingTombstoneAdds: [],
      pendingTombstoneRemoves: [],
      version: 0,
      isDirty: false,
      isSaving: false,
      lastSavedAt: null,
      saveError: null,
      blockCount: 0,
      fetchStatus: "idle",
      pendingFocusBlockId: null,
      selectedBlockIds: [],
      me: null,
      foreignIds: [],
      ownSharedIds: [],
    });
  },
}));

/**
 * An edit made while a save was on its way, whose own save then found the canvas busy and was dropped (a slow save, or
 * a flush on leaving the editor): save it now, rather than leave it until the next edit.
 */
function saveWhatCameDuring(workspaceId: string) {
  const s = useCanvasStore.getState();
  if (s.workspaceId === workspaceId && s.isDirty && !saveTimer) void s.saveCanvas();
}
