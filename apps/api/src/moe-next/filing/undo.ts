/**
 * Filing — undo of one filing on a live Y.Doc (LEAD-CONTRACT.md Appendix F §9). Code only, never a whole-document version:
 *
 * - every top-level block carrying `moeFiling=<filing id>` is removed (later filings and the analyst's typing stay);
 * - a planned part the filing filled gets "To come" back when it is empty again;
 * - a card headline the filing gave an existing part is taken off, unless the analyst changed it;
 * - a figure the analyst answered "incoming" for goes back to the old sentence, only if that sentence is still as
 *   written. If it is not, nothing at all is written and the caller answers 409 with `UNDO_CHANGED`.
 *
 * Used by the in-process port (routes/moe/file-doc-port.ts) inside its direct connection, and by the tests.
 */
import * as Y from "yjs";
import {
  applyInverseOps,
  applySectionOps,
  deriveSnapshot,
  docToMarkdown,
  filingMarkOf,
  removeFilingBlocks,
  removeSources,
  sectionHashesOfYDoc,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { sectionBodyWithIds } from "./engine.js";
import type { FilingUndoPlan } from "./port.js";
import { defineText } from "../../moe-content/store.js";

/** The line for an undo that cannot put an answered figure back. */
export const UNDO_CHANGED = "That part changed since; use the version list";
/** content/quickwins: the line is copy (copy:filing.UNDO_CHANGED); today's is the default. */
export const undoChanged = defineText("copy:filing.UNDO_CHANGED", UNDO_CHANGED);

export type YUndoResult =
  | { ok: true; removed: number; restored: string[]; changed: boolean }
  | { ok: false; reason: string };

type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[] };

/**
 * Checks first, then writes in one transaction. The figure goes back before the marked blocks are removed: its
 * section is rewritten from its current body minus this filing's other blocks, so nothing the filing added there
 * comes back unmarked.
 */
export function undoFilingOnYDoc(ydoc: Y.Doc, plan: FilingUndoPlan, origin?: unknown): YUndoResult {
  // An edit of the simpledoc: its inverse ops, all or nothing, checked against what Moe wrote; then the sources it
  // added that nothing cites any more.
  if (plan.inverse) {
    let out: YUndoResult = { ok: true, removed: 0, restored: [], changed: false };
    ydoc.transact(() => {
      const r = applyInverseOps(ydoc, plan.inverse!, plan.filingId);
      if (!r.ok) {
        out = { ok: false, reason: undoChanged() };
        return;
      }
      const gone = plan.sourceNs?.length ? removeSources(ydoc, plan.sourceNs).length : 0;
      out = { ok: true, removed: 0, restored: [], changed: r.changed || gone > 0 };
    }, origin);
    return out;
  }
  // Each answered figure goes back in its section; two in one section go back one after the other.
  const reverts = new Map<string, string>();
  const figures = [...(plan.figure ? [plan.figure] : []), ...(plan.figures ?? [])];
  if (figures.length) {
    const json = deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json as SimpleDocJSON;
    const blocks = ((json as { content?: JNode[] }).content ?? []) as JNode[];
    for (const fig of figures) {
      const kept = blocks.filter(
        (b) =>
          filingMarkOf(b as never) !== plan.filingId ||
          docToMarkdown({ type: "doc", content: [b] } as SimpleDocJSON, { ids: true }).includes(
            fig.after
          )
      );
      const body =
        reverts.get(fig.sid) ??
        sectionBodyWithIds({ ...json, content: kept } as SimpleDocJSON, fig.sid);
      if (body === null || !body.includes(fig.after)) return { ok: false, reason: undoChanged() };
      reverts.set(fig.sid, body.replace(fig.after, fig.before));
    }
  }
  let removed = 0;
  let restored: string[] = [];
  let reverted = false;
  let sourcesRemoved = 0;
  ydoc.transact(() => {
    for (const [sid, markdown] of reverts) {
      const hash = sectionHashesOfYDoc(ydoc)[sid];
      if (hash) {
        const [res] = applySectionOps(ydoc, [
          { kind: "replace_section", sid, expectHash: hash, markdown },
        ]);
        reverted = reverted || !!res?.ok;
      }
    }
    const r = removeFilingBlocks(ydoc, plan.filingId, plan.placeholders, plan.headlines);
    if (plan.sourceNs?.length) sourcesRemoved = removeSources(ydoc, plan.sourceNs).length;
    removed = r.removed;
    restored = r.restored;
  }, origin);
  return {
    ok: true,
    removed,
    restored,
    changed: reverted || removed > 0 || restored.length > 0 || sourcesRemoved > 0,
  };
}
