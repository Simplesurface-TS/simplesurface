// The Moe bench's reads: everything the grader needs about one turn, through the admin handle (the grade route has
// already refused anything but a bench workspace). The grader itself (grade.ts) stays pure.
import { and, asc, eq, gt, inArray, isNull, like, or, sql } from "drizzle-orm";
import { docToMarkdown, documentMap, type SimpleDocJSON } from "@simplesurface/simpledoc";
import {
  RECORD_SCOPE_NODE,
  TRACE_RECORD_HEADER_LABEL,
  TRACE_RECORD_SCOPES,
  nodeOf,
  type DeckOutlineRow,
  type TraceRecordHeader,
  type TraceStep,
} from "@simplesurface/shared";
import { takeSnapshot } from "../../document-agents/briefing.js";
import type { Database } from "../../db/index.js";
import {
  documents,
  fileJobs,
  meteredUsageEvents,
  moeMessages,
  moeRuns,
  moeRunSteps,
  moeSources,
  simpleDocs,
  type MoeRunStepRow,
} from "../../db/schema.js";
import { getFile } from "../../lib/file-store.js";
import { keptRows } from "../../lib/card-kept.js";
import { deckEditOf } from "../../document-agents/deck-edit.js";
import { readsMaterial } from "../../document-agents/deck-material.js";
import {
  cardChangesNow,
  cardRowsNow,
  jobCapUsd,
  type FileServices,
  type JobDetail,
  type OfferDetail,
} from "../../lib/file-jobs.js";
import { resultLine } from "../../file-maker/outcome.js";
import { asTier, DEFAULT_TIER } from "../../moe-next/models.js";
import { researchAnswers } from "../../moe-next/update/material.js";
import { filingsOf, stateOf } from "../../routes/moe/file-store.js";
import { deckSourcesOn } from "../../routes/moe/files.js";
import type { ThreadMessageRow } from "../../routes/moe/update-store.js";
import type { MeasuredJob } from "../../slide-maker/measures.js";
import { evidenceOf, NOT_READ, type FileEvidence } from "./file-evidence.js";
import {
  doubtsOf,
  type GradeCard,
  type GradeCitation,
  type GradeDeckJob,
  type GradeFile,
  type GradeInput,
  type GradeThread,
} from "./grade.js";
import { tablesOf } from "./report-tables.js";

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** A stored row as the contract's TraceStep (ISO dates, usd as a number). */
export function toTraceStep(r: MoeRunStepRow): TraceStep {
  return {
    seq: r.seq,
    parentSeq: r.parentSeq,
    kind: r.kind as TraceStep["kind"],
    label: r.label,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt ? r.endedAt.toISOString() : null,
    ms: r.ms,
    model: r.model,
    host: r.host,
    tokens: (r.tokens as TraceStep["tokens"]) ?? null,
    usd: num(r.usd),
    input: r.input ?? null,
    output: r.output ?? null,
  };
}

/** The header of a record written outside a turn (its seq-1 row), or null for a turn's rows. */
function recordHeaderOf(rows: readonly MoeRunStepRow[]): TraceRecordHeader | null {
  const first = rows.find((r) => r.seq === 1);
  if (!first || first.kind !== "note" || first.label !== TRACE_RECORD_HEADER_LABEL) return null;
  const h = (first.input as { record?: unknown } | null)?.record;
  if (!h || typeof h !== "object") return null;
  const scope = (h as { scope?: unknown }).scope;
  return (TRACE_RECORD_SCOPES as readonly unknown[]).includes(scope) && scope !== "turn"
    ? (h as TraceRecordHeader)
    : null;
}

const RICH_INPUT = ["prompt", "toolArgs", "record"] as const;
const RICH_OUTPUT = ["reply", "toolResult", "decision"] as const;

/** A stored summary with the full record's keys taken out (they are served as TraceStep's own fields). */
function withoutKeys(v: unknown, keys: readonly string[]): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const o = v as Record<string, unknown>;
  if (!keys.some((k) => k in o)) return v;
  const rest = Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
  return Object.keys(rest).length ? rest : null;
}

const pick = (v: unknown, key: string): unknown =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined;

/** The full record's fields of a stored row, lifted out of its input and output (Move 2a: bench.ts TraceStep). */
function lifted(step: TraceStep): TraceStep {
  const prompt = pick(step.input, "prompt");
  const toolArgs = pick(step.input, "toolArgs");
  const reply = pick(step.output, "reply");
  const toolResult = pick(step.output, "toolResult");
  const decision = pick(step.output, "decision");
  return {
    ...step,
    input: withoutKeys(step.input, RICH_INPUT),
    output: withoutKeys(step.output, RICH_OUTPUT),
    ...(prompt !== undefined ? { prompt: prompt as TraceStep["prompt"] } : {}),
    ...(reply !== undefined ? { reply: reply as TraceStep["reply"] } : {}),
    ...(toolArgs !== undefined ? { toolArgs } : {}),
    ...(toolResult !== undefined ? { toolResult } : {}),
    ...(decision !== undefined ? { decision: decision as TraceStep["decision"] } : {}),
  };
}

/**
 * One record's stored rows as the steps route serves them: each with the registry node that wrote it (nodes.ts
 * `nodeOf`), `null` for a label no node claims, its record's scope and lineage, and the full record (prompt, reply,
 * tool arguments and result, decision) lifted out of the stored input and output. `rows` must be the whole record (one
 * run, one round): a row's parent is the row at its `parentSeq`, and A
 * record outside the turn begins with its header; its header and `done` rows belong to its scope's node, or (a post-turn
 * request) to the node of its own work.
 */
export function toServedSteps(rows: MoeRunStepRow[]): TraceStep[] {
  const bySeq = new Map(rows.map((r) => [r.seq, r] as const));
  const header = recordHeaderOf(rows);
  const ctxOf = (r: MoeRunStepRow, recordNode?: string | null) => {
    const parent = r.parentSeq === null ? undefined : bySeq.get(r.parentSeq);
    return {
      parent: parent ? { kind: parent.kind as TraceStep["kind"], label: parent.label } : null,
      ...(recordNode !== undefined ? { recordNode } : {}),
    };
  };
  let recordNode: string | null | undefined;
  if (header) {
    recordNode = RECORD_SCOPE_NODE[header.scope];
    if (recordNode === null)
      for (const r of rows) {
        if (r.seq === 1 || r.kind === "done") continue;
        const n = nodeOf(
          { kind: r.kind as TraceStep["kind"], label: r.label, input: r.input },
          ctxOf(r)
        );
        if (n) {
          recordNode = n;
          break;
        }
      }
  }
  return rows.map((r) => {
    const node = nodeOf(
      // content/quickwins: a row with a stable line id (input.line) maps by it, whatever its words.
      { kind: r.kind as TraceStep["kind"], label: r.label, input: r.input },
      ctxOf(r, recordNode)
    );
    return {
      ...lifted(toTraceStep(r)),
      node,
      scope: header?.scope ?? "turn",
      jobId: header?.jobId ?? null,
      parentJobId: header?.parentJobId ?? null,
    };
  });
}

type Segment = {
  type?: unknown;
  text?: unknown;
  sourceIds?: unknown;
  offerId?: unknown;
  jobId?: unknown;
};

/** The answer's own text and cites, and the offers and jobs on the message. */
export function readSegments(segments: unknown): {
  text: string;
  cited: string[];
  offerIds: string[];
  jobIds: string[];
} {
  const list = (Array.isArray(segments) ? segments : []) as Segment[];
  const text = list
    .filter((s) => s?.type === "text" && typeof s.text === "string")
    .map((s) => s.text as string)
    .join("");
  const cited = [
    ...new Set(
      list
        .filter((s) => s?.type === "cite" && Array.isArray(s.sourceIds))
        .flatMap((s) =>
          (s.sourceIds as unknown[]).filter((i): i is string => typeof i === "string")
        )
    ),
  ];
  const ids = (type: string, key: "offerId" | "jobId") =>
    list.flatMap((s) => (s?.type === type && typeof s[key] === "string" ? [s[key] as string] : []));
  return { text, cited, offerIds: ids("file_offer", "offerId"), jobIds: ids("file_job", "jobId") };
}

/**
 * A made file's bytes by its document id: the row's storage path through the file store. Null when the document, its
 * path or the stored file is missing, or the store cannot be reached. Read only for the checks that need bytes (the
 * slide plan inside a PowerPoint, the text of a Word file).
 */
export async function readFileBytes(db: Database, documentId: string): Promise<Buffer | null> {
  try {
    const [doc] = await db
      .select({ storagePath: documents.storagePath })
      .from(documents)
      .where(eq(documents.id, documentId))
      .limit(1);
    return doc?.storagePath ? await getFile(doc.storagePath) : null;
  } catch {
    return null;
  }
}

/** The file formats whose bytes hold something to check. */
const READ_BYTES_OF = new Set(["pptx", "docx"]);

type FileJobDetail = NonNullable<GradeFile["detail"]>;

/** What an offer row adds to the grader's view of a file: its questions, its words and its sign-off cap. */
function offerExtras(detail: Partial<OfferDetail> | null): Partial<GradeFile> {
  const d = detail ?? {};
  const questions = (d.questions ?? []).map((q) => ({
    id: q.id,
    label: q.label,
    picked: q.picked,
  }));
  return {
    questions,
    offerText: [
      d.documentTitle,
      d.units,
      d.blocked?.text,
      ...(d.questions ?? []).flatMap((q) => [q.label, ...q.options, q.picked]),
    ]
      .filter(Boolean)
      .join(" · "),
    signOffCapUsd: d.signOff?.capUsd ?? null,
  };
}

/** What a job row adds: the card's line, its hard budget and the cap the analyst signed. */
function jobExtras(j: {
  status: string;
  detail: unknown;
  estimateUsd: unknown;
}): Partial<GradeFile> {
  const detail = (j.detail ?? {}) as Partial<JobDetail>;
  return {
    cardLine: cardLineOf(j.status, detail),
    capUsd: jobCapUsd({ estimateUsd: num(j.estimateUsd), detail: detail as JobDetail }),
    signedCapUsd: detail.signedCapUsd ?? null,
  };
}

export type LoadedTurn = {
  input: GradeInput;
  /** The turn's workspace, from its record; null when the record has no rows. */
  workspaceId: string | null;
};

/**
 * The line a file card shows for a job, as the API words it (lib/file-jobs.ts toFileJob): the voice's line on a done
 * job, else the result's own line, else the maker's; a job that did not finish shows how it ended.
 */
export function cardLineOf(status: string, detail: Partial<JobDetail> | null): string | null {
  const d = detail ?? {};
  if (status === "done" && d.voiceLine) return d.voiceLine;
  if (d.result) return resultLine(d.result);
  if (d.resultLine) return d.resultLine;
  if (status !== "done") return (d.voiceLine || d.endedNote) ?? null;
  return null;
}

/** The claims the answer step of the record kept with their cited passages; null when the record holds none. */
export function citationsOf(steps: TraceStep[]): GradeCitation[] | null {
  const step = [...steps].reverse().find((s) => s.kind === "write" && s.label === "answer");
  const cited = (step?.output as { cited?: unknown } | null)?.cited;
  if (!Array.isArray(cited)) return null;
  return cited.flatMap((c): GradeCitation[] => {
    const o = c as { claim?: unknown; cites?: unknown } | null;
    if (!o || typeof o.claim !== "string" || !Array.isArray(o.cites)) return [];
    const cites = o.cites.flatMap((x) => {
      const p = x as { id?: unknown; page?: unknown; text?: unknown } | null;
      return p && typeof p.id === "string" && typeof p.text === "string"
        ? [{ id: p.id, page: typeof p.page === "number" ? p.page : null, text: p.text }]
        : [];
    });
    return [{ claim: o.claim, cites }];
  });
}

/** The changes of a stored change card, in the shape both the current card and an older one-slide card hold. */
function editOf(raw: unknown): GradeCard["edit"] {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as {
    fileId?: unknown;
    changes?: unknown;
    slide?: unknown;
    change?: unknown;
    title?: unknown;
  };
  if (typeof e.fileId !== "string") return null;
  const list = Array.isArray(e.changes)
    ? e.changes
    : e.slide !== undefined
      ? [{ slide: e.slide, change: e.change }]
      : [];
  return {
    fileId: e.fileId,
    changes: list.flatMap((c) => {
      const o = (c ?? {}) as { kind?: unknown; slide?: unknown; change?: unknown };
      return typeof o.slide === "number"
        ? [
            {
              kind: typeof o.kind === "string" ? o.kind : null,
              slide: o.slide,
              change: typeof o.change === "string" ? o.change : "",
            },
          ]
        : [];
    }),
    title: typeof e.title === "string" ? e.title : null,
  };
}

/**
 * A stored offer as the grader's card (C0): the outline, the change card's changes and the sign-off, as written, with
 * the analyst's saved card edits applied as Start applies them (S6; lib/card-kept.ts).
 */
export function cardOf(
  row: { id: string; format: string; status: string; detail: unknown; createdAt: Date },
  answersBefore: number | null
): GradeCard {
  const d = (row.detail ?? {}) as Partial<OfferDetail>;
  return {
    id: row.id,
    format: row.format,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    title: d.kept?.title ?? (typeof d.title === "string" ? d.title : null),
    outline: Array.isArray(d.outline) ? keptRows(d.outline, d.kept?.outline) : null,
    thesis:
      d.kept?.thesis ??
      (typeof d.hints?.thesis === "string" && d.hints.thesis.trim() ? d.hints.thesis : null),
    edit: editOf(d.hints?.edit),
    signOffCapUsd: d.signOff?.capUsd ?? null,
    answersBefore,
  };
}

/**
 * A new deck's card rows as Start reads them now: each row flagged when its stored flag or the read's says so, as Start
 * refuses on either (lib/file-jobs.ts startChatSlidesJob). The read is Start's own (cardRowsNow). Null when it cannot be
 * read: the card check then says so, never trusting the rows as stored.
 */
export async function rowsAsStart(
  read: Pick<FileServices, "deckSources">,
  threadId: string,
  row: { id: string; detail: unknown; createdAt: Date }
): Promise<DeckOutlineRow[] | null> {
  const detail = row.detail as OfferDetail;
  // The rows as the analyst left them, as Start reads them (S6).
  const stored = keptRows(detail.outline ?? [], detail.kept?.outline);
  try {
    const { rows } = await cardRowsNow(
      read,
      { id: row.id, threadId, createdAt: row.createdAt, detail },
      stored
    );
    return stored.map((r, i) => {
      const flag = r.flag ?? rows[i]?.flag;
      return flag ? { ...r, flag } : r;
    });
  } catch {
    return null;
  }
}

/**
 * A change card's changes as Start reads them now, in the card's order: each new slide, and each change that names its
 * material, flagged when its stored flag or the read's says so, as Start refuses on either (lib/file-jobs.ts
 * startDeckEditJob). The read is Start's own (cardChangesNow). Null when it cannot be read: the card check then says
 * so, never trusting the changes as stored.
 */
export async function changesAsStart(
  read: Pick<FileServices, "deckSources">,
  threadId: string,
  row: { id: string; detail: unknown; createdAt: Date }
): Promise<{ flag: string | null }[] | null> {
  const detail = row.detail as OfferDetail;
  const edit = deckEditOf(detail.hints?.edit).edit;
  if (!edit) return null;
  try {
    const now = await cardChangesNow(
      read,
      { id: row.id, threadId, createdAt: row.createdAt, detail },
      edit.changes
    );
    return edit.changes.map((c, i) => ({
      flag: readsMaterial(c) ? (c.flag ?? now?.changes[i]?.flag ?? null) : null,
    }));
  } catch {
    return null;
  }
}

export async function loadGradeInput(
  db: Database,
  args: {
    runId: string;
    roundId: string;
    /** The job the runner started on this turn, possibly from an earlier turn's offer. */
    jobId?: string;
    /** The cap the runner accepted after a sign-off refusal. */
    signOff?: { capUsd: number };
  }
): Promise<LoadedTurn> {
  const { runId, roundId } = args;
  // The tier the run is on, so a result keeps the tier it was measured on.
  const [runRow] = await db
    .select({ tier: moeRuns.tier, workspaceId: moeRuns.workspaceId, userId: moeRuns.userId })
    .from(moeRuns)
    .where(eq(moeRuns.id, runId))
    .limit(1);
  const tier = asTier(runRow?.tier) ?? DEFAULT_TIER;
  const rows = await db
    .select()
    .from(moeRunSteps)
    // The turn box (seq 0, moe-next/turn-box.ts) is not a step of the record.
    .where(
      and(eq(moeRunSteps.runId, runId), eq(moeRunSteps.roundId, roundId), gt(moeRunSteps.seq, 0))
    )
    .orderBy(asc(moeRunSteps.seq));
  const steps = rows.map(toTraceStep);

  const [assistant] = await db
    .select({
      id: moeMessages.id,
      segments: moeMessages.segments,
      toolCalls: moeMessages.toolCalls,
      sequenceNum: moeMessages.sequenceNum,
    })
    .from(moeMessages)
    .where(
      and(
        eq(moeMessages.runId, runId),
        eq(moeMessages.roundId, roundId),
        eq(moeMessages.role, "assistant")
      )
    )
    .limit(1);
  const seg = readSegments(assistant?.segments);

  const sources = await db
    .select({ sourceId: moeSources.sourceId, url: moeSources.url, title: moeSources.title })
    .from(moeSources)
    .where(eq(moeSources.sessionId, runId));

  // What the turn cost as metered: the run's usage rows whose key names the turn (`<runId>:turn-<n>:…`, or
  // `<runId>:turn-<n>-<roundId>:…` on a retry), n being the sequence number of the question the answer follows.
  let usd: number | null = null;
  let questionSeq: number | null = null;
  if (assistant) {
    const [question] = await db
      .select({ seq: sql<number>`max(${moeMessages.sequenceNum})` })
      .from(moeMessages)
      .where(
        and(
          eq(moeMessages.runId, runId),
          eq(moeMessages.role, "user"),
          sql`${moeMessages.sequenceNum} < ${assistant.sequenceNum}`
        )
      );
    questionSeq = question?.seq ?? null;
    if (question?.seq != null) {
      const [total] = await db
        .select({
          usd: sql<string>`coalesce(sum(${meteredUsageEvents.providerCostUsd}), 0)`,
          n: sql<number>`count(*)::int`,
        })
        .from(meteredUsageEvents)
        .where(
          and(
            eq(meteredUsageEvents.moeRunId, runId),
            or(
              like(meteredUsageEvents.idempotencyKey, `${runId}:turn-${question.seq}:%`),
              like(meteredUsageEvents.idempotencyKey, `${runId}:turn-${question.seq}-%`)
            )
          )
        );
      if (total && total.n > 0) usd = num(total.usd);
    }
  }

  // The thread's report, as the report page shows it: the document the thread's file state names, as markdown.
  const thread = await db
    .select({
      id: moeMessages.id,
      role: moeMessages.role,
      segments: moeMessages.segments,
      toolCalls: moeMessages.toolCalls,
      sequenceNum: moeMessages.sequenceNum,
      createdAt: moeMessages.createdAt,
      hiddenAt: moeMessages.hiddenAt,
    })
    .from(moeMessages)
    .where(eq(moeMessages.runId, runId))
    .orderBy(asc(moeMessages.sequenceNum));
  // Rows a roll back took out of the chat (hidden_at): the turn as it ran still counts them (its filings, the report
  // they changed, which a roll back keeps), but what the chat shows (its file cards, its text) does not.
  const hidden = new Set(thread.filter((m) => m.hiddenAt !== null).map((m) => m.id));
  const messages = thread.map(
    (m): ThreadMessageRow => ({
      id: m.id,
      role: m.role === "user" ? "user" : "assistant",
      segments: (m.segments as ThreadMessageRow["segments"]) ?? [],
      toolCalls: (Array.isArray(m.toolCalls) ? m.toolCalls : []) as ThreadMessageRow["toolCalls"],
      sequenceNum: m.sequenceNum,
      createdAt: m.createdAt,
    })
  );
  const threadState = stateOf(messages).state;
  const documentId = threadState.documentId;
  // The chips Moe wrote with this turn's answer, as the thread saved them (one kind, or none).
  const chips: GradeInput["chips"] = !assistant
    ? null
    : threadState.answerReplies?.messageId === assistant.id
      ? { kind: "reply_with", items: threadState.answerReplies.replies }
      : threadState.answerNext?.messageId === assistant.id
        ? { kind: "next_questions", items: threadState.answerNext.next }
        : null;
  let report: GradeInput["report"] = null;
  if (documentId) {
    const [doc] = await db
      .select({ contentJson: simpleDocs.contentJson })
      .from(simpleDocs)
      .where(eq(simpleDocs.documentId, documentId))
      .limit(1);
    if (doc) {
      const json = doc.contentJson as SimpleDocJSON;
      report = {
        markdown: docToMarkdown(json),
        // The report's parts as the file makers read them (title, words, whether a part still says "To come"), and
        // its map (numbered sections, tables, figures, sources).
        parts: takeSnapshot({
          documentId,
          fallbackTitle: "Report",
          json,
          takenAt: new Date(0).toISOString(),
        }).parts,
        map: documentMap(json),
        tables: tablesOf(json),
      };
    }
  }

  // The files this turn offered or made: its message's offers, and the jobs started from them (a job's own card
  // is a message of its own, so the jobs are found by their offer).
  const files: GradeFile[] = [];
  // A job the runner started from an earlier turn's offer: its own row, and the offer it came from. Only a job of
  // this thread counts (the request names the job; it cannot point the grader at another conversation's file).
  const [started] = args.jobId
    ? await db
        .select({ id: fileJobs.id, offerId: fileJobs.offerId })
        .from(fileJobs)
        .where(and(eq(fileJobs.id, args.jobId), eq(fileJobs.threadId, runId)))
        .limit(1)
    : [];
  const offerIds = [...new Set([...seg.offerIds, ...(started?.offerId ? [started.offerId] : [])])];
  if (offerIds.length || seg.jobIds.length || started) {
    const named = [...offerIds, ...seg.jobIds, ...(started ? [started.id] : [])];
    const jobs = await db
      .select({
        id: fileJobs.id,
        kind: fileJobs.kind,
        offerId: fileJobs.offerId,
        format: fileJobs.format,
        status: fileJobs.status,
        detail: fileJobs.detail,
        spentUsd: fileJobs.spentUsd,
        chargedUsd: fileJobs.chargedUsd,
        resultDocumentId: fileJobs.resultDocumentId,
        estimateUsd: fileJobs.estimateUsd,
        createdAt: fileJobs.createdAt,
        finishedAt: fileJobs.finishedAt,
      })
      .from(fileJobs)
      .where(
        or(
          inArray(fileJobs.id, named),
          offerIds.length ? inArray(fileJobs.offerId, offerIds) : undefined
        )
      )
      .orderBy(asc(fileJobs.createdAt));
    for (const j of jobs) {
      const isJob = j.kind === "job";
      const bytes =
        isJob && j.status === "done" && READ_BYTES_OF.has(j.format) && j.resultDocumentId
          ? await readFileBytes(db, j.resultDocumentId)
          : undefined;
      const evidence: FileEvidence =
        bytes !== undefined && READ_BYTES_OF.has(j.format)
          ? evidenceOf(j.format, bytes, {
              spentUsd: num(j.spentUsd),
              createdAt: j.createdAt.toISOString(),
              finishedAt: j.finishedAt ? j.finishedAt.toISOString() : null,
              detail: (j.detail ?? null) as MeasuredJob["detail"],
            })
          : NOT_READ;
      files.push({
        id: j.id,
        kind: isJob ? "job" : "offer",
        format: j.format,
        jobStatus: isJob ? j.status : null,
        offerId: j.offerId,
        spentUsd: isJob ? num(j.spentUsd) : null,
        chargedUsd: isJob ? num(j.chargedUsd) : null,
        resultDocumentId: j.resultDocumentId,
        createdAt: j.createdAt.toISOString(),
        finishedAt: j.finishedAt ? j.finishedAt.toISOString() : null,
        detail: isJob ? ((j.detail ?? null) as FileJobDetail | null) : null,
        ...(isJob ? jobExtras(j) : offerExtras(j.detail as Partial<OfferDetail> | null)),
        ...evidence,
      });
    }
  }

  // File cards on the whole thread: one `file_job` segment per job is the contract.
  const fileJobCardCounts: Record<string, number> = {};
  for (const m of messages.filter((x) => !hidden.has(x.id)))
    for (const jobId of readSegments(m.segments).jobIds)
      fileJobCardCounts[jobId] = (fileJobCardCounts[jobId] ?? 0) + 1;

  // The offers this turn showed: the make_file steps that offered, and the answer's file_offer segments.
  const offersOnTurn = [
    ...new Set([
      ...seg.offerIds,
      ...steps.flatMap((s) => {
        const out =
          s.kind === "file" ? (s.output as { offered?: unknown; offerId?: unknown } | null) : null;
        return out?.offered === true && typeof out.offerId === "string" ? [out.offerId] : [];
      }),
    ]),
  ];

  // The filings this turn made: the thread's `moe_file` outputs after the question and before the next one (the
  // "this answer" filing is written after the answer is saved).
  const seqOf = new Map(messages.map((m) => [m.id, m.sequenceNum]));
  const nextQuestion =
    questionSeq === null
      ? null
      : messages
          .filter((m) => m.role === "user" && m.sequenceNum > questionSeq!)
          .reduce<
            number | null
          >((lo, m) => (lo === null ? m.sequenceNum : Math.min(lo, m.sequenceNum)), null);
  const filings: GradeInput["filings"] = filingsOf(messages)
    .filter((f) => {
      const at = seqOf.get(f.messageId);
      return (
        questionSeq !== null &&
        at !== undefined &&
        at > questionSeq &&
        (nextQuestion === null || at < nextQuestion)
      );
    })
    .map((f) => ({
      entries: f.stored.filing.entries.map((en) => ({
        kind: en.kind,
        where: en.where,
        what: en.what,
        ...(en.holds ? { holds: en.holds } : {}),
        ...(en.empty ? { empty: true } : {}),
        ...(en.repeats ? { repeats: en.repeats } : {}),
      })),
      notFiled: f.stored.filing.notFiled ?? null,
    }));

  const doneStep = [...steps].reverse().find((s) => s.kind === "done");
  const done = doneStep
    ? {
        ok: (doneStep.output as { ok?: unknown } | null)?.ok === true,
        ...(typeof (doneStep.output as { error?: unknown } | null)?.error === "string"
          ? { error: (doneStep.output as { error: string }).error }
          : {}),
      }
    : null;
  const first = steps[0];
  const lastEnd = steps.reduce((m, s) => Math.max(m, Date.parse(s.endedAt ?? s.startedAt) || 0), 0);
  const ms = doneStep
    ? doneStep.ms
    : first
      ? Math.max(0, lastEnd - (Date.parse(first.startedAt) || lastEnd))
      : 0;

  const [jobCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(fileJobs)
    .where(and(eq(fileJobs.threadId, runId), eq(fileJobs.kind, "job")));
  const threadText = messages
    .filter((m) => m.role === "assistant" && !hidden.has(m.id))
    .map((m) => readSegments(m.segments).text)
    .join("\n\n");

  // The thread's offers and finished deck jobs, for the deck checks (C0): the rows as stored, and the chat's research
  // answers counted the way the product counts them (researchAnswers), as many as the chat held before each card.
  const visible = messages.filter((m) => !hidden.has(m.id));
  const shownAt = new Map<string, number>();
  for (const m of visible)
    for (const id of readSegments(m.segments).offerIds)
      if (!shownAt.has(id)) shownAt.set(id, m.sequenceNum);
  const answersBefore = (offerId: string): number | null => {
    const at = shownAt.get(offerId);
    return at === undefined
      ? null
      : researchAnswers(visible.filter((m) => m.sequenceNum < at)).length;
  };
  const offerRows = await db
    .select({
      id: fileJobs.id,
      format: fileJobs.format,
      status: fileJobs.status,
      detail: fileJobs.detail,
      createdAt: fileJobs.createdAt,
    })
    .from(fileJobs)
    .where(and(eq(fileJobs.threadId, runId), eq(fileJobs.kind, "offer")))
    .orderBy(asc(fileJobs.createdAt));
  const deckJobRows = await db
    .select({
      id: fileJobs.id,
      offerId: fileJobs.offerId,
      resultDocumentId: fileJobs.resultDocumentId,
      detail: fileJobs.detail,
      createdAt: fileJobs.createdAt,
    })
    .from(fileJobs)
    .where(
      and(
        eq(fileJobs.threadId, runId),
        eq(fileJobs.kind, "job"),
        eq(fileJobs.format, "pptx"),
        eq(fileJobs.status, "done")
      )
    )
    .orderBy(asc(fileJobs.createdAt));
  const workspaceId = runRow?.workspaceId ?? rows[0]?.workspaceId ?? null;
  const deckDocs = workspaceId
    ? await db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.workspaceId, workspaceId),
            eq(documents.format, "pptx"),
            isNull(documents.deletedAt)
          )
        )
    : [];
  // A deck card's rows, or a change card's changes, as Start reads them now (one read each: lib/file-jobs.ts
  // cardRowsNow, cardChangesNow), so the card check never passes a card Start refuses. The chat's owner reads it, as
  // Start would (the handle passes RLS; the thread is theirs).
  const owner = runRow?.userId ?? null;
  const read: Pick<FileServices, "deckSources"> | null = owner
    ? { deckSources: (q) => deckSourcesOn(db, { userId: owner, orgId: null }, q) }
    : null;
  const cards: GradeCard[] = [];
  for (const o of offerRows) {
    const card = cardOf(o, answersBefore(o.id));
    if (o.format === "pptx" && card.edit) {
      const now = read ? await changesAsStart(read, runId, o) : null;
      const changes = card.edit.changes;
      cards.push(
        now && now.length === changes.length
          ? {
              ...card,
              edit: {
                ...card.edit,
                changes: changes.map((c, i) => (now[i]!.flag ? { ...c, flag: now[i]!.flag! } : c)),
              },
            }
          : { ...card, rowsUnread: true }
      );
      continue;
    }
    if (o.format !== "pptx" || !card.outline) {
      cards.push(card);
      continue;
    }
    const now = read ? await rowsAsStart(read, runId, o) : null;
    cards.push(now ? { ...card, outline: now } : { ...card, rowsUnread: true });
  }
  const deckThread: GradeThread = {
    cards,
    decks: deckJobRows.map(
      (j): GradeDeckJob => ({
        id: j.id,
        offerId: j.offerId,
        resultDocumentId: j.resultDocumentId,
        made:
          typeof (j.detail as Partial<JobDetail> | null)?.outcome?.made === "number"
            ? ((j.detail as Partial<JobDetail>).outcome!.made as number)
            : null,
        createdAt: j.createdAt.toISOString(),
      })
    ),
    workspaceDecks: deckDocs.map((d) => d.id),
    answers: researchAnswers(visible).length,
  };

  return {
    workspaceId: rows[0]?.workspaceId ?? null,
    input: {
      steps,
      answer: assistant
        ? {
            text: seg.text,
            segments: (assistant.segments as unknown[]) ?? [],
            toolCalls: (assistant.toolCalls as unknown[]) ?? [],
          }
        : null,
      sources,
      citedSourceIds: seg.cited,
      report,
      files,
      fileJobCardCounts,
      offersOnTurn,
      filings,
      doubts: doubtsOf(steps),
      usd,
      ms,
      tier,
      done,
      threadJobs: jobCount?.n ?? 0,
      threadText,
      citations: citationsOf(steps),
      signOff: args.signOff ?? null,
      chips,
      thread: deckThread,
    },
  };
}
