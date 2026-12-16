/**
 * A sentinel override for every registered key, of the key's own shape: text with a marker line added (skills keep
 * their front matter, sections and moments; prompts keep their placeholders), a marker on every list and table entry,
 * another model, a number one step up. `marks(key)` lists the markers its output must show.
 */
import { contentKeyMeta } from "@simplesurface/shared";
import { MODELS, type ModelKey } from "../../moe-next/models.js";
import { contentHash } from "../hash.js";
import { registeredDefaults, type Snapshot } from "../store.js";

const mark = (key: string, part?: string) => `⟦S:${key}${part === undefined ? "" : `#${part}`}⟧`;

export function sentinelFor(key: string, def: unknown): unknown {
  const meta = contentKeyMeta(key);
  if (meta?.value === "model") {
    const other = (Object.keys(MODELS) as ModelKey[]).find((m) => m !== def)!;
    return other;
  }
  if (typeof def === "number") return def + (meta?.step ?? 1);
  if (typeof def === "string") return `${def}\n\n${mark(key)}`;
  if (Array.isArray(def)) return def.map((v, i) => `${v as string} ${mark(key, String(i))}`);
  if (def && typeof def === "object")
    return Object.fromEntries(
      Object.entries(def as Record<string, string>).map(([k, v]) => [k, `${v} ${mark(key, k)}`])
    );
  throw new Error(`no sentinel for ${key}`);
}

/** The markers `key`'s sentinel puts in the text. */
export function marks(key: string, def: unknown): string[] {
  if (typeof def === "string") return [mark(key)];
  if (Array.isArray(def)) return def.map((_, i) => mark(key, String(i)));
  if (def && typeof def === "object") return Object.keys(def).map((k) => mark(key, k));
  return [];
}

/** A published snapshot holding a sentinel for every registered key (values and their hashes). */
export function sentinelSnapshot(version = 7): Snapshot {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, string>();
  for (const [key, def] of registeredDefaults()) {
    const v = sentinelFor(key, def);
    values.set(key, v);
    hashes.set(key, contentHash(v));
  }
  return { version, values, hashes };
}
