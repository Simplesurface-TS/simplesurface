/**
 * The report snapshot and the briefing a document sub-agent reads (DOC-ENGINE.md §3, "What the sub-agent gets").
 *
 *   takeSnapshot  the simple.doc as the job found it: title, aim line, the top-level parts (each with its markdown and
 *                 block ids, words, tables, figures, and whether it has material or still says "To come"), Sources.
 *   briefingOf    the snapshot as one agent reads it: the parts the file is made from, every figure as a ref
 *                 (F1, F2 …) with its value, unit, period, sentence and citations, the Sources list, and one text
 *                 block for a model call. Not the thread, not the workspace files, not Moe's history.
 *
 * Pure: no database, no storage. The job runner saves the snapshot (lib/file-store.ts) and builds the briefing from it.
 */
import { docToMarkdown, documentMap, layoutOf, type SimpleDocJSON } from "@simplesurface/simpledoc";
import { isPlaceholderBody, whereOf, withoutIds } from "../moe-next/update/outline.js";
import { figuresIn, yearOf } from "../moe-next/update/guards.js";
import type { Briefing, BriefingFigure, ReportPart, ReportSnapshot } from "./types.js";

type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[]; text?: string };

const AIM_CHARS = 400;

function plainText(n: JNode): string {
  if (n.type === "text") return n.text ?? "";
  if (n.type === "hardBreak") return " ";
  return (n.content ?? []).map(plainText).join(n.type === "paragraph" ? "" : "\n");
}

const countWords = (s: string): number => s.match(/\S+/g)?.length ?? 0;

const markdownOf = (blocks: JNode[]): string =>
  blocks.length
    ? docToMarkdown({ type: "doc", content: blocks } as SimpleDocJSON, { ids: true }).trim()
    : "";

/** Words in a part's own text: headings and "To come" placeholders do not count. */
function materialWords(blocks: JNode[]): number {
  return blocks
    .filter((b) => b.type !== "heading" && !isPlaceholderBody([b]))
    .reduce((n, b) => n + countWords(plainText(b)), 0);
}

/** The report as a job finds it. `fallbackTitle` is the document's name, used when the report has no title heading. */
export function takeSnapshot(input: {
  documentId: string;
  fallbackTitle: string;
  json: SimpleDocJSON | null;
  takenAt: string;
}): ReportSnapshot {
  const blocks = (((input.json as { content?: JNode[] } | null)?.content ?? []) as JNode[]).filter(
    Boolean
  );
  const layout = layoutOf(blocks as never);
  const map = documentMap({ type: "doc", content: blocks });
  const titleSpan = layout.sections.find((s) => s.isTitle);
  const headEnd = titleSpan ? titleSpan.ownEnd : layout.preambleEnd;
  const headBlocks = blocks.slice(0, headEnd);
  const aimText = headBlocks
    .filter((b) => b.type !== "heading")
    .map((b) => plainText(b).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, AIM_CHARS);

  const sourcesSpan = layout.sections.find((s) => s.isSources);
  const candidates = layout.sections.filter((s) => !s.isTitle && !s.isSources);
  const partLevel = candidates.length ? Math.min(...candidates.map((s) => s.level)) : 0;
  const parts: ReportPart[] = candidates
    .filter((s) => s.level === partLevel)
    .map((span, i) => {
      // A Sources heading nested under the last part is not part of it.
      const end =
        sourcesSpan && sourcesSpan.start > span.start && sourcesSpan.start < span.subtreeEnd
          ? sourcesSpan.start
          : span.subtreeEnd;
      const own = blocks.slice(span.start, end);
      const title = plainText(own[0]!).replace(/\s+/g, " ").trim();
      const mapped = map.sections.find((m) => m.sid && m.sid === span.sid);
      const words = materialWords(own);
      const partMap = documentMap({ type: "doc", content: own });
      return {
        sid: span.sid,
        where: whereOf({ number: mapped?.number || String(i + 1), title }),
        title,
        markdown: markdownOf(own),
        words,
        tables: own.filter((b) => b.type === "table").length,
        hasMaterial: words > 0,
        figures: partMap.sections.flatMap((s) =>
          s.figures.map((f) => ({ text: f.text, sentence: f.sentence, citations: f.citations }))
        ),
      };
    });

  return {
    documentId: input.documentId,
    title: (map.title ?? "").trim() || input.fallbackTitle.trim() || "Report",
    aim: aimText || null,
    headMarkdown: markdownOf(headBlocks),
    parts,
    sourcesMarkdown: sourcesSpan
      ? markdownOf(blocks.slice(sourcesSpan.start, sourcesSpan.subtreeEnd))
      : "",
    sources: map.sources.map((s) => ({ n: s.n, title: s.title, url: s.url })),
    takenAt: input.takenAt,
  };
}

function figureLine(f: BriefingFigure): string {
  const cites = f.citations.length ? ` · ${f.citations.map((n) => `[${n}]`).join("")}` : "";
  const period = f.period ? ` · ${f.period}` : "";
  return `${f.ref} · ${f.where} · ${f.text}${period}${cites} — "${f.sentence}"`;
}

/**
 * The briefing for one file. `skipEmptyParts` leaves out the parts that still say "To come" (slides cover only what
 * is written); without it the whole report goes in (a Word file is the report).
 */
export function briefingOf(snapshot: ReportSnapshot, opts: { skipEmptyParts: boolean }): Briefing {
  const parts = opts.skipEmptyParts ? snapshot.parts.filter((p) => p.hasMaterial) : snapshot.parts;
  const leftOut = opts.skipEmptyParts
    ? snapshot.parts.filter((p) => !p.hasMaterial).map((p) => p.where)
    : [];
  let n = 0;
  const figures: BriefingFigure[] = parts.flatMap((p) =>
    p.figures.map((f) => {
      const parsed = figuresIn(f.text)[0] ?? null;
      return {
        ref: `F${++n}`,
        where: p.where,
        text: f.text,
        value: parsed ? parsed.value : null,
        unit: parsed ? parsed.unit : null,
        period: yearOf(f.text, f.sentence),
        sentence: f.sentence,
        citations: f.citations,
        confirmed: f.citations.length > 0,
      };
    })
  );
  const markdown = [
    snapshot.headMarkdown,
    ...parts.map((p) => p.markdown),
    snapshot.sourcesMarkdown,
  ]
    .filter(Boolean)
    .join("\n\n");
  const text = [
    `TITLE: ${snapshot.title}`,
    `AIM: ${snapshot.aim ?? "(none written)"}`,
    "",
    "PARTS (markdown; block ids ride in <!-- ss {…} --> comments):",
    parts.map((p) => p.markdown).join("\n\n") || "(none)",
    ...(leftOut.length ? ["", `NOT WRITTEN YET (left out): ${leftOut.join(" · ")}`] : []),
    "",
    "FIGURES (by ref):",
    figures.map(figureLine).join("\n") || "(none)",
    "",
    "SOURCES:",
    snapshot.sources.map((s) => `[${s.n}] ${s.title} — ${s.url}`).join("\n") || "(none)",
  ].join("\n");
  return {
    title: snapshot.title,
    aim: snapshot.aim,
    parts,
    leftOut,
    figures,
    sources: snapshot.sources,
    markdown,
    plainMarkdown: withoutIds(markdown),
    text,
    words: countWords(snapshot.aim ?? "") + parts.reduce((w, p) => w + p.words, 0),
    tables: parts.reduce((t, p) => t + p.tables, 0),
  };
}
