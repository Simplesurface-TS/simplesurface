"use client";

/**
 * First-step guides (Comms): which of the three small cards (packages/shared/src/guides.ts) may show.
 *
 * GET /user/guides once per page load answers the ones to keep hidden: closed with "Got it" on any device, or already
 * done. Until it answers, and if it fails, nothing shows: a guide is never worth a flash for someone who has done the
 * thing. "Got it" hides the card at once and is saved on the server. Doing the thing in this visit (`markGuideDone`)
 * hides it at once too; the server reads it from the record next time.
 */

import { useEffect } from "react";
import { create } from "zustand";
import type { GuideId, GuidesReply } from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";

interface GuidesStore {
  status: "idle" | "loading" | "ok" | "error";
  hidden: GuideId[];
  load: () => void;
  hide: (id: GuideId) => void;
  dismiss: (id: GuideId) => void;
}

const useGuidesStore = create<GuidesStore>()((set, get) => ({
  status: "idle",
  hidden: [],
  load: () => {
    if (get().status !== "idle") return;
    set({ status: "loading" });
    apiFetch<GuidesReply>("/user/guides")
      .then((r) => set((s) => ({ status: "ok", hidden: [...new Set([...s.hidden, ...r.hidden])] })))
      .catch(() => set({ status: "error" }));
  },
  hide: (id) => set((s) => (s.hidden.includes(id) ? s : { hidden: [...s.hidden, id] })),
  dismiss: (id) => {
    get().hide(id);
    // Best effort: the card is gone either way; a failed save only means it may come back next visit.
    apiFetch(`/user/guides/${id}/dismiss`, { method: "POST" }).catch(() => undefined);
  },
}));

/** The person did the thing in this visit: the guide goes now (the server reads it from the record next time). */
export function markGuideDone(id: GuideId): void {
  useGuidesStore.getState().hide(id);
}

/** Whether guide `id` shows: only where it applies (`applies`), once the server has answered, and not hidden. */
export function useGuide(id: GuideId, applies: boolean): { show: boolean; dismiss: () => void } {
  const status = useGuidesStore((s) => s.status);
  const hidden = useGuidesStore((s) => s.hidden.includes(id));
  const load = useGuidesStore((s) => s.load);
  useEffect(() => {
    if (applies) load();
  }, [applies, load]);
  return {
    show: applies && status === "ok" && !hidden,
    dismiss: () => useGuidesStore.getState().dismiss(id),
  };
}

/** Test hook: back to before the first load. */
export function __resetGuidesForTests(): void {
  useGuidesStore.setState({ status: "idle", hidden: [] });
}
