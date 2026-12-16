// Fixtures shared by the bench grader's tests: a graded turn as GradeInput data, steps, a report built the way the
// bench loads one (markdown to simple.doc, then the file makers' snapshot and the document map), and file rows.
import {
  docToMarkdown,
  documentMap,
  ensureIdsJSON,
  markdownToDoc,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import type { TraceStep, TraceStepKind } from "@simplesurface/shared";
import { takeSnapshot } from "../../../document-agents/briefing.js";
import { NOT_READ } from "../file-evidence.js";
import type { GradeFile, GradeInput } from "../grade.js";

let seq = 0;
export const step = (kind: TraceStepKind, over: Partial<TraceStep> = {}): TraceStep => ({
  seq: ++seq,
  parentSeq: null,
  kind,
  label: kind,
  startedAt: "2026-10-15T10:00:00.000Z",
  endedAt: "2026-10-15T10:00:01.000Z",
  ms: 1000,
  model: null,
  host: null,
  tokens: null,
  usd: 0,
  input: null,
  output: null,
  ...over,
});

export const DONE_OK = step("done", { output: { ok: true }, ms: 4200 });

export function input(over: Partial<GradeInput> = {}): GradeInput {
  return {
    steps: [DONE_OK],
    answer: {
      text: "The Indian coffee market is worth about INR 1,200 crore in 2025 [S1].",
      segments: [],
      toolCalls: [],
    },
    sources: [{ sourceId: "s1", url: "https://example.com/a", title: "A" }],
    citedSourceIds: ["s1"],
    report: null,
    files: [],
    fileJobCardCounts: {},
    offersOnTurn: [],
    filings: [],
    usd: 0.05,
    ms: 4200,
    tier: "casual",
    done: { ok: true },
    ...over,
  };
}

/** The report as the bench loads it: from markdown, the way a stored simple.doc reads back. */
export function reportOf(md: string): NonNullable<GradeInput["report"]> {
  const json = markdownToDoc(md) as SimpleDocJSON & { content?: unknown[] };
  ensureIdsJSON(json.content ?? []);
  return {
    markdown: docToMarkdown(json),
    parts: takeSnapshot({
      documentId: "00000000-0000-4000-8000-0000000000d1",
      fallbackTitle: "Report",
      json,
      takenAt: "2026-10-16T10:00:00.000Z",
    }).parts,
    map: documentMap(json),
  };
}

const NO_DETAIL = null;

/** An offer row: shown, not started. */
export const offerFile = (format: string, over: Partial<GradeFile> = {}): GradeFile => ({
  id: `offer-${format}`,
  kind: "offer",
  format,
  jobStatus: null,
  offerId: null,
  spentUsd: null,
  chargedUsd: null,
  resultDocumentId: null,
  createdAt: "2026-10-16T10:00:00.000Z",
  finishedAt: null,
  detail: NO_DETAIL,
  ...NOT_READ,
  ...over,
});

/** A job row; done unless said otherwise. */
export const jobFile = (format: string, over: Partial<GradeFile> = {}): GradeFile => ({
  ...offerFile(format),
  id: `job-${format}`,
  kind: "job",
  jobStatus: "done",
  offerId: `offer-${format}`,
  spentUsd: 0.31,
  chargedUsd: 0.37,
  resultDocumentId: "00000000-0000-4000-8000-0000000000e1",
  finishedAt: "2026-10-16T10:02:00.000Z",
  detail: {},
  ...over,
});
