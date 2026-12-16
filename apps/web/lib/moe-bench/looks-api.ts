/**
 * S6, the Bench's Looks studio: its two routes (/admin/moe/looks, apps/api routes/admin/moe-looks.ts) and the reading
 * of a pasted or uploaded import. Publishing and versions are the content store's (content-api.ts).
 */
import {
  LOOKS_IMPORT_MAX,
  SLIDES_LOOK_PREFIX,
  type LooksImportResponse,
  type LooksPreviewBody,
  type LooksPreviewResponse,
} from "@simplesurface/shared";

import { apiFetch } from "@/lib/api";

const BASE = "/admin/moe/looks";

export function importLooks(
  records: { id: string; record: unknown }[]
): Promise<LooksImportResponse> {
  return apiFetch<LooksImportResponse>(`${BASE}/import`, {
    method: "POST",
    body: JSON.stringify({ records }),
  });
}

export function previewLooks(body: LooksPreviewBody): Promise<LooksPreviewResponse> {
  return apiFetch<LooksPreviewResponse>(`${BASE}/preview`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** "slides:look/harbour" → "harbour". */
export const lookIdOf = (key: string): string => key.slice(SLIDES_LOOK_PREFIX.length);

/**
 * What an import holds, read from pasted or uploaded JSON, in any of three shapes:
 *   [{ "id": "harbour", "record": { … } }, …]   the route's own
 *   [{ "id": "harbour", "name": …, … }, …]      each record with its id in it
 *   { "harbour": { … }, "slate": { … } }        records by id
 * Returns the records, or why it can't be read. Nothing is checked here beyond the shape: the route checks each one.
 */
export function readLooksImport(
  text: string
): { records: { id: string; record: unknown }[] } | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    return { error: `This isn't JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  let records: { id: string; record: unknown }[];
  if (Array.isArray(json)) {
    records = [];
    for (const [i, item] of json.entries()) {
      if (!item || typeof item !== "object" || Array.isArray(item))
        return { error: `Item ${i + 1} isn't an object.` };
      const o = item as Record<string, unknown>;
      if (typeof o.id !== "string" || !o.id) return { error: `Item ${i + 1} has no "id".` };
      if ("record" in o) records.push({ id: o.id, record: o.record });
      else {
        const { id, ...record } = o;
        records.push({ id: id as string, record });
      }
    }
  } else if (json && typeof json === "object") {
    records = Object.entries(json as Record<string, unknown>).map(([id, record]) => ({
      id,
      record,
    }));
  } else return { error: "Give a JSON array of looks, or an object of looks by id." };
  if (!records.length) return { error: "There are no looks in it." };
  if (records.length > LOOKS_IMPORT_MAX)
    return { error: `${records.length} looks: import at most ${LOOKS_IMPORT_MAX} at a time.` };
  return { records };
}
