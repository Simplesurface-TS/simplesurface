/**
 * Home v3 chips: three prompt chips under the box, all written by Moe's suggestion engine for a returning analyst
 * (lib/home/suggestions.ts). A chip about one of the analyst's recent workspaces opens it with Moe's box filled; a
 * fresh idea fills Home's box. A first visit, or any time the engine has nothing, shows the fixed PROMPT_SETS.
 *
 * CEO, 22 Oct: the "Recent · <workspace> →" chips are gone; the engine's chips are actions on those workspaces.
 */

import type { Workspace } from "@simplesurface/shared";

export const CHIP_TOTAL = 3;

/**
 * CEO's rule (review N-11): a chip never throws away what the analyst typed. An empty box gets the chip's text;
 * a box with text keeps it and gets the chip's text on a new line after it, unless it already ends with that text
 * (picking the same chip twice adds nothing). Home and Moe's box both use this.
 */
export function withChipText(current: string, fill: string): string {
  const kept = current.replace(/\s+$/, "");
  if (!kept.trim()) return fill;
  return fill.trim() && kept.endsWith(fill.trim()) ? kept : `${kept}\n${fill}`;
}

/** When the workspace last saw real activity (Moe, a document save, a rename); older payloads fall back to updatedAt. */
export function activityTime(w: Pick<Workspace, "updatedAt" | "lastActivityAt">): number {
  return Date.parse(w.lastActivityAt ?? "") || Date.parse(w.updatedAt) || 0;
}

/** Most recently active first; ties keep the API's order. */
/** Bench eval runs name their workspaces "bench <set> N". Those are not the analyst's recent work. */
export function isBenchWorkspaceName(name: string): boolean {
  return name.startsWith("bench ");
}

export function recentWorkspaces(workspaces: readonly Workspace[], limit: number): Workspace[] {
  return workspaces
    .filter((w) => (w.status ?? "active") === "active")
    .filter((w) => !isBenchWorkspaceName(w.name))
    .map((w, i) => ({ w, i, t: activityTime(w) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .slice(0, limit)
    .map(({ w }) => w);
}
