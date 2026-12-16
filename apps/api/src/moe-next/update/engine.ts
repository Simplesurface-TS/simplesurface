/**
 * Smart update — planning one update (POST /moe/update/plan).
 *
 *   1. Planner: one call on the map + instructions + material → a list of section changes (zod-checked, one retry).
 *   2. Writers: per change, in parallel (4 at a time), one call that reads ONLY the target section's own text and
 *      the answers the change uses → the new Markdown, then code enforces the rules (guards.ts).
 *
 * A proposal for no document (documentId null) skips the planner: one `new_document` change written from the
 * material. Models: the cheap fast helper Moe uses for light jobs (moe-next/plan.ts), open models only.
 */
import { callLabel } from "../call-capture.js";
import {
  newId,
  planSources,
  renumberCitations,
  type DocMap,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { z } from "zod";
import { chat, type CallOpts, type CallResult, type Msg } from "../llm.js";
import { DEFAULT_TIER, modelFor, type ModelKey, type Tier } from "../models.js";
import type { IncomingSourceInput, UpdateChange, UpdateProposal } from "@simplesurface/shared";
import { agentKit } from "../../document-agents/skills.js";
import { defineNumber } from "../../moe-content/store.js";
import { localizeDocSources, sectionMarkdown, toLocalNumbers } from "./doc.js";
import {
  addedBlocks,
  differentMeasure,
  dropUnsupportedNumbers,
  figuresIn,
  fixHeadings,
  foldListCitations,
  keepConflicts,
  leadingHeading,
  leftOutLine,
  linkCitations,
  lostRowLine,
  mixedUnits,
  removeUnits,
  restoreAnswerRows,
  restoreDroppedRows,
  sameFigureValue,
  separateTableCitations,
  sourceable,
  unitsStating,
  type RawConflict,
} from "./guards.js";
import { titleFromMaterial, type Material } from "./material.js";
import { leadOf, leadReplySchema, NO_LEAD, type LeadReply } from "../filing/lead.js";
import { callsItAReport } from "../simpledoc-word.js";
import { calcRecords, checkFigures } from "../filing/figure-check.js";
import type { LeftOut, Replaced } from "../filing/leave-out.js";
import { ratioDoubts } from "../doubts.js";
import {
  figuresInReport,
  firstEmptyPart,
  headingLine,
  isSummaryPart,
  matchPlanned,
  placeholderSids,
  placeNewParts,
  placePlanned,
  plannedOutline,
  plannedText,
  samePart,
  whereOf,
  withoutIds,
  type Outline,
  type OutlineEntry,
} from "./outline.js";
import {
  plannerSystem,
  plannerUserMessage,
  writerSystem,
  writerUserMessage,
  type PlannerMode,
  type WriterKind,
} from "./prompts.js";

/** The casual tier's update model; planUpdate asks for its turn's tier (models.ts TIERS). */
export const defaultUpdateModel = (): ModelKey => modelFor(DEFAULT_TIER, "update");
export type ModelCall = (o: CallOpts) => Promise<CallResult>;

/** A contents list of up to twelve parts goes in whole (one writer call a part). */
const MAX_CHANGES = 12;
const WRITER_CONCURRENCY = 4;
/** Material one writer reads at most (~15k tokens), newest answer first. */
const WRITER_MATERIAL_CHARS = 60_000;

// --- content/quickwins: the planner's and the writers' numbers are settings (setting:update.*); today's are the
// defaults. Note the reply's schema (plannerReplySchema) takes at most 12 changes and both planner prompts say "At
// most 12 changes": MAX_CHANGES only lowers it. ---
const maxChanges = defineNumber("setting:update.max_changes", MAX_CHANGES);
const writerConcurrency = defineNumber("setting:update.writer_concurrency", WRITER_CONCURRENCY);
const writerMaterialChars = defineNumber(
  "setting:update.writer_material_chars",
  WRITER_MATERIAL_CHARS
);
const plannerMaxTokens = defineNumber("setting:update.planner_max_tokens", 3_000);
const plannerTimeoutMs = defineNumber("setting:update.planner_timeout_ms", 90_000);
const plannerAttempts = defineNumber("setting:update.planner_attempts", 2);
const writerMaxTokensNewDocument = defineNumber(
  "setting:update.writer_max_tokens_new_document",
  12_000
);
const writerMaxTokens = defineNumber("setting:update.writer_max_tokens", 6_000);
const writerTimeoutMs = defineNumber("setting:update.writer_timeout_ms", 120_000);

/** What apply needs to write a change; kept with the proposal, never sent to the browser. */
export type PlannedOp =
  | { kind: "insert_after"; afterSid: string | null; markdown: string }
  | { kind: "insert_end"; markdown: string }
  | { kind: "replace_section"; sid: string; expectHash: string; markdown: string }
  | { kind: "append_to_section"; sid: string; expectHash: string; markdown: string };

/** What the writing standard's code guards did to a plan's text (report/writing-standard). */
export type PlanStyle = {
  /** Citation-only lines folded into the list items above them. */
  citationsFolded: number;
  /** Changes whose text mixes scales or currencies ("Market size: scales: billion, million"): a warning, nothing cut. */
  mixedUnits: string[];
};

export type PlanInternals = {
  ops: Record<string, PlannedOp>;
  /** Every source the changes may cite, in the update's local numbers. */
  sources: IncomingSourceInput[];
  /** new_document: the new document's title. */
  newDocTitle: string | null;
  materialThroughSeq: number;
  /** Planner input size, as the host counted it (0 when no planner call was made). */
  plannerInputTokens: number;
  /**
   * Sentences/rows of a change that state a conflict's incoming value (changeId → by conflict). Apply keeps them
   * only when that conflict is accepted with "incoming".
   */
  dependsOn: Record<
    string,
    { conflictId: string; existing: string; incoming: string; units: string[] }[]
  >;
  /** Where each change lands, in words ("Part 2 — Supplier landscape"), for outcome lines. */
  where: Record<string, string>;
  /** Filing: what each change adds, in the planner's few words, for the filed line. */
  what?: Record<string, string>;
  /** Filing: new parts with no material yet (a contents heading with nothing under it), written as the heading alone. */
  emptyParts?: string[];
  /**
   * Changes that fill a section the document plans (outline.ts): the outline, and per change its entry and its own
   * heading + body. Apply places them again from the changes actually accepted (a skipped "2.1" never strands
   * "2.2" without its "Part 2" heading).
   */
  planned?: {
    entries: OutlineEntry[];
    changes: Record<string, { entry: number; markdown: string }>;
  };
  /**
   * Filing (mode "filing"): what the same planner call gave beyond the changes, and what code decided from it.
   * Absent in update mode.
   */
  filing?: FilingInternals;
  /** Sentences dropped by the guards, for the log. */
  dropped: {
    unsupportedNumbers: number;
    changes: number;
    /** Table rows a rewrite dropped that code put back. */
    rowsRestored: number;
    /** "Left out" lines of changes dropped because nothing was left of them (logged, not shown). */
    leftOutOfDroppedChanges: string[];
    /**
     * The writing standard's code guards (report/writing-standard): citation-only lines folded into their list, and
     * the changes that mix units.
     */
    style?: PlanStyle;
  };
};

/** Material the planner found off the plan: a detour, offered once ("Add it as a part" files it). */
export type OffPlanFound = {
  /** As the analyst would say it: "Water use". */
  topic: string;
  /** A part title for it: "Energy and water limits". */
  title: string;
  /** Material parts (A1.2 ...) it draws on; empty = the newest answer. */
  uses: string[];
};

/** The one held conflict of a filing (the rest of its change is still written). */
export type HeldConflict = {
  changeId: string;
  sid: string;
  existing: { value: string; cite: number | null };
  incoming: { value: string; cite: number | null };
  /** The report's sentence or table row stating the existing figure, as written. */
  existingSentence: string;
  /** The material's sentence stating the incoming figure, citations linked and in the document's numbers. */
  incomingSentence: string;
};

export type FilingInternals = {
  offPlan: OffPlanFound | null;
  /** The lead's part of the same reply: next questions, a nudge candidate, "found nothing" (filing/lead.ts). */
  lead: LeadReply;
  /** The first part with no material ("3 · Suppliers"), else null. */
  nextPart: { sid: string; where: string } | null;
  /** Change ids that fill a planned part's placeholder (a replace of "To come", never of analyst text). */
  fills: string[];
  question: HeldConflict | null;
  /** The clashes after the first one, in the order found: each is asked when the one before is answered. */
  queued?: HeldConflict[];
  /** The figure check of each part, for the turn record: what it found and which records backed the part's figures. */
  checks?: FigureLog[];
  /** Pieces of the filing left out because their figure had no source (leave-out.ts): the filed line says so. */
  leftOut: LeftOut[];
  /** T12: table rows kept as written though no cited source shows their figure (figure-check.ts): the filed line names them. */
  unchecked?: LeftOut[];
  /** T12: the answer's table rows the writer or a check had dropped, put back (guards.ts restoreAnswerRows). */
  rowsKept?: string[];
  /** Figures written as their cited source writes them: the filed line says so. */
  replaced: Replaced[];
};

/** One part's figure check, as the turn record keeps it (never shown to the analyst). */
export type FigureLog = {
  part: string;
  flagged: number;
  restored: number;
  noSource: number;
  /** The ids of the records that backed the part's figures (at most 40). */
  backedBy: string[];
  /** Ratio words the part's own figures do not bear out. */
  ratio: { claim: string; why: string }[];
};

export class UpdatePlanError extends Error {
  constructor(
    message: string,
    public calls: CallResult[]
  ) {
    super(message);
  }
}

/* ───────────────────────── JSON replies ───────────────────────── */

function parseJSON(text: string): unknown {
  const s = text.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```(?:json)?/g, "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("no JSON object in the reply");
  return JSON.parse(s.slice(a, b + 1));
}

const plannedChangeSchema = z.object({
  kind: z.enum(["replace_section", "append_to_section", "add_section"]),
  targetSid: z.string().max(64).nullish(),
  afterSid: z.string().max(64).nullish(),
  title: z.string().max(200).nullish(),
  /** add_section: the heading level the planner chose (code checks it, see headingLevelFor). */
  level: z.coerce.number().int().min(1).max(6).nullish(),
  label: z.string().min(1).max(240),
  uses: z.array(z.string().max(16)).max(12).nullish(),
  /** Filing: two to six words saying what is added ("how the estimates differ"), for the filed line. */
  what: z.string().max(120).nullish(),
});
const offPlanReplySchema = z.object({
  topic: z.string().max(120),
  title: z.string().max(120),
  uses: z.array(z.string().max(16)).max(12).nullish(),
});
const plannerReplySchema = z.object({
  changes: z.array(plannedChangeSchema).max(12),
  // Filing additions, from the same call (LEAD-CONTRACT.md Appendix F §5). Ignored in update mode.
  offPlan: offPlanReplySchema.nullish(),
});
export type PlannedChange = z.infer<typeof plannedChangeSchema>;
export type PlannerExtras = { offPlan: OffPlanFound | null; lead: LeadReply };
const NO_EXTRAS: PlannerExtras = { offPlan: null, lead: NO_LEAD };

/** Problems a reply has against this document (unknown sids, missing titles); empty = fine. */
export function plannedChangeProblems(
  c: PlannedChange,
  map: DocMap,
  answerIds: string[]
): string[] {
  const sids = new Set(map.sections.map((s) => s.sid).filter(Boolean));
  const out: string[] = [];
  if (c.kind === "add_section") {
    if (c.afterSid && !sids.has(c.afterSid)) out.push(`afterSid "${c.afterSid}" is not in the map`);
    if (!c.title?.trim()) out.push(`add_section "${c.label}" needs a "title"`);
  } else if (!c.targetSid || !sids.has(c.targetSid)) {
    out.push(`${c.kind} "${c.label}" needs a targetSid from the map (got "${c.targetSid ?? ""}")`);
  }
  for (const u of c.uses ?? [])
    if (!answerIds.includes(u)) out.push(`"uses" has ${u}, which is not a material part`);
  return out;
}

/**
 * A new section titled as the simpledoc itself (11 Nov: "The IVF Market in Bangladesh" over its own first part). Said
 * back to the planner for its retry, never a reason to drop the change: after the retry code names the part instead
 * (partTitleNotDocTitle).
 */
export function repeatsDocTitle(c: PlannedChange, map: DocMap): boolean {
  const title = c.title ?? "";
  return (
    c.kind === "add_section" &&
    !!map.title &&
    samePart(title, map.title) &&
    // A part the simpledoc already has under that name is added to, not renamed.
    !map.sections.some((s) => samePart(title, s.title))
  );
}

/** A change's `what` that only says it is a part (code writes "new part" on Add it as a part): never a title. */
const PLACEHOLDER_WHAT = /^(?:a\s+)?(?:new|another)\s+(?:part|section)$/i;

/**
 * A new part's title when the planner gave the simpledoc's own: what the change adds ("what", as a title), else the
 * first heading of its material that is not the simpledoc's title, else "Findings". Code's last resort after the
 * planner was told and tried again. Never "New part" (T12, 28 Nov F8/F27: code's own `what` became the title).
 */
export function partTitleNotDocTitle(
  c: PlannedChange,
  docTitle: string,
  material: readonly string[] = []
): string {
  const what = c.what?.trim().replace(/[.:;,]+$/, "") ?? "";
  if (what && !PLACEHOLDER_WHAT.test(what) && !samePart(what, docTitle))
    return what.charAt(0).toUpperCase() + what.slice(1);
  for (const md of material) {
    const heading = leadingHeading(md)
      ?.replace(/[*_`]/g, "")
      .replace(/^\d{1,2}(?:\.\d{1,2})*\s*[.·)]?\s+/, "")
      .trim();
    if (heading && !samePart(heading, docTitle)) return heading.slice(0, 120);
  }
  return "Findings";
}

/** Step 1. One retry with the problems shown back; after it, invalid changes are dropped. */
export async function runPlanner(input: {
  call: ModelCall;
  map: DocMap;
  analystEdited: ReadonlySet<string>;
  instructions: string;
  material: Material;
  /** The document's planned, unwritten sections (outline.ts plannedText). */
  planned?: string;
  /** Filing mode (LEAD-CONTRACT.md Appendix F): add-first planner, EMPTY parts, offPlan + the lead's fields. Default "update". */
  mode?: PlannerMode;
  placeholders?: ReadonlySet<string>;
  force?: boolean;
  nextPart?: { sid: string; where: string } | null;
  /** Filing: the briefing and the chat so far, for the lead's fields. */
  lead?: { briefing: string; chat: string } | null;
  signal?: AbortSignal;
  /** The model that plans (the tier's update model); default the casual one. */
  model?: ModelKey;
}): Promise<{ changes: PlannedChange[]; calls: CallResult[]; extras: PlannerExtras }> {
  const calls: CallResult[] = [];
  const mode = input.mode ?? "update";
  const messages: Msg[] = [
    { role: "system", content: plannerSystem(mode) },
    { role: "user", content: plannerUserMessage({ ...input, mode }) },
  ];
  const answerIds = input.material.answers.flatMap((a) => [a.id, ...a.parts.map((p) => p.id)]);
  // The lead's fields (LEAD-CONTRACT.md §1) are read on their own: a bad one costs the lead line, never the filing.
  const extrasOf = (r: z.infer<typeof plannerReplySchema>, raw: unknown): PlannerExtras => {
    if (mode !== "filing") return NO_EXTRAS;
    const lead = leadReplySchema.safeParse(raw);
    const uses = (r.offPlan?.uses ?? []).filter((u) => answerIds.includes(u));
    return {
      offPlan:
        r.offPlan?.topic?.trim() && r.offPlan.title?.trim() && !input.force
          ? { topic: r.offPlan.topic.trim(), title: r.offPlan.title.trim(), uses }
          : null,
      lead: lead.success ? simpledocWord(leadOf(lead.data)) : NO_LEAD,
    };
  };
  // A nudge that calls the simpledoc "the report" is not shown (walk 11 Nov): one about a file whose name says report
  // (an annual report) stays.
  const simpledocWord = (l: LeadReply): LeadReply =>
    l.nudge && callsItAReport(l.nudge.text, l.nudge.subject) ? { ...l, nudge: null } : l;
  let extras: PlannerExtras = NO_EXTRAS;
  /**
   * A plan whose only problem is a part titled as the simpledoc: kept, so the retry it asks for can never lose it (a
   * bad or failed second reply falls back to it; code then names the part, planUpdate).
   */
  let titleOnly: { changes: PlannedChange[]; extras: PlannerExtras } | null = null;
  const attempts = plannerAttempts();
  const max = maxChanges();
  const maxTokens = plannerMaxTokens();
  const timeoutMs = plannerTimeoutMs();
  for (let attempt = 0; attempt < attempts; attempt++) {
    let r: CallResult;
    try {
      r = await callLabel("filing.plan", () =>
        input.call({
          model: input.model ?? defaultUpdateModel(),
          messages,
          json: true,
          effort: "low",
          maxTokens,
          timeoutMs,
          signal: input.signal,
        })
      );
    } catch (e) {
      if (titleOnly)
        return { changes: titleOnly.changes.slice(0, max), calls, extras: titleOnly.extras };
      throw e;
    }
    calls.push(r);
    const text = r.message.content ?? "";
    let problems: string[];
    let changes: PlannedChange[] = [];
    try {
      const raw = parseJSON(text);
      const parsed = plannerReplySchema.safeParse(raw);
      if (!parsed.success) {
        problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      } else {
        changes = parsed.data.changes;
        extras = extrasOf(parsed.data, raw);
        const hard = changes.flatMap((c) => plannedChangeProblems(c, input.map, answerIds));
        const repeats = changes.flatMap((c) =>
          repeatsDocTitle(c, input.map)
            ? [
                `add_section "${c.label}": its title repeats the simpledoc's own title ("${input.map.title}"); name the part for what it holds`,
              ]
            : []
        );
        if (!hard.length && repeats.length) titleOnly = { changes, extras };
        problems = [...hard, ...repeats];
      }
    } catch (e) {
      problems = [(e as Error).message];
    }
    if (!problems.length) return { changes: changes.slice(0, max), calls, extras };
    if (attempt === attempts - 1) {
      // Only a part titled as the simpledoc was wrong (now or in an earlier reply): that plan stands.
      if (titleOnly)
        return { changes: titleOnly.changes.slice(0, max), calls, extras: titleOnly.extras };
      // The shape is right but some changes point nowhere: keep the ones that are valid.
      if (changes.length) {
        const ok = changes.filter((c) => !plannedChangeProblems(c, input.map, answerIds).length);
        return { changes: ok.slice(0, max), calls, extras };
      }
      throw new UpdatePlanError(`planner reply invalid after retry: ${problems[0]}`, calls);
    }
    messages.push(
      { role: "assistant", content: text },
      {
        role: "user",
        content: `That reply has problems:\n- ${problems.slice(0, 8).join("\n- ")}\nReturn the complete corrected JSON object only.`,
      }
    );
  }
  throw new UpdatePlanError("planner gave no reply", calls);
}

/**
 * The heading level of a new section. The planner proposes one; code keeps it sane:
 *  - a new "Part N" takes the level the document's existing "Part" headings use;
 *  - otherwise never deeper than the section it follows + 1 (a child of it at most), never a level-1 title;
 *  - no proposal → the level of the section it follows (a sibling), else 2.
 */
export function headingLevelFor(
  map: DocMap,
  afterSid: string | null,
  title: string,
  proposed: number | null | undefined
): number {
  const PART = /^part\s+(?:\d+|[ivxlc]+|[a-z])\b/i;
  if (PART.test(title.trim())) {
    const counts = new Map<number, number>();
    for (const s of map.sections)
      if (s.number && PART.test(s.title)) counts.set(s.level, (counts.get(s.level) ?? 0) + 1);
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    if (best) return best[0];
  }
  const after = afterSid ? map.sections.find((s) => s.sid === afterSid) : undefined;
  const parent = after && after.number ? after.level : 1;
  const level = proposed ?? (after && after.number ? after.level : 2);
  return Math.min(Math.max(level, 2), parent + 1, 6);
}

/* ───────────────────────── step 2: writers ───────────────────────── */

async function pool<T, R>(
  items: T[],
  n: number,
  fn: (t: T, i: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/** A piece of material one writer reads: a whole answer ("A1") or one of its parts ("A1.2"). */
export type Piece = { id: string; markdown: string; sourceNs: number[] };

/**
 * The material a change reads: exactly the answers or parts the planner assigned to it (newest answer first,
 * parts in order), within the writer's budget. Nothing assigned → the newest answer.
 */
export function piecesFor(material: Material, uses: string[] | null | undefined): Piece[] {
  const wanted = new Set(uses ?? []);
  const list: Piece[] = [];
  for (const a of [...material.answers].reverse()) {
    if (wanted.has(a.id)) list.push({ id: a.id, markdown: a.markdown, sourceNs: a.sourceNs });
    else list.push(...a.parts.filter((p) => wanted.has(p.id)));
  }
  if (!list.length && material.answers.length) {
    const a = material.answers[material.answers.length - 1]!;
    list.push({ id: a.id, markdown: a.markdown, sourceNs: a.sourceNs });
  }
  const out: Piece[] = [];
  let used = 0;
  const budget = writerMaterialChars();
  for (const p of list) {
    if (out.length && used + p.markdown.length > budget) break;
    out.push(p);
    used += p.markdown.length;
  }
  return out;
}

type WriterJob = {
  id: string;
  kind: WriterKind;
  label: string;
  targetSid: string | null;
  afterSid: string | null;
  heading: string | null;
  headingLevel: number;
  /** The planned, unwritten outline entry this new section fills, else null. */
  plannedEntry: number | null;
  /** Filing: the placeholder section ("To come") this writes the body of, else null. */
  fillsSid: string | null;
  what: string | null;
  answers: Piece[];
};

type Written = {
  markdown: string;
  conflicts: RawConflict[];
  calls: CallResult[];
};

/** The report writing standard (packages/shared/skills/report/writing-standard), for every writer's system prompt. */
export async function writingStandard(): Promise<string> {
  const kit = await agentKit("report");
  const skill = kit.skills.find((s) => s.name === "writing-standard");
  if (!skill) throw new Error("The report agent has no writing-standard skill");
  return skill.body;
}

/** One change's writer call. A reply that is not valid JSON is asked for once more. */
async function runWriter(
  call: ModelCall,
  system: string,
  job: WriterJob,
  user: string,
  signal?: AbortSignal,
  model: ModelKey = defaultUpdateModel()
): Promise<Written> {
  const calls: CallResult[] = [];
  const messages: Msg[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  let jsonRetried = false;
  for (;;) {
    const r = await callLabel("filing.write", () =>
      call({
        model,
        messages,
        json: true,
        effort: "low",
        maxTokens: job.kind === "new_document" ? writerMaxTokensNewDocument() : writerMaxTokens(),
        timeoutMs: writerTimeoutMs(),
        signal,
      })
    );
    calls.push(r);
    try {
      const data = parseJSON(r.message.content ?? "") as {
        markdown?: unknown;
        conflicts?: unknown;
      };
      if (typeof data.markdown !== "string") throw new Error('"markdown" must be a string');
      return {
        markdown: data.markdown,
        conflicts: Array.isArray(data.conflicts) ? (data.conflicts as RawConflict[]) : [],
        calls,
      };
    } catch (e) {
      if (jsonRetried) return { markdown: "", conflicts: [], calls };
      jsonRetried = true;
      messages.push(
        { role: "assistant", content: r.message.content ?? "" },
        {
          role: "user",
          content: `That reply was not valid JSON (${(e as Error).message}). Return the complete corrected JSON object only.`,
        }
      );
    }
  }
}

/* ───────────────────────── the whole plan ───────────────────────── */

export type DocInput = {
  json: SimpleDocJSON;
  map: DocMap;
  analystEdited: string[];
  /** The document's name: the title when the body has no title heading (a report started from an aim). */
  title?: string | null;
};

export async function planUpdate(input: {
  proposalId: string;
  threadId: string;
  documentId: string | null;
  instructions: string;
  material: Material;
  /** Required when documentId is set. */
  doc: DocInput | null;
  call?: ModelCall;
  now?: () => Date;
  signal?: AbortSignal;
  /** Filing (LEAD-CONTRACT.md Appendix F): add-first, placeholders filled, conflicts held, offPlan + next. */
  mode?: PlannerMode;
  /** Filing: "Add to report" — file this material even off the plan. */
  force?: boolean;
  /** Filing: skip the planner and write exactly these changes (no planner call). */
  forcedChanges?: PlannedChange[];
  /** Filing: the briefing and the chat so far, for the lead's fields of the same call. */
  lead?: { briefing: string; chat: string } | null;
  /** The tier this chat runs on: it picks the planner's and the writer's model (models.ts TIERS). Default casual. */
  tier?: Tier;
}): Promise<{ proposal: UpdateProposal; internals: PlanInternals; calls: CallResult[] }> {
  const call = input.call ?? chat;
  const model = modelFor(input.tier ?? DEFAULT_TIER, "update");
  const { material, instructions } = input;
  const filing = input.mode === "filing";
  const calls: CallResult[] = [];
  const internals: PlanInternals = {
    ops: {},
    sources: material.sources,
    newDocTitle: null,
    materialThroughSeq: material.throughSeq,
    plannerInputTokens: 0,
    dependsOn: {},
    where: {},
    dropped: {
      unsupportedNumbers: 0,
      changes: 0,
      rowsRestored: 0,
      leftOutOfDroppedChanges: [],
    },
  };
  const proposal: UpdateProposal = {
    id: input.proposalId,
    threadId: input.threadId,
    documentId: input.documentId,
    instructions,
    changes: [],
    estCostUsd: 0,
    createdAt: (input.now?.() ?? new Date()).toISOString(),
  };
  if (!material.answers.length) return { proposal, internals, calls };
  // Read before any model call, so a broken skill file costs nothing (document-agents/skills.ts).
  let standard: string;
  try {
    standard = await writingStandard();
  } catch (e) {
    throw new UpdatePlanError((e as Error).message, calls);
  }
  const style: PlanStyle = { citationsFolded: 0, mixedUnits: [] };
  internals.dropped.style = style;

  const doc = input.documentId ? input.doc : null;
  if (input.documentId && !doc) throw new UpdatePlanError("document not loaded", calls);
  const edited = new Set(doc?.analystEdited ?? []);
  const docTitle = doc ? (doc.map.title ?? doc.title ?? null) : null;

  // 1. What to change.
  let jobs: WriterJob[];
  let outline: Outline | null = null;
  if (!doc) {
    internals.newDocTitle = titleFromMaterial(material, instructions);
    jobs = [
      {
        id: "c1",
        kind: "new_document",
        label: `New simpledoc: ${internals.newDocTitle}`,
        targetSid: null,
        afterSid: null,
        heading: null,
        headingLevel: 1,
        plannedEntry: null,
        fillsSid: null,
        what: null,
        answers: piecesFor(
          material,
          material.answers.map((a) => a.id)
        ),
      },
    ];
  } else {
    outline = plannedOutline(doc.json, doc.map);
    const placeholders = filing ? placeholderSids(doc.json) : new Set<string>();
    const nextPart = filing ? firstEmptyPart(doc.map, placeholders) : null;
    let planned: Awaited<ReturnType<typeof runPlanner>>;
    if (input.forcedChanges) {
      planned = {
        changes: input.forcedChanges.slice(0, maxChanges()),
        calls: [],
        extras: NO_EXTRAS,
      };
    } else {
      try {
        planned = await runPlanner({
          call,
          // The simpledoc's name, though its body has no title heading (a filing's new simpledoc): its parts never
          // repeat it.
          map: doc.map.title || !docTitle ? doc.map : { ...doc.map, title: docTitle },
          analystEdited: edited,
          instructions,
          material,
          planned: plannedText(outline),
          mode: input.mode,
          placeholders,
          force: input.force,
          nextPart,
          lead: input.lead,
          signal: input.signal,
          model,
        });
      } catch (e) {
        throw e instanceof UpdatePlanError ? e : new UpdatePlanError((e as Error).message, calls);
      }
    }
    calls.push(...planned.calls);
    internals.plannerInputTokens = planned.calls[0]?.inTok ?? 0;
    if (filing) {
      internals.filing = {
        offPlan: planned.extras.offPlan,
        lead: planned.extras.lead,
        nextPart,
        fills: [],
        question: null,
        checks: [],
        leftOut: [],
        replaced: [],
      };
      // Add-first: the analyst's text is never rewritten. A rewrite the planner proposes becomes an addition, and a
      // change into a placeholder part writes that part's body in place of "To come".
      for (const c of planned.changes)
        if (c.kind === "replace_section" && !(c.targetSid && placeholders.has(c.targetSid)))
          c.kind = "append_to_section";
      // A part never repeats the simpledoc's title (the planner was told; code names it if it still does).
      // A part the simpledoc already has, or plans, under that name keeps it: it is added to or filled.
      if (docTitle)
        for (const c of planned.changes)
          if (
            c.kind === "add_section" &&
            c.title &&
            samePart(c.title, docTitle) &&
            !doc.map.sections.some((s) => samePart(c.title ?? "", s.title)) &&
            matchPlanned(outline, c.title) === null
          )
            c.title = partTitleNotDocTitle(
              c,
              docTitle,
              piecesFor(material, c.uses).map((p) => p.markdown)
            );
      // A part is never made twice: a new section the report already has (samePart) is added to.
      for (const c of planned.changes) {
        if (c.kind !== "add_section") continue;
        const have = doc.map.sections.find(
          (s) => s.number && s.sid && samePart(c.title ?? "", s.title)
        );
        if (have) {
          c.kind = "append_to_section";
          c.targetSid = have.sid;
        }
      }
    }
    const fillOf = (c: PlannedChange): string | null =>
      filing && c.kind !== "add_section" && c.targetSid && placeholders.has(c.targetSid)
        ? c.targetSid
        : null;
    // Two changes to one section: the second would only ever fail ("changed") after the first, so they are one change:
    // the first, with the material of both (it was once dropped, with everything it was to add).
    const seen = new Map<string, PlannedChange>();
    const newest = material.answers[material.answers.length - 1]?.id;
    const usesOf = (c: PlannedChange): string[] =>
      c.uses?.length ? c.uses : newest ? [newest] : [];
    // A new section that names a planned one fills it (once: a second change for it gives its material to the first).
    const entryOf = (c: PlannedChange): number | null =>
      c.kind === "add_section" ? matchPlanned(outline, c.title ?? "") : null;
    const filling = new Map<number, PlannedChange>();
    const unique = planned.changes.filter((c) => {
      const entry = entryOf(c);
      if (entry !== null) {
        const first = filling.get(entry);
        if (!first) return (filling.set(entry, c), true);
        first.uses = [...new Set([...(first.uses ?? []), ...(c.uses ?? [])])];
        return false;
      }
      if (c.kind === "add_section" || !c.targetSid) return true;
      const first = seen.get(c.targetSid);
      if (first) {
        first.uses = [...new Set([...usesOf(first), ...usesOf(c)])];
        return false;
      }
      seen.set(c.targetSid, c);
      return true;
    });
    // Planned sections go in the plan's order, so the first one written creates a missing parent heading.
    const slots = unique.flatMap((c, i) => (entryOf(c) !== null ? [i] : []));
    const inPlanOrder = slots.map((i) => unique[i]!).sort((a, b) => entryOf(a)! - entryOf(b)!);
    slots.forEach((slot, k) => (unique[slot] = inPlanOrder[k]!));
    jobs = unique.map((c, i) => {
      const entry = entryOf(c);
      const plannedAs = entry !== null ? outline!.entries[entry]! : null;
      const fillsSid = fillOf(c);
      const filled = fillsSid ? doc.map.sections.find((s) => s.sid === fillsSid) : undefined;
      // A placeholder fill is written like a new section's body (the writer sees the heading, no "current" text).
      if (filled) {
        return {
          id: `c${i + 1}`,
          kind: "add_section" as const,
          label: c.label.trim(),
          targetSid: null,
          afterSid: null,
          heading: filled.title,
          headingLevel: filled.level,
          plannedEntry: null,
          fillsSid: filled.sid,
          what: c.what?.trim() || null,
          answers: piecesFor(material, c.uses),
        };
      }
      return {
        id: `c${i + 1}`,
        kind: c.kind,
        label: c.label.trim(),
        targetSid: c.kind === "add_section" ? null : (c.targetSid ?? null),
        afterSid: c.kind === "add_section" ? (c.afterSid ?? null) : null,
        heading: plannedAs
          ? plannedAs.title
          : c.kind === "add_section"
            ? (c.title ?? "").trim()
            : null,
        headingLevel: plannedAs
          ? plannedAs.level
          : c.kind === "add_section"
            ? headingLevelFor(doc.map, c.afterSid ?? null, c.title ?? "", c.level)
            : 2,
        plannedEntry: entry,
        fillsSid: null,
        what: c.what?.trim() || null,
        answers: piecesFor(material, c.uses),
      };
    });
  }

  // The document's own sources the target sections cite join the update's numbering, so the writer sees one set.
  const targets = jobs.map((j) => j.targetSid).filter((s): s is string => !!s);
  const localized = doc
    ? localizeDocSources(doc.map, targets, material.sources)
    : { sources: material.sources, docToLocal: new Map<number, number>() };
  internals.sources = localized.sources;
  const urlOf = new Map(localized.sources.map((s) => [s.localN, s.url]));
  const hashOf = new Map(doc?.map.sections.map((s) => [s.sid, s.hash]) ?? []);

  // 2. Write each change. Each writer is told what the others write, so one finding goes to one place (the filing
  // also drops a sentence another change already writes: filing/engine.ts).
  // The figures the analyst's own messages state: never pointed away from (their rate, their target).
  const analystFigures = figuresIn((material.said ?? []).join("\n\n"));
  const placeOf = (j: WriterJob): string =>
    j.heading ??
    (j.targetSid ? (doc?.map.sections.find((x) => x.sid === j.targetSid)?.title ?? "") : "");
  const written = await pool(jobs, writerConcurrency(), async (job) => {
    const beforeDoc =
      doc && job.targetSid
        ? (sectionMarkdown(doc.json, job.targetSid) ?? "")
        : doc && job.fillsSid
          ? (sectionMarkdown(doc.json, job.fillsSid) ?? "")
          : null;
    const bodyDoc =
      doc && job.targetSid
        ? (sectionMarkdown(doc.json, job.targetSid, { body: true }) ?? "")
        : null;
    const currentSection = bodyDoc !== null ? toLocalNumbers(bodyDoc, localized.docToLocal) : null;
    const sourceNs = new Set<number>([
      ...job.answers.flatMap((a) => a.sourceNs),
      ...(doc && job.targetSid
        ? (doc.map.sections.find((s) => s.sid === job.targetSid)?.citations ?? [])
            .map((n) => localized.docToLocal.get(n))
            .filter((n): n is number => n !== undefined)
        : []),
    ]);
    const user = writerUserMessage({
      kind: job.kind,
      docTitle,
      label: job.label,
      heading: job.heading,
      currentSection,
      answers: job.answers,
      sources: localized.sources,
      sourceNs,
      instructions,
      others: jobs
        .filter((j) => j !== job)
        .map((j) => [placeOf(j), j.what ?? j.label].filter(Boolean).join(": ")),
      // Filing: a new part points to the part that already states a figure instead of restating it (a summary
      // part keeps its key figures). Code never deletes one. A figure the analyst stated is their premise, never a
      // repeat (staging 12 Nov, thread a44793f8: "growing 6% a year" became "your annual compound growth
      // assumption, as part 1 shows"), and a part is named by its title, never its number.
      already:
        filing && doc && job.kind === "add_section" && !isSummaryPart(job.heading ?? "")
          ? figuresInReport(
              doc.map,
              figuresIn(job.answers.map((a) => a.markdown).join("\n\n")).filter(
                (f) => sourceable(f) && !analystFigures.some((a) => sameFigureValue(f, a))
              ),
              figuresIn,
              sameFigureValue
            )
              .slice(0, 12)
              .map(
                (x) =>
                  `${x.written}: "${doc.map.sections
                    .find((s) => s.sid === x.sid)!
                    .title.replace(/\s+/g, " ")
                    .trim()}"`
              )
          : undefined,
    });
    const w = await runWriter(
      call,
      writerSystem(job.kind, standard),
      job,
      user,
      input.signal,
      model
    );
    return { job, w, beforeDoc, currentSection };
  });

  // The numbers the document will give these sources (the foundation's own Sources merge, run ahead), so the
  // preview shows [9] where the applied text will say [9]. The ops keep the update's local numbers: at apply the
  // foundation maps them again against the document as it is then, so a citation always names the right source.
  const docNumber = planSources(doc?.map.sources ?? [], localized.sources).numberMap;
  const toDocNumbers = (md: string) => renumberCitations(md, docNumber).markdown;

  // Filing: the id each new part's heading carries, so the next new part of the same filing can follow it.
  const partSid = new Map<string, string>();
  const sidOf = (id: string): string => {
    if (!partSid.has(id)) partSid.set(id, newId());
    return partSid.get(id)!;
  };

  // 3. Enforce the rules and assemble the proposal.
  for (const { job, w, beforeDoc, currentSection } of written) {
    calls.push(...w.calls);
    let md = w.markdown;
    md = fixHeadings(md, {
      docTitle: docTitle ?? internals.newDocTitle,
      dropLeadingHeading: job.kind !== "new_document",
    });
    // A rewrite keeps every table row of the section: a row the writer dropped is put back where it was.
    const rows =
      job.kind === "replace_section" && currentSection
        ? restoreDroppedRows(currentSection, md)
        : { markdown: md, restored: 0, lost: [] as string[] };
    md = rows.markdown;
    internals.dropped.rowsRestored += rows.restored;
    const folded = foldListCitations(md);
    style.citationsFolded += folded.folded;
    const materialText = job.answers.map((a) => a.markdown).join("\n\n");
    // A figure may come from the thread's answers in full or the excerpts they cite (never only the clipped copy
    // this writer read), and a sentence the section already has is never left out.
    const nums = dropUnsupportedNumbers(
      folded.markdown,
      [
        materialText,
        material.figureText ?? "",
        currentSection ?? "",
        instructions,
        job.heading ?? "",
        docTitle ?? "",
      ],
      currentSection ? [currentSection] : [],
      { smallest: !!filing }
    );
    internals.dropped.unsupportedNumbers += nums.removed;
    internals.filing?.leftOut.push(...nums.left);
    const leftOut = [
      ...rows.lost.map((r) => lostRowLine(toDocNumbers(r))),
      ...nums.removedTexts.map((t) => leftOutLine(toDocNumbers(t))),
    ].slice(0, 20);
    let kind = job.kind;
    let label = job.label.slice(0, 300);
    let kept: ReturnType<typeof keepConflicts> = null;
    let text = nums.markdown;
    // Filing (T12, data loss): every row of the answer's tables goes in, and a line of citations under a table stays
    // a line of its own, never one more row of it.
    if (filing && internals.filing) {
      text = separateTableCitations(text);
      const rowsBack = restoreAnswerRows(materialText, text, currentSection ?? "");
      text = rowsBack.markdown;
      if (rowsBack.restored.length) {
        internals.dropped.rowsRestored += rowsBack.restored.length;
        (internals.filing.rowsKept ??= []).push(...rowsBack.restored);
      }
    }
    if ((kind === "replace_section" || kind === "append_to_section") && beforeDoc !== null) {
      kept = keepConflicts(w.conflicts, beforeDoc, materialText);
      // A figure for a different measure (another scope, another year) is no conflict: when the rewrite only adds
      // it, the change is that addition, appended and named for what it measures.
      const other = kept ? null : differentMeasure(w.conflicts, beforeDoc, materialText);
      const added =
        other && kind === "replace_section" && currentSection
          ? addedBlocks(currentSection, text)
          : null;
      if (other && added) {
        kind = "append_to_section";
        text = added;
        const figure = figuresIn(other.incoming)[0]?.raw ?? other.incoming;
        label = `Add ${other.what ?? "a different measure"} (${figure})`.slice(0, 300);
      }
    }
    // Filing: a real conflict is the one interruption. The figure is held for the analyst (a question); the rest
    // of the addition is still written. One question at a time: a second conflict's sentences are held out of the
    // write and queued, and asked once the first is answered (never dropped).
    if (filing && kept && job.targetSid && internals.filing) {
      const incomingFigures = figuresIn(kept.incoming.value);
      const stating = unitsStating(text, incomingFigures);
      if (stating.length) text = removeUnits(text, stating).markdown;
      const cite = kept.incoming.cite;
      const incomingSentence = toDocNumbers(
        linkCitations(unitsStating(materialText, incomingFigures)[0] ?? kept.incoming.value, urlOf)
          .markdown
      );
      const held: HeldConflict = {
        changeId: job.id,
        sid: job.targetSid,
        existing: kept.existing,
        incoming: { ...kept.incoming, cite: cite == null ? null : (docNumber.get(cite) ?? cite) },
        existingSentence:
          unitsStating(beforeDoc ?? "", figuresIn(kept.existing.value))[0] ?? kept.existing.value,
        incomingSentence,
      };
      if (!internals.filing.question) internals.filing.question = held;
      else (internals.filing.queued ??= []).push(held);
      kept = null;
    }
    // Filing: every figure against the stored text of the source it cites; none goes in without its source.
    if (filing) {
      const checked = checkFigures(
        text,
        (n) => material.sourceFigures?.[n] ?? null,
        // The calculations of earlier turns by their persisted ids, and this turn's results and written sums.
        [...(material.calcRecords ?? []), ...calcRecords(material.calcText ?? "")],
        { said: material.said ?? [], filing: true }
      );
      text = checked.markdown;
      internals.filing?.leftOut.push(...checked.leftOut);
      if (checked.unchecked.length && internals.filing)
        (internals.filing.unchecked ??= []).push(...checked.unchecked);
      internals.filing?.replaced.push(...checked.replaced);
      internals.filing?.checks?.push({
        part: job.heading ?? job.id,
        flagged: checked.flagged,
        restored: checked.restored,
        noSource: checked.noSource,
        backedBy: checked.backedBy.slice(0, 40),
        ratio: ratioDoubts(text).map((d) => ({ claim: d.claim, why: d.why })),
      });
    }
    const mixed = mixedUnits(text);
    if (mixed) style.mixedUnits.push(`${job.heading ?? job.label}: ${mixed}`.slice(0, 200));
    const linked = linkCitations(text, urlOf);
    let body = linked.markdown.trim();
    // Filing: a planned part with no material is still made, as its heading alone ("nothing yet"), never skipped.
    const emptyPart = !body && filing && kind === "add_section" && !job.fillsSid;
    if (emptyPart) (internals.emptyParts ??= []).push(job.id);
    else if (!body) {
      internals.dropped.changes++;
      internals.dropped.leftOutOfDroppedChanges.push(...leftOut);
      continue;
    }
    // Filing: a placeholder part takes the body in place of "To come"; the heading stays as the analyst has it.
    if (job.fillsSid) {
      const filled = doc!.map.sections.find((s) => s.sid === job.fillsSid)!;
      internals.filing!.fills.push(job.id);
      internals.where[job.id] = whereOf(filled);
      (internals.what ??= {})[job.id] = job.what ?? "";
      proposal.changes.push({
        id: job.id,
        kind: "replace_section",
        targetSid: job.fillsSid,
        afterSid: null,
        label,
        before: beforeDoc,
        after: toDocNumbers(body),
        sourceNs: linked.cited,
        analystEdited: false,
        conflict: null,
        defaultAccept: true,
        leftOut,
      });
      internals.ops[job.id] = {
        kind: "replace_section",
        sid: job.fillsSid,
        expectHash: hashOf.get(job.fillsSid) ?? "",
        markdown: body,
      };
      continue;
    }
    if (kind === "add_section" && job.plannedEntry !== null && outline)
      // The heading carries the id the plan gave it, so a later planned section can follow it.
      body = `${headingLine(job.headingLevel, job.heading!, outline.entries[job.plannedEntry]!.sid)}\n\n${body}`;
    else if (kind === "add_section")
      // Filing writes every change at once, so a new part's heading carries an id the next new part can follow.
      body = `${filing ? headingLine(job.headingLevel, job.heading!, sidOf(job.id)) : `${"#".repeat(job.headingLevel)} ${job.heading}`}\n\n${body}`;
    body = body.trim();

    const incomingCite = kept?.incoming.cite;
    const conflict = kept
      ? {
          ...kept,
          incoming: {
            ...kept.incoming,
            cite: incomingCite == null ? null : (docNumber.get(incomingCite) ?? incomingCite),
          },
        }
      : null;
    const analystEdited = !!job.targetSid && edited.has(job.targetSid);
    (internals.what ??= {})[job.id] = job.what ?? "";
    internals.where[job.id] =
      job.heading ??
      (job.targetSid
        ? (doc?.map.sections.find((x) => x.sid === job.targetSid)?.title ?? "the simpledoc")
        : "the simpledoc");

    const change: UpdateChange = {
      id: job.id,
      kind: conflict ? "conflict" : kind,
      targetSid: job.targetSid,
      afterSid: job.afterSid,
      label,
      before: beforeDoc,
      after: toDocNumbers(withoutIds(body)),
      sourceNs: linked.cited,
      analystEdited,
      conflict,
      defaultAccept: !(analystEdited || conflict),
      leftOut,
    };
    proposal.changes.push(change);
    internals.ops[job.id] =
      kind === "replace_section" || kind === "append_to_section"
        ? {
            kind,
            sid: job.targetSid!,
            expectHash: hashOf.get(job.targetSid!) ?? "",
            markdown: body,
          }
        : kind === "add_section"
          ? { kind: "insert_after", afterSid: job.afterSid, markdown: body }
          : { kind: "insert_end", markdown: body };
  }

  // New sections that fill no plan keep their order: by their number, else after their anchor, else at the end.
  const newParts = jobs.filter(
    (j) => j.kind === "add_section" && j.plannedEntry === null && !j.fillsSid && internals.ops[j.id]
  );
  if (doc && newParts.length) {
    const placed = placeNewParts(
      doc.map,
      newParts.map((j) => {
        const markdown = internals.ops[j.id]!.markdown;
        return {
          id: j.id,
          title: j.heading ?? "",
          level: j.headingLevel,
          afterSid: j.afterSid,
          sid: partSid.get(j.id) ?? null,
          markdown,
        };
      })
    );
    for (const [id, op] of placed) {
      internals.ops[id] = op;
      const change = proposal.changes.find((c) => c.id === id)!;
      change.afterSid = op.kind === "insert_after" ? op.afterSid : null;
    }
  }

  // Sections that fill the document's plan go where the plan puts them, a missing parent heading created with the
  // first of them (apply places them again from the changes accepted).
  const plannedJobs = outline
    ? jobs.flatMap((j) =>
        j.plannedEntry !== null && internals.ops[j.id]
          ? [{ id: j.id, entry: j.plannedEntry, markdown: internals.ops[j.id]!.markdown }]
          : []
      )
    : [];
  if (outline && plannedJobs.length) {
    const placed = placePlanned(outline, plannedJobs);
    internals.planned = { entries: outline.entries, changes: {} };
    for (const pj of plannedJobs) {
      const op = placed.get(pj.id)!;
      internals.planned.changes[pj.id] = { entry: pj.entry, markdown: pj.markdown };
      internals.ops[pj.id] = op;
      const change = proposal.changes.find((c) => c.id === pj.id)!;
      change.after = toDocNumbers(withoutIds(op.markdown));
      change.afterSid = op.kind === "insert_after" ? op.afterSid : op.sid;
    }
  }

  // 4. A figure that is a conflict's choice must not reach the document through another change. Tag every
  // sentence or table row of the other changes that states the incoming value; apply keeps them only when the
  // analyst picks the incoming value for that conflict.
  for (const c of proposal.changes) {
    if (!c.conflict) continue;
    const existing = figuresIn(c.conflict.existing.value);
    const values = figuresIn(c.conflict.incoming.value).filter(
      (f) => !existing.some((e) => e.value === f.value && e.unit === f.unit)
    );
    if (!values.length) continue;
    for (const other of proposal.changes) {
      if (other.id === c.id) continue;
      const op = internals.ops[other.id];
      const units = op ? unitsStating(op.markdown, values) : [];
      if (!units.length) continue;
      (internals.dependsOn[other.id] ??= []).push({
        conflictId: c.id,
        existing: c.conflict.existing.value,
        incoming: c.conflict.incoming.value,
        units,
      });
    }
  }

  proposal.estCostUsd = Number(calls.reduce((s, c) => s + c.usd, 0).toFixed(6));
  return { proposal, internals, calls };
}

/** Rough token count (4 characters a token) for logs and the dry run, where no host counts for us. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
