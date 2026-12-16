/**
 * Edit & publish's data container (B3): the key list built from the host content store's one read of the keys.
 *
 * - Every key is one entry, named by its label, in its group (where it shows up, key-place.ts in shared), except the
 *   40 research limits: one "Research budgets" entry, edited as a grid.
 * - An entry's id is its full content key; the budgets entry has its own id, and any budget key opens it.
 * - Dynamic `workflow:` and `library:` keys group by kind (the shared metadata does that).
 */

import { useMemo } from "react";
import { CONTENT_GROUPS, budgetKeyParts, type ContentKeyRow } from "@simplesurface/shared";

import { needsReview, type ContentStore } from "@/lib/moe-bench/content-api";

import type { EditScreenData, KeyEntry, KeyEntryGroup } from "./types";

/** The research budgets' one entry (the 40 `setting:budget.<tier>.<depth>.<limit>` keys). */
export const RESEARCH_BUDGETS = "entry:research-budgets";

const BUDGETS_NAME = "Research budgets";
const OTHER = "Other";

/** The entry a key opens: its own, or the research budgets' for a budget key. */
export const entryOf = (key: string): string => (budgetKeyParts(key) ? RESEARCH_BUDGETS : key);

const KIND_LABEL: Record<string, string> = {
  skill: "Skill",
  prompt: "Prompt",
  copy: "Copy",
  model: "Model",
  setting: "Setting",
  rule: "Rule",
  workflow: "Workflow",
  library: "Research skill",
  slides: "Slides catalogue",
};

export const kindLabelOf = (row: Pick<ContentKeyRow, "kind">): string =>
  KIND_LABEL[row.kind] ?? row.kind;

/** The key list, grouped in the Bench's order. */
export function buildEntries(
  rows: readonly ContentKeyRow[],
  conflicts: ReadonlySet<string> = new Set()
): KeyEntryGroup[] {
  const byGroup = new Map<string, KeyEntry[]>();
  const add = (group: string, e: KeyEntry) => {
    const list = byGroup.get(group) ?? [];
    list.push(e);
    byGroup.set(group, list);
  };
  const budgets = rows.filter((r) => budgetKeyParts(r.key));
  for (const r of rows) {
    if (budgetKeyParts(r.key)) continue;
    add(r.group ?? OTHER, {
      id: r.key,
      name: r.label,
      key: r.key,
      keys: [r.key],
      draft: !!r.draft,
      review: needsReview(r, conflicts),
      locked: !!r.readOnly,
    });
  }
  if (budgets.length) {
    add(budgets[0]!.group ?? OTHER, {
      id: RESEARCH_BUDGETS,
      name: BUDGETS_NAME,
      key: "setting:budget.<tier>.<depth>.<limit>",
      keys: budgets.map((r) => r.key),
      draft: budgets.some((r) => r.draft),
      review: budgets.some((r) => needsReview(r, conflicts)),
      locked: false,
    });
  }
  const order = [...CONTENT_GROUPS, OTHER] as readonly string[];
  return [...byGroup.entries()]
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([name, entries]) => ({ name, entries }));
}

export function useEditData(store: ContentStore): EditScreenData {
  const rows = store.data?.keys;
  const { conflicts } = store;
  const groups = useMemo(() => buildEntries(rows ?? [], conflicts), [rows, conflicts]);
  return { store, groups, total: rows?.length ?? 0 };
}
