/** Test helpers for filing: a simple.doc in a Y.Doc behind the filing port, and a scripted model. */
import * as Y from "yjs";
import {
  sourceFiguresOf,
  type FigureHow,
  type SourceFigures,
  type SourceHead,
  type SourceState,
} from "@simplesurface/shared/figures";
import {
  applyMarkdownEdit,
  applySectionOps,
  citationNumbersIn,
  planSources,
  renumberCitations,
  sourcesOfYDoc,
  writeSourcesSection,
  deriveSnapshot,
  docToMarkdown,
  documentMap,
  emptyStateUpdate,
  FILING_ATTR,
  type SectionOp,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import type { CallOpts } from "../../llm.js";
import type { ModelCall } from "../../update/engine.js";
import { result } from "../../update/__tests__/fixtures.js";
import type { FilingPort } from "../port.js";
import { undoFilingOnYDoc } from "../undo.js";

export const DOC = "00000000-0000-4000-8000-00000000f001";

/** A simple.doc in a Y.Doc behind the filing port: section ops and undo run the real code. */
export function yReport(source: string, workspaceId = "w") {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", source));
  // The Sources list as Moe's merge writes it (a hand-typed list is rewritten by the first merge).
  writeSourcesSection(ydoc, sourcesOfYDoc(ydoc));
  const writes: unknown[] = [];
  // The document's name: "EV" until the aim creates the report under its plan's title.
  let title = "EV";
  const json = () => deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json as SimpleDocJSON;
  const port: FilingPort = {
    load: async () => {
      const j = json();
      return {
        ok: true,
        workspaceId,
        title,
        json: j,
        map: documentMap(j),
        analystEdited: [],
      };
    },
    applySections: async (_id, body) => {
      writes.push(body);
      // The foundation route's merge (routes/documents/simpledoc-sections.ts): renumber, write, add cited sources.
      let results: ReturnType<typeof applySectionOps> = [];
      let addedSourceNs: number[] = [];
      ydoc.transact(() => {
        const plan = planSources(sourcesOfYDoc(ydoc), body.sources ?? []);
        // A filing writes section ops only.
        const ops = (body.ops as SectionOp[]).map((op) => ({
          ...op,
          markdown: renumberCitations(op.markdown, plan.numberMap).markdown,
        }));
        results = applySectionOps(ydoc, ops);
        if (!results.some((r) => r.ok) || !plan.added.length) return;
        const added = new Set(plan.added);
        const cited = new Set(
          ops.flatMap((op, i) => (results[i]?.ok ? citationNumbersIn(op.markdown, added) : []))
        );
        writeSourcesSection(
          ydoc,
          plan.sources.filter((x) => !added.has(x.n) || cited.has(x.n))
        );
        addedSourceNs = [...cited].sort((x, y) => x - y);
      });
      return {
        ok: true,
        response: {
          versionId: `00000000-0000-4000-8000-00000000a00${writes.length}`,
          version: 2,
          results,
          addedSourceNs,
        },
      } as never;
    },
    discardSimpleDoc: async () => undefined,
    createSimpleDoc: async () => ({ ok: false, status: 500, error: "unused" }),
    createSimpleDocFromMarkdown: async (_w, t, markdown) => {
      title = t;
      Y.applyUpdate(ydoc, applyMarkdownEdit(Y.encodeStateAsUpdate(ydoc), "replace", markdown));
      return { ok: true, documentId: DOC };
    },
    undoFiling: async (_id, plan) => {
      const r = undoFilingOnYDoc(ydoc, plan);
      return r.ok
        ? { ok: true, removed: r.removed, restored: r.restored, versionId: null }
        : { ok: false, status: 409, error: "figure_changed", reason: r.reason };
    },
  };
  const sid = (title: string) => documentMap(json()).sections.find((s) => s.title === title)!.sid;
  const md = () => docToMarkdown(json());
  const marked = (id: string) =>
    ((json().content ?? []) as { attrs?: Record<string, unknown> }[]).filter(
      (b) => b.attrs?.[FILING_ATTR] === id
    ).length;
  return { ydoc, port, writes, sid, md, marked, json };
}

export type Script = { planner: Record<string, unknown>; writer?: (user: string) => object };

export function model(s: Script): ModelCall & { calls: CallOpts[] } {
  const calls: CallOpts[] = [];
  const fn = (async (o: CallOpts) => {
    calls.push(o);
    const system = String(o.messages[0]?.content ?? "");
    // A writer is scripted on its own change: the other changes it is told about are not its subject.
    const user = String(o.messages[1]?.content ?? "").replace(
      /OTHER CHANGES IN THIS UPDATE[^\n]*(\n- [^\n]*)*/,
      ""
    );
    if (system.includes("You plan")) return result(JSON.stringify(s.planner));
    const out = s.writer
      ? s.writer(user)
      : user.includes("Players")
        ? { markdown: "BYD sold 4.3 million cars [2].", conflicts: [] }
        : { markdown: "The global EV market reached $18.2B in 2025 [1].", conflicts: [] };
    return result(JSON.stringify(out));
  }) as ModelCall & { calls: CallOpts[] };
  fn.calls = calls;
  return fn;
}

/**
 * A source's figure ledger from its text, for tests that need a stored page without a turn: the same extraction
 * the evidence store runs at the boundary (wave 1 batch 1). `state` defaults to "full" (the page read whole).
 */
export function ledgerOf(
  text: string,
  sourceId = "s1",
  opts: { state?: SourceState; how?: FigureHow; head?: SourceHead } = {}
): SourceFigures {
  return sourceFiguresOf(text, {
    sourceId,
    how: opts.how ?? "read",
    state: opts.state ?? "full",
    ...(opts.head ? { head: opts.head } : {}),
  });
}
