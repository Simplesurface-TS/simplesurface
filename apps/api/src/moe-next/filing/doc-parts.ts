// What one filing did to the report, part by part (the Moe bench's Document tab; shared bench-docs.ts): the sections it
// added, changed or removed, by sid, and each of those parts as Markdown before and after. Pure: the caller hands in the
// report as it was loaded before the filing and as it is after it. Written to the filing record only when the record is
// on (routes/moe/file.ts), so a user the record skips costs nothing here.
import {
  FILING_SNAPSHOT_MAX_BYTES,
  type FilingPartChange,
  type FilingPartSnapshot,
  type FilingParts,
  type FilingSnapshot,
} from "@simplesurface/shared";
import {
  docToMarkdown,
  documentMap,
  filingMarkOf,
  layoutOf,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { clipText } from "../call-capture.js";

type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[] };

type Part = { sid: string; number: string; title: string; hash: string; markdown: string };

const topBlocks = (json: unknown): JNode[] => {
  const c = (json as { content?: unknown } | null)?.content;
  return Array.isArray(c) ? (c as JNode[]) : [];
};

/** Each part (title and Sources left out) by sid, in document order: its number, title, hash and own Markdown. */
function partsOf(json: unknown): Map<string, Part> {
  const blocks = topBlocks(json);
  const map = documentMap(json);
  const spans = new Map(layoutOf(blocks as never).sections.map((s) => [s.sid, s]));
  const out = new Map<string, Part>();
  for (const s of map.sections) {
    // The title heading (number "") is not a part; a legacy heading with no sid cannot be named.
    if (!s.sid || !s.number) continue;
    const span = spans.get(s.sid);
    if (!span) continue;
    let markdown: string;
    try {
      markdown = docToMarkdown({
        type: "doc",
        content: blocks.slice(span.start, span.ownEnd),
      } as SimpleDocJSON).trim();
    } catch {
      markdown = "";
    }
    out.set(s.sid, { sid: s.sid, number: s.number, title: s.title, hash: s.hash, markdown });
  }
  return out;
}

/** One text a cap may cut: read it, and write its cut form back. */
export type CutText = { get: () => string | null; set: (t: string) => void };

/**
 * The texts cut to `max` characters in all, each one's head and tail kept (call-capture.ts clipText). Every text gets
 * an equal share; what a short text leaves goes to the long ones. Returns the characters cut.
 */
export function fitTexts(texts: CutText[], max: number): number {
  const lengths = texts.map((t) => t.get()?.length ?? 0);
  if (lengths.reduce((n, l) => n + l, 0) <= max) return 0;
  let left = max;
  let open = lengths.filter((l) => l > 0).length;
  const share = new Array<number>(lengths.length).fill(0);
  const order = lengths.map((l, i) => ({ l, i })).sort((a, b) => a.l - b.l);
  for (const { l, i } of order) {
    if (!l) continue;
    const each = Math.floor(left / open);
    share[i] = Math.min(l, each);
    left -= share[i]!;
    open--;
  }
  let cut = 0;
  texts.forEach((t, i) => {
    const v = t.get();
    if (v && v.length > share[i]!) {
      cut += v.length - share[i]!;
      t.set(clipText(v, Math.max(1, share[i]!)));
    }
  });
  return cut;
}

const jsonBytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v));

/**
 * The texts cut until `value` takes at most `maxBytes` as stored JSON (UTF-8 after escaping: what the trace row's cap
 * counts). Each round cuts from the originals to a character budget scaled by how far over it is. Returns the
 * characters cut.
 */
export function fitBytes(value: unknown, texts: CutText[], maxBytes: number): number {
  let bytes = jsonBytes(value);
  if (bytes <= maxBytes) return 0;
  const originals = texts.map((t) => t.get());
  const kept = () => texts.reduce((n, t) => n + (t.get()?.length ?? 0), 0);
  for (let round = 0; round < 12; round++) {
    // Characters to keep: what is kept now, scaled by how far over the bytes are, with a margin for the markers.
    const chars = Math.floor(kept() * Math.min(0.95, (maxBytes / bytes) * 0.95));
    texts.forEach((t, i) => {
      if (originals[i] !== null) t.set(originals[i]!);
    });
    const cut = fitTexts(texts, chars);
    bytes = jsonBytes(value);
    if (bytes <= maxBytes) return cut;
  }
  // Still over (a cap far below the ids alone): no text at all rather than no row.
  texts.forEach((t, i) => {
    if (originals[i] !== null) t.set("");
  });
  return originals.reduce((n, v) => n + (v?.length ?? 0), 0);
}

/**
 * The parts a filing touched (added: a sid only after; removed: only before; changed: both, with a different hash), and
 * those parts before and after. Null when nothing changed.
 */
export function filingDocParts(input: {
  documentId: string;
  filingId: string;
  before: unknown;
  after: unknown;
  /** The snapshot's cap in bytes of stored JSON (tests). */
  maxBytes?: number;
}): { parts: FilingParts; snapshot: FilingSnapshot } | null {
  const before = partsOf(input.before);
  const after = partsOf(input.after);
  const snaps: FilingPartSnapshot[] = [];
  const ids: Record<FilingPartChange, string[]> = { added: [], changed: [], removed: [] };
  for (const [sid, a] of after) {
    const b = before.get(sid);
    const change: FilingPartChange | null = !b ? "added" : b.hash !== a.hash ? "changed" : null;
    if (!change) continue;
    ids[change].push(sid);
    snaps.push({
      sid,
      number: a.number,
      title: a.title,
      change,
      before: b?.markdown ?? null,
      after: a.markdown,
    });
  }
  for (const [sid, b] of before) {
    if (after.has(sid)) continue;
    ids.removed.push(sid);
    snaps.push({
      sid,
      number: b.number,
      title: b.title,
      change: "removed",
      before: b.markdown,
      after: null,
    });
  }
  if (!snaps.length) return null;
  const blocks = topBlocks(input.after).filter(
    (b) => filingMarkOf(b as never) === input.filingId
  ).length;
  const snapshot: FilingSnapshot = { documentId: input.documentId, parts: snaps };
  const texts: CutText[] = snaps.flatMap((p) => [
    { get: () => p.before, set: (t: string) => (p.before = t) },
    { get: () => p.after, set: (t: string) => (p.after = t) },
  ]);
  const cutChars = fitBytes(snapshot, texts, input.maxBytes ?? FILING_SNAPSHOT_MAX_BYTES);
  if (cutChars) snapshot.cutChars = cutChars;
  return { parts: { documentId: input.documentId, ...ids, blocks }, snapshot };
}
