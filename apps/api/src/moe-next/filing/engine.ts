/**
 * Filing (LEAD-CONTRACT.md Appendix F) — Moe files what the analyst finds into the report as they explore.
 *
 * One filing = the answers since the last filing → the update planner in "filing" mode (add-first: appends, new
 * parts, placeholder fills, offPlan, and the lead's next questions and nudge candidate from the same call, given the
 * briefing and the chat so far) → the writers and guards → every change written at once, each inserted block marked
 * `moeFiling=<filing id>`. The one exception is a real figure conflict: it is held as a question, and the rest of the
 * filing is still written. Answers and undo are code only (no model call). The nudge budget is code's (lead.ts),
 * applied by the route, which holds the thread's records.
 *
 * The analyst's text is never replaced: a replace happens only for a "To come" placeholder or a figure the analyst
 * chose. Appends re-read the section hash just before writing, so typing elsewhere in the section never makes an
 * append fail as "changed".
 */
import type { SheetUndo } from "../../sheets/undo.js";
import {
  docToMarkdown,
  layoutOf,
  newId,
  planSources,
  type InverseOp,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import {
  type Filing,
  type FilingEntry,
  type FilingShape,
  type FilingOffPlan,
  type FilingQuestion,
  type IncomingSourceInput,
  type SimpleDocSectionOpInput,
  type SimpleDocSectionsResponse,
} from "@simplesurface/shared";
import type { CallResult } from "../llm.js";
import type { Tier } from "../models.js";
import {
  planUpdate,
  type DocInput,
  type FigureLog,
  type HeldConflict,
  type ModelCall,
  type OffPlanFound,
  type PlannedChange,
  type PlanStyle,
} from "../update/engine.js";
import {
  figuresIn,
  headlineOf,
  leadingHeading,
  removeUnits,
  sameFigureValue,
  sourceable,
  unitsStating,
  withoutMarkup,
  dropRepeatedUnits,
} from "../update/guards.js";
import { FLAG_RE } from "./figure-check.js";
import { readFigures } from "../numbers.js";
import { titleFromMaterial, type Material } from "../update/material.js";
import {
  figuresInReport,
  headingLine,
  isSummaryPart,
  numberOfWhere,
  partName,
  partNumber,
  PLACEHOLDER,
  placeNewParts,
  placePlanned,
  samePart,
  whereOf,
  withHeadline,
  type ContentsEntry,
  type NewPart,
  type PlacedOp,
} from "../update/outline.js";
import type { FilingPort, FilingUndoPlan, PortError } from "./port.js";
import { cleanNext, NO_LEAD, type RawNudge } from "./lead.js";
import { planChart, type ChartAsk } from "./chart.js";
import { keptNote, leftOutNote, replacedNote, restoredNote, type LeftOut } from "./leave-out.js";
import { defineTable, defineText, fill } from "../../moe-content/store.js";

export { PLACEHOLDER };

/** What a stored filing keeps beside the public `Filing` (never sent to the browser as is). */
export type FilingInternals = {
  materialThroughSeq: number;
  /** "Add to report" (forceMessageId): one named answer; it reads nothing else (the route covers through it). */
  forced?: boolean;
  /** Sequence numbers of the answers the filing read. */
  answerSeqs: number[];
  /** When the newest answer in the material was written (ISO), for the Sources popover. */
  answerAt: string | null;
  /** The simpledoc's numbers for the sources the filed text cites. */
  sources: { n: number; title: string; url: string }[];
  question: HeldConflict | null;
  /** After an "incoming" answer: the sentence as it was and as written, so undo can put it back. */
  figureChange: { sid: string; before: string; after: string } | null;
  /** The same for the clashes answered after the first one of a filing. */
  figureChanges?: { sid: string; before: string; after: string }[];
  /** Material the planner found off the plan, with the answers it came from (for "Add it as a part"). */
  offPlan: (OffPlanFound & { answerSeqs: number[] }) | null;
  /** Nothing went in ("Not added"): the part title and the answers "Add it as a part" files. */
  notAdded: { title: string; answerSeqs: number[] } | null;
  /** Placeholder parts this filing filled (undo puts "To come" back). */
  fills: { changeId: string; sid: string }[];
  /** Card headlines this filing gave parts it did not create (undo takes them off). */
  headlines?: { sid: string; headline: string }[];
  /** Conflicts after the first, held for their own questions, asked one at a time as each is answered. */
  queued?: HeldConflict[];
  /** The filing call's nudge candidate and whether the answer found nothing, for the route's budget (lead.ts). */
  lead: { nudge: RawNudge | null; foundNothing: boolean };
  /** The figure check of each part written, for the turn record (never shown). */
  checks?: FigureLog[];
  /**
   * An edit of the simpledoc (edit_simpledoc): what its undo writes, last op first, each checked by hash against what
   * Moe wrote (simpledoc blocks.ts). Absent on a filing.
   */
  edit?: { inverse: InverseOp[] };
  /**
   * Moe's change to a simplesheet (edit_simplesheet): the copy before it and the version it made. Undo saves the copy
   * before as the next version, unless the file moved past that version (sheets/undo.ts). Absent on any other filing.
   */
  sheet?: SheetUndo;
};

export type StoredFiling = { filing: Filing; internals: FilingInternals };

export const EMPTY_INTERNALS: FilingInternals = {
  materialThroughSeq: 0,
  answerSeqs: [],
  answerAt: null,
  sources: [],
  question: null,
  figureChange: null,
  offPlan: null,
  notAdded: null,
  fills: [],
  lead: { nudge: null, foundNothing: false },
};

/* ───────────────────────── wording (plain, literally true) ───────────────────────── */

const cap = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** A sentence or table row as the question reads it: "Crusoe charges $3.90 an hour" / "Crusoe · $3.90 · $6.40". */
function readable(unit: string): string {
  const plain = withoutMarkup(unit)
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/^\|/.test(plain)) {
    return plain
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim())
      .filter(Boolean)
      .join(" · ");
  }
  return plain.replace(/\s+([.,;:])/g, "$1");
}

/** The question for a held conflict, in the mock-up's words. */
export function questionText(q: HeldConflict): string {
  const says = readable(q.existingSentence).replace(/[.]+$/, "");
  const incoming = figuresIn(q.incoming.value)[0]?.raw ?? q.incoming.value;
  return `Your simpledoc says ${says}. Today's sources say ${incoming} for the same thing. Which should the simpledoc use?`.slice(
    0,
    600
  );
}

/** The line when a filing put nothing in and asks nothing. */
export const NOT_ADDED = {
  fitsNoPart: "Not added: fits no part",
  nothingNew: "Not added: nothing new for the simpledoc",
} as const;

// --- content/quickwins: the filing's own lines are copy (copy:filing.*); today's are the defaults. ---
const OFF_PLAN = defineText(
  "copy:filing.OFF_PLAN",
  "{{topic}} isn't part of the simpledoc's plan yet."
);
const NOT_ADDED_WORDS = defineTable("copy:filing.NOT_ADDED", {
  fits_no_part: NOT_ADDED.fitsNoPart,
  nothing_new: NOT_ADDED.nothingNew,
});

export const offPlanText = (topic: string): string =>
  fill(OFF_PLAN(), { topic: cap(topic.trim().replace(/[.]+$/, "")) });

/* ───────────────────────── small text tools ───────────────────────── */

const isEmptyBody = (markdown: string): boolean =>
  !markdown.split("\n").some((l) => l.trim() && !/^\s{0,3}#{1,6}\s/.test(l));

/** Where a line or a sentence starts: a numbered list's "1." ends no sentence. */
const STARTS = String.raw`(?:^[ \t]*|(?<!^[ \t]*\d{1,3})[.!?]\s+)`;
/** A list marker ("- ", "1. "). */
const MARKER = String.raw`(?:[-*+]\s+|\d{1,3}[.)]\s+)`;
/** A bold or plain label ("**Note:**", "Revenue:"). */
const LABEL = String.raw`(?:(?:\*\*|__)?[A-Z][\w ]{0,24}?(?:\*\*|__)?:(?:\*\*|__)?\s+)`;
/** Emphasis, then a short lead-in ("Unfortunately,", "Sorry —"). */
const LEAD_IN =
  String.raw`(?:\*\*|__|\*|_)?` +
  String.raw`(?:(?:Unfortunately|Sorry|Regrettably|However|Alas)\s*[,—–-]?\s*)?`;
/** The writer saying it could not find something. */
const COULD_NOT_FIND =
  String.raw`I\s+(?:could not|couldn['’]t|cannot|can['’]t|was unable to|am unable to|did not|didn['’]t)\s+` +
  String.raw`(?:find|locate|see|identify)\b`;
/**
 * What a writer says it could not find: figures, data, information or sources ("any figures", "a figure", "reliable
 * data", "the sources"), or anything.
 */
const NOTHING_TO_WRITE = String.raw`\s+(?:(?:(?:any|a|an|the)\s+)?(?:\w+\s+)?(?:figures?|data|information|sources?)\b|anything\b)`;

/** The writer speaking of itself: that it found nothing, or left the part empty. */
const FOUND_NOTHING = [
  // On its own line or sentence, after emphasis or a lead-in.
  new RegExp(STARTS + LEAD_IN + COULD_NOT_FIND, "m"),
  // After a list marker or a label it may be someone quoted ("- I could not find an installer", "Top complaint: I
  // could not find an installer (34%)"): only with what a writer finds nothing of (S4, re-review of #1401).
  new RegExp(
    STARTS +
      String.raw`(?:${MARKER}${LABEL}?|${LABEL})` +
      LEAD_IN +
      COULD_NOT_FIND +
      NOTHING_TO_WRITE,
    "m"
  ),
  new RegExp(
    STARTS +
      MARKER +
      "?" +
      LABEL +
      "?" +
      LEAD_IN +
      String.raw`(?:I\s+have|I['’]ve|I)\s+(?:left|am leaving)\s+(?:this|the)\s+(?:section|part)\s+(?:empty|blank)\b`,
    "m"
  ),
];

/** The body's one line of text (headings aside), when it is short; else null. */
const SHORT_LINE = 200;
const onlyLine = (markdown: string): string | null => {
  const lines = markdown.split("\n").filter((l) => l.trim() && !/^\s{0,3}#{1,6}\s/.test(l));
  return lines.length === 1 && lines[0]!.trim().length <= SHORT_LINE ? lines[0]! : null;
};
/** A list item that is the whole of a short body is the writer's own line, whatever it could not find. */
const ONLY_ITEM = new RegExp(String.raw`^[ \t]*` + MARKER + LEAD_IN + COULD_NOT_FIND);

/**
 * True when a writer returned a refusal in place of a body (R2b, 5 Dec walk: "I could not find any figures … the
 * material available covers a different subject … I have left this section empty"): it cites no source and says, in the
 * writer's own voice, that it found nothing. A simpledoc's own text never speaks of its writer (prompts.ts
 * WRITER_SYSTEM), so a body that does is no part to file. After a list marker or a label the words may be a person
 * quoted, so there it counts only with what a writer finds nothing of, or as a list item that is the whole of a short
 * body. Code only.
 */
export function writerFoundNothing(markdown: string): boolean {
  if (/\[\d{1,4}(?:\s*,\s*\d{1,4})*\]/.test(markdown)) return false;
  if (FOUND_NOTHING.some((re) => re.test(markdown))) return true;
  const line = onlyLine(markdown);
  return line !== null && ONLY_ITEM.test(line);
}

/** The section's own body as Markdown with ids kept (tables keep their tid on a rewrite). Null when not found. */
export function sectionBodyWithIds(json: SimpleDocJSON, sid: string): string | null {
  type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[] };
  const blocks = ((json as { content?: JNode[] }).content ?? []) as JNode[];
  const span = layoutOf(blocks as never).sections.find((s) => s.sid === sid && !s.isSources);
  if (!span) return null;
  const body = blocks.slice(span.start + 1, span.ownEnd);
  return docToMarkdown({ type: "doc", content: body } as SimpleDocJSON, { ids: true }).trim();
}

/** The parts' numbering style of a report whose headings read "1 · Market size": the next number, else null. */
export function nextPartNumber(doc: DocInput): number | null {
  const parts = doc.map.sections.filter((s) => s.number && s.sid);
  if (!parts.length) return null;
  const top = Math.min(...parts.map((s) => s.level));
  const tops = parts.filter((s) => s.level === top);
  const numbered = tops.filter((s) => /^\d+\s*·/.test(s.title));
  return numbered.length && numbered.length === tops.length ? numbered.length + 1 : null;
}

/* ───────────────────────── one filing ───────────────────────── */

/** Why a write failed, by the port's reason; `not_written` when it gave none. */
/** Why a section op did not go in (a filing writes section ops only; the block reasons are edit_simpledoc's). */
type SectionFailure = "changed" | "missing" | "empty";
const FAIL_WORDS = defineTable("copy:filing.FAIL_WORDS", {
  changed: "that part changed while Moe was writing",
  missing: "that part is no longer in the simpledoc",
  empty: "there was nothing to write",
  not_written: "not written",
});

type WriteOp = SimpleDocSectionOpInput & { changeId: string };

/** Fresh hashes for the append ops (re-read just before writing); replaces keep the hash they were planned on. */
async function freshen(port: FilingPort, documentId: string, ops: WriteOp[]): Promise<WriteOp[]> {
  if (!ops.some((o) => o.kind === "append_to_section")) return ops;
  const doc = await port.load(documentId);
  if (!doc.ok) return ops;
  const hash = new Map(doc.map.sections.map((s) => [s.sid, s.hash]));
  return ops.map((o) =>
    o.kind === "append_to_section" && hash.has(o.sid) ? { ...o, expectHash: hash.get(o.sid)! } : o
  );
}

export type WriteOutcome =
  | { ok: true; response: SimpleDocSectionsResponse; ops: WriteOp[] }
  | PortError;

/** Writes the ops with the filing mark; an append that answers "changed" is re-read and retried once. */
async function writeOps(
  port: FilingPort,
  documentId: string,
  filingId: string,
  ops: WriteOp[],
  sources: IncomingSourceInput[],
  reason: string
): Promise<WriteOutcome> {
  const marked = (list: WriteOp[]) => list.map((o) => ({ ...o, mark: filingId }));
  const first = await freshen(port, documentId, ops);
  const w = await port.applySections(documentId, {
    ops: marked(first).map(({ changeId: _c, ...op }) => op),
    sources,
    reason,
    moeUpdateId: filingId,
  });
  if (!w.ok) return w;
  const retry: WriteOp[] = first.flatMap((o, i): WriteOp[] => {
    const r = w.response.results[i];
    return o.kind === "append_to_section" && r && !r.ok && r.reason === "changed" ? [o] : [];
  });
  if (!retry.length) return { ok: true, response: w.response, ops: first };
  const again = await port.applySections(documentId, {
    ops: marked(await freshen(port, documentId, retry)).map(({ changeId: _c, ...op }) => op),
    sources,
    reason,
    moeUpdateId: filingId,
  });
  if (!again.ok) return { ok: true, response: w.response, ops: first };
  const results = w.response.results.map((r, i) => {
    const k = retry.indexOf(first[i]!);
    return k >= 0 ? again.response.results[k]! : r;
  });
  return {
    ok: true,
    response: {
      versionId: w.response.versionId ?? again.response.versionId,
      addedSourceNs: mergeNs(w.response.addedSourceNs, again.response.addedSourceNs),
      results,
      version: again.response.version,
    },
    ops: first,
  };
}

export type RunFilingInput = {
  /** The tier the chat runs on: it picks the update model (models.ts TIERS). Default casual. */
  tier?: Tier;
  filingId: string;
  threadId: string;
  documentId: string;
  docTitle: string | null;
  doc: DocInput;
  material: Material;
  /** When the newest answer in the material was written. */
  answerAt: string | null;
  /** "Add to report": file even off the plan. */
  force: boolean;
  /** The previous filing was not off-plan and the analyst did not ask to keep the detour in the chat. */
  offerOffPlan: boolean;
  createdReport: boolean;
  call: ModelCall;
  port: FilingPort;
  now?: () => Date;
  /** Skip the planner and write exactly these (the off-plan "add" uses it). */
  forcedChanges?: PlannedChange[];
  /** Content Moe wrote: the pieces left out before the filing ran (prepareContent), said in the filed line too. */
  leftOut?: LeftOut[];
  /** Content Moe wrote: the table rows kept as written before the filing ran (prepareContent), named to check. */
  unchecked?: LeftOut[];
  /**
   * The lead's inputs (LEAD-CONTRACT.md §1): the turn's briefing, the chat so far, and the analyst's questions (a
   * next question never repeats one). Without them the call gives no next questions or nudge.
   */
  lead?: { briefing: string; chat: string; asked: string[] } | null;
};

export type RunFilingResult = {
  stored: StoredFiling;
  calls: CallResult[];
  /** The writing standard's code guards on this filing's text (update/engine.ts), for the route's log line. */
  style?: PlanStyle;
};

export async function runFiling(input: RunFilingInput): Promise<RunFilingResult> {
  const now = input.now ?? (() => new Date());
  const filing = emptyFiling({ ...input, at: now().toISOString() });
  /** What the writes could not do, in the filed line's words. */
  const failed: string[] = [];
  const internals: FilingInternals = {
    ...EMPTY_INTERNALS,
    materialThroughSeq: input.material.throughSeq,
    forced: input.force,
    answerSeqs: input.material.answers.map((a) => a.seq),
    answerAt: input.answerAt,
  };
  if (!input.material.answers.length) return { stored: { filing, internals }, calls: [] };

  const planned = await planUpdate({
    proposalId: input.filingId,
    threadId: input.threadId,
    documentId: input.documentId,
    instructions: "",
    material: input.material,
    doc: input.doc,
    call: input.call,
    now,
    mode: "filing",
    force: input.force,
    forcedChanges: input.forcedChanges,
    lead: input.lead ? { briefing: input.lead.briefing, chat: input.lead.chat } : null,
    ...(input.tier ? { tier: input.tier } : {}),
  });
  const { proposal, internals: plan, calls } = planned;
  filing.costUsd = Number(calls.reduce((s, c) => s + c.usd, 0).toFixed(6));
  const f = plan.filing;
  const lead = input.lead && f ? f.lead : NO_LEAD;
  const next = cleanNext(lead.next, input.lead?.asked ?? []);
  internals.lead = { nudge: lead.nudge, foundNothing: lead.foundNothing };
  if (f?.checks?.length) internals.checks = f.checks;

  // 1. The text of each change: a held figure's sentences out of every change, nothing the section already says.
  const question = f?.question ?? null;
  const heldFigures = question
    ? figuresIn(question.incoming.value).filter(
        (x) =>
          !figuresIn(question.existing.value).some((e) => e.value === x.value && e.unit === x.unit)
      )
    : [];
  const markdownOf = new Map<string, string>();
  /** Changes whose writer wrote that it found nothing to write (writerFoundNothing): none of them goes in. */
  let foundNothing = 0;
  const empty = new Set(plan.emptyParts ?? []);
  const headlines = new Map<string, string>();
  /** Per change, how many of its sentences, items and rows the part it is added to already had. */
  const repeatedOf = new Map<string, number>();
  for (const c of proposal.changes) {
    const op = plan.ops[c.id];
    if (!op) continue;
    let md = plan.planned?.changes[c.id]?.markdown ?? op.markdown;
    for (const dep of plan.dependsOn[c.id] ?? []) md = removeUnits(md, dep.units).markdown;
    if (heldFigures.length && c.id !== question?.changeId) {
      const units = unitsStating(md, heldFigures);
      if (units.length) md = removeUnits(md, units).markdown;
    }
    // Added to a part: what the part already says, word for word, is not written again (guards.ts dropRepeatedUnits);
    // the filed line counts what was left out.
    if (op.kind === "append_to_section" && c.before) {
      const r = dropRepeatedUnits(md, c.before);
      md = r.markdown;
      if (r.repeated.length) repeatedOf.set(c.id, r.repeated.length);
    }
    // R2b (5 Dec walk): the writer said it found nothing to write ("I could not find…, I have left this section
    // empty"). That is no part of the simpledoc: nothing of it is written, and the filed line never says "Filed".
    if (writerFoundNothing(md)) {
      foundNothing++;
      continue;
    }
    // A new part with nothing under it is still made, as its heading alone; nothing else empty is written.
    if (isEmptyBody(md)) {
      if (c.kind !== "add_section") continue;
      empty.add(c.id);
    }
    // Each filed part gets a card headline from its first sentence: on a new part's heading, else on the op (written
    // only when the part has none, so an analyst's headline stays).
    const headline = empty.has(c.id) ? null : headlineOf(md);
    if (leadingHeading(md)) md = withHeadline(md, headline);
    else if (headline) headlines.set(c.id, headline);
    markdownOf.set(c.id, md);
  }

  // 2. The ops, planned parts placed again from what is actually written.
  const ids = [...markdownOf.keys()];
  const placed = plan.planned
    ? placePlanned(
        { entries: plan.planned.entries },
        ids.flatMap((id) =>
          plan.planned!.changes[id]
            ? [{ id, entry: plan.planned!.changes[id]!.entry, markdown: markdownOf.get(id)! }]
            : []
        )
      )
    : new Map<string, PlacedOp>();
  const hasHeadline = (sid: string) =>
    !!input.doc.map.sections.find((s) => s.sid === sid)?.headline;
  const ops: WriteOp[] = ids.map((id) => {
    const op = placed.get(id) ?? { ...plan.ops[id]!, markdown: markdownOf.get(id)! };
    const headline = headlines.get(id);
    return op.kind === "append_to_section" || op.kind === "replace_section"
      ? { ...op, ...(headline && !hasHeadline(op.sid) ? { headline } : {}), changeId: id }
      : { ...op, changeId: id };
  });

  // 3. The simpledoc's numbers for the sources the filed text cites (for the Sources popover).
  const cited = new Set(proposal.changes.flatMap((c) => c.sourceNs));
  const numbering = planSources(input.doc.map.sources, plan.sources);
  internals.sources = plan.sources
    .filter((s) => cited.has(s.localN))
    .map((s) => ({ n: numbering.numberMap.get(s.localN) ?? s.localN, title: s.title, url: s.url }))
    .sort((a, b) => a.n - b.n);
  // The clashes after the first wait for their turn: the source each cites is kept for the write that answers it.
  if (f?.queued?.length) {
    internals.queued = f.queued;
    for (const held of [...(question ? [question] : []), ...f.queued]) {
      const n = held.incoming.cite;
      if (n == null || internals.sources.some((x) => x.n === n)) continue;
      const src = plan.sources.find((x) => (numbering.numberMap.get(x.localN) ?? x.localN) === n);
      if (src) internals.sources.push({ n, title: src.title, url: src.url });
    }
    internals.sources.sort((a, b) => a.n - b.n);
  }

  // 4. Write everything at once.
  if (ops.length) {
    const first = proposal.changes.find((c) => c.id === ids[0]);
    const reason = (
      ids.length === 1 && first ? `Moe filed: ${first.label}` : `Moe filed ${ids.length} changes`
    ).slice(0, 200);
    const written = await writeOps(
      input.port,
      input.documentId,
      input.filingId,
      ops,
      plan.sources,
      reason
    );
    if (!written.ok) {
      filing.notFiled = written.line ?? "Moe couldn't write to the simpledoc. Try again.";
      return { stored: { filing, internals }, calls, style: plan.dropped.style };
    }
    filing.versionId = written.response.versionId;
    if (written.response.addedSourceNs?.length)
      filing.addedSourceNs = mergeNs(written.response.addedSourceNs);
    const sec = (sid: string | null) => (sid ? sectionOf(sid, input.doc) : undefined);
    const fails: string[] = [];
    const failWords = FAIL_WORDS();
    written.ops.forEach((op, i) => {
      const r = written.response.results[i];
      const change = proposal.changes.find((c) => c.id === op.changeId)!;
      if (!r?.ok) {
        fails.push(r ? failWords[r.reason as SectionFailure] : failWords.not_written);
        failed.push(r ? failWords[r.reason as SectionFailure] : failWords.not_written);
        return;
      }
      if ((op.kind === "append_to_section" || op.kind === "replace_section") && op.headline)
        (internals.headlines ??= []).push({ sid: op.sid, headline: op.headline });
      const fill = f?.fills.includes(op.changeId) ?? false;
      let kind: FilingEntry["kind"];
      let where: string;
      let sid: string | null;
      if (fill) {
        kind = "filled_planned_part";
        sid = op.kind === "replace_section" ? op.sid : null;
        where = plan.where[op.changeId] ?? (sec(sid) ? whereOf(sec(sid)!) : "the simpledoc");
        internals.fills.push({ changeId: op.changeId, sid: sid! });
      } else if (op.kind === "append_to_section" && change.kind !== "add_section") {
        kind = "added_to_part";
        sid = op.sid;
        const s = sec(sid);
        where = s ? whereOf(s) : (plan.where[op.changeId] ?? "the simpledoc");
      } else {
        kind = "new_part";
        sid = r.insertedSids[r.insertedSids.length - 1] ?? r.insertedSids[0] ?? null;
        where = plan.where[op.changeId] ?? "a new part";
      }
      const holds = holdsOf(markdownOf.get(op.changeId) ?? "");
      const shapes = shapesOf(markdownOf.get(op.changeId) ?? "");
      const part = numberOfWhere(where);
      filing.entries.push({
        changeId: op.changeId,
        where: where.slice(0, 200),
        sid,
        kind,
        what: (plan.what?.[op.changeId] ?? "").slice(0, 200),
        ...(empty.has(op.changeId) ? { empty: true } : {}),
        ...(holds ? { holds } : {}),
        ...(shapes.length ? { shapes } : {}),
        ...(part ? { part } : {}),
        ...(kind === "new_part"
          ? repeatsOf(markdownOf.get(op.changeId) ?? "", where, input.doc)
          : {}),
        ...(repeatedOf.get(op.changeId) ? { repeated: repeatedOf.get(op.changeId)! } : {}),
      });
    });
    if (!filing.entries.length && fails.length)
      filing.notFiled = `Nothing was added: ${[...new Set(fails)].join("; ")}.`.slice(0, 300);
  }

  if (foundNothing) {
    const why = FAIL_WORDS().empty;
    if (filing.entries.length) failed.push(why);
    else if (!filing.notFiled) filing.notFiled = `Nothing was added: ${why}.`;
  }

  // 5. The question, the detour and what may come next. While Moe asks, nothing else goes under the answer.
  if (question) {
    const s = sectionOf(question.sid, input.doc);
    const q: FilingQuestion = {
      changeId: question.changeId,
      text: questionText(question),
      where: (s ? whereOf(s) : "the simpledoc").slice(0, 200),
      existing: {
        value: (figuresIn(question.existing.value)[0]?.raw ?? question.existing.value).slice(
          0,
          100
        ),
        cite: question.existing.cite,
      },
      incoming: {
        value: (figuresIn(question.incoming.value)[0]?.raw ?? question.incoming.value).slice(
          0,
          100
        ),
        cite: question.incoming.cite,
      },
      answer: null,
    };
    filing.question = q;
    internals.question = question;
  }
  if (f?.offPlan && !input.force) {
    const seqs = answerSeqsOf(input.material, f.offPlan.uses);
    internals.offPlan = { ...f.offPlan, answerSeqs: seqs };
    if (input.offerOffPlan) {
      // "Back to the report" puts a question that starts the first empty part in the box: only one the lead
      // wrote for that part, never a made-up one.
      const np = f.nextPart;
      const starts = np ? next.find((n) => n.startsPart === np.sid) : undefined;
      const offPlan: FilingOffPlan = {
        text: offPlanText(f.offPlan.topic).slice(0, 300),
        suggestedTitle: f.offPlan.title.slice(0, 120),
        nextPart:
          np && starts ? { where: np.where.slice(0, 200), question: starts.q.slice(0, 300) } : null,
        answer: null,
      };
      filing.offPlan = offPlan;
    }
  }
  // Nothing went in and Moe asks nothing: the line says so, with "Add it as a part" (never a silent filing), when
  // there was something to add. A conversational answer shows no line.
  if (
    !filing.entries.length &&
    !filing.question &&
    !filing.offPlan &&
    !filing.notFiled &&
    carriesMaterial(input.material)
  ) {
    const off = internals.offPlan;
    const title = off?.title || titleFromMaterial(input.material, "");
    filing.notAdded = {
      text: off ? NOT_ADDED_WORDS().fits_no_part : NOT_ADDED_WORDS().nothing_new,
      suggestedTitle: title.slice(0, 120),
      answer: null,
    };
    internals.notAdded = { title, answerSeqs: off?.answerSeqs ?? internals.answerSeqs };
  }
  filing.next = filing.question || filing.offPlan ? [] : next.map((n) => n.q);
  const notes = filingNotes({
    leftOut: [...(input.leftOut ?? []), ...(f?.leftOut ?? [])],
    replaced: f?.replaced ?? [],
    // Content's own kept rows are named only when they went in.
    unchecked: [
      ...(f?.unchecked ?? []),
      ...rowsNotIn(input.unchecked ?? [], f?.unchecked ?? [], writtenText(filing, markdownOf)),
    ],
    restored: f?.rowsKept ?? [],
    // Changes that did not go in beside ones that did: the first line already says why when none did.
    failed: filing.entries.length ? failed : [],
    answersRead: input.material.answers.length,
    leftBehind: input.material.leftBehind ?? 0,
    nothingAdded: filing.entries.length === 0,
  });
  if (notes.length) filing.notes = notes;
  return { stored: { filing, internals }, calls, style: plan.dropped.style };
}

/** A table row's first cell, which names the row, in plain lower case ("| 2025 | 98,000 |" → "2025"). */
const rowLabel = (row: string): string =>
  (row.trim().replace(/^\|/, "").split("|")[0] ?? "").replace(/[*_`]/g, "").trim().toLowerCase();

/** What the filing wrote: the Markdown of each change that went in. */
function writtenText(filing: Filing, markdownOf: ReadonlyMap<string, string>): string {
  return filing.entries.map((e) => markdownOf.get(e.changeId) ?? "").join("\n");
}

/**
 * The rows content kept before the filing ran (prepareContent) that are in what the filing wrote, and that the
 * filing's own check did not name already: each kept row is named once, and only when it went in. A row is known by
 * its first cell (the writer may add a source column or reword a figure).
 */
function rowsNotIn(rows: readonly LeftOut[], kept: readonly LeftOut[], written: string): LeftOut[] {
  if (!rows.length) return [];
  const named = new Set(kept.map((l) => rowLabel(l.text)));
  const inDoc = new Set(
    written
      .split("\n")
      .filter((l) => l.trim().startsWith("|"))
      .map(rowLabel)
  );
  return rows.filter((l) => {
    const label = rowLabel(l.text);
    return !!label && inDoc.has(label) && !named.has(label);
  });
}

/**
 * What a filing says beside its filed line, one plain line each: what was left out because its figure had no source,
 * figures written as their source writes them, changes that did not go in, answers that did not fit.
 */
export function filingNotes(input: {
  leftOut: readonly LeftOut[];
  replaced: readonly { from: string; to: string }[];
  /** T12: table rows kept as written though no cited source shows their figure (figure-check.ts). */
  unchecked?: readonly LeftOut[];
  /** T12: the answer's table rows code put back (update/guards.ts restoreAnswerRows). */
  restored?: readonly string[];
  failed: readonly string[];
  answersRead: number;
  leftBehind: number;
  /** True when nothing was filed: the "I added the first…" note would contradict "nothing new". */
  nothingAdded?: boolean;
}): string[] {
  const notes: string[] = [];
  const left = leftOutNote(input.leftOut);
  if (left) notes.push(left);
  const kept = keptNote(input.unchecked ?? []);
  if (kept) notes.push(kept);
  const restored = restoredNote(input.restored ?? []);
  if (restored) notes.push(restored);
  const replaced = replacedNote(input.replaced);
  if (replaced) notes.push(replaced);
  if (input.failed.length) {
    const n = input.failed.length;
    const why = [...new Set(input.failed)].join("; ");
    notes.push(`I didn't add ${n === 1 ? "1 change" : `${n} changes`}: ${why}.`);
  }
  if (input.leftBehind > 0 && !input.nothingAdded) {
    const total = input.answersRead + input.leftBehind;
    notes.push(
      `I added the first ${input.answersRead} of your ${total} answers. Use Add everything again for the other ${input.leftBehind}.`
    );
  }
  // The filing keeps six notes at most (smart-update.ts filingSchema).
  return notes.slice(0, 6).map((n) => n.slice(0, 300));
}

/**
 * True when an answer filed carries material for the report: a cited claim or a figure. "Not added" is only said of
 * material; a conversational answer ("The Excel is ready…") has none.
 */
export function carriesMaterial(material: Material): boolean {
  return material.answers.some(
    (a) =>
      a.sourceNs.length > 0 ||
      readFigures(a.markdown.replace(/\[\d{1,4}(?:\s*,\s*\d{1,4})*\](?!\()/g, "")).length > 0
  );
}

/**
 * A new body part whose figures are mostly ones the report already states: where they are ("part 3"), for its
 * filed line, so the analyst sees the repeat (Undo is right there). A summary part restates on purpose. Never strips.
 */
function repeatsOf(markdown: string, where: string, doc: DocInput): { repeats?: string } {
  if (isSummaryPart(where)) return {};
  const figures = figuresIn(markdown.replace(FLAG_RE, "")).filter(sourceable);
  if (figures.length < 2) return {};
  const hits = figuresInReport(doc.map, figures, figuresIn, sameFigureValue);
  if (hits.length * 2 < figures.length) return {};
  const count = new Map<string, number>();
  for (const h of hits) {
    const part = partName(doc.map, h.sid);
    count.set(part, (count.get(part) ?? 0) + 1);
  }
  const [part] = [...count.entries()].sort((a, b) => b[1] - a[1])[0]!;
  return { repeats: part.slice(0, 200) };
}

/**
 * What a write holds, counted from its Markdown (headings and the "To come" placeholder left out): "a table and 2
 * paragraphs". Undefined when it holds none of them. The filing's line and the turn's facts name the kind of change by
 * it, so "the table was not added" can be tested against what code wrote.
 */
export function holdsOf(markdown: string): string | undefined {
  const count = blockCounts(markdown);
  const words = (Object.entries(count) as [string, number][])
    .filter(([, n]) => n > 0)
    .map(([k, n]) => (n === 1 ? `a ${k}` : `${n} ${k}s`));
  if (!words.length) return undefined;
  return words.length === 1
    ? words[0]
    : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The kinds of block a write holds, typed (FilingEntry.shapes): the answer check reads these, never `holds`. */
export function shapesOf(markdown: string): FilingShape[] {
  return (Object.entries(blockCounts(markdown)) as [FilingShape, number][])
    .filter(([, n]) => n > 0)
    .map(([k]) => k);
}

/** Tables, lists and paragraphs in a write's Markdown, each run of lines of one kind counted once. */
function blockCounts(markdown: string): { table: number; list: number; paragraph: number } {
  const count = { table: 0, list: 0, paragraph: 0 };
  let prev: keyof typeof count | null = null;
  for (const raw of markdown.split("\n")) {
    const l = raw.trim();
    const kind: keyof typeof count | null =
      !l || /^#{1,6}\s/.test(l) || l === PLACEHOLDER
        ? null
        : l.startsWith("|")
          ? "table"
          : /^(?:[-*+]|\d{1,3}[.)])\s+/.test(l)
            ? "list"
            : "paragraph";
    if (kind && kind !== prev) count[kind]++;
    prev = kind;
  }
  return count;
}

/** Source numbers, once each, in order. */
const mergeNs = (...lists: (number[] | undefined)[]): number[] =>
  [...new Set(lists.flatMap((l) => l ?? []))].sort((a, b) => a - b);

const sectionOf = (sid: string, doc: DocInput) => doc.map.sections.find((s) => s.sid === sid);

/** The answers (sequence numbers) the material parts belong to; none named = the newest answer. */
function answerSeqsOf(material: Material, uses: string[]): number[] {
  const seqs = new Set<number>();
  for (const u of uses) {
    const a = material.answers.find((x) => x.id === u || u.startsWith(`${x.id}.`));
    if (a) seqs.add(a.seq);
  }
  if (!seqs.size && material.answers.length)
    seqs.add(material.answers[material.answers.length - 1]!.seq);
  return [...seqs].sort((a, b) => a - b);
}

/** True when a filing has nothing to show: no entries, no question, no detour, no next, no nudge, no reason. */
export const isSilent = (f: Filing): boolean =>
  !f.entries.length &&
  !f.notes?.length &&
  !f.question &&
  !f.offPlan &&
  !f.notAdded &&
  !f.next.length &&
  !f.nudge &&
  !f.notFiled;

/* ───────────────────────── answers (code only) ───────────────────────── */

export type AnswerOutcome =
  | { ok: true; stored: StoredFiling; calls: CallResult[] }
  | { ok: false; status: number; error: string };

/** The cite link for a simpledoc source number, when the filing knows its url. */
const citeLink = (internals: FilingInternals, n: number | null): string => {
  const s = n == null ? undefined : internals.sources.find((x) => x.n === n);
  return s?.url ? ` [[${s.n}]](${s.url.replace(/[()<>\s]/g, (c) => encodeURIComponent(c))})` : "";
};

/** The conflict's answer: `incoming` swaps the figure, `both` appends the incoming sentence, `existing` writes nothing. */
export async function answerQuestion(input: {
  stored: StoredFiling;
  choice: "incoming" | "existing" | "both";
  port: FilingPort;
}): Promise<AnswerOutcome> {
  const { filing, internals } = input.stored;
  const q = internals.question;
  if (!filing.question || !q || !filing.documentId)
    return { ok: false, status: 409, error: "no_question" };
  if (filing.question.answer) return { ok: false, status: 409, error: "already_answered" };
  const documentId = filing.documentId;
  const next: StoredFiling = {
    filing: { ...filing, question: { ...filing.question, answer: input.choice } },
    internals: { ...internals },
  };
  if (input.choice === "existing") {
    await askNext(next, input.port, documentId);
    return { ok: true, stored: next, calls: [] };
  }

  const doc = await input.port.load(documentId);
  if (!doc.ok) return doc;
  const section = doc.map.sections.find((s) => s.sid === q.sid);
  if (!section) return { ok: false, status: 409, error: "section_missing" };
  const where = whereOf(section);
  const existingRaw = figuresIn(q.existing.value)[0]?.raw ?? q.existing.value;
  const incomingRaw = figuresIn(q.incoming.value)[0]?.raw ?? q.incoming.value;

  let ops: WriteOp[];
  let entry: FilingEntry;
  if (input.choice === "both") {
    ops = [
      {
        kind: "append_to_section",
        sid: q.sid,
        expectHash: section.hash,
        markdown: q.incomingSentence,
        changeId: q.changeId,
      },
    ];
    entry = {
      changeId: q.changeId,
      where,
      sid: q.sid,
      kind: "added_to_part",
      what: `${existingRaw} kept, ${incomingRaw} added`.slice(0, 200),
      ...(section.number ? { part: section.number } : {}),
    };
  } else {
    const body = sectionBodyWithIds(doc.json, q.sid) ?? "";
    const before = q.existingSentence.trim();
    if (!body.includes(before)) return { ok: false, status: 409, error: "sentence_changed" };
    const at = before.indexOf(existingRaw);
    const after =
      at < 0
        ? before
        : `${before.slice(0, at)}${incomingRaw}${/^\s*\|/.test(before) ? "" : citeLink(internals, q.incoming.cite)}${before.slice(at + existingRaw.length)}`;
    if (after === before) return { ok: false, status: 409, error: "figure_not_found" };
    ops = [
      {
        kind: "replace_section",
        sid: q.sid,
        expectHash: section.hash,
        markdown: body.replace(before, after),
        changeId: q.changeId,
      },
    ];
    // A filing's first answered clash is `figureChange`; the ones after it add to `figureChanges`.
    if (internals.figureChange)
      next.internals.figureChanges = [
        ...(internals.figureChanges ?? []),
        { sid: q.sid, before, after },
      ];
    else next.internals.figureChange = { sid: q.sid, before, after };
    entry = {
      changeId: q.changeId,
      where,
      sid: q.sid,
      kind: "figure_updated",
      what: `${incomingRaw} in place of ${existingRaw}`.slice(0, 200),
      ...(section.number ? { part: section.number } : {}),
    };
  }
  const written = await writeOps(
    input.port,
    documentId,
    filing.id,
    ops,
    internals.sources.map((s) => ({ localN: s.n, title: s.title, url: s.url })),
    `Moe filed: ${entry.what}`.slice(0, 200)
  );
  if (!written.ok) return written;
  const r = written.response.results[0];
  if (!r?.ok) {
    next.internals.figureChange = internals.figureChange;
    next.internals.figureChanges = internals.figureChanges;
    return { ok: false, status: 409, error: r ? `op_${r.reason}` : "not_written" };
  }
  next.filing.versionId ??= written.response.versionId;
  if (written.response.addedSourceNs?.length)
    next.filing.addedSourceNs = mergeNs(filing.addedSourceNs, written.response.addedSourceNs);
  next.filing.entries = [...filing.entries, entry];
  await askNext(next, input.port, documentId);
  return { ok: true, stored: next, calls: [] };
}

/**
 * The next clash of a filing that held more than one, asked now that the one before is answered. Its question takes the
 * filing's place under the answer; the earlier answer is in the filing's entries.
 */
async function askNext(next: StoredFiling, port: FilingPort, documentId: string): Promise<void> {
  const [q, ...rest] = next.internals.queued ?? [];
  if (!q) return;
  const doc = await port.load(documentId);
  const section = doc.ok ? doc.map.sections.find((s) => s.sid === q.sid) : undefined;
  next.internals.question = q;
  next.internals.queued = rest;
  next.filing.question = {
    changeId: q.changeId,
    text: questionText(q),
    where: (section ? whereOf(section) : "the simpledoc").slice(0, 200),
    existing: {
      value: (figuresIn(q.existing.value)[0]?.raw ?? q.existing.value).slice(0, 100),
      cite: q.existing.cite,
    },
    incoming: {
      value: (figuresIn(q.incoming.value)[0]?.raw ?? q.incoming.value).slice(0, 100),
      cite: q.incoming.cite,
    },
    answer: null,
  };
}

/**
 * "Add it as a part" (under an off-plan detour, or a "Not added" line): a new `## n · <title>` before Sources,
 * written from that filing's answers (one writer call).
 */
export async function addAsPart(input: {
  stored: StoredFiling;
  /** Which offer was taken. */
  from: "offPlan" | "notAdded";
  doc: DocInput;
  material: Material;
  call: ModelCall;
  port: FilingPort;
  now?: () => Date;
  tier?: Tier;
}): Promise<AnswerOutcome> {
  const { filing, internals } = input.stored;
  const offer = input.from === "offPlan" ? filing.offPlan : filing.notAdded;
  const kept = input.from === "offPlan" ? internals.offPlan : internals.notAdded;
  if (!offer || !kept || !filing.documentId)
    return { ok: false, status: 409, error: input.from === "offPlan" ? "no_off_plan" : "no_offer" };
  const n = nextPartNumber(input.doc);
  const title = n ? `${n} · ${offer.suggestedTitle}` : offer.suggestedTitle;
  const parts = input.doc.map.sections.filter((s) => s.number && s.sid);
  const top = parts.length ? Math.min(...parts.map((s) => s.level)) : 2;
  const last = [...parts].reverse().find((s) => s.level === top);
  const run = await runFiling({
    filingId: filing.id,
    threadId: filing.threadId,
    documentId: filing.documentId,
    docTitle: filing.documentTitle,
    doc: input.doc,
    material: input.material,
    answerAt: internals.answerAt,
    force: true,
    offerOffPlan: false,
    createdReport: false,
    call: input.call,
    port: input.port,
    now: input.now,
    ...(input.tier ? { tier: input.tier } : {}),
    forcedChanges: [
      {
        kind: "add_section",
        afterSid: last?.sid ?? null,
        title,
        level: top,
        label: `Add ${title}`,
        what: "new part",
        uses: input.material.answers.map((a) => a.id),
      },
    ],
  });
  const added = run.stored.filing;
  const stored: StoredFiling = {
    filing: {
      ...filing,
      versionId: filing.versionId ?? added.versionId,
      ...(filing.addedSourceNs?.length || added.addedSourceNs?.length
        ? { addedSourceNs: mergeNs(filing.addedSourceNs, added.addedSourceNs) }
        : {}),
      entries: [...filing.entries, ...added.entries],
      ...(input.from === "offPlan"
        ? { offPlan: { ...filing.offPlan!, answer: "add" as const } }
        : { notAdded: { ...filing.notAdded!, answer: "add" as const } }),
      notFiled: added.entries.length ? filing.notFiled : (added.notFiled ?? filing.notFiled),
      costUsd: Number((filing.costUsd + added.costUsd).toFixed(6)),
    },
    internals: {
      ...internals,
      sources: mergeSourceLists(internals.sources, run.stored.internals.sources),
    },
  };
  return { ok: true, stored, calls: run.calls };
}

/* ───────────────────────── content Moe wrote (put_in_report) ───────────────────────── */

/** A new filing with nothing in it yet. */
function emptyFiling(input: {
  filingId: string;
  threadId: string;
  documentId: string;
  docTitle: string | null;
  createdReport: boolean;
  at: string;
}): Filing {
  return {
    id: input.filingId,
    threadId: input.threadId,
    documentId: input.documentId,
    documentTitle: input.docTitle,
    createdReport: input.createdReport,
    versionId: null,
    entries: [],
    question: null,
    offPlan: null,
    next: [],
    nudge: null,
    notFiled: null,
    undone: false,
    costUsd: 0,
    createdAt: input.at,
  };
}

/**
 * Where content Moe wrote goes when Moe names the place. `part`: the report's part of that name or number, else a new
 * part under Moe's `title` (or under `part` when that is a name). `title` alone: a new part. Nothing named, or only a
 * number the report has no part for: undefined, and the planner puts it where it fits.
 *
 * A number is the one Moe is shown (whereOf): the number a title writes for itself, else the map's own ("2" for the
 * second part, "2.1" for a section in it). A number is a place, never a title (staging 12 Nov, thread 152cf6dd: "part":
 * "1" with a real title made a new part headed "1", and "part": "2" a second one headed "2", beside parts 1 and 2).
 */
export function contentChanges(
  doc: DocInput,
  place: { part: string | null; title: string | null },
  uses: string[]
): PlannedChange[] | undefined {
  const part = (place.part ?? "").trim();
  const title = (place.title ?? "").trim();
  if (!part && !title) return undefined;
  const parts = doc.map.sections.filter((s) => s.number && s.sid);
  const top = parts.length ? Math.min(...parts.map((s) => s.level)) : 2;
  const number = part ? numberNamed(part) : null;
  if (part) {
    const hit =
      parts.find((s) => samePart(part, s.title)) ??
      (number === null
        ? undefined
        : (parts.find((s) => s.level === top && partNumber(s.title) === Number(number)) ??
          parts.find((s) => !numberOfWhere(s.title) && s.number === number)));
    if (hit)
      return [
        { kind: "append_to_section", targetSid: hit.sid, label: `Add to ${whereOf(hit)}`, uses },
      ];
  }
  // The "n · " a part is shown with (whereOf) is code's handle, never part of a title: the number comes back below only
  // when the simpledoc numbers its parts that way (staging 11 Nov, thread 06440af9: a part titled "9 · Aftermarket …"
  // among unnumbered ones).
  const name = (title || (number === null ? part : ""))
    .replace(/^\d{1,2}(?:\.\d{1,2})*\s*·\s*/, "")
    .trim();
  if (!name) return undefined;
  const next = nextPartNumber(doc);
  const heading = next ? `${next} · ${name}` : name;
  const last = [...parts].reverse().find((s) => s.level === top);
  return [
    {
      kind: "add_section",
      afterSid: last?.sid ?? null,
      title: heading,
      level: top,
      label: `Add ${heading}`,
      what: "new part",
      uses,
    },
  ];
}

/** The part number a name gives: "2", "part 2", "2.1", "Part IV" → "4"; null for a name ("Pricing"). */
function numberNamed(name: string): string | null {
  const t = name.trim();
  const bare = t.replace(/^(?:part|section)\s+/i, "");
  if (/^\d{1,2}(?:\.\d{1,2})*$/.test(bare)) return bare;
  return /^(?:part|section)\s+[ivxlc]+$/i.test(t) ? (numberOfWhere(t) ?? null) : null;
}

/**
 * A contents list Moe wrote for the report (a TOC or an outline that states no figure): each entry becomes a part with
 * "To come" under it, as the report's planned parts are, so later filings fill them. Code only, no model call. A part
 * the report already has is not made again; an entry under it goes into it. Parts are numbered when the report
 * numbers its parts or has none yet, and keep their order (placeNewParts). Undo takes them out, as any filing.
 */
export async function fileContents(input: {
  filingId: string;
  threadId: string;
  documentId: string;
  docTitle: string | null;
  doc: DocInput;
  entries: ContentsEntry[];
  createdReport: boolean;
  port: FilingPort;
  now?: () => Date;
}): Promise<StoredFiling> {
  const at = (input.now ?? (() => new Date()))().toISOString();
  const filing = emptyFiling({ ...input, at });
  const internals: FilingInternals = { ...EMPTY_INTERNALS, forced: true, answerAt: at };
  const { map } = input.doc;
  const { entries } = input;
  const parts = map.sections.filter((s) => s.number && s.sid);
  const top = parts.length ? Math.min(...parts.map((s) => s.level)) : 2;
  let n = parts.length ? nextPartNumber(input.doc) : 1;
  const have = (title: string) => parts.find((s) => samePart(title, s.title));
  const under = (i: number | null) => entries.flatMap((e, k) => (e.parent === i ? [k] : []));
  // An entry and the entries under it, as headings; "To come" under each that has nothing under it.
  const block = (i: number, level: number, title: string, sid: string): string =>
    [
      headingLine(Math.min(level, 6), title, sid),
      ...(under(i).length
        ? under(i).map((k) => block(k, level + 1, entries[k]!.title, newId()))
        : [PLACEHOLDER]),
    ].join("\n\n");

  const newParts: NewPart[] = [];
  const appends: WriteOp[] = [];
  const meta = new Map<string, { where: string; sid: string; kind: FilingEntry["kind"] }>();
  let id = 0;
  for (const i of under(null)) {
    const existing = have(entries[i]!.title);
    if (existing) {
      const fresh = under(i).filter((k) => !have(entries[k]!.title));
      if (!fresh.length) continue;
      const changeId = `c${++id}`;
      appends.push({
        kind: "append_to_section",
        sid: existing.sid,
        expectHash: existing.hash,
        markdown: fresh
          .map((k) => block(k, existing.level + 1, entries[k]!.title, newId()))
          .join("\n\n"),
        changeId,
      });
      meta.set(changeId, { where: whereOf(existing), sid: existing.sid, kind: "added_to_part" });
      continue;
    }
    const changeId = `c${++id}`;
    const title = n ? `${n++} · ${entries[i]!.title}` : entries[i]!.title;
    const sid = newId();
    newParts.push({
      id: changeId,
      title,
      level: top,
      afterSid: null,
      sid,
      markdown: block(i, top, title, sid),
    });
    meta.set(changeId, { where: title, sid, kind: "new_part" });
  }
  const placed = placeNewParts(map, newParts);
  const ops: WriteOp[] = [
    ...newParts.map((p) => ({ ...placed.get(p.id)!, changeId: p.id })),
    ...appends,
  ];
  if (!ops.length) {
    filing.notFiled = "Nothing was added: the simpledoc already has those parts.";
    return { filing, internals };
  }
  const written = await writeOps(
    input.port,
    input.documentId,
    input.filingId,
    ops,
    [],
    "Moe filed a contents list"
  );
  if (!written.ok) {
    filing.notFiled = written.line ?? "Moe couldn't write to the simpledoc. Try again.";
    return { filing, internals };
  }
  filing.versionId = written.response.versionId;
  const fails: string[] = [];
  const failWords = FAIL_WORDS();
  written.ops.forEach((op, i) => {
    const r = written.response.results[i];
    if (!r?.ok) {
      fails.push(r ? failWords[r.reason as SectionFailure] : failWords.not_written);
      return;
    }
    const m = meta.get(op.changeId)!;
    filing.entries.push({
      changeId: op.changeId,
      where: m.where.slice(0, 200),
      sid: m.sid,
      kind: m.kind,
      what: "",
      empty: true,
    });
  });
  if (!filing.entries.length)
    filing.notFiled = `Nothing was added: ${[...new Set(fails)].join("; ")}.`.slice(0, 300);
  return { filing, internals };
}

/**
 * `chart` placed right after the rows of the table whose id is `tid` in a part's body (Markdown with ids kept); null
 * when the table is not there.
 */
export function chartUnderTable(body: string, tid: string, chart: string): string | null {
  const lines = body.split("\n");
  const marker = lines.findIndex((l) => l.includes("<!-- ss ") && l.includes(`"tid":"${tid}"`));
  if (marker < 0) return null;
  let i = marker + 1;
  while (i < lines.length && !lines[i]!.trim()) i++;
  if (i >= lines.length || !lines[i]!.trimStart().startsWith("|")) return null;
  while (i < lines.length && lines[i]!.trimStart().startsWith("|")) i++;
  return [...lines.slice(0, i), "", chart, ...(i < lines.length ? ["", ...lines.slice(i)] : [])]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

/**
 * "Chart that table": a chart block after the table's part, drawn from the table already in the report (filing/chart.ts
 * plans it: no model, the numbers are the table's, and a table with an unsourced row is not charted). Written like any
 * filing, so the version, the margin mark and Undo work. Null with the one plain line when there is no chart to make.
 */
export async function fileChart(input: {
  filingId: string;
  threadId: string;
  documentId: string;
  docTitle: string | null;
  doc: DocInput;
  ask: ChartAsk;
  port: FilingPort;
  now?: () => Date;
}): Promise<{ stored: StoredFiling } | { stored: null; line: string }> {
  const plan = planChart(input.doc, input.ask);
  if (!plan.ok) return { stored: null, line: plan.line };
  const at = (input.now ?? (() => new Date()))().toISOString();
  const filing = emptyFiling({ ...input, createdReport: false, at });
  const internals: FilingInternals = { ...EMPTY_INTERNALS, forced: true, answerAt: at };
  const changeId = "c1";
  // The chart goes directly under its table: the part is written again with the chart after the table's rows. Only the
  // chart is new to the part, so only it carries the filing's mark and Undo takes back nothing else. A table that cannot
  // be found in the part's text (no id) gets the chart at the end of the part.
  const body = sectionBodyWithIds(input.doc.json, plan.sid);
  const under = body === null ? null : chartUnderTable(body, plan.tid, plan.markdown);
  const op: WriteOp =
    under === null
      ? {
          kind: "append_to_section",
          sid: plan.sid,
          expectHash: plan.hash,
          markdown: plan.markdown,
          changeId,
        }
      : {
          kind: "replace_section",
          sid: plan.sid,
          expectHash: plan.hash,
          markdown: under,
          changeId,
        };
  const written = await writeOps(
    input.port,
    input.documentId,
    input.filingId,
    [op],
    [],
    "Moe charted a table"
  );
  if (!written.ok)
    return {
      stored: null,
      line: written.line ?? "Moe couldn't write to the simpledoc. Try again.",
    };
  filing.versionId = written.response.versionId;
  const r = written.response.results[0];
  if (!r?.ok)
    return {
      stored: null,
      line: `Nothing was charted: ${r ? FAIL_WORDS()[r.reason as SectionFailure] : FAIL_WORDS().not_written}.`,
    };
  filing.entries.push({
    changeId,
    where: plan.where.slice(0, 200),
    sid: plan.sid,
    kind: "added_to_part",
    what: "",
    holds: "a chart",
    shapes: ["chart"],
    ...(numberOfWhere(plan.where) ? { part: numberOfWhere(plan.where)! } : {}),
  });
  return { stored: { filing, internals } };
}

function mergeSourceLists<T extends { n: number }>(a: T[], b: T[]): T[] {
  const byN = new Map(a.map((s) => [s.n, s]));
  for (const s of b) if (!byN.has(s.n)) byN.set(s.n, s);
  return [...byN.values()].sort((x, y) => x.n - y.n);
}

/* ───────────────────────── undo ───────────────────────── */

export function undoPlan(stored: StoredFiling): FilingUndoPlan {
  return {
    filingId: stored.filing.id,
    ...(stored.internals.edit ? { inverse: stored.internals.edit.inverse } : {}),
    placeholders: stored.internals.fills.map((f) => ({ sid: f.sid, markdown: PLACEHOLDER })),
    headlines: stored.internals.headlines ?? [],
    figure: stored.internals.figureChange,
    ...(stored.internals.figureChanges?.length ? { figures: stored.internals.figureChanges } : {}),
    sourceNs: stored.filing.addedSourceNs ?? [],
  };
}
