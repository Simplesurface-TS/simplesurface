"use client";

/**
 * Collaboration V1 (K7): check-out, on real data. The open workspace's live check-outs (GET /workspaces/:id/leases),
 * read on first use, when the tab comes back after a while away (lib/use-came-back.ts), after each of my own actions, and
 * whenever a simpledoc's socket reopens (the server closes them on every change, so a reopen means something moved).
 *
 * Check out / Check in / Release answer with the lease as it stands; a refusal (someone else got there first) carries
 * the lease that stands, which goes straight into the list. A workspace of one has no check-out (`team` false).
 */

import { useEffect } from "react";
import { create } from "zustand";
import type { ItemLease, LeaseActionReply, WorkspaceLeasesReply } from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";
import { readWithRetry } from "@/lib/api-read";
import { onCameBack } from "@/lib/use-came-back";

type Entry = { status: "loading" | "ok" | "error"; data?: WorkspaceLeasesReply };

/** What an action came to: done (with the check-in number when one was written), or refused with the lease that stands. */
export type LeaseOutcome =
  | { ok: true; version?: number }
  | { ok: false; lease: ItemLease | null; line: "holder" | "failed" };

interface LeaseStore {
  byWorkspace: Record<string, Entry>;
  /**
   * The line a document's check-out bar shows after an action ("Checked in as v3"), by document id. Kept here, not in
   * the bar: an Office file's editor (and the bar with it) is mounted again when its holder changes.
   */
  notes: Record<string, string | null>;
  setNote: (documentId: string, note: string | null) => void;
  load: (workspaceId: string) => Promise<void>;
  checkOut: (workspaceId: string, documentId: string) => Promise<LeaseOutcome>;
  checkIn: (workspaceId: string, documentId: string, note: string) => Promise<LeaseOutcome>;
  release: (workspaceId: string, documentId: string) => Promise<LeaseOutcome>;
}

const inflight = new Map<string, Promise<void>>();

export const useLeaseStore = create<LeaseStore>()((set, get) => {
  const act = async (
    workspaceId: string,
    path: string,
    body?: Record<string, unknown>
  ): Promise<LeaseOutcome> => {
    try {
      const r = await apiFetch<LeaseActionReply>(path, {
        method: "POST",
        body: JSON.stringify(body ?? {}),
      });
      await get().load(workspaceId);
      return r.version != null ? { ok: true, version: r.version } : { ok: true };
    } catch (err) {
      const b = (err as { body?: { lease?: ItemLease | null; line?: unknown } } | null)?.body;
      await get().load(workspaceId);
      return {
        ok: false,
        lease: b?.lease ?? null,
        line: b?.line === "holder" ? "holder" : "failed",
      };
    }
  };
  const doc = (id: string) => `/documents/${encodeURIComponent(id)}/lease`;

  return {
    byWorkspace: {},
    notes: {},
    setNote: (documentId, note) => set((s) => ({ notes: { ...s.notes, [documentId]: note } })),
    load: (workspaceId) => {
      const running = inflight.get(workspaceId);
      if (running) return running;
      const prev = get().byWorkspace[workspaceId];
      set((s) => ({
        byWorkspace: {
          ...s.byWorkspace,
          [workspaceId]: { status: prev?.data ? "ok" : "loading", data: prev?.data },
        },
      }));
      const p = readWithRetry(() =>
        apiFetch<WorkspaceLeasesReply>(`/workspaces/${encodeURIComponent(workspaceId)}/leases`)
      )
        .then((data) => {
          if (!Array.isArray(data?.leases)) throw new Error("leases: unexpected reply");
          set((s) => ({
            byWorkspace: { ...s.byWorkspace, [workspaceId]: { status: "ok", data } },
          }));
        })
        .catch(() => {
          set((s) => ({
            byWorkspace: {
              ...s.byWorkspace,
              [workspaceId]: { status: prev?.data ? "ok" : "error", data: prev?.data },
            },
          }));
        })
        .finally(() => inflight.delete(workspaceId));
      inflight.set(workspaceId, p);
      return p;
    },
    checkOut: (workspaceId, documentId) => act(workspaceId, doc(documentId)),
    checkIn: (workspaceId, documentId, note) =>
      act(workspaceId, `${doc(documentId)}/checkin`, note.trim() ? { note: note.trim() } : {}),
    release: (workspaceId, documentId) => act(workspaceId, `${doc(documentId)}/release`),
  };
});

/**
 * The workspace's check-outs, while `enabled` (the switch on and a second person in): read on first use, then again
 * when the tab comes back (one event for focus and visibility, after 30 s away, at most once a minute).
 */
export function useWorkspaceLeases(
  workspaceId: string | null,
  enabled: boolean
): WorkspaceLeasesReply | null {
  const entry = useLeaseStore((s) => (workspaceId ? s.byWorkspace[workspaceId] : undefined));
  const load = useLeaseStore((s) => s.load);
  useEffect(() => {
    if (!enabled || !workspaceId) return;
    void load(workspaceId);
    return onCameBack(() => void load(workspaceId));
  }, [enabled, workspaceId, load]);
  return enabled ? (entry?.data ?? null) : null;
}

/** The live lease on one document, from the workspace's list (null: nobody holds it, or not loaded yet). */
export const leaseOf = (data: WorkspaceLeasesReply | null, documentId: string): ItemLease | null =>
  data?.leases.find((l) => l.itemId === documentId) ?? null;

/** "14:02", in the reader's own clock. */
export function clockOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
