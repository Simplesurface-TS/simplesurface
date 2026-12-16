// The bridge between Moe's evidence store and the old engine's re-read (free-form/reread.ts, grade.ts): every source the
// run holds as a "page" the re-read can search, and every citation id resolved to that page's address.
//
// - A web source's page is what gather (or read) stored whole: ev.pages[id], up to gather.page_chars. A source only
//   seen in search passages has those passages as its page (short, but real text the model was shown).
// - A calculation (C…) is a page of one line, "expression = result" with its converted and per cent forms, at the
//   address "calc:C2": a figure Moe worked out is found on the calculation it cites.
// - A file (F…) or image (I…) source: its stored text or its passages, at its own address or "file:F1".
import type { PageText } from "../../free-form/reread.js";
import type { IdResolver } from "../../free-form/extract.js";
import {
  calcLine,
  newEvidence,
  getSource,
  passagesOf,
  type EvidenceStore,
  type Source,
} from "../../moe-next/evidence.js";

/** The address a source's page is filed under. */
export function addressOf(s: Source): string {
  if (s.kind === "calc") return `calc:${s.id}`;
  if (s.kind === "web" && s.url) return s.url;
  return s.url && !s.url.startsWith("document://") ? s.url : `${s.kind}:${s.id}`;
}

function textOf(ev: EvidenceStore, s: Source): string {
  if (s.kind === "calc")
    return [calcLine(s), s.converted, s.percent, s.label].filter(Boolean).join("\n");
  const stored = ev.pages[s.id]?.text;
  if (stored?.trim()) return stored;
  return passagesOf(ev, s.id)
    .map((p) => p.text)
    .join("\n\n");
}

/** Every source with any text, as the re-read's pages, by address. */
export function pagesFromEvidence(ev: EvidenceStore): Map<string, PageText | null> {
  const out = new Map<string, PageText | null>();
  for (const s of ev.sources) {
    const text = textOf(ev, s);
    const url = addressOf(s);
    out.set(
      url,
      text.trim()
        ? { url, title: s.title, text, ...(s.published ? { publishedDate: s.published } : {}) }
        : null
    );
  }
  return out;
}

/** A citation id ("S3.2", "S3", "C1") to its source's address and title; undefined when the store has no such source. */
export function idResolver(ev: EvidenceStore): IdResolver {
  return (id: string) => {
    const sourceId = id.toUpperCase().split(".")[0]!;
    const s = getSource(ev, sourceId);
    return s ? { url: addressOf(s), title: s.title } : undefined;
  };
}

/** The sources as the grader names them (title by address). */
export const loopSourcesOf = (ev: EvidenceStore) =>
  ev.sources.map((s) => ({ url: addressOf(s), title: s.title }));

/**
 * An evidence store rebuilt from an item's saved `cited` passages (L2's WorkflowItemResult.cited: id → url, title,
 * text), for a check that runs after a restart, when the run's in-memory store no longer holds them. Each id keeps its
 * own name ("S3.2" is passage 2 of source S3), so the section's citations resolve as written. The pages are the cited
 * passages only: the re-read is as good as what was saved.
 */
export function evidenceFromCited(
  cited: Record<string, { url?: string; title?: string; text: string }>
): EvidenceStore {
  const ev = newEvidence();
  for (const [id, c] of Object.entries(cited)) {
    const m = /^([SFCI])(\d+)(?:\.(\d+))?$/.exec(id);
    if (!m) continue;
    const sourceId = `${m[1]}${m[2]}`;
    let src = getSource(ev, sourceId);
    if (!src) {
      src = {
        id: sourceId,
        // A calculation is kept as a source of one passage (its line): it resolves and reads like one.
        kind: m[1] === "S" ? "web" : "file",
        title: c.title || c.url || sourceId,
        ...(c.url ? { url: c.url } : {}),
      };
      ev.sources.push(src);
    }
    const passage = { id: m[3] ? id : `${sourceId}.1`, sourceId, text: c.text };
    if (ev.passages.some((p) => p.id === passage.id)) continue;
    ev.passages.push(passage);
    ev.onPassage(src, passage, c.text, "search");
  }
  return ev;
}
