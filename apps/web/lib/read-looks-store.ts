"use client";

/**
 * Looks S7: the workspace looks read from a template in this session ("Use my template"), shared by every look picker.
 * Each picker reads its workspace's looks once, when it opens (a deck card's Change look, the viewer's Look menu and its
 * More looks, an offer card's Change), so a look read in one of them was missing from the others until a reload (27 Nov
 * rewalk, after "Use this look"; #1308 listed it in the gallery it was read in). A look read is noted here; every picker
 * of that workspace lists it with its own looks (withReadLooks), in place of an older summary of the same look.
 */

import { create } from "zustand";
import { withWorkspaceLooks, type LookSummary } from "./looks";

/** No look read for a workspace (one array, so a picker's memo keeps). */
const NONE: LookSummary[] = [];

interface ReadLooksState {
  /** By workspace id: the looks read from its templates in this session, the latest first. */
  byWorkspace: Record<string, LookSummary[]>;
  /** A look read from one of the workspace's templates (or read again): listed by every picker of that workspace. */
  noteRead: (workspaceId: string, look: LookSummary) => void;
}

export const useReadLooksStore = create<ReadLooksState>()((set) => ({
  byWorkspace: {},
  noteRead: (workspaceId, look) =>
    set((s) => ({
      byWorkspace: {
        ...s.byWorkspace,
        [workspaceId]: [
          look,
          ...(s.byWorkspace[workspaceId] ?? []).filter((l) => l.id !== look.id),
        ],
      },
    })),
}));

/** The looks read in this session from a workspace's templates (none for no workspace). */
export function useReadLooks(workspaceId: string | null | undefined): LookSummary[] {
  return useReadLooksStore((s) => (workspaceId ? (s.byWorkspace[workspaceId] ?? NONE) : NONE));
}

/**
 * A picker's looks with the looks read in this session: one it lists already takes the summary read (its name and
 * colours as read now), one it does not is added among the workspace's own (withWorkspaceLooks). None read: `looks`.
 */
export function withReadLooks(looks: LookSummary[], read: readonly LookSummary[]): LookSummary[] {
  if (!read.length) return looks;
  const listed = looks.map((l) => read.find((r) => r.id === l.id) ?? l);
  const added = read.filter((r) => !looks.some((l) => l.id === r.id));
  return withWorkspaceLooks(listed, added);
}
