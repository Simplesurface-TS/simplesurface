"use client";

/**
 * Collaboration V1, K5: the canvas, live. While a workspace has two or more members, the canvas opens the
 * workspace's live document (`canvas:<workspaceId>`, read-only: the server is its only writer) and:
 *
 * - when a shared block changes (share, edit, unshare, a note), reads the Shared list again (lib/collab/shared.ts), so
 *   a block of someone else's on my canvas updates in place; an edit also flashes it with "Priya edited" for a few
 *   seconds;
 * - knows who is here: every member with the canvas open has a presence state on the document (the server writes
 *   their user id, at most once every 5 s). The header's avatars read `here`;
 * - reads the list again on every (re)connect, which is how an edit made while this tab was offline shows;
 * - if the socket is down, reads the list while the tab is visible, until it is back: first after POLL_MS, then
 *   twice as long each time, up to POLL_MAX_MS. The came-back re-read (K4, lib/use-came-back.ts) stays as it is.
 *
 * Collaboration S3, the room stays live and recovers:
 *
 * - the document's second map, `room` (CANVAS_ROOM_MAP), says when People or the check-outs changed: a `people` entry
 *   reads People and the workspace list again (so a role change moves my banner and composer, and a removal is
 *   noticed), a `leases` entry reads the check-outs again (so a colleague's check-out shows on my open document);
 * - every REconnect reads People and the check-outs too (whatever moved while the socket was down), and every sync
 *   sets who is here from the presence states as they stand, not only on the next change; while live, who is here is
 *   worked out again every HERE_MS (local, no calls);
 * - a socket that has been down (in poll mode) for RECONNECT_MS on a visible tab is opened again;
 * - refused for good (`forbidden`): lib/collab/membership.ts checks whether I am still in the workspace.
 *
 * Nothing here writes to the document.
 */

import { useEffect } from "react";
import { create } from "zustand";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import {
  CANVAS_LIVE_MAP,
  CANVAS_ROOM_MAP,
  canvasLiveDocName,
  type CanvasLiveEntry,
  type CanvasPresenceState,
  type CanvasRoomEntry,
  type CanvasRoomKey,
  type SharedBlockEntry,
} from "@simplesurface/shared";
import { API_URL, getActiveClerkToken } from "@/lib/api";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCommandsStore } from "@/lib/commands-store";
import { isTerminalAuthFailure } from "@/components/workspace/simpledoc/collab-auth";
import { useLeaseStore } from "./leases";
import { suspectRemoved } from "./membership";
import { usePeopleStore } from "./people";
import { useSharedStore } from "./shared";

/** How long a block says "Priya edited" after the change lands. */
export const FLASH_MS = 3200;
/** While the socket is down: the visible tab's first read of the Shared list comes after this, */
export const POLL_MS = 10_000;
/** and each next one twice as long after the last, up to this. */
export const POLL_MAX_MS = 60_000;
/** Changes arriving together (a share of several blocks) make one read. */
const REREAD_MS = 250;
/** While live, who is here is worked out again from the presence states this often (local; no calls). */
export const HERE_MS = 15_000;
/** Down (in poll mode) this long on a visible tab: open the socket again rather than wait on its own backoff. */
export const RECONNECT_MS = 120_000;

interface LiveState {
  /** The workspace whose live canvas is open, or null. */
  workspaceId: string | null;
  /** "live": the socket is synced. "poll": it is down and the visible tab reads the list on a timer. */
  mode: "off" | "connecting" | "live" | "poll";
  /** User ids with this workspace's canvas open now (from the document's presence). */
  here: string[];
  /** Someone else's blocks on my canvas that just changed: block id → the author's name. */
  flash: Record<string, string>;
}

export const useCanvasLiveStore = create<LiveState>()(() => ({
  workspaceId: null,
  mode: "off",
  here: [],
  flash: {},
}));

// ---------------------------------------------------------------------------
// Pure parts (tests share them)
// ---------------------------------------------------------------------------

/** The user ids in a presence map, once each, sorted (one person on two devices is one avatar). */
export function presentUsers(states: ReadonlyMap<number, unknown>): string[] {
  const ids = new Set<string>();
  for (const s of states.values()) {
    const user = (s as { user?: unknown } | null)?.user;
    if (typeof user === "string" && user) ids.add(user);
  }
  return [...ids].sort();
}

/** Same ids, same order (both sorted): nothing to set. */
const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Which edits flash, after the list has been read again: someone else's block, on my canvas (not hidden), whose
 * version went up past what this tab had shown. A block this tab had not seen yet (just put there, or the first read)
 * does not flash: there is nothing it changed from.
 */
export function flashTargets(input: {
  edits: ReadonlyMap<string, string>;
  before: ReadonlyMap<string, number>;
  blocks: readonly SharedBlockEntry[];
  onCanvas: readonly string[];
  me: string | null | undefined;
}): Array<{ blockId: string; name: string }> {
  const onCanvas = new Set(input.onCanvas);
  const out: Array<{ blockId: string; name: string }> = [];
  for (const [blockId, by] of input.edits) {
    if (by === input.me || !onCanvas.has(blockId)) continue;
    const entry = input.blocks.find((b) => b.blockId === blockId);
    const was = input.before.get(blockId);
    if (!entry || was === undefined || entry.version <= was) continue;
    out.push({ blockId, name: entry.authorName });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The connection
// ---------------------------------------------------------------------------

const flashTimers = new Map<string, ReturnType<typeof setTimeout>>();

function startFlash(targets: Array<{ blockId: string; name: string }>) {
  if (!targets.length) return;
  useCanvasLiveStore.setState((s) => ({
    flash: { ...s.flash, ...Object.fromEntries(targets.map((t) => [t.blockId, t.name])) },
  }));
  for (const { blockId } of targets) {
    const was = flashTimers.get(blockId);
    if (was) clearTimeout(was);
    flashTimers.set(
      blockId,
      setTimeout(() => {
        flashTimers.delete(blockId);
        useCanvasLiveStore.setState((s) => {
          const next = { ...s.flash };
          delete next[blockId];
          return { flash: next };
        });
      }, FLASH_MS)
    );
  }
}

function clearFlashes() {
  for (const t of flashTimers.values()) clearTimeout(t);
  flashTimers.clear();
}

/** Open the workspace's live canvas; returns its teardown. Exported for tests (the hook below mounts it). */
export function openCanvasLive(workspaceId: string): () => void {
  const ydoc = new Y.Doc();
  const map = ydoc.getMap<CanvasLiveEntry>(CANVAS_LIVE_MAP);
  let closed = false;
  /** Edits waiting for the next read: block id → who made them. */
  let edits = new Map<string, string>();
  let rereadTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  /** When this spell in poll mode started (or the socket was last opened again during it). */
  let pollSince = 0;
  /** Syncs so far: the first is the page's own load, every later one is a reconnect. */
  let syncs = 0;
  /** S3 — room changes waiting for the next read (People, the check-outs). */
  const roomPending = new Set<CanvasRoomKey>();
  let roomTimer: ReturnType<typeof setTimeout> | null = null;
  let hereTimer: ReturnType<typeof setInterval> | null = null;

  /** Who is here, from the presence states as they stand now (set only when it changed). */
  const setHere = () => {
    const next = presentUsers(provider.awareness?.getStates() ?? new Map());
    if (!sameIds(next, useCanvasLiveStore.getState().here))
      useCanvasLiveStore.setState({ here: next });
  };

  /** Read People and/or the check-outs again; changes arriving together make one read of each. */
  const roomReread = (keys: Iterable<CanvasRoomKey>) => {
    for (const k of keys) roomPending.add(k);
    if (roomTimer) clearTimeout(roomTimer);
    roomTimer = setTimeout(() => {
      roomTimer = null;
      if (closed) return;
      const keysNow = new Set(roomPending);
      roomPending.clear();
      if (keysNow.has("people")) {
        void usePeopleStore.getState().load(workspaceId);
        void useCommandsStore.getState().invalidateWorkspaces();
      }
      // Only when something on this page shows the check-outs (they load on first use otherwise).
      if (keysNow.has("leases") && useLeaseStore.getState().byWorkspace[workspaceId])
        void useLeaseStore.getState().load(workspaceId);
    }, REREAD_MS);
  };

  const reread = () => {
    if (rereadTimer) clearTimeout(rereadTimer);
    rereadTimer = setTimeout(() => {
      rereadTimer = null;
      void (async () => {
        const batch = edits;
        edits = new Map();
        const shared = useSharedStore.getState();
        if (shared.workspaceId !== workspaceId) return;
        const before = new Map(shared.blocks.map((b) => [b.blockId, b.version]));
        await shared.refresh();
        if (closed) return;
        const after = useSharedStore.getState();
        startFlash(
          flashTargets({
            edits: batch,
            before,
            blocks: after.blocks,
            onCanvas: useCanvasStore.getState().foreignIds,
            me: after.me?.id,
          })
        );
      })();
    }, REREAD_MS);
  };

  /** One read after `ms`, then the next at twice that (up to POLL_MAX_MS). A hidden tab skips the read, not the step. */
  const pollAfter = (ms: number) => {
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (!polling || closed) return;
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void useSharedStore.getState().refresh();
        // S3: down this long on a tab someone is looking at: open the socket again now.
        if (Date.now() - pollSince >= RECONNECT_MS) {
          pollSince = Date.now();
          reconnect();
        }
      }
      pollAfter(Math.min(ms * 2, POLL_MAX_MS));
    }, ms);
  };
  const startPoll = () => {
    if (polling || closed) return;
    polling = true;
    pollSince = Date.now();
    stopHere();
    useCanvasLiveStore.setState({ mode: "poll", here: [] });
    pollAfter(POLL_MS);
  };
  const stopPoll = () => {
    polling = false;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  };
  const stopHere = () => {
    if (hereTimer) clearInterval(hereTimer);
    hereTimer = null;
  };

  map.observe((event) => {
    for (const key of event.keysChanged) {
      const entry = map.get(key);
      if (entry?.op === "edit") edits.set(key, entry.by);
    }
    reread();
  });

  // S3 — People or the check-outs changed. What the first sync brings is the room as it was before this page loaded
  // them itself, so only changes after it count.
  const room = ydoc.getMap<CanvasRoomEntry>(CANVAS_ROOM_MAP);
  room.observe((event) => {
    if (syncs === 0) return;
    const keys = [...event.keysChanged].filter(
      (k): k is CanvasRoomKey => k === "people" || k === "leases"
    );
    if (keys.length) roomReread(keys);
  });

  const provider = new HocuspocusProvider({
    url: `${API_URL.replace(/^http/i, "ws")}/collab/canvas/${workspaceId}`,
    name: canvasLiveDocName(workspaceId),
    document: ydoc,
    token: async () => (await getActiveClerkToken()) ?? "",
    // Every (re)connect: the list again, so whatever changed while this tab was away shows now.
    onSynced: ({ state }) => {
      if (!state || closed) return;
      stopPoll();
      useCanvasLiveStore.setState({ mode: "live" });
      reread();
      // S3: a reconnect also reads People and the check-outs (whatever moved while it was down).
      if (syncs++ > 0) roomReread(["people", "leases"]);
      // Who is here as the states stand now, and again every HERE_MS while live.
      setHere();
      stopHere();
      hereTimer = setInterval(() => {
        if (!closed) setHere();
      }, HERE_MS);
    },
    onStatus: ({ status }) => {
      if (closed) return;
      if (status === "connected") announce();
      if (status === "disconnected") startPoll();
    },
    onAuthenticationFailed: ({ reason }) => {
      if (closed) return;
      // No longer a member (or the workspace is gone): asking again can only be refused. The REST reads say so too.
      if (isTerminalAuthFailure(reason)) {
        stopPoll();
        stopHere();
        provider.destroy();
        useCanvasLiveStore.setState({ mode: "off", here: [] });
        // S3: am I still in this workspace? If not, the page goes Home (lib/collab/membership.ts).
        void suspectRemoved(workspaceId);
        return;
      }
      startPoll();
    },
    // The server let go of this document while the socket stays up (the minute's membership check): open it again,
    // so the server decides afresh. Someone no longer a member is refused, and it stops there (above).
    onClose: () => {
      setTimeout(() => {
        // A socket that closed reconnects by itself; only a document let go on a live socket needs this.
        if (closed || provider.isAuthenticated) return;
        if (provider.configuration.websocketProvider.webSocket?.readyState !== 1) return;
        provider.detach();
        provider.attach();
      }, 0);
    },
    onAwarenessChange: () => {
      if (closed) return;
      setHere();
    },
  });

  /**
   * S3 — open the socket again. A socket that is up but whose document was refused (a sign-in that failed for a
   * passing reason) only needs the document asked for again; a socket that is down is closed and opened afresh,
   * rather than waiting out the provider's own backoff.
   */
  function reconnect() {
    if (closed) return;
    if (provider.configuration.websocketProvider.webSocket?.readyState === 1) {
      provider.detach();
      provider.attach();
      return;
    }
    provider.disconnect();
    void provider.connect();
  }

  /**
   * Say I am here, on every new socket. The server writes the user id itself (whatever this says) and takes one
   * update per 5 s. Twice, because the server marked this tab gone one step past its last update when the previous
   * socket closed, and an update only counts when it is newer than that.
   */
  function announce() {
    const state: CanvasPresenceState = { user: useCanvasStore.getState().me ?? "" };
    provider.awareness?.setLocalState(state);
    provider.awareness?.setLocalState({ ...state });
  }

  useCanvasLiveStore.setState({ workspaceId, mode: "connecting", here: [], flash: {} });

  return () => {
    closed = true;
    if (rereadTimer) clearTimeout(rereadTimer);
    if (roomTimer) clearTimeout(roomTimer);
    stopPoll();
    stopHere();
    clearFlashes();
    provider.destroy();
    ydoc.destroy();
    useCanvasLiveStore.setState({ workspaceId: null, mode: "off", here: [], flash: {} });
  };
}

/**
 * Mounted by the workspace page, so who is here holds while the canvas is closed. `workspaceId` is null while the
 * switch is off or the workspace has one member (K6's useCollabTeam): then nothing opens.
 */
export function useCanvasLive(workspaceId: string | null): void {
  useEffect(() => {
    if (!workspaceId) return;
    return openCanvasLive(workspaceId);
  }, [workspaceId]);
}
