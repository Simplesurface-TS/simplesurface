/**
 * put_in_report's words (moe-next/put-in-report.ts putLine and droppedLine, routes/moe/put-in-report.ts results and
 * the not-asked refusal, routes/moe/file.ts the billing gate's words) over fixed filings. Taken on the code before its
 * texts moved to the store.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Filing, FilingEntry } from "@simplesurface/shared";
import { droppedLine, putLine } from "../../../moe-next/put-in-report.js";
import { keptNote, restoredNote, type LeftOut } from "../../../moe-next/filing/leave-out.js";
import { putInReportTurn, putResults } from "../../../routes/moe/put-in-report.js";
import { gateWords, type createFiler } from "../../../routes/moe/file.js";
import { json } from "./harness.js";

const base: Filing = {
  id: "fil-1",
  threadId: "t",
  documentId: null,
  documentTitle: "EV Market Report",
  createdReport: false,
  versionId: null,
  entries: [],
  question: null,
  offPlan: null,
  next: [],
  notFiled: null,
  undone: false,
  costUsd: 0,
  createdAt: "2026-10-21T00:00:00Z",
};

const entry = (e: Partial<FilingEntry>): FilingEntry => ({
  changeId: "c1",
  where: "1 · Market size",
  sid: "s1",
  kind: "added_to_part",
  what: "",
  ...e,
});

/** One filing for each branch of putLine, with and without a new report. */
const FILINGS: Record<string, Filing> = {
  question: {
    ...base,
    question: {
      changeId: "c1",
      text: "Your report says $16.1B. Today's sources say $18.2B for the same thing. Which should the report use?",
      where: "1 · Market size",
      existing: { value: "$16.1B", cite: 1 },
      incoming: { value: "$18.2B", cite: 2 },
      answer: null,
    },
  },
  offPlan: {
    ...base,
    offPlan: {
      text: "Water use isn't part of the report's plan yet.",
      suggestedTitle: "Energy and water limits",
      nextPart: null,
      answer: null,
    },
  },
  filed: {
    ...base,
    entries: [
      entry({ holds: "a table" }),
      entry({ changeId: "c2", kind: "new_part", where: "3 · Outlook", holds: "2 paragraphs" }),
    ],
  },
  filedNotes: {
    ...base,
    entries: [entry({})],
    notFiled: "Nothing was added: that part changed while Moe was writing.",
    notes: ["I left out 1 sentence: its figure had no source.", "Second note."],
  },
  filedEmptyParts: {
    ...base,
    entries: [
      entry({ kind: "new_part", where: "1. Summary", empty: true }),
      entry({ changeId: "c2", kind: "new_part", where: "2. Market", empty: true }),
    ],
  },
  notAdded: {
    ...base,
    notAdded: { text: "Not added: fits no part", suggestedTitle: "Water", answer: null },
    notes: ["A note."],
  },
  notFiled: { ...base, notFiled: "Your balance is empty, so nothing was added." },
  nothing: { ...base },
  nothingNotes: { ...base, notes: ["A note."] },
  untitled: { ...base, documentTitle: null, entries: [entry({})] },
};

const LEFT: Record<string, LeftOut[]> = {
  none: [],
  oneSentence: [{ level: "sentence", text: "a" }],
  twoSentences: [
    { level: "sentence", text: "a" },
    { level: "sentence", text: "b" },
  ],
  oneOfEach: [
    { level: "cell", text: "a" },
    { level: "row", text: "b" },
    { level: "clause", text: "c" },
    { level: "sentence", text: "d" },
  ],
  twoOfEach: (["cell", "row", "clause", "sentence"] as const).flatMap((level) => [
    { level, text: "a" },
    { level, text: "b" },
  ]),
  clauseAndRow: [
    { level: "clause", text: "a" },
    { level: "row", text: "b" },
    { level: "row", text: "c" },
  ],
  // 23 Nov: a table named by its header, and more pieces than the line names one by one.
  tableAndMore: [
    { level: "row", text: "| Grant | 1 |", table: "Item · 2025" },
    { level: "sentence", text: "a" },
    { level: "sentence", text: "b" },
    { level: "sentence", text: "c" },
  ],
};

/** The tool bound to a turn whose message does not ask for the report: it refuses before touching the thread. */
async function notAsked(): Promise<string> {
  const fastify = {
    log: { info: () => undefined, warn: () => undefined },
  } as unknown as FastifyInstance;
  const filer = { ctxOf: () => ({ userId: "u", orgId: null }) } as unknown as ReturnType<
    typeof createFiler
  >;
  const turn = putInReportTurn(fastify, filer, {} as FastifyRequest, {
    threadId: "t",
    questionSeq: 3,
    message: "How big is the market?",
    openDocumentId: null,
    emit: () => undefined,
    step: () => undefined,
  });
  const out = await turn.tool({ answer: "previous" }, undefined as never);
  return out.text;
}

export async function composePut(): Promise<Record<string, string>> {
  const lines = Object.fromEntries(
    Object.entries(FILINGS).flatMap(([k, f]) => [
      [k, putLine(f)],
      [`${k}+started`, putLine({ ...f, createdReport: true })],
    ])
  );
  return {
    "put-line.txt": json(lines),
    "dropped-line.txt": json(
      Object.fromEntries(Object.entries(LEFT).map(([k, l]) => [k, droppedLine(l)]))
    ),
    // T12: table rows kept as written though no cited source shows their figure.
    "kept-line.txt": json({
      none: keptNote([]),
      oneRow: keptNote([
        { level: "row", text: "| 2024 | 58,176 |", table: "Year · Installations" },
      ]),
      twoRows: keptNote([
        { level: "row", text: "| 2024 | 58,176 |", table: "Year · Installations" },
        { level: "row", text: "| 2025 | over 60,000 |", table: "Year · Installations" },
      ]),
      unnamed: keptNote([{ level: "row", text: "" }]),
      restoredNone: restoredNote([]),
      restoredOne: restoredNote(["| 2024 | 58,176 |"]),
      restoredTwo: restoredNote(["| 2024 | 58,176 |", "| 2025 | over 60,000 |"]),
    }),
    "put-results.txt": json({
      results: putResults(),
      notAsked: await notAsked(),
      gate: gateWords(),
    }),
  };
}
