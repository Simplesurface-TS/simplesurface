"use client";

/**
 * Collaboration V1 (K3): the real people of the open workspace, for the People dialog and the header's count.
 *
 * GET /workspaces/:id/people once per workspace (and again after every change). Each action answers with a line of
 * copy:collab.LINES (`line`, `vars`): the server's refusals carry theirs, and a failure that carries none reads as
 * `people_failed`, so a code never reaches the screen. After a change the workspace list is refreshed too, so the
 * sidebar marker, the switcher and All workspaces count the same people.
 *
 * Collaboration S3: a failed load does not stick. One that still fails after S2's one retry (lib/api-read.ts) is
 * asked again when the tab comes back and on a backing-off timer while the tab is visible (PEOPLE_RETRY_MS, doubling
 * up to PEOPLE_RETRY_MAX_MS), so the owner's `team`, and with it the live canvas, comes back without a reload. The live
 * canvas also reads People again on every `people` pointer and every reconnect (lib/collab/live.ts). A 403 or 404 is
 * not a passing failure: what was shown goes, and lib/collab/membership.ts checks whether I am still in the workspace.
 */

import { useEffect } from "react";
import { create } from "zustand";
import type {
  AddPersonReply,
  CollabLineId,
  CollabRole,
  WorkspacePeople,
} from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";
import { readWithRetry } from "@/lib/api-read";
import { useCommandsStore } from "@/lib/commands-store";
import { onCameBack } from "@/lib/use-came-back";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { suspectRemoved } from "./membership";
import { useCollabEnabled } from "./use-collab";

/** A People load that failed for good is asked again after this, */
export const PEOPLE_RETRY_MS = 15_000;
/** and each next time twice as long, up to this. */
export const PEOPLE_RETRY_MAX_MS = 120_000;

/** A line to show after an action. */
export interface PeopleNotice {
  kind: "ok" | "bad";
  line: CollabLineId;
  vars?: Record<string, string | number>;
}

/** `stale`: the last read failed and `data` is the list from before it (top bar B: the faces stay, with a dot). */
type Entry = { status: "loading" | "ok" | "error"; data?: WorkspacePeople; stale?: boolean };
type Role = Exclude<CollabRole, "owner">;

interface PeopleStore {
  byWorkspace: Record<string, Entry>;
  load: (workspaceId: string) => Promise<void>;
  add: (workspaceId: string, email: string, role: Role, pays: boolean) => Promise<PeopleNotice>;
  change: (
    workspaceId: string,
    who: { kind: "member" | "invite"; id: string },
    patch: { role?: Role; pays?: boolean }
  ) => Promise<PeopleNotice | null>;
  remove: (
    workspaceId: string,
    who: { kind: "member" | "invite"; id: string }
  ) => Promise<PeopleNotice | null>;
}

/** The server's line, or `people_failed` when it sent none (offline, a 500). */
function noticeOf(err: unknown): PeopleNotice {
  const body = (err as { body?: { line?: unknown; vars?: unknown } } | null)?.body;
  return typeof body?.line === "string"
    ? {
        kind: "bad",
        line: body.line as CollabLineId,
        vars: (body.vars as PeopleNotice["vars"]) ?? undefined,
      }
    : { kind: "bad", line: "people_failed" };
}

const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}`;
const pathOf = (workspaceId: string, who: { kind: "member" | "invite"; id: string }) =>
  `${base(workspaceId)}/${who.kind === "invite" ? "invites" : "people"}/${encodeURIComponent(who.id)}`;

const statusOf = (err: unknown): number | undefined => {
  const st = (err as { status?: unknown } | null)?.status;
  return typeof st === "number" ? st : undefined;
};

/** Loads running now, by workspace: several callers (a pointer, a came-back, a dialog opening) make one read. */
const inflight = new Map<string, Promise<void>>();

export const usePeopleStore = create<PeopleStore>()((set, get) => {
  /** Re-read People and the workspace list after a change (both count the same people). */
  const refresh = async (workspaceId: string) => {
    await Promise.all([
      get().load(workspaceId),
      useCommandsStore.getState().invalidateWorkspaces(),
    ]);
  };

  return {
    byWorkspace: {},

    load: (workspaceId) => {
      const running = inflight.get(workspaceId);
      if (running) return running;
      const prev = get().byWorkspace[workspaceId];
      set((s) => ({
        byWorkspace: {
          ...s.byWorkspace,
          [workspaceId]: {
            status: prev?.data ? "ok" : "loading",
            data: prev?.data,
            stale: prev?.stale,
          },
        },
      }));
      const p = (async () => {
        try {
          const data = await readWithRetry(() =>
            apiFetch<WorkspacePeople>(`${base(workspaceId)}/people`)
          );
          if (!Array.isArray(data?.people)) throw new Error("people: unexpected reply");
          set((s) => ({
            byWorkspace: { ...s.byWorkspace, [workspaceId]: { status: "ok", data } },
          }));
        } catch (err) {
          const status = statusOf(err);
          // Refused (no longer a member, or the workspace is gone): the old list is not mine to show any more.
          const refused = status === 403 || status === 404;
          set((s) => ({
            byWorkspace: {
              ...s.byWorkspace,
              [workspaceId]:
                prev?.data && !refused
                  ? { status: "ok", data: prev.data, stale: true }
                  : { status: "error" },
            },
          }));
          if (refused) void suspectRemoved(workspaceId);
        } finally {
          inflight.delete(workspaceId);
        }
      })();
      inflight.set(workspaceId, p);
      return p;
    },

    add: async (workspaceId, email, role, pays) => {
      try {
        const r = await apiFetch<AddPersonReply>(`${base(workspaceId)}/people`, {
          method: "POST",
          body: JSON.stringify({ email, role, pays }),
        });
        await refresh(workspaceId);
        return { kind: "ok", line: r.line as CollabLineId, vars: r.vars };
      } catch (err) {
        return noticeOf(err);
      }
    },

    change: async (workspaceId, who, patch) => {
      try {
        await apiFetch(pathOf(workspaceId, who), {
          method: "PATCH",
          body: JSON.stringify(patch),
        });
        await refresh(workspaceId);
        return null;
      } catch (err) {
        await get().load(workspaceId);
        return noticeOf(err);
      }
    },

    remove: async (workspaceId, who) => {
      try {
        await apiFetch(pathOf(workspaceId, who), { method: "DELETE" });
        await refresh(workspaceId);
        return null;
      } catch (err) {
        return noticeOf(err);
      }
    },
  };
});

/** S3: the next timed retry of a failed load, and how long the one after waits, by workspace (one for every caller). */
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const retryWait = new Map<string, number>();
/** Mounted readers of a failed workspace: the timer runs only while one is (none once the page has gone). */
const retryWatchers = new Map<string, number>();

export function stopPeopleRetry(workspaceId: string): void {
  const t = retryTimers.get(workspaceId);
  if (t) clearTimeout(t);
  retryTimers.delete(workspaceId);
}

/** A failed load: ask again after the current wait (a hidden tab waits for its came-back instead). */
function schedulePeopleRetry(workspaceId: string) {
  if (retryTimers.has(workspaceId)) return;
  const wait = retryWait.get(workspaceId) ?? PEOPLE_RETRY_MS;
  retryTimers.set(
    workspaceId,
    setTimeout(() => {
      retryTimers.delete(workspaceId);
      if (!retryWatchers.get(workspaceId)) return;
      if (usePeopleStore.getState().byWorkspace[workspaceId]?.status !== "error") return;
      retryWait.set(workspaceId, Math.min(wait * 2, PEOPLE_RETRY_MAX_MS));
      // A hidden tab asks nothing now; it tries again at the next step (or when it comes back).
      if (typeof document !== "undefined" && document.visibilityState === "hidden")
        return schedulePeopleRetry(workspaceId);
      void usePeopleStore.getState().load(workspaceId);
    }, wait)
  );
}

/** Tests only: forget the retry timers and waits. */
export function resetPeopleRetryForTests(): void {
  for (const t of retryTimers.values()) clearTimeout(t);
  retryTimers.clear();
  retryWait.clear();
  retryWatchers.clear();
  inflight.clear();
}

/**
 * The open workspace's people, loaded on first use while the switch is on. A load that failed is asked again (S3):
 * on a backing-off timer while the tab is visible, and when the tab comes back.
 */
export function useWorkspacePeople(workspaceId: string | null, enabled: boolean): Entry | null {
  const entry = usePeopleStore((s) => (workspaceId ? s.byWorkspace[workspaceId] : undefined));
  const load = usePeopleStore((s) => s.load);
  const missing = enabled && !!workspaceId && !entry;
  const failed = enabled && !!workspaceId && entry?.status === "error";
  useEffect(() => {
    if (missing && workspaceId && !usePeopleStore.getState().byWorkspace[workspaceId])
      void load(workspaceId);
  }, [missing, workspaceId, load]);
  useEffect(() => {
    if (!workspaceId) return;
    if (!failed) {
      // Loaded (or loading): the next failure starts from the first wait again.
      if (entry?.status === "ok") {
        stopPeopleRetry(workspaceId);
        retryWait.delete(workspaceId);
      }
      return;
    }
    retryWatchers.set(workspaceId, (retryWatchers.get(workspaceId) ?? 0) + 1);
    schedulePeopleRetry(workspaceId);
    const off = onCameBack(() => {
      if (usePeopleStore.getState().byWorkspace[workspaceId]?.status === "error")
        void load(workspaceId);
    });
    return () => {
      off();
      const left = (retryWatchers.get(workspaceId) ?? 1) - 1;
      if (left > 0) retryWatchers.set(workspaceId, left);
      else retryWatchers.delete(workspaceId);
    };
  }, [failed, workspaceId, load, entry?.status]);
  return entry ?? null;
}

/** K6 — the caller's place in the open workspace, from its real people (the workspace list's role until they load). */
export interface MyCollab {
  workspaceId: string | null;
  /** More than one member (people, not open invites): the only state in which anything but People shows. */
  team: boolean;
  role: CollabRole | null;
  /** The pay switch: the workspace's funding pays for my Moe (always true for the owner). */
  wsPays: boolean;
  ownerName: string;
}

/**
 * One hook for every collaboration element that shows only once a second person is in (everything but the People
 * button): the author chip and the Only you / Shared mark, the block menu's Share / Note, the Shared button and list,
 * presence, Team, the sidebar marker, the pay hint and check-out. Loads the open workspace's people while the switch
 * is on (`enabled`).
 */
export function useMyCollab(enabled: boolean): MyCollab {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspace?.id ?? null);
  const listed = useCommandsStore((c) => c.workspaces.find((w) => w.id === workspaceId));
  const entry = useWorkspacePeople(workspaceId, enabled);
  const data = entry?.data;
  if (!enabled) return { workspaceId, team: false, role: null, wsPays: false, ownerName: "" };
  const members = data?.people.filter((p) => p.kind === "member") ?? null;
  const me = members?.find((p) => p.id === data?.me);
  const owner = members?.find((p) => p.role === "owner");
  // Before People loads: the list's count, which counts open invites only for the owner, so the owner waits.
  const count =
    members?.length ?? (listed?.role && listed.role !== "owner" ? (listed.people?.count ?? 1) : 1);
  const role: CollabRole | null =
    me?.role ??
    (listed?.role === "viewer"
      ? "view"
      : listed?.role === "owner"
        ? "owner"
        : listed
          ? "edit"
          : null);
  return {
    workspaceId,
    team: count >= 2,
    role,
    wsPays: role === "owner" || (me ? me.pays : true),
    ownerName: owner?.name ?? listed?.people?.ownerName ?? "",
  };
}

/** More than one member in the open workspace while the switch is on (see useMyCollab). */
export function useCollabTeam(): boolean {
  const on = useCollabEnabled();
  return useMyCollab(on).team;
}
