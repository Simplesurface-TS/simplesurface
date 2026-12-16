/**
 * Where a viewer has dragged the map's nodes (Build mode), kept per viewer in local storage and keyed by the
 * registry's version, so a registry that gained, lost or moved a node starts from the tidy layout again. A
 * convenience only: storage can be empty or throw, and the map then draws the tidy layout. "Tidy" clears it.
 */

export type Positions = Readonly<Record<string, { x: number; y: number }>>;
export const NO_POSITIONS: Positions = Object.freeze({});

const PREFIX = "moe-bench-map-positions:";

/** The registry's version: its nodes, with the stage and lane each sits in (a short stable hash of them). */
export function registryVersion(
  nodes: readonly { id: string; stage: number; lane: string }[]
): string {
  const text = nodes.map((n) => `${n.id}@${n.stage}/${n.lane}`).join("|");
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${nodes.length}-${(h >>> 0).toString(36)}`;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function readPositions(version: string): Positions {
  try {
    const raw = window.localStorage.getItem(PREFIX + version);
    if (!raw) return NO_POSITIONS;
    const parsed = JSON.parse(raw) as Record<string, { x?: unknown; y?: unknown }>;
    const out: Record<string, { x: number; y: number }> = {};
    for (const [id, p] of Object.entries(parsed ?? {}))
      if (p && finite(p.x) && finite(p.y)) out[id] = { x: p.x, y: p.y };
    return out;
  } catch {
    return NO_POSITIONS;
  }
}

export function writePositions(version: string, positions: Positions): void {
  try {
    if (Object.keys(positions).length === 0) window.localStorage.removeItem(PREFIX + version);
    else window.localStorage.setItem(PREFIX + version, JSON.stringify(positions));
  } catch {
    // Blocked storage: the drag holds for this visit only.
  }
}
