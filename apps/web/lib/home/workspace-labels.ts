/**
 * Walk P9 — names in a workspace picker that can be told apart. A name used
 * by more than one workspace gets its last-activity date and time
 * ("bench core 1 · 21 Oct, 14:05"); if those still collide, a short id.
 */

import type { Workspace } from "@simplesurface/shared";
import { COMMON_COPY } from "./home-copy";
import { activityTime } from "./home-chips";

const when = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export function distinctWorkspaceLabels(
  workspaces: readonly Pick<Workspace, "id" | "name" | "updatedAt" | "lastActivityAt">[]
): Map<string, string> {
  const base = (w: (typeof workspaces)[number]) => w.name || COMMON_COPY.untitled;
  const count = new Map<string, number>();
  for (const w of workspaces) count.set(base(w), (count.get(base(w)) ?? 0) + 1);
  const labels = new Map<string, string>();
  for (const w of workspaces) {
    const name = base(w);
    labels.set(w.id, count.get(name)! > 1 ? `${name} · ${when(activityTime(w))}` : name);
  }
  const seen = new Map<string, number>();
  for (const label of labels.values()) seen.set(label, (seen.get(label) ?? 0) + 1);
  for (const [id, label] of labels) {
    if (seen.get(label)! > 1) labels.set(id, `${label} · ${id.slice(0, 4)}`);
  }
  return labels;
}
