"use client";

/**
 * Sprint 8 — Moe sessions panel state.
 *
 * Three concerns:
 *   - `currentRunId`: the sessionId threaded through the next
 *     moe-prompt POST so follow-up messages continue the
 *     conversation. `null` means "start fresh on next send".
 *   - `sessionsByWorkspace`: paginated list cache keyed by ws id.
 *     Each entry tracks the rows we've loaded plus an exhausted
 *     flag and a fetch-in-flight flag.
 *   - `panelOpen`: persists across reloads via localStorage, same
 *     pattern as the sources panel.
 *
 * Loading a single session detail is NOT persisted here — the
 * moe-prompt hydrates its chat state directly from the API
 * response so the sessions store stays about "list + identity",
 * not "chat render state".
 */

import { create } from "zustand";
import type { SessionSummary } from "./sessions-api";
import { plainError } from "./moe-error-messages";
import { readWithRetry } from "./api-read";
import {
  fetchSessions,
  deleteSession,
  forkSession,
  promoteMainThread as promoteMainThreadApi,
} from "./sessions-api";

const PANEL_OPEN_KEY = "blitz:sessions-panel-open";
const PAGE_SIZE = 20;

function loadPanelOpen(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PANEL_OPEN_KEY);
    if (raw === null) return null;
    return raw === "1" || raw === "true";
  } catch {
    return null;
  }
}

function persistPanelOpen(open: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PANEL_OPEN_KEY, open ? "1" : "0");
  } catch {
    /* best-effort */
  }
}

/**
 * "New chat" clears the in-memory thread and does not create a History row until the first
 * send. Without a marker, a page reload auto-resumes the most recent saved chat and the empty
 * slate looks like it vanished. sessionStorage keeps the empty welcome across reload without
 * inventing an empty History entry.
 */
function freshChatKey(workspaceId: string): string {
  return `blitz:moe-fresh-chat:${workspaceId}`;
}

/** True when the analyst asked for a new empty chat and has not sent or opened another yet. */
export function preferFreshMoeChat(workspaceId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(freshChatKey(workspaceId)) === "1";
  } catch {
    return false;
  }
}

export function markFreshMoeChat(workspaceId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(freshChatKey(workspaceId), "1");
  } catch {
    /* best-effort */
  }
}

export function clearFreshMoeChat(workspaceId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(freshChatKey(workspaceId));
  } catch {
    /* best-effort */
  }
}

/**
 * History lists only chats that have a question or answer. An unsent New chat is never saved;
 * a just-started optimistic row (message_count 0) stays visible while it is the open/running chat.
 */
export function historyListRuns(
  runs: SessionSummary[],
  currentRunId: string | null
): SessionSummary[] {
  return runs.filter((r) => r.message_count > 0 || r.id === currentRunId || r.status === "running");
}

interface WorkspaceEntry {
  runs: SessionSummary[];
  /**
   * Side threads (forks + promoted-chain descendants) grouped by parent run
   * id. The panel renders each list nested under its parent row, collapsed.
   * Optional so older partial fixtures still satisfy the type — real store
   * writes always populate it (defaulting to `{}`).
   */
  sideThreadsByParent?: Record<string, SessionSummary[]>;
  /** True once a load returned fewer rows than requested. */
  exhausted: boolean;
  /** In-flight flag. Stacks on top of the list so components can render a spinner. */
  loading: boolean;
  /** Last fetch epoch; for future staleness checks. */
  loadedAt: number | null;
  /** Most recent fetch error (non-null → render an error banner). */
  error: string | null;
}

interface SessionsState {
  currentRunId: string | null;
  /**
   * The workspace `currentRunId` belongs to. Moe runs are workspace-scoped, so a
   * run id is only ever read back for the workspace it was set in (see
   * `currentRunIdIn`): coming back from Home into another workspace can never
   * pick up the last workspace's chat (Home v3 walk B1: the new workspace's
   * panel fetched the previous workspace's run, 404'd, and the send crashed).
   */
  currentRunWorkspaceId: string | null;
  /** `currentRunId` if it belongs to `workspaceId`, else null. */
  currentRunIdIn: (workspaceId: string | null | undefined) => string | null;
  /**
   * Called by the mounted Moe chat for its workspace. A run id set without a
   * workspace (the palette, a canvas block's "open in Moe", the bench) is
   * adopted by it; a run id from ANOTHER workspace is dropped.
   */
  claimRunScope: (workspaceId: string) => void;
  panelOpen: boolean;
  /** Keyed by workspaceId. One entry per workspace the user visits. */
  sessionsByWorkspace: Record<string, WorkspaceEntry>;

  /** Point at a run. Pass its workspace; without one, the mounted chat adopts it (`claimRunScope`). */
  setCurrentRunId: (runId: string | null, workspaceId?: string | null) => void;
  /**
   * Bumped by `openThread`. MoePrompt re-reads the thread whenever it changes,
   * even when `currentRunId` did not (the thread already on screen).
   */
  threadOpenSeq: number;
  /**
   * Explicitly open a thread: point at it AND have the chat re-read it from
   * the server, even when it is the one already on screen (a History pick, or
   * a run that ended while its stream was lost).
   */
  openThread: (runId: string, workspaceId?: string | null) => void;
  setPanelOpen: (open: boolean) => void;
  togglePanel: () => void;

  /** Replace-fetch: drops the existing cache for the workspace and refetches page 1. */
  refreshSessions: (workspaceId: string) => Promise<void>;
  /** Append-fetch: loads the next offset batch. No-op when exhausted / already loading. */
  loadMoreSessions: (workspaceId: string) => Promise<void>;
  /** Insert (or update) a row locally — used after a fresh run's `run:started` lands. */
  upsertSession: (workspaceId: string, run: SessionSummary) => void;
  /** DELETE + remove from cache. */
  deleteSession: (workspaceId: string, runId: string) => Promise<void>;
  /**
   * "Try a different angle" / assistant handoff — fork a conversation and
   * refresh the list. Returns the new run id so the caller can open it.
   */
  forkSession: (
    workspaceId: string,
    runId: string,
    body: {
      atSequenceNum?: number;
      atMessageId?: string;
      agentId?: string | null;
      modelId?: string | null;
      promoteToMain?: boolean;
    }
  ) => Promise<string>;
  /** "Make this the main thread" — promote a fork, then refresh the list. */
  promoteMainThread: (workspaceId: string, runId: string) => Promise<void>;
}

function emptyEntry(): WorkspaceEntry {
  return {
    runs: [],
    sideThreadsByParent: {},
    exhausted: false,
    loading: false,
    loadedAt: null,
    error: null,
  };
}

/**
 * Stable reference used by the selector. A fresh emptyEntry() on
 * every call triggers React's "getSnapshot must be cached" warning
 * (and a real infinite render loop in strict mode) — the selector
 * below falls back to this singleton so repeated empty reads share
 * identity.
 */
const EMPTY_WORKSPACE_ENTRY: WorkspaceEntry = Object.freeze({
  runs: [],
  sideThreadsByParent: {},
  exhausted: false,
  loading: false,
  loadedAt: null,
  error: null,
}) as WorkspaceEntry;

export const useSessionsStore = create<SessionsState>()((set, get) => ({
  currentRunId: null,
  currentRunWorkspaceId: null,
  currentRunIdIn: (workspaceId) => {
    const s = get();
    return workspaceId && s.currentRunWorkspaceId === workspaceId ? s.currentRunId : null;
  },
  claimRunScope: (workspaceId) => {
    const s = get();
    if (s.currentRunWorkspaceId === workspaceId) return;
    if (s.currentRunWorkspaceId === null) {
      if (s.currentRunId !== null) set({ currentRunWorkspaceId: workspaceId });
      return;
    }
    set({ currentRunId: null, currentRunWorkspaceId: workspaceId });
  },
  panelOpen: loadPanelOpen() ?? true,
  sessionsByWorkspace: {},

  setCurrentRunId: (runId, workspaceId) =>
    set({ currentRunId: runId, currentRunWorkspaceId: workspaceId ?? null }),
  threadOpenSeq: 0,
  openThread: (runId, workspaceId) =>
    set((s) => ({
      currentRunId: runId,
      currentRunWorkspaceId: workspaceId ?? null,
      threadOpenSeq: s.threadOpenSeq + 1,
    })),

  setPanelOpen: (open) => {
    persistPanelOpen(open);
    set({ panelOpen: open });
  },
  togglePanel: () =>
    set((s) => {
      const next = !s.panelOpen;
      persistPanelOpen(next);
      return { panelOpen: next };
    }),

  refreshSessions: async (workspaceId) => {
    // Collaboration S2: the list keeps what it shows while it re-reads (it used to empty itself first, so one failed
    // read left the history blank), and a passing failure is asked once more (lib/api-read.ts).
    set((s) => ({
      sessionsByWorkspace: {
        ...s.sessionsByWorkspace,
        [workspaceId]: { ...(s.sessionsByWorkspace[workspaceId] ?? emptyEntry()), loading: true },
      },
    }));
    try {
      const resp = await readWithRetry(() =>
        fetchSessions(workspaceId, { limit: PAGE_SIZE, offset: 0 })
      );
      set((s) => ({
        sessionsByWorkspace: {
          ...s.sessionsByWorkspace,
          [workspaceId]: {
            runs: resp.runs,
            sideThreadsByParent: resp.side_threads ?? {},
            exhausted: resp.runs.length < PAGE_SIZE,
            loading: false,
            loadedAt: Date.now(),
            error: null,
          },
        },
      }));
    } catch (err) {
      set((s) => ({
        sessionsByWorkspace: {
          ...s.sessionsByWorkspace,
          [workspaceId]: {
            ...(s.sessionsByWorkspace[workspaceId] ?? emptyEntry()),
            loading: false,
            error: plainError(err, "Couldn't load your chats. Try again."),
          },
        },
      }));
    }
  },

  loadMoreSessions: async (workspaceId) => {
    const entry = get().sessionsByWorkspace[workspaceId];
    if (!entry || entry.loading || entry.exhausted) return;
    set((s) => ({
      sessionsByWorkspace: {
        ...s.sessionsByWorkspace,
        [workspaceId]: { ...entry, loading: true },
      },
    }));
    try {
      const resp = await fetchSessions(workspaceId, {
        limit: PAGE_SIZE,
        offset: entry.runs.length,
      });
      set((s) => {
        const existing = s.sessionsByWorkspace[workspaceId] ?? emptyEntry();
        const existingIds = new Set(existing.runs.map((r) => r.id));
        const merged = [...existing.runs];
        for (const r of resp.runs) if (!existingIds.has(r.id)) merged.push(r);
        return {
          sessionsByWorkspace: {
            ...s.sessionsByWorkspace,
            [workspaceId]: {
              runs: merged,
              // Merge the newly-paged parents' side threads into what we have.
              sideThreadsByParent: {
                ...(existing.sideThreadsByParent ?? {}),
                ...(resp.side_threads ?? {}),
              },
              exhausted: resp.runs.length < PAGE_SIZE,
              loading: false,
              loadedAt: Date.now(),
              error: null,
            },
          },
        };
      });
    } catch (err) {
      set((s) => ({
        sessionsByWorkspace: {
          ...s.sessionsByWorkspace,
          [workspaceId]: {
            ...(s.sessionsByWorkspace[workspaceId] ?? emptyEntry()),
            loading: false,
            error: plainError(err, "Couldn't load your chats. Try again."),
          },
        },
      }));
    }
  },

  upsertSession: (workspaceId, run) => {
    set((s) => {
      const existing = s.sessionsByWorkspace[workspaceId] ?? emptyEntry();
      const idx = existing.runs.findIndex((r) => r.id === run.id);
      const nextRuns = [...existing.runs];
      if (idx >= 0) {
        nextRuns[idx] = run;
      } else {
        // Newest-first sort, so prepend.
        nextRuns.unshift(run);
      }
      return {
        sessionsByWorkspace: {
          ...s.sessionsByWorkspace,
          [workspaceId]: { ...existing, runs: nextRuns },
        },
      };
    });
  },

  deleteSession: async (workspaceId, runId) => {
    // Optimistic UI: remove from the list immediately, then reverse
    // if the server rejects. Keeps the sessions panel snappy.
    const priorRuns = get().sessionsByWorkspace[workspaceId]?.runs ?? [];
    set((s) => ({
      sessionsByWorkspace: {
        ...s.sessionsByWorkspace,
        [workspaceId]: {
          ...(s.sessionsByWorkspace[workspaceId] ?? emptyEntry()),
          runs: priorRuns.filter((r) => r.id !== runId),
        },
      },
    }));
    try {
      await deleteSession(workspaceId, runId);
      if (get().currentRunId === runId) {
        set({ currentRunId: null });
      }
    } catch (err) {
      // Rollback.
      set((s) => ({
        sessionsByWorkspace: {
          ...s.sessionsByWorkspace,
          [workspaceId]: {
            ...(s.sessionsByWorkspace[workspaceId] ?? emptyEntry()),
            runs: priorRuns,
            error: plainError(err, "Couldn't delete that chat. Try again."),
          },
        },
      }));
      throw err;
    }
  },

  forkSession: async (workspaceId, runId, body) => {
    try {
      const resp = await forkSession(workspaceId, runId, body);
      // A fork changes the tree (new side thread, or a promote swap) —
      // refetch rather than trying to splice the nested structure by hand.
      await get().refreshSessions(workspaceId);
      return resp.run.id;
    } catch (err) {
      set((s) => ({
        sessionsByWorkspace: {
          ...s.sessionsByWorkspace,
          [workspaceId]: {
            ...(s.sessionsByWorkspace[workspaceId] ?? emptyEntry()),
            error: plainError(err, "Couldn't start a side thread — try again."),
          },
        },
      }));
      throw err;
    }
  },

  promoteMainThread: async (workspaceId, runId) => {
    try {
      await promoteMainThreadApi(workspaceId, runId);
      await get().refreshSessions(workspaceId);
    } catch (err) {
      set((s) => ({
        sessionsByWorkspace: {
          ...s.sessionsByWorkspace,
          [workspaceId]: {
            ...(s.sessionsByWorkspace[workspaceId] ?? emptyEntry()),
            error: plainError(err, "Couldn't switch the main thread."),
          },
        },
      }));
      throw err;
    }
  },
}));

/** Convenience selector: the entry for a workspace, with an empty-shape fallback. */
export function selectWorkspaceEntry(
  state: SessionsState,
  workspaceId: string | null
): WorkspaceEntry {
  if (!workspaceId) return EMPTY_WORKSPACE_ENTRY;
  return state.sessionsByWorkspace[workspaceId] ?? EMPTY_WORKSPACE_ENTRY;
}
