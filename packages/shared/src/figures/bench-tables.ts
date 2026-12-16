/**
 * The Bench tables the number reader reads (F2, 18 Nov): word lists and tables are Bench content, code moves them.
 * Shared code has no content store, so the API hands each table's getter in at boot (apps/api/src/moe-content/numbers.ts);
 * the getter is called on every read, so a request's drafts and its pinned version apply. Without one (the web, a test,
 * a script) every read gives the code default, today's values.
 *
 * A value that does not parse gives the default (the save already refuses it: contract.ts `rule_schema`). A value is
 * parsed once per stored object, so a read costs a map lookup.
 */
import type { ZodType, ZodTypeDef } from "zod";

const getters = new Map<string, () => unknown>();

/** The API's hook: `key`'s value now (the request's draft, its pinned version, else the default). */
export function useBenchTable(key: string, get: () => unknown): void {
  getters.set(key, get);
}

/** Test hook: forget every getter, so reads give the defaults. */
export function __clearBenchTablesForTests(): void {
  getters.clear();
}

/**
 * A table's reader: the stored value when one is handed in and parses, else `def`. The parsed value is memoised per
 * stored object, so `derive` sees the same object for the same version (and can memoise on it in turn).
 */
export function benchTable<T>(
  key: string,
  schema: ZodType<T, ZodTypeDef, unknown>,
  def: T
): () => T {
  const parsed = new WeakMap<object, T>();
  return () => {
    const get = getters.get(key);
    if (!get) return def;
    const v = get();
    if (v === def || v === undefined || v === null) return def;
    if (typeof v !== "object") return def;
    const hit = parsed.get(v);
    if (hit) return hit;
    const p = schema.safeParse(v);
    const out = p.success ? p.data : def;
    parsed.set(v, out);
    return out;
  };
}
