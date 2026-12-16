"use client";

/**
 * Collaboration V1, K4: the workspace's Shared list and my placements, on real data (routes/canvas/shared.ts).
 *
 * Other people's shared blocks I put on my canvas join the canvas store's `blocks` (`setForeign`), so the real
 * renderers draw them; the canvas store refuses their content changes (`mayChange`), sends their moves here as
 * placement writes, and never saves them with my canvas. My own blocks stay mine: sharing one adds it to the list,
 * and nothing lands on anyone's canvas until they put it there.
 *
 * The list and my placements are read when the canvas opens, when the tab comes back after a while away, and after each of my
 * own actions (no live channel until K5).
 */

import { useEffect } from "react";
import { create } from "zustand";
import type {
  CanvasBlock,
  CanvasPlacement,
  SharedBlockEntry,
  SharedListResponse,
} from "@simplesurface/shared";
import { toast } from "@simplesurface/ui";
import { apiFetch } from "@/lib/api";
import { readWithRetry } from "@/lib/api-read";
import { useCanvasStore } from "@/lib/canvas-store";
import { onCameBack } from "@/lib/use-came-back";

export const COLLAB_DRAG_TYPE = "application/x-collab-block";

type Role = SharedListResponse["me"]["role"];

interface SharedState {
  workspaceId: string | null;
  loaded: boolean;
  blocks: SharedBlockEntry[];
  notes: SharedBlockEntry[];
  takenBack: SharedListResponse["takenBack"];
  placements: CanvasPlacement[];
  me: { id: string; name: string; role: Role } | null;
  /** The Shared list panel. */
  open: boolean;
  /** Blocks of others I have seen in the list (the header's "new" count is the rest). */
  seen: string[];
  /** Shown with a dot while the list is open: new since I last opened it. */
  fresh: string[];
  /** The block whose note box is open. */
  noting: string | null;
  /** Someone else's block whose words I tried to change: it says whose they are. */
  refused: string | null;
  setOpen: (open: boolean) => void;
  setNoting: (blockId: string | null) => void;
  setRefused: (blockId: string | null) => void;
  refresh: () => Promise<void>;
  share: (blockIds: string[]) => Promise<boolean>;
  unshare: (blockId: string) => Promise<void>;
  pull: (blockId: string, at?: { x: number; y: number }) => Promise<void>;
  copy: (blockId: string) => Promise<void>;
  addNote: (blockId: string, text: string) => Promise<void>;
  removeNote: (blockId: string, noteId: string) => Promise<void>;
  toggleHidden: (authorId: string) => Promise<void>;
}

const FAILED = "That didn't go through. Try again.";

const seenKey = (ws: string, me: string) => `collab-seen:${ws}:${me}`;
function readSeen(ws: string, me: string): string[] {
  try {
    const raw = window.localStorage.getItem(seenKey(ws, me));
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function writeSeen(ws: string, me: string, ids: string[]) {
  try {
    window.localStorage.setItem(seenKey(ws, me), JSON.stringify(ids.slice(-500)));
  } catch {
    // A private window: the count just starts over.
  }
}

const base = (ws: string) => `/workspaces/${ws}/canvas`;

/** Put the list's blocks I placed onto the canvas, once the canvas for this workspace has loaded. */
function apply() {
  const s = useSharedStore.getState();
  const c = useCanvasStore.getState();
  if (!s.loaded || !s.workspaceId || c.workspaceId !== s.workspaceId || c.fetchStatus !== "ok")
    return;
  c.setForeign(s.blocks, s.placements);
}

/** Near my last block, for "Put on canvas" without a drop point. */
function nextSpot(): { x: number; y: number } {
  const blocks = useCanvasStore.getState().blocks;
  const last = blocks[blocks.length - 1];
  return last
    ? { x: Math.round(last.x + last.width + 40), y: Math.round(last.y) }
    : { x: 40, y: 40 };
}

export const useSharedStore = create<SharedState>()((set, get) => {
  const ws = () => get().workspaceId;
  const run = async (fn: (w: string) => Promise<unknown>): Promise<boolean> => {
    const w = ws();
    if (!w) return false;
    try {
      await fn(w);
      return true;
    } catch {
      toast(FAILED);
      return false;
    } finally {
      await get().refresh();
    }
  };

  return {
    workspaceId: null,
    loaded: false,
    blocks: [],
    notes: [],
    takenBack: [],
    placements: [],
    me: null,
    open: false,
    seen: [],
    fresh: [],
    noting: null,
    refused: null,

    setOpen: (open) => {
      const s = get();
      if (!open) return set({ open: false, fresh: [] });
      const seen = new Set(s.seen);
      const fresh = s.blocks
        .filter((b) => b.authorId !== s.me?.id && !seen.has(b.blockId))
        .map((b) => b.blockId);
      const next = [...seen, ...fresh];
      if (s.workspaceId && s.me) writeSeen(s.workspaceId, s.me.id, next);
      set({ open: true, fresh, seen: next });
    },
    setNoting: (noting) => set({ noting }),
    setRefused: (refused) => set({ refused }),

    refresh: async () => {
      const w = ws();
      if (!w) return;
      await flushPlacements();
      try {
        const r = await readWithRetry(() => apiFetch<SharedListResponse>(`${base(w)}/shared`));
        if (ws() !== w) return;
        const firstLoad = !get().loaded || get().me?.id !== r.me.id;
        set({
          loaded: true,
          blocks: r.blocks,
          notes: r.notes,
          takenBack: r.takenBack,
          placements: r.placements,
          me: r.me,
          ...(firstLoad ? { seen: readSeen(w, r.me.id) } : {}),
        });
        apply();
      } catch {
        // Keep what we had; the next read tries again.
      }
    },

    share: (blockIds) =>
      run((w) =>
        apiFetch(`${base(w)}/shared`, { method: "POST", body: JSON.stringify({ blockIds }) })
      ),

    unshare: async (blockId) => {
      await run((w) =>
        apiFetch(`${base(w)}/shared/${encodeURIComponent(blockId)}`, { method: "DELETE" })
      );
    },

    pull: async (blockId, at) => {
      const spot = at ?? nextSpot();
      await run(async (w) => {
        const r = await apiFetch<{ placement?: CanvasPlacement; restore?: CanvasBlock }>(
          `${base(w)}/shared/${encodeURIComponent(blockId)}/pull`,
          { method: "POST", body: JSON.stringify(spot) }
        );
        // My own shared block comes back as my block again (it is mine to edit).
        if (r.restore) {
          const c = useCanvasStore.getState();
          if (!c.blocks.some((b) => b.id === r.restore!.id)) c.setBlocks([...c.blocks, r.restore]);
          c.focusBlock(r.restore.id);
        }
        const s = get();
        set({ seen: s.seen.includes(blockId) ? s.seen : [...s.seen, blockId] });
      });
    },

    copy: async (blockId) => {
      const c = useCanvasStore.getState();
      const from = c.blocks.find((b) => b.id === blockId);
      const at = from ? { x: Math.round(from.x + 24), y: Math.round(from.y + 24) } : nextSpot();
      await run(async (w) => {
        const r = await apiFetch<{ block: CanvasBlock }>(
          `${base(w)}/shared/${encodeURIComponent(blockId)}/copy`,
          { method: "POST", body: JSON.stringify(at) }
        );
        useCanvasStore.getState().addBlock(r.block);
        useCanvasStore.getState().focusBlock(r.block.id);
      });
    },

    addNote: async (blockId, text) => {
      const t = text.trim();
      if (!t) return;
      await run((w) =>
        apiFetch(`${base(w)}/shared/${encodeURIComponent(blockId)}/notes`, {
          method: "POST",
          body: JSON.stringify({ text: t }),
        })
      );
    },

    removeNote: async (blockId, noteId) => {
      await run((w) =>
        apiFetch(
          `${base(w)}/shared/${encodeURIComponent(blockId)}/notes/${encodeURIComponent(noteId)}`,
          { method: "DELETE" }
        )
      );
    },

    toggleHidden: async (authorId) => {
      const s = get();
      const theirs = new Set(s.blocks.filter((b) => b.authorId === authorId).map((b) => b.blockId));
      const mine = s.placements.filter((p) => theirs.has(p.id));
      if (!mine.length) return;
      const hide = mine.some((p) => !p.hidden);
      await run((w) =>
        apiFetch(`${base(w)}/placements`, {
          method: "PATCH",
          body: JSON.stringify({ placements: mine.map((p) => ({ id: p.id, hidden: hide })) }),
        })
      );
    },
  };
});

// ---------------------------------------------------------------------------
// Placement writes from the canvas store: moves are batched (a drag ends in one write), removals go at once.
// ---------------------------------------------------------------------------

const pendingMoves = new Map<string, { id: string; x: number; y: number; w: number; h: number }>();
let moveTimer: ReturnType<typeof setTimeout> | null = null;
const pendingRemovals = new Set<string>();
let removeTimer: ReturnType<typeof setTimeout> | null = null;

async function flushPlacements(): Promise<void> {
  const w = useSharedStore.getState().workspaceId;
  if (moveTimer) clearTimeout(moveTimer);
  moveTimer = null;
  if (!w || !pendingMoves.size) return;
  const placements = [...pendingMoves.values()];
  pendingMoves.clear();
  try {
    await apiFetch(`${base(w)}/placements`, {
      method: "PATCH",
      body: JSON.stringify({ placements }),
    });
    const ps = new Map(placements.map((p) => [p.id, p]));
    useSharedStore.setState((s) => ({
      placements: s.placements.map((p) => {
        const m = ps.get(p.id);
        return m ? { ...p, x: m.x, y: m.y, w: m.w, h: m.h } : p;
      }),
    }));
  } catch {
    toast(FAILED);
  }
}

function placementMoved(p: { id: string; x: number; y: number; w: number; h: number }) {
  pendingMoves.set(p.id, p);
  if (moveTimer) clearTimeout(moveTimer);
  moveTimer = setTimeout(() => void flushPlacements(), 500);
}

function foreignRemoved(ids: string[]) {
  for (const id of ids) {
    pendingRemovals.add(id);
    pendingMoves.delete(id);
  }
  // Ctrl+A then Delete removes many in one tick: one write for all of them.
  if (removeTimer) return;
  removeTimer = setTimeout(() => {
    removeTimer = null;
    const all = [...pendingRemovals];
    pendingRemovals.clear();
    const w = useSharedStore.getState().workspaceId;
    if (!w || !all.length) return;
    useSharedStore.setState((s) => ({
      placements: s.placements.filter((p) => !all.includes(p.id)),
    }));
    void apiFetch(`${base(w)}/placements/remove`, {
      method: "POST",
      body: JSON.stringify({ ids: all }),
    })
      .catch(() => toast(FAILED))
      .finally(() => void useSharedStore.getState().refresh());
  }, 0);
}

/** Route the canvas store's placement changes (moves, removals) to the placement routes. */
export function connectCanvas(): void {
  useCanvasStore.setState({ onPlacementChange: placementMoved, onForeignRemoved: foreignRemoved });
}

/**
 * Mounted by the canvas while the switch is on. Reads the list for this workspace, puts my placed blocks on the
 * canvas once it has loaded, re-reads when the tab comes back, and routes the canvas store's placement changes here.
 */
export function useSharedCanvas(workspaceId: string | null): void {
  useEffect(() => {
    if (!workspaceId) return;
    useSharedStore.setState({
      workspaceId,
      loaded: false,
      blocks: [],
      notes: [],
      takenBack: [],
      placements: [],
      open: false,
      fresh: [],
      noting: null,
      refused: null,
    });
    connectCanvas();
    void useSharedStore.getState().refresh();
    // The canvas loads on its own clock: apply once it has.
    const unsub = useCanvasStore.subscribe((s, prev) => {
      if (
        s.fetchStatus === "ok" &&
        (prev.fetchStatus !== "ok" || prev.workspaceId !== s.workspaceId)
      )
        apply();
    });
    const offCameBack = onCameBack(() => void useSharedStore.getState().refresh());
    return () => {
      unsub();
      offCameBack();
      void flushPlacements();
      useCanvasStore.setState({ onPlacementChange: null, onForeignRemoved: null });
      useSharedStore.setState({ workspaceId: null, loaded: false });
    };
  }, [workspaceId]);
}

/** A Shared-list row dropped on the canvas: put it where it landed. True when it was one. */
export function dropSharedRow(
  e: React.DragEvent,
  toFlow: (p: { x: number; y: number }) => { x: number; y: number }
): boolean {
  const id = e.dataTransfer?.getData(COLLAB_DRAG_TYPE);
  if (!id || !useSharedStore.getState().workspaceId) return false;
  e.preventDefault();
  const p = toFlow({ x: e.clientX, y: e.clientY });
  void useSharedStore.getState().pull(id, { x: Math.round(p.x - 40), y: Math.round(p.y - 14) });
  return true;
}

// ---------------------------------------------------------------------------
// Derived facts
// ---------------------------------------------------------------------------

type Facts = Pick<SharedState, "blocks" | "notes" | "me" | "seen" | "placements">;

/** Shared blocks of others I have not seen in the list yet. */
export const newCount = (s: Facts) => {
  const seen = new Set(s.seen);
  return s.blocks.filter((b) => b.authorId !== s.me?.id && !seen.has(b.blockId)).length;
};

/** Notes on a block (replies on its notes included), oldest first. */
export function notesOn(s: Pick<SharedState, "notes">, blockId: string): SharedBlockEntry[] {
  const direct = s.notes.filter((n) => n.block.noteOn === blockId);
  const ids = new Set(direct.map((n) => n.blockId));
  return s.notes.filter((n) => ids.has(n.blockId) || (n.block.noteOn && ids.has(n.block.noteOn)));
}

/** The entry for a block in the list, if it is shared. */
export const entryOf = (s: Pick<SharedState, "blocks">, blockId: string) =>
  s.blocks.find((b) => b.blockId === blockId);

export const canEditHere = (s: Pick<SharedState, "me">) =>
  s.me?.role === "owner" || s.me?.role === "editor";

/** "14:07", for a time the list and the notes show. */
export function clockOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
