/**
 * Canvas tombstone merge (issue #10).
 *
 * `canvas_states.deleted_block_ids` moved from a plain `string[]` snapshot to
 * a timestamped map (id -> ISO deletion time) so the PUT handler can apply
 * explicit add/remove DELTAS instead of ever replacing the column wholesale.
 * A snapshot diff can't distinguish "this client never learned about a
 * foreign tombstone" from "this client explicitly undid its own tombstone" —
 * both look like "present on server, absent from what the client sent" — and
 * a naive union breaks the second case (concretely: delete a block, save
 * successfully, undo the delete, have an UNRELATED version bump land before
 * your next save, then your retry's fetched snapshot still shows the
 * pre-undo tombstone and a union re-adds it). Explicit adds/removes don't
 * have this ambiguity: "removed" is only ever set when the client actually
 * undid something.
 *
 * Kept as pure functions (no I/O) so the double-conflict / mixed-version /
 * prune edge cases are unit-testable in isolation from the route + DB.
 */

import { RECONCILE_WINDOW_MS } from "@simplesurface/shared";

/**
 * Tombstones exist to suppress reload-reconcile replay, and reconcile only
 * ever attempts a replay within RECONCILE_WINDOW_MS of a run ending — past
 * that, nothing left to suppress. Prune at 2x the window: generous margin
 * for clock skew and for canvases that go a while between saves (pruning
 * only happens on write), while still bounding growth to "a couple hours of
 * deletes", not "since the workspace was created".
 */
export const TOMBSTONE_PRUNE_MS = RECONCILE_WINDOW_MS * 2;

export type TombstoneMap = Record<string, string>;

/**
 * Read-side normalization for the stored column. Handles the pre-#10 shape
 * (a plain `string[]`) by dropping every entry — safe because by the time
 * this ships, every existing tombstone already long predates
 * RECONCILE_WINDOW_MS, so an unknown-age legacy entry is, by definition,
 * already prune-eligible. Anything already in the new map shape passes
 * through as-is (pruning happens separately, at write time).
 */
export function normalizeStoredTombstones(raw: unknown): TombstoneMap {
  if (Array.isArray(raw)) return {};
  if (raw && typeof raw === "object") {
    const out: TombstoneMap = {};
    for (const [id, ts] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof ts === "string") out[id] = ts;
    }
    return out;
  }
  return {};
}

/** Drop entries older than TOMBSTONE_PRUNE_MS. */
export function pruneTombstones(map: TombstoneMap, nowMs: number): TombstoneMap {
  const out: TombstoneMap = {};
  for (const [id, ts] of Object.entries(map)) {
    const ageMs = nowMs - new Date(ts).getTime();
    if (Number.isFinite(ageMs) && ageMs <= TOMBSTONE_PRUNE_MS) out[id] = ts;
  }
  return out;
}

export interface MergeTombstonesInput {
  /** Already-normalized current stored state. */
  current: TombstoneMap;
  /** #10+ client: ids newly tombstoned since its last successful save. */
  added?: string[];
  /** #10+ client: ids explicitly un-tombstoned (undo) since its last successful save. */
  removed?: string[];
  /**
   * Pre-#10 legacy client: the full list it believes is tombstoned. Applied
   * ADDITIVE-ONLY (union in, never remove on its account) — a legacy client
   * cannot express "I undid this" distinctly from "I never knew about this",
   * so the only safe interpretation of its snapshot is "here are MORE ids
   * that might be tombstoned", never "this is the complete truth".
   *
   * Ignored when `added`/`removed` are present — a single client version
   * sends one shape, never both; delta fields take precedence if somehow
   * both arrive.
   */
  legacySnapshot?: string[];
  nowMs: number;
}

export function mergeTombstones(input: MergeTombstonesInput): TombstoneMap {
  const { current, added, removed, legacySnapshot, nowMs } = input;
  const now = new Date(nowMs).toISOString();
  const next: TombstoneMap = { ...current };

  if (added || removed) {
    for (const id of added ?? []) next[id] = now;
    for (const id of removed ?? []) delete next[id];
  } else if (legacySnapshot) {
    for (const id of legacySnapshot) {
      if (!(id in next)) next[id] = now;
    }
  }

  return pruneTombstones(next, nowMs);
}
