/**
 * Tolerant skill-output → canvas block builder (Moe Phase 2b).
 *
 * The data-driven engine (Phase 2c) emits TOLERANT output — free
 * markdown prose or a loosely-structured table — instead of the
 * code-skills' strict typed JSON (ResearchOutput player arrays with
 * entityId/sourceId UUIDs, etc.). The strict builders in
 * skill-event-canvas-handlers.ts (migrateResearchResultToTable, …)
 * require that exact typed shape and would reject tolerant output.
 *
 * This builder maps tolerant output onto EXISTING canvas blocks — no new
 * block type needed:
 *   - `table`    → TableBlockData (string columns/rows + aiProvenance).
 *   - `markdown` → NoteBlockData (note.content renders via react-markdown;
 *                  sources, if any, appended as a `## Sources` list so the
 *                  links render and stay visible on the canvas).
 *
 * It's a pure function (exhaustively unit-tested). Phase 2c wires it into
 * the chat-side skill:completed handler behind the per-workspace engine
 * flag; until then it's exported-but-unconsumed (additive, inert).
 *
 * Provenance: the same `aiProvenance` the strict builders attach (so the
 * <AIProvenanceShell> chrome + rerun affordance render identically) plus
 * the canvas→Moe navigation pointers. The web-source GRAPH
 * (workspace_sources) is still populated by the runtime's
 * web_search→recordSource pipeline (Phase 2c keeps it) — this builder
 * only handles the canvas artifact.
 */
import type { BlockData, TableBlockData, NoteBlockData } from "@simplesurface/shared";

export interface TolerantSkillSource {
  title: string;
  url: string;
}

/** The tolerant output a data-driven workflow produces (Phase 2c emits this). */
export interface TolerantSkillOutput {
  outputType: "markdown" | "table";
  /** Present when outputType === "markdown". */
  markdown?: string;
  /** Present when outputType === "table". Columns are header names; rows are string cells. */
  table?: { columns: string[]; rows: string[][] };
  /** Analyst-facing title (e.g. "EV charging — India") for the block header + provenance. */
  title?: string;
  /** Web sources collected during the run (rendered + recorded to the source graph in 2c). */
  sources?: TolerantSkillSource[];
}

export interface TolerantBlockProvenance {
  skillRunId: string;
  skillName: "research" | "market-sizing" | "swot" | "dataset-build";
  /** Cost + wall-clock for the provenance footer (required by TableAIProvenance). */
  costUsd: number;
  durationMs: number;
  modelId?: string;
  sourcesScraped?: number;
  /** ISO completion timestamp — parity with the strict builders (narration header). */
  completedAt?: string;
  /** moe run id + originating message seq for canvas→Moe navigation. */
  sessionId?: string;
  sourceMessageSequenceNum?: number;
}

function sourcesMarkdown(sources: TolerantSkillSource[] | undefined): string {
  if (!sources || sources.length === 0) return "";
  const lines = sources
    .filter((s) => s.url)
    .map((s) => `- [${s.title || s.url}](${s.url})`)
    .join("\n");
  return lines ? `\n\n## Sources\n${lines}` : "";
}

/**
 * Build a canvas block from a tolerant workflow output. Returns a
 * TableBlockData for `table` output and a NoteBlockData for `markdown`.
 */
export function buildTolerantResultBlock(
  output: TolerantSkillOutput,
  provenance: TolerantBlockProvenance
): BlockData {
  const title = output.title?.trim() || provenance.skillName;
  const aiProvenance = {
    skillRunId: provenance.skillRunId,
    skillName: provenance.skillName,
    title,
    costUsd: provenance.costUsd,
    durationMs: provenance.durationMs,
    ...(provenance.modelId ? { modelId: provenance.modelId } : {}),
    ...(provenance.sourcesScraped !== undefined
      ? { sourcesScraped: provenance.sourcesScraped }
      : {}),
    ...(provenance.completedAt ? { completedAt: provenance.completedAt } : {}),
  };

  if (output.outputType === "table" && output.table) {
    const columns = output.table.columns.map((name, i) => ({
      id: `c${i}`,
      name,
      type: "text" as const,
    }));
    const rows = output.table.rows.map((cells, r) => ({
      id: `r${r}`,
      cells: Object.fromEntries(cells.map((v, i) => [`c${i}`, v ?? ""])),
    }));
    const block: TableBlockData = {
      type: "table",
      columns,
      rows,
      aiProvenance,
      sessionId: provenance.sessionId,
      sourceMessageSequenceNum: provenance.sourceMessageSequenceNum,
    };
    return block;
  }

  // markdown (default / fallback)
  const block: NoteBlockData = {
    type: "note",
    content: (output.markdown ?? "").trim() + sourcesMarkdown(output.sources),
    category: "reference",
    collapsed: false,
    title,
    aiProvenance,
    sessionId: provenance.sessionId,
    sourceMessageSequenceNum: provenance.sourceMessageSequenceNum,
  };
  return block;
}
