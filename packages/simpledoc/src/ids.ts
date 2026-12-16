/**
 * simple.docs — stable block ids.
 *
 * Headings carry `sid` (section id), tables carry `tid`, chart blocks
 * carry `cid`, and every other top-level block (paragraph, list, quote)
 * carries `bid` — at depth 1 only, never on a paragraph inside a list item,
 * a quote or a table cell. Ids are short random strings, assigned when
 * missing and re-assigned when a copy/paste duplicates one, so an id names
 * exactly one block for the life of the document. DOM-free: used by the
 * server (JSON + Yjs paths) and by the editor plugin in `./nodes`.
 */

/** Node type -> the attribute that holds its stable id. */
export const ID_ATTR: Readonly<Record<string, "sid" | "tid" | "cid">> = {
  heading: "sid",
  table: "tid",
  chart: "cid",
};

/** The id of a top-level paragraph, list or quote (the blocks with no id of their own kind). Top level only. */
export const BLOCK_ID_ATTR = "bid";

/** Top-level block types that carry `bid`. */
export const BID_TYPES: readonly string[] = [
  "paragraph",
  "bulletList",
  "orderedList",
  "blockquote",
];
const BID_SET: ReadonlySet<string> = new Set(BID_TYPES);

/** The id attribute a block of `type` carries at the top level of the document (`sid`, `tid`, `cid` or `bid`). */
export function topIdKey(type: string | undefined): "sid" | "tid" | "cid" | "bid" | undefined {
  if (!type) return undefined;
  return ID_ATTR[type] ?? (BID_SET.has(type) ? "bid" : undefined);
}

/** Attributes that identify or label a block but are not its content (excluded from section hashes). */
export const NON_CONTENT_ATTRS: ReadonlySet<string> = new Set([
  "sid",
  "tid",
  "cid",
  "bid",
  "headline",
  "moeFiling",
]);

/**
 * Smart update (filing): a top-level block Moe added carries the id of the filing that added it, until the analyst
 * has looked (Keep, Mark as seen, or an edit inside the block clears it). The editor marks such blocks in the margin;
 * undoing a filing removes exactly the blocks that carry its id. See apps/api/src/moe-next/LEAD-CONTRACT.md Appendix F.
 */
export const FILING_ATTR = "moeFiling";

/** Top-level block types that can carry `moeFiling`. */
export const FILING_BLOCK_TYPES: readonly string[] = [
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "blockquote",
  "table",
  "chart",
];

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const ID_LENGTH = 10;

/** A fresh 10-character id (lowercase letters + digits, ~51 bits). */
export function newId(): string {
  const bytes = new Uint8Array(ID_LENGTH);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < ID_LENGTH; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = "";
  for (let i = 0; i < ID_LENGTH; i++) out += ALPHABET[bytes[i]! % ALPHABET.length];
  return out;
}

type JSONNode = { type?: string; attrs?: Record<string, unknown>; content?: JSONNode[] };

/**
 * Give every heading / table / chart in `nodes` (ProseMirror JSON, mutated
 * in place) an id that is present and not already in `taken`, and every
 * top-level paragraph / list / quote (the nodes passed, not their children)
 * a `bid`. Ids seen are added to `taken`, so call it on the blocks that
 * should KEEP their ids first and on newly inserted blocks second.
 */
export function ensureIdsJSON(nodes: unknown[], taken: Set<string> = new Set()): Set<string> {
  const walk = (node: JSONNode, top: boolean): void => {
    if (!node || typeof node !== "object") return;
    const key = top ? topIdKey(node.type) : node.type ? ID_ATTR[node.type] : undefined;
    if (key) {
      const attrs = (node.attrs ??= {});
      const cur = attrs[key];
      if (typeof cur !== "string" || !cur || taken.has(cur)) attrs[key] = newId();
      taken.add(attrs[key] as string);
      if (node.type === "heading" || node.type === "chart") return;
    }
    if (node.type === "paragraph" || node.type === "text") return;
    for (const child of node.content ?? []) walk(child, false);
  };
  for (const n of nodes) walk(n as JSONNode, true);
  return taken;
}

/** Every id already present in `nodes` (headings, tables, charts at any depth; `bid` on the nodes passed). */
export function collectIdsJSON(nodes: unknown[], into: Set<string> = new Set()): Set<string> {
  const walk = (node: JSONNode, top: boolean): void => {
    if (!node || typeof node !== "object") return;
    const key = top ? topIdKey(node.type) : node.type ? ID_ATTR[node.type] : undefined;
    const v = key ? node.attrs?.[key] : undefined;
    if (typeof v === "string" && v) into.add(v);
    if (node.type === "paragraph" || node.type === "text" || node.type === "heading") return;
    for (const child of node.content ?? []) walk(child, false);
  };
  for (const n of nodes) walk(n as JSONNode, true);
  return into;
}

/** The stable id of a top-level block (its `sid`, `tid`, `cid` or `bid`), or null when it has none. */
export function blockIdOf(node: { type?: string; attrs?: Record<string, unknown> }): string | null {
  const key = topIdKey(node.type);
  const v = key ? node.attrs?.[key] : undefined;
  return typeof v === "string" && v ? v : null;
}
