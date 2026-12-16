/**
 * Pure readers over the full record (Move 2a, packages/shared/src/moe/bench.ts): what a model call was sent and sent
 * back, what a tool was given and handed back and which check decided it, and the two reads beyond a turn: a file
 * job's (or offer's, or filing's) whole record, and a chat's turns and jobs. Nothing here draws; the panels read these.
 *
 * Every reader takes the record as served and tolerates an older server: a row without `prompt` simply has no prompt.
 */

import {
  JOB_RECORD_LABELS,
  type BenchChatResponse,
  type BenchFileJobRow,
  type BenchJobResponse,
  type BenchRecordRef,
  type BenchRunListItem,
  type TraceCapabilities,
  type TraceDecision,
  type TraceMessage,
  type TracePrompt,
  type TraceRecordScope,
  type TraceReply,
  type TraceStep,
  type TraceToolCall,
  type TraceToolOffer,
} from "@simplesurface/shared";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const timeOf = (iso: string | null | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

// ---------------------------------------------------------------------------
// One row: the model call, the tool call, the decision
// ---------------------------------------------------------------------------

const ROLES = new Set(["system", "user", "assistant", "tool"]);

function toolCalls(v: unknown): TraceToolCall[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: TraceToolCall[] = [];
  for (const c of v) {
    if (!isRecord(c) || !str(c.name)) continue;
    out.push({ id: str(c.id) ?? "", name: c.name as string, arguments: str(c.arguments) ?? "" });
  }
  return out;
}

function toolOffersOf(v: unknown): TraceToolOffer[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: TraceToolOffer[] = [];
  for (const t of v) {
    if (!isRecord(t) || !str(t.name) || typeof t.description !== "string") continue;
    const enums: Record<string, string[]> = {};
    if (isRecord(t.enums)) {
      for (const [k, vals] of Object.entries(t.enums)) {
        if (!Array.isArray(vals)) continue;
        const listed = vals.filter((x): x is string => typeof x === "string");
        if (listed.length) enums[k] = listed;
      }
    }
    out.push({
      name: t.name as string,
      description: t.description,
      ...(Object.keys(enums).length ? { enums } : {}),
    });
  }
  return out.length ? out : undefined;
}

function capabilitiesOf(v: unknown): TraceCapabilities | undefined {
  if (!isRecord(v) || typeof v.xlsx !== "boolean" || !isRecord(v.box)) return undefined;
  const kind = str(v.box.kind);
  if (kind !== "docker" && kind !== "cloud-run" && kind !== "none") return undefined;
  if (typeof v.box.available !== "boolean") return undefined;
  return {
    xlsx: v.xlsx,
    box: {
      kind,
      available: v.box.available,
      ...(v.box.checkedAt === null || typeof v.box.checkedAt === "string"
        ? { checkedAt: v.box.checkedAt as string | null }
        : {}),
      ...(v.box.ok === null || typeof v.box.ok === "boolean"
        ? { ok: v.box.ok as boolean | null }
        : {}),
    },
  };
}

/** The messages a model row was sent, or null when the row carries none. A malformed message is left out. */
export function promptOf(step: Pick<TraceStep, "prompt">): TracePrompt | null {
  const p = step.prompt as unknown;
  if (!isRecord(p) || !Array.isArray(p.messages)) return null;
  const messages: TraceMessage[] = [];
  for (const m of p.messages) {
    if (!isRecord(m) || !ROLES.has(m.role as string) || typeof m.content !== "string") continue;
    messages.push({
      role: m.role as TraceMessage["role"],
      content: m.content,
      ...(num(m.images) ? { images: m.images as number } : {}),
      ...(toolCalls(m.toolCalls)?.length ? { toolCalls: toolCalls(m.toolCalls) } : {}),
      ...(str(m.toolCallId) ? { toolCallId: m.toolCallId as string } : {}),
    });
  }
  const offers = toolOffersOf(p.toolOffers);
  const capabilities = capabilitiesOf(p.capabilities);
  return {
    messages,
    ...(Array.isArray(p.tools)
      ? { tools: p.tools.filter((t): t is string => typeof t === "string") }
      : {}),
    ...(offers ? { toolOffers: offers } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(typeof p.json === "boolean" ? { json: p.json } : {}),
    ...(num(p.maxTokens) !== null ? { maxTokens: p.maxTokens as number } : {}),
    ...(str(p.effort) ? { effort: p.effort as string } : {}),
    ...(num(p.cutChars) ? { cutChars: p.cutChars as number } : {}),
  };
}

/** What a model row sent back, or null when the row carries no reply. */
export function replyOf(step: Pick<TraceStep, "reply">): TraceReply | null {
  const r = step.reply as unknown;
  if (!isRecord(r)) return null;
  const calls = toolCalls(r.toolCalls);
  return {
    text: str(r.text),
    finish: str(r.finish) ?? "",
    ...(calls?.length ? { toolCalls: calls } : {}),
    ...(num(r.reasoningChars) ? { reasoningChars: r.reasoningChars as number } : {}),
    ...(str(r.error) ? { error: r.error as string } : {}),
    ...(num(r.cutChars) ? { cutChars: r.cutChars as number } : {}),
  };
}

export function decisionOf(step: Pick<TraceStep, "decision">): TraceDecision | null {
  const d = step.decision as unknown;
  if (!isRecord(d) || !str(d.guard) || !str(d.verdict)) return null;
  return {
    guard: d.guard as string,
    verdict: d.verdict as string,
    ...(d.matched === null || typeof d.matched === "string" ? { matched: d.matched } : {}),
    ...(str(d.why) ? { why: d.why as string } : {}),
  };
}

const present = (v: unknown): boolean => v !== null && v !== undefined;

/** What one row holds beyond its summary: the parts the Steps tab and the inspector show. */
export type StepDetail = {
  prompt: TracePrompt | null;
  reply: TraceReply | null;
  toolArgs: unknown;
  toolResult: unknown;
  decision: TraceDecision | null;
  /** Any of the above is there. */
  any: boolean;
};

export function stepDetail(
  step: Pick<TraceStep, "prompt" | "reply" | "toolArgs" | "toolResult" | "decision">
): StepDetail {
  const prompt = promptOf(step);
  const reply = replyOf(step);
  const decision = decisionOf(step);
  const toolArgs = present(step.toolArgs) ? step.toolArgs : null;
  const toolResult = present(step.toolResult) ? step.toolResult : null;
  return {
    prompt,
    reply,
    toolArgs,
    toolResult,
    decision,
    any: !!(prompt || reply || decision || toolArgs !== null || toolResult !== null),
  };
}

/** A model call's size in characters, sent and back: what the Steps row says before it is opened. */
export function promptChars(prompt: TracePrompt | null): number {
  return prompt ? prompt.messages.reduce((n, m) => n + m.content.length, 0) : 0;
}

/** A tool call's arguments, parsed when they are JSON (the model sends them as text); the text itself otherwise. */
export function parsedArguments(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

// ---------------------------------------------------------------------------
// The dashed nodes a run reached through its other records
// ---------------------------------------------------------------------------

const FORMAT_NODE: Record<string, string> = {
  pptx: "job.pptx",
  xlsx: "job.xlsx",
  docx: "job.docx",
};

/**
 * The nodes that write no rows in a turn but that this run reached through its other records (offers, jobs, job
 * events, filings): the map draws them solid. A job's format comes from its file_jobs row when one is known.
 */
export function reachedNodes(
  refs: readonly Pick<BenchRecordRef, "scope" | "jobId" | "format">[],
  rows: readonly Pick<BenchFileJobRow, "id" | "kind" | "format">[] = []
): Set<string> {
  const format = new Map(rows.map((r) => [r.id, r.format]));
  const out = new Set<string>();
  for (const r of refs) {
    switch (r.scope) {
      case "offer":
        out.add("job.offer");
        break;
      case "job": {
        // A job is started from an offer: both ran.
        out.add("job.offer");
        out.add("job.runner");
        const node = FORMAT_NODE[r.format ?? (r.jobId ? (format.get(r.jobId) ?? "") : "")];
        if (node) out.add(node);
        break;
      }
      case "job.event":
        out.add("job.runner");
        break;
      case "filing":
        out.add("filing.planner");
        out.add("filing.writer");
        out.add("filing.guards");
        break;
      default:
        break;
    }
  }
  // An offer or a job known from its file_jobs row reaches its nodes even before (or without) a record of it.
  for (const r of rows) {
    out.add("job.offer");
    if (r.kind !== "job") continue;
    out.add("job.runner");
    const node = FORMAT_NODE[r.format];
    if (node) out.add(node);
  }
  return out;
}

// ---------------------------------------------------------------------------
// A job's whole record (GET /admin/moe/bench/jobs/:jobId)
// ---------------------------------------------------------------------------

/** One moment in a job's life, in time order: the offer, its start, each status change, a retry, a check's verdict. */
export type JobEvent = {
  at: string;
  /** The row or record it comes from. */
  id: string;
  kind: "offer" | "job" | "status" | "retry" | "decision" | "heartbeat";
  /** Plain words: "Offer made", "Job started", "Failed", "Retried as a new offer", "staleHeartbeat: failed_job". */
  text: string;
  /** The instance that wrote it, when the record says. */
  instance?: string | null;
};

/** One row of the job (a model call, a material row), with the record it sits in. */
export type JobModelCall = { recordId: string; scope: TraceRecordScope; step: TraceStep };

export type JobView = {
  jobId: string;
  chatId: string;
  /** The offer, then each job started from it, oldest first. */
  rows: BenchFileJobRow[];
  events: JobEvent[];
  parentJobId: string | null;
  parentInferred: boolean;
  children: string[];
  /** The material's rows: what the job was given to work from (answers picked and why, sources read in full). */
  material: JobModelCall[];
  /**
   * Slides: what the analyst asked for (the count Moe passed on, from make_file, and their words), what the offer
   * pre-picked, what the analyst picked on the card, and what was made. Null when the job records no count.
   */
  count: SlideCount | null;
  /** The newest plan and result rows (JOB_RECORD_LABELS.plan / .result); their bodies hold the slides. */
  slideRows: { plan: JobModelCall | null; result: JobModelCall | null };
  /** The plan per slide next to the result, when the rows as served hold both (the polled reads leave bodies out). */
  slides: SlideLine[];
  /** Every model call across the job's records, in time order. */
  calls: JobModelCall[];
  /** The why of a failed or stopped job, as the card shows it. */
  endedNote: string | null;
};

const STATUS_WORDS: Record<string, string> = {
  open: "Offered, not started",
  started: "Started",
  declined: "Declined",
  running: "Running",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

const statusWords = (s: string): string => STATUS_WORDS[s] ?? s;

const detailOf = (row: BenchFileJobRow): Record<string, unknown> =>
  isRecord(row.detail) ? row.detail : {};

export type SlideCount = {
  /** The count the analyst asked for, as Moe passed it on (make_file's `slides`, kept as the offer's hint). */
  asked: number | null;
  /** What the analyst asked for, in their words as Moe passed them on. */
  askedWords: string | null;
  /** The count the offer pre-picked. */
  offered: number | null;
  /** The count the analyst picked on the card (the job's answer). */
  picked: number | null;
  made: number | null;
  note: string | null;
};

export type SlideLine = { page: number; planned: unknown; made: unknown };

const countOf = (v: unknown): number | null =>
  num(typeof v === "string" && v.trim() ? Number(v) : v);

/** `[{page, …}]` out of a row's output or tool result, when it holds one (`slides` or `pages`). */
function pagesOf(step: TraceStep): Map<number, unknown> {
  const out = new Map<number, unknown>();
  for (const v of [step.toolResult, step.output]) {
    const list = isRecord(v) ? (v.slides ?? v.pages) : Array.isArray(v) ? v : null;
    if (!Array.isArray(list)) continue;
    list.forEach((item, i) => {
      const page = isRecord(item) ? (num(item.page) ?? i + 1) : i + 1;
      out.set(page, item);
    });
    if (out.size > 0) break;
  }
  return out;
}

/** The plan per slide next to the result, by page (either row may be missing or served without its body). */
export function slideLines(plan: TraceStep | null, result: TraceStep | null): SlideLine[] {
  const planned = plan ? pagesOf(plan) : new Map<number, unknown>();
  const made = result ? pagesOf(result) : new Map<number, unknown>();
  return [...new Set([...planned.keys(), ...made.keys()])]
    .sort((a, b) => a - b)
    .map((page) => ({ page, planned: planned.get(page) ?? null, made: made.get(page) ?? null }));
}

const recordIn = (...vs: unknown[]): Record<string, unknown> =>
  (vs.find((v) => isRecord(v)) as Record<string, unknown> | undefined) ?? {};

/** Asked, offered, picked and made, from the offer's row, the newest job's row and the job's start row. */
function slideCount(
  offer: BenchFileJobRow | undefined,
  newest: BenchFileJobRow | undefined,
  start: TraceStep | null
): SlideCount | null {
  const od = offer ? detailOf(offer) : {};
  const jd = newest ? detailOf(newest) : {};
  const startIn = start && isRecord(start.input) ? start.input : {};
  const hints = recordIn(od.hints, startIn.hints);
  const request = recordIn(od.request, startIn.request);
  const questions = [od.questions, startIn.questions].find(Array.isArray) ?? [];
  const slidesQ = (questions as unknown[]).find(
    (q): q is Record<string, unknown> => isRecord(q) && q.id === "slides"
  );
  const answers = recordIn(jd.answers);
  const outcome = recordIn(jd.outcome);
  const count: SlideCount = {
    asked: countOf(hints.slides),
    askedWords: str(request.what),
    offered: slidesQ ? countOf(slidesQ.picked) : null,
    picked: countOf(answers.slides) ?? num(outcome.asked),
    made: num(outcome.made),
    note: str(outcome.countNote),
  };
  const any =
    count.asked !== null || count.offered !== null || count.picked !== null || count.made !== null;
  return any ? count : null;
}

export function jobView(res: BenchJobResponse): JobView {
  const rows = res.rows.slice().sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  const events: JobEvent[] = [];
  for (const r of rows) {
    if (r.kind === "offer") {
      events.push({ at: r.createdAt, id: r.id, kind: "offer", text: `Offer made (${r.format})` });
      if (r.status !== "open")
        events.push({
          at: r.updatedAt,
          id: r.id,
          kind: "status",
          text: `Offer ${statusWords(r.status).toLowerCase()}`,
        });
    } else {
      events.push({ at: r.createdAt, id: r.id, kind: "job", text: `Job started (${r.format})` });
      if (r.heartbeatAt)
        events.push({ at: r.heartbeatAt, id: r.id, kind: "heartbeat", text: "Last heartbeat" });
      if (r.status !== "running")
        events.push({
          at: r.finishedAt ?? r.updatedAt,
          id: r.id,
          kind: "status",
          text: statusWords(r.status),
        });
    }
  }
  // A child not among the rows (an offer that retries this job) follows the lineage's last moment, unless its record
  // says when it began.
  const lastAt = rows
    .map((r) => r.finishedAt ?? r.updatedAt)
    .reduce((a, b) => (timeOf(b) > timeOf(a) ? b : a), "");
  for (const child of res.lineage.children) {
    if (rows.some((r) => r.id === child)) continue;
    const rec = res.records.find((r) => r.jobId === child);
    events.push({
      at: rec?.startedAt ?? lastAt,
      id: child,
      kind: "retry",
      text: "Followed by a new offer or job",
    });
  }

  const material: JobModelCall[] = [];
  let plan: JobModelCall | null = null;
  let result: JobModelCall | null = null;
  let start: TraceStep | null = null;
  const calls: JobModelCall[] = [];
  for (const rec of res.records) {
    // The record's rows as served (`steps` is their count); read defensively, as a body could lack them.
    const steps: TraceStep[] = Array.isArray(rec.trace) ? rec.trace : [];
    for (const step of steps) {
      const d = decisionOf(step);
      if (d)
        events.push({
          at: step.startedAt,
          id: rec.recordId,
          kind: "decision",
          text: `${d.guard}: ${d.verdict}${d.why ? ` (${d.why})` : ""}`,
          instance: rec.instance ?? null,
        });
      const here: JobModelCall = { recordId: rec.recordId, scope: rec.scope, step };
      if (step.label === JOB_RECORD_LABELS.material) material.push(here);
      if (step.label === JOB_RECORD_LABELS.start) start = step;
      // The newest job's plan and result (records come oldest first).
      if (step.label === JOB_RECORD_LABELS.plan) plan = here;
      if (step.label === JOB_RECORD_LABELS.result) result = here;
      if (step.kind === "model" || step.prompt || step.reply)
        calls.push({ recordId: rec.recordId, scope: rec.scope, step });
    }
  }
  events.sort((a, b) => timeOf(a.at) - timeOf(b.at));
  calls.sort(
    (a, b) => timeOf(a.step.startedAt) - timeOf(b.step.startedAt) || a.step.seq - b.step.seq
  );

  const jobs = rows.filter((r) => r.kind === "job");
  const newest = jobs[jobs.length - 1];
  const offerRow = rows.find((r) => r.kind === "offer");
  // Assigned inside the loop above: TypeScript narrows them to null here without the casts.
  const planRow = plan as JobModelCall | null;
  const resultRow = result as JobModelCall | null;
  const startRow = start as TraceStep | null;

  return {
    jobId: res.jobId,
    chatId: res.chatId,
    rows,
    events,
    parentJobId: res.lineage.parentJobId,
    parentInferred: res.lineage.parentInferred,
    children: res.lineage.children,
    material,
    count: slideCount(offerRow, newest, startRow),
    slideRows: { plan: planRow, result: resultRow },
    slides: slideLines(planRow?.step ?? null, resultRow?.step ?? null),
    calls,
    endedNote: newest ? str(detailOf(newest).endedNote) : null,
  };
}

// ---------------------------------------------------------------------------
// A chat (GET /admin/moe/bench/chats/:chatId)
// ---------------------------------------------------------------------------

/** One offer and the jobs started from it, with the records about them. */
export type ChatLineage = {
  offer: BenchFileJobRow | null;
  jobs: BenchFileJobRow[];
  records: BenchRecordRef[];
};

export type ChatView = {
  chatId: string;
  workspaceId: string;
  title: string;
  turns: BenchRunListItem[];
  /** Offers with their jobs, oldest first; a job whose offer is not listed stands on its own. */
  lineages: ChatLineage[];
  /** Filings and post-turn requests, grouped under the turn they follow (by its roundId); "" for none. */
  byTurn: Map<string, BenchRecordRef[]>;
  /** The chat's filings (one record each, by its `fil-…` id), oldest first: each opens its before and after. */
  filings: BenchRecordRef[];
  /** What is running now, as the server says (null on an older server, which does not say). */
  active: { roundId: string | null; jobIds: string[] } | null;
};

export function chatView(res: BenchChatResponse): ChatView {
  const jobs = res.jobs.slice().sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  const lineages: ChatLineage[] = [];
  const byOffer = new Map<string, ChatLineage>();
  for (const row of jobs.filter((j) => j.kind === "offer")) {
    const l: ChatLineage = { offer: row, jobs: [], records: [] };
    byOffer.set(row.id, l);
    lineages.push(l);
  }
  for (const row of jobs.filter((j) => j.kind === "job")) {
    const l = row.offerId ? byOffer.get(row.offerId) : undefined;
    if (l) l.jobs.push(row);
    else lineages.push({ offer: null, jobs: [row], records: [] });
  }
  const lineageOf = new Map<string, ChatLineage>();
  for (const l of lineages) {
    if (l.offer) lineageOf.set(l.offer.id, l);
    for (const j of l.jobs) lineageOf.set(j.id, l);
  }
  const byTurn = new Map<string, BenchRecordRef[]>();
  for (const rec of res.records) {
    const l = rec.jobId ? lineageOf.get(rec.jobId) : undefined;
    if (l && (rec.scope === "offer" || rec.scope === "job" || rec.scope === "job.event")) {
      l.records.push(rec);
      continue;
    }
    const key = rec.forRoundId ?? "";
    byTurn.set(key, [...(byTurn.get(key) ?? []), rec]);
  }
  const filingById = new Map<string, BenchRecordRef>();
  for (const rec of res.records)
    if (rec.scope === "filing" && rec.jobId) filingById.set(rec.jobId, rec);
  return {
    chatId: res.chatId,
    workspaceId: res.workspaceId,
    title: res.title,
    turns: res.turns.slice().sort((a, b) => timeOf(a.startedAt) - timeOf(b.startedAt)),
    lineages,
    byTurn,
    filings: [...filingById.values()].sort((a, b) => timeOf(a.startedAt) - timeOf(b.startedAt)),
    active: res.active
      ? { roundId: res.active.roundId ?? null, jobIds: res.active.jobIds ?? [] }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Post-turn records (next questions, reply chips)
// ---------------------------------------------------------------------------

/** The node a post-turn record is about, from its rows (its ref does not say): next questions or reply chips. */
export function postNodeOf(steps: readonly Pick<TraceStep, "kind" | "label">[]): string | null {
  for (const s of steps) {
    if (s.label === "next questions" || (s.kind === "model" && s.label === "voice.suggest"))
      return "chat.next_questions";
    if (s.label === "replies" || (s.kind === "model" && s.label === "voice.replies"))
      return "chat.replies";
  }
  return null;
}

// ---------------------------------------------------------------------------
// The thread's own file segments
// ---------------------------------------------------------------------------

/**
 * The offers and jobs a thread's messages carry (file_offer and file_job segments), as rows `reachedNodes` reads. The
 * segments name no format, so they reach the offer and the runner; the format's node comes from a record or a chat read.
 */
export function threadFileRows(
  messages: readonly { segments: readonly { type?: string; [key: string]: unknown }[] }[]
): Pick<BenchFileJobRow, "id" | "kind" | "format">[] {
  const out: Pick<BenchFileJobRow, "id" | "kind" | "format">[] = [];
  for (const m of messages)
    for (const seg of m.segments) {
      const format = str(seg.format) ?? "";
      if (seg.type === "file_offer" && str(seg.offerId))
        out.push({ id: seg.offerId as string, kind: "offer", format });
      else if (seg.type === "file_job" && str(seg.jobId))
        out.push({ id: seg.jobId as string, kind: "job", format });
    }
  return out;
}
