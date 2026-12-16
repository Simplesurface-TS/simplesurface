"use client";

/**
 * Collaboration V1 (K6): a workspace's Team thread on real data. GET /workspaces/:id/team (since the cursor after the
 * first read) and POST to send a line. No live channel: the thread re-reads when the tab comes back after a while away
 * (lib/use-came-back.ts) and on Refresh (useTeamThread). A line someone else sent shows on the next read.
 *
 * A refusal carries a copy:collab.LINES entry (`line`, `vars`); a failure without one reads as `team_failed`.
 *
 * Unread (the top bar's Team count): GET /workspaces/:id/team/unread, one poller per tab (useTeamUnreadPoll, mounted
 * once by the Team panel host). It asks at most about once a minute, only while the tab shows and the server hasn't
 * asked us to wait (S2's busy line), and when the tab comes back. The route has its own READ_LIMIT counter (300 a
 * minute per person), so even ten open tabs ask ten times a minute. An open thread marks itself read (POST
 * .../team/read, through its newest line) when it shows a line it hadn't, and re-reads when the count says someone
 * wrote.
 */

import { useEffect } from "react";
import { create } from "zustand";
import type {
  CollabLineId,
  TeamLine,
  TeamPostReply,
  TeamThreadReply,
  TeamUnreadReply,
} from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";
import { readWithRetry } from "@/lib/api-read";
import { useBusyStore } from "@/lib/busy-store";
import { onCameBack } from "@/lib/use-came-back";

/** The unread count is asked every this long while the tab shows; */
export const TEAM_POLL_MS = 60_000;
/** a return to the tab asks again, but no sooner than this after the last ask. */
const TEAM_POLL_MIN_GAP_MS = 55_000;

export interface TeamNotice {
  line: CollabLineId;
  vars?: Record<string, string | number>;
}

export interface TeamEntry {
  status: "loading" | "ok" | "error";
  lines: TeamLine[];
  cursor: string | null;
  maxChars: number;
  /** When the thread was last read (for "Updated 14:14"). */
  readAt: number | null;
}

interface TeamStore {
  byWorkspace: Record<string, TeamEntry>;
  /** The unread count by workspace, with when it was last asked (epoch ms). */
  unread: Record<string, TeamUnreadReply & { askedAt: number }>;
  /** The line each workspace was last marked read through, so two open views mark it once. */
  readThrough: Record<string, string>;
  loadUnread: (workspaceId: string) => Promise<void>;
  /** Marks the thread read through the newest line I have (nothing to do when it's empty or already marked). */
  markRead: (workspaceId: string) => Promise<void>;
  /** Reads what is new since the cursor (everything on the first read). */
  load: (workspaceId: string) => Promise<void>;
  /** Sends a line; null on success, else the line to show. */
  post: (workspaceId: string, text: string) => Promise<TeamNotice | null>;
}

const EMPTY: TeamEntry = {
  status: "loading",
  lines: [],
  cursor: null,
  maxChars: 2000,
  readAt: null,
};
const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}/team`;

/** Adds lines by id, oldest first (a line read and also just sent shows once). */
function merge(a: TeamLine[], b: TeamLine[]): TeamLine[] {
  const seen = new Set(a.map((l) => l.id));
  return [...a, ...b.filter((l) => !seen.has(l.id))];
}

function noticeOf(err: unknown): TeamNotice {
  const body = (err as { body?: { line?: unknown; vars?: unknown } } | null)?.body;
  return typeof body?.line === "string"
    ? { line: body.line as CollabLineId, vars: (body.vars as TeamNotice["vars"]) ?? undefined }
    : { line: "team_failed" };
}

const inflight = new Map<string, Promise<void>>();
const unreadInflight = new Map<string, Promise<void>>();

export const useTeamStore = create<TeamStore>()((set, get) => ({
  byWorkspace: {},
  unread: {},
  readThrough: {},

  loadUnread: (workspaceId) => {
    const running = unreadInflight.get(workspaceId);
    if (running) return running;
    const askedAt = Date.now();
    const run = apiFetch<TeamUnreadReply>(`${base(workspaceId)}/unread`)
      .then((r) => {
        if (typeof r?.unread !== "number") return;
        set((s) => ({
          unread: { ...s.unread, [workspaceId]: { unread: r.unread, lastAt: r.lastAt, askedAt } },
        }));
      })
      // A failed ask keeps the last count; the next tick asks again (no retry here: it would double the load).
      .catch(() => {})
      .finally(() => unreadInflight.delete(workspaceId));
    unreadInflight.set(workspaceId, run);
    return run;
  },

  markRead: async (workspaceId) => {
    const through = get().byWorkspace[workspaceId]?.cursor;
    if (!through || get().readThrough[workspaceId] === through) return;
    const was = get().unread[workspaceId];
    set((s) => ({
      readThrough: { ...s.readThrough, [workspaceId]: through },
      unread: {
        ...s.unread,
        [workspaceId]: { unread: 0, lastAt: was?.lastAt ?? null, askedAt: was?.askedAt ?? 0 },
      },
    }));
    try {
      const r = await apiFetch<TeamUnreadReply>(`${base(workspaceId)}/read`, {
        method: "POST",
        body: JSON.stringify({ through }),
      });
      if (typeof r?.unread === "number")
        set((s) => ({
          unread: {
            ...s.unread,
            [workspaceId]: { unread: r.unread, lastAt: r.lastAt, askedAt: Date.now() },
          },
        }));
    } catch {
      // Not marked: the next open view tries again.
      set((s) => {
        const readThrough = { ...s.readThrough };
        delete readThrough[workspaceId];
        return { readThrough };
      });
    }
  },

  load: (workspaceId) => {
    const running = inflight.get(workspaceId);
    if (running) return running;
    const run = (async () => {
      const prev = get().byWorkspace[workspaceId] ?? EMPTY;
      if (!get().byWorkspace[workspaceId])
        set((s) => ({ byWorkspace: { ...s.byWorkspace, [workspaceId]: EMPTY } }));
      try {
        const q = prev.cursor ? `?after=${encodeURIComponent(prev.cursor)}` : "";
        const r = await readWithRetry(() => apiFetch<TeamThreadReply>(`${base(workspaceId)}${q}`));
        if (!Array.isArray(r?.lines)) throw new Error("team: unexpected reply");
        set((s) => {
          const cur = s.byWorkspace[workspaceId] ?? prev;
          return {
            byWorkspace: {
              ...s.byWorkspace,
              [workspaceId]: {
                status: "ok",
                lines: merge(cur.lines, r.lines),
                cursor: r.cursor ?? cur.cursor,
                maxChars: r.maxChars || cur.maxChars,
                readAt: Date.now(),
              },
            },
          };
        });
      } catch {
        set((s) => {
          const cur = s.byWorkspace[workspaceId] ?? prev;
          return {
            byWorkspace: {
              ...s.byWorkspace,
              [workspaceId]: { ...cur, status: cur.readAt ? "ok" : "error" },
            },
          };
        });
      }
    })().finally(() => inflight.delete(workspaceId));
    inflight.set(workspaceId, run);
    return run;
  },

  post: async (workspaceId, text) => {
    const t = text.trim();
    if (!t) return null;
    try {
      await apiFetch<TeamPostReply>(base(workspaceId), {
        method: "POST",
        body: JSON.stringify({ text: t }),
      });
      // Read since the cursor: my line, and anything another person sent meanwhile, in order.
      await get().load(workspaceId);
      return null;
    } catch (err) {
      return noticeOf(err);
    }
  },
}));

/**
 * The open workspace's thread: read on first use, then again when the tab comes back (one event for focus and
 * visibility, after 30 s away, at most once a minute), while `enabled` (the Team row or thread is showing).
 */
export function useTeamThread(workspaceId: string | null, enabled: boolean): TeamEntry | null {
  const entry = useTeamStore((s) => (workspaceId ? s.byWorkspace[workspaceId] : undefined));
  const load = useTeamStore((s) => s.load);
  useEffect(() => {
    if (!enabled || !workspaceId) return;
    void load(workspaceId);
    return onCameBack(() => void load(workspaceId));
  }, [enabled, workspaceId, load]);
  return entry ?? null;
}

/** The workspace's unread Team count, as the poller last read it. */
export function useTeamUnread(workspaceId: string | null): number {
  return useTeamStore((s) => (workspaceId ? (s.unread[workspaceId]?.unread ?? 0) : 0));
}

/**
 * The one unread poller: asks on mount, every TEAM_POLL_MS, and when the tab comes back; never while the tab is
 * hidden or the server has asked us to wait, and never sooner than TEAM_POLL_MIN_GAP_MS after the last ask.
 */
export function useTeamUnreadPoll(workspaceId: string | null, enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !workspaceId) return;
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      const busyUntil = useBusyStore.getState().until;
      if (busyUntil && busyUntil > Date.now()) return;
      const asked = useTeamStore.getState().unread[workspaceId]?.askedAt ?? 0;
      if (Date.now() - asked < TEAM_POLL_MIN_GAP_MS) return;
      void useTeamStore.getState().loadUnread(workspaceId);
    };
    tick();
    const timer = setInterval(tick, TEAM_POLL_MS);
    const off = onCameBack(tick);
    return () => {
      clearInterval(timer);
      off();
    };
  }, [enabled, workspaceId]);
}
