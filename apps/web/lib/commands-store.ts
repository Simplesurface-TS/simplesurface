"use client";

/**
 * Sprint 12.5 (1.3) — single source of truth for the command-palette
 * data + the sidebar's workspaces list.
 *
 * Pre-1.3 the workspace-list fetch was duplicated:
 *   - apps/web/components/shell/app-header.tsx
 *   - apps/web/components/shell/app-sidebar.tsx
 * Both fetched `/workspaces` independently on auth, both kept their
 * own state, and a workspace created in one path didn't appear in
 * the other until a hard reload. This store consolidates them.
 *
 * CTPO refinement (decision 6): cache + invalidate, don't fetch-on-
 * open. The palette reads from `workspaces` directly; CRUD callsites
 * (create/rename/delete a workspace) call `invalidateWorkspaces()`
 * which triggers a single refetch fanning out to every consumer.
 *
 * Sprint 17.3 #3 (audit A11): extended with per-workspace skills +
 * persona-forks caches so the Ctrl+K palette can search registered
 * skills + saved persona forks without a fetch on every open. Cache
 * key is the workspace id — switching workspaces auto-invalidates by
 * path (the workspace-page mount triggers a fresh load). Documents,
 * canvas blocks, and skill runs read from their own dedicated stores
 * (useDocumentStore / useCanvasStore / useSkillRunsStore) — no cache
 * indirection needed because those are the canonical write paths and
 * the palette gets live data for free.
 */

import { create } from "zustand";
import { apiFetch } from "./api";
import { readWithRetry } from "./api-read";
import { fetchPersonaForks, type PersonaFork } from "./llmops-api";
import type { Workspace, WorkspaceFolder } from "@simplesurface/shared";

export type CommandsFetchStatus = "idle" | "loading" | "ok" | "error";

interface CommandsStoreState {
  workspaces: Workspace[];
  workspacesStatus: CommandsFetchStatus;
  /**
   * Fetch the workspace list from the API. No-op when a fetch is
   * already in flight (prevents the deduped header + sidebar effects
   * from racing on first paint).
   */
  loadWorkspaces: () => Promise<Workspace[]>;
  /**
   * Force-refresh the workspace list. Called by CRUD callsites
   * (the switcher and All workspaces rename/delete, Home create) so a
   * mutation shows up everywhere without prop drilling.
   */
  invalidateWorkspaces: () => Promise<void>;
  /**
   * Sprint 17.4.1 — direct write to support optimistic dnd-kit
   * reorder. See implementation comment for the rollback dance.
   */
  setWorkspaces: (next: Workspace[]) => void;

  /**
   * Sprint 17.4.2 — per-user folder list. Single global cache (the
   * user's own folders) fetched once on first sidebar render and
   * invalidated on folder CRUD.
   */
  folders: WorkspaceFolder[];
  foldersStatus: CommandsFetchStatus;
  loadFolders: () => Promise<WorkspaceFolder[]>;
  invalidateFolders: () => Promise<void>;
  setFolders: (next: WorkspaceFolder[]) => void;

  /**
   * Sprint 17.3 #3 — per-workspace caches for palette search.
   *
   * Map keyed by workspace id; a non-null entry means "loaded for
   * this workspace, use the value." Missing entry = needs load.
   * `loadingFor` is the workspace id whose load is currently in
   * flight (prevents palette-open + workspace-mount races from
   * double-fetching).
   */
  personaForksByWorkspace: Record<string, PersonaFork[]>;
  loadPersonaForksForWorkspace: (workspaceId: string) => Promise<void>;
  /**
   * Sprint 17.5.2b — invalidate hook for the persona-forks cache.
   * Called by the persona editor after save / delete so the
   * Moe-header badge updates immediately.
   */
  invalidatePersonaForksForWorkspace: (workspaceId: string) => Promise<void>;

  /** Reset the cache — called on sign-out / Clerk session change. */
  reset: () => void;
}

let inflight: Promise<Workspace[]> | null = null;
let foldersInflight: Promise<WorkspaceFolder[]> | null = null;
const personasInflight: Map<string, Promise<void>> = new Map();

export const useCommandsStore = create<CommandsStoreState>()((set, get) => ({
  workspaces: [],
  workspacesStatus: "idle",
  personaForksByWorkspace: {},

  loadWorkspaces: async () => {
    if (inflight) return inflight;
    set({ workspacesStatus: "loading" });
    inflight = readWithRetry(() => apiFetch<Workspace[]>("/workspaces"))
      .then((ws) => {
        set({ workspaces: ws, workspacesStatus: "ok" });
        return ws;
      })
      .catch((err: unknown) => {
        if (typeof window !== "undefined") {
          console.warn("[commands-store] /workspaces fetch failed:", err);
        }
        set({ workspacesStatus: "error" });
        return [] as Workspace[];
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  },

  invalidateWorkspaces: async () => {
    // Force-refresh path: clears any inflight dedupe so the new
    // request lands. Call after a workspace CRUD op succeeds.
    inflight = null;
    await useCommandsStore.getState().loadWorkspaces();
  },

  /**
   * Sprint 17.4.1 — direct write for optimistic UI patterns.
   * The dnd-kit sidebar reorders the workspace list locally before
   * the POST /workspaces/reorder lands; this setter applies the new
   * order instantly. On error, the caller invokes `invalidateWorkspaces`
   * to roll back to the server's truth.
   *
   * Position field on each Workspace is recomputed by the caller
   * (array index = position) — this setter is a dumb store; ordering
   * semantics live in the sidebar component.
   */
  setWorkspaces: (next) => set({ workspaces: next }),

  // Sprint 17.4.2 — folder cache mirrors the workspaces cache.
  folders: [],
  foldersStatus: "idle",

  loadFolders: async () => {
    if (foldersInflight) return foldersInflight;
    set({ foldersStatus: "loading" });
    foldersInflight = apiFetch<WorkspaceFolder[]>("/folders")
      .then((fs) => {
        set({ folders: fs, foldersStatus: "ok" });
        return fs;
      })
      .catch((err: unknown) => {
        if (typeof window !== "undefined") {
          console.warn("[commands-store] /folders fetch failed:", err);
        }
        set({ foldersStatus: "error" });
        return [] as WorkspaceFolder[];
      })
      .finally(() => {
        foldersInflight = null;
      });
    return foldersInflight;
  },

  invalidateFolders: async () => {
    foldersInflight = null;
    await useCommandsStore.getState().loadFolders();
  },

  setFolders: (next) => set({ folders: next }),

  loadPersonaForksForWorkspace: async (workspaceId) => {
    if (get().personaForksByWorkspace[workspaceId]) return;
    const existing = personasInflight.get(workspaceId);
    if (existing) return existing;
    const p = fetchPersonaForks(workspaceId)
      .then((res) => {
        set((s) => ({
          personaForksByWorkspace: {
            ...s.personaForksByWorkspace,
            [workspaceId]: res.forks,
          },
        }));
      })
      .catch((err: unknown) => {
        if (typeof window !== "undefined") {
          console.warn("[commands-store] persona-forks fetch failed:", err);
        }
        set((s) => ({
          personaForksByWorkspace: {
            ...s.personaForksByWorkspace,
            [workspaceId]: [],
          },
        }));
      })
      .finally(() => {
        personasInflight.delete(workspaceId);
      });
    personasInflight.set(workspaceId, p);
    return p;
  },

  invalidatePersonaForksForWorkspace: async (workspaceId) => {
    personasInflight.delete(workspaceId);
    set((s) => {
      const next = { ...s.personaForksByWorkspace };
      delete next[workspaceId];
      return { personaForksByWorkspace: next };
    });
    await useCommandsStore.getState().loadPersonaForksForWorkspace(workspaceId);
  },

  reset: () => {
    inflight = null;
    foldersInflight = null;
    personasInflight.clear();
    set({
      workspaces: [],
      workspacesStatus: "idle",
      folders: [],
      foldersStatus: "idle",
      personaForksByWorkspace: {},
    });
  },
}));
