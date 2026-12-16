/**
 * Moe's put_in_report tool, bound to one turn of the chat (#96; spec and wording: moe-next/put-in-report.ts). It does
 * what the buttons under an answer do, through the same filing steps (file.ts createFiler) and the thread's filing
 * queue:
 *
 *   an earlier answer → filed during the turn; its line goes under that answer (`emit`);
 *   this answer       → filed once the answer is saved (`finish`), as a forced filing;
 *   content           → what Moe wrote, filed during the turn (a contents list as the report's planned parts); its
 *                       line goes under this turn's answer, which `finish` names on the stored filing;
 *   no report yet     → one is made first, under Moe's title; with another simpledoc open beside a chat that has
 *                       none, Moe says whether it goes there or starts a new one (placeOf, 11 Nov);
 *   "new"             → a new simpledoc even when the chat has its own (branching off, 11 Nov): the chat follows the
 *                       newest; earlier filings keep their own simpledoc for Show and Undo.
 *
 * Whether to file is Moe's call (its brief: only when the analyst asks, in any words); no word test refuses it (11 Nov).
 * Every filing is logged with whether the analyst's message held the ask words (`moe: filed`, never the words), and the
 * Bench's record of the call says which words matched, or warns that none did; Undo under its line takes it out.
 *
 * What Moe filed counts as covered (as with the buttons), and so does the answer of a turn that filed something, so
 * "add everything" (/update) never puts it in twice.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Filing, TraceDecision } from "@simplesurface/shared";
import {
  contentsOf,
  droppedLine,
  earlierAnswerSeq,
  asksBack,
  asksInAskingTurn,
  heldAnswerSeq,
  prepareContent,
  type HeldAnswer,
  putAsk,
  putLine,
  reportTitle,
  type PutInto,
  type PutNamed,
} from "../../moe-next/put-in-report.js";
import { addressOf, simpledocIdOf, titleMatches } from "./simpledoc-match.js";
import type { PutInReport } from "../../moe-next/tools.js";
import { askMatches, asksForNewSimpledoc } from "../../moe-next/asks.js";
import { documentUrl, newEvidence, type EvidenceStore } from "../../moe-next/evidence.js";
import {
  contentChanges,
  fileChart,
  fileContents,
  type StoredFiling,
} from "../../moe-next/filing/engine.js";
import type { ChartAsk } from "../../moe-next/filing/chart.js";
import { analystSaid, shortTitle, textOf, type TurnCalcs } from "../../moe-next/update/material.js";
import {
  analystContents,
  contentsDrift,
  driftWords,
  headingsOf,
  plainHeading,
} from "../../moe-next/own-contents.js";
import type { Filer } from "./file.js";
import {
  appendFiling,
  findFiling,
  newFilingId,
  saveState,
  stateOf,
  updateFiling,
} from "./file-store.js";
import {
  loadSessionSources,
  loadThread,
  loadThreadMessages,
  type ThreadMessageRow,
  type ThreadRow,
} from "./update-store.js";
import { citedSourceIds } from "./harness-turn.js";
import type { TurnOwner } from "./persistence.js";
import { turnAsk } from "../../lib/credits/asks.js";
import { defineTable, defineText, fill } from "../../moe-content/store.js";

// --- content/quickwins: the step lines the strip shows (each sent with the stable line id "report.step", so the bench
// maps an edited line by the id), and what Moe hears when this answer goes into the report. ---
const STEP_LINES = defineTable("copy:put-in-report.STEP_LINES", {
  this: "This answer goes into the simpledoc when it is done",
  chart: "Charted a table in the simpledoc",
  content: "Put it into the simpledoc",
  answer: "Put an answer into the simpledoc",
  putting: "Putting this answer into the simpledoc",
});
export const thisResult = defineText(
  "prompt:put-in-report.THIS_RESULT",
  "This answer goes into the simpledoc as soon as you finish it, and the line under it will say where. " +
    "Write the answer; don't restate that it is going into the simpledoc."
);
/** The step lines as the content store has them. */
export const putStepLines = () => STEP_LINES();

// --- content/quickwins: what Moe hears back when nothing went in (prompt:put-in-report.RESULTS; the two report
// errors in plain words are `document_not_found` and `other_workspace`). ---
const RESULTS = defineTable("prompt:put-in-report.RESULTS", {
  no_answer: "There is no such answer in this chat, so nothing was added.",
  // R2b (5 Dec walk): the message named only asks the analyst something (Moe's own question); it is never filed.
  only_asks:
    "Nothing was added: that message is a question you asked the analyst, not an answer. Name the answer it was " +
    'about by how far back it is ("2 back", "3 back").',
  nothing: "Nothing was added: that answer has nothing new for the simpledoc.",
  nothing_in_content: "Nothing was added: there was nothing new for the simpledoc in it.",
  could_not: "Moe couldn't put it into the simpledoc, so nothing was added.",
  no_thread: "This chat isn't saved yet, so nothing was added.",
  document_not_found: "The simpledoc is no longer there, so nothing was added.",
  other_workspace: "That simpledoc is in another workspace, so nothing was added.",
  no_report_to_chart: "There is no simpledoc yet, so there is no table to chart.",
  // 12 Nov: this turn put an earlier answer in; the reply about it is not material for the simpledoc.
  this_after_answer:
    "Nothing more was added: this turn already put that answer into the simpledoc, and your reply about it is not " +
    "material for it. If the analyst asked for something new too, write it in `content`.",
  // 11 Nov: the chat has no simpledoc of its own and one is open beside it; Moe said neither "open" nor "new".
  which:
    'Nothing was added yet: this chat has no simpledoc of its own, and "{{title}}" is open beside it. Call ' +
    'it again as it was, the same `answer` or `content`, with `which_simpledoc`: "open" to add it to "{{title}}" ' +
    '(work on its subject; "the simpledoc" and "add that" mean this one), or "new" when the analyst asked for a new ' +
    "simpledoc. For a new piece of work on another subject that they did not ask a new simpledoc for, ask them once " +
    'whether it goes into "{{title}}" or a new one; if a new one, call with `which_simpledoc`: "new" and ' +
    '`instead_of`: "{{address}}".',
  // F1 (18 Nov): a new simpledoc's title is close to one the workspace has (or several have the same title).
  similar:
    'Nothing was added yet: this workspace already has a simpledoc called "{{title}}" ({{address}}). Ask the ' +
    "analyst once whether this goes into it or into a new simpledoc. Then call again as it was, with " +
    '`simpledoc: "{{address}}"` to add it there, or with `which_simpledoc: "new"` and `instead_of: "{{address}}"` ' +
    "to start a new one.",
  // R10 (18 Nov): "new" with a simpledoc open beside a chat that has none, and the analyst never asked for a new one.
  new_not_asked:
    'Nothing was added yet: "{{title}}" ({{address}}) is open beside the chat, and the analyst did not ask for a new ' +
    'simpledoc. When they say "the simpledoc" or "add that", they mean that one: call again as it was with ' +
    '`which_simpledoc`: "open". Only for work on another subject, ask them once whether it goes into "{{title}}" or ' +
    'a new simpledoc; if they choose a new one, call with `which_simpledoc`: "new" and `instead_of`: "{{address}}".',
  // T12 (28 Nov): "new" from a chat that has its own simpledoc, and the analyst never asked for a new one.
  new_not_asked_own:
    'Nothing was added yet: this chat\'s simpledoc is "{{title}}" ({{address}}), and the analyst did not ask for a ' +
    'new simpledoc. When they say "the simpledoc" or "add that", they mean that one: call again as it was, without ' +
    '`which_simpledoc`. Only for work on another subject, ask them once whether it goes into "{{title}}" or a new ' +
    'simpledoc; if they choose a new one, call with `which_simpledoc`: "new" and `instead_of`: "{{address}}".',
  // F1: the simpledoc Moe named is not one of this workspace's.
  not_a_simpledoc:
    "Nothing was added: {{address}} is not a simpledoc of this workspace. Name one by its document:// address from " +
    "the briefing's files, or leave `simpledoc` out.",
});
/** Errors of the report's creation that have their own words. */
const PLAIN_ERRORS = new Set(["document_not_found", "other_workspace"]);
/** The report's creation failed: its error in plain words, else that Moe couldn't. */
const plainError = (r: ReturnType<typeof RESULTS>, error: string): string =>
  PLAIN_ERRORS.has(error) ? r[error as "document_not_found"] : r.could_not;

/** The results above, by name, as the content store has them. */
export const putResults = (): Record<string, string> => ({ ...RESULTS() });

// --- content/quickwins: what Moe hears when its headings are not the analyst's own (3.5.18, 28 Nov). Code fills
// `changes` ('"Why now" filed as "Context"; "Risks" left out'). ---
const OWN_CONTENTS = defineText(
  "prompt:put-in-report.OWN_CONTENTS",
  "Nothing was added. The analyst gave their own contents list, and its headings go in exactly as they wrote them: {{changes}}. Put it in again with their headings word for word, in their order. If they asked you for this change, send the same content again and it goes in."
);

/** Lists sent back once, by chat: the same list sent again goes in. Kept a while, then forgotten. */
const heldOnce = new Map<string, number>();
const HELD_MS = 30 * 60_000;

/**
 * The line Moe hears when the headings it files are not the analyst's own (own-contents.ts), or null when they are,
 * when the analyst gave no list, or when this same list was sent back once already in this chat.
 */
export function ownContentsHeld(
  threadId: string,
  said: readonly (string | null | undefined)[],
  ours: { entries: readonly string[] },
  now = Date.now()
): string | null {
  const theirs =
    [...said]
      .reverse()
      .map(analystContents)
      .find((l) => l !== null) ?? null;
  const drift = theirs ? contentsDrift(theirs, ours.entries) : null;
  if (!drift) return null;
  for (const [k, at] of heldOnce) if (now - at > HELD_MS) heldOnce.delete(k);
  const key = `${threadId}|${ours.entries.map(plainHeading).join("|")}`;
  if (heldOnce.has(key)) return null;
  heldOnce.set(key, now);
  return fill(OWN_CONTENTS(), { changes: driftWords(drift) });
}

/** `created`: the simpledoc this filing started (the chat now follows it), whether or not anything was stored. */
export type PutOutcome = { stored: StoredFiling | null; line: string; created?: string };

/**
 * Where Moe's filing goes (11 Nov), Moe's call, verified here. The chat's own simpledoc when it has one, unless Moe says
 * "new": then a new simpledoc (`startNew`), and the chat follows it (branching off); "new" again in the turn that
 * started one goes on into it. Else, with a simpledoc of the workspace open beside the chat, Moe says which: "open" adds
 * to it, "new" starts one for this chat; neither is said back with both choices, and nothing is filed. Else a new one.
 * `open` is what the filing is then given as the open document (null: never adopt).
 */
async function placeOf(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  input: {
    thread: ThreadRow;
    messages: ThreadMessageRow[];
    open: string | null;
    into: PutInto;
    /** The simpledoc this turn started, if any: Moe's "new" again in the same turn goes on into it. */
    startedHere: string | null;
    /** F1: the simpledoc Moe named, the one the analyst chose not to use, and Moe's title for the work. */
    named?: PutNamed["named"];
    insteadOf?: string | null;
    title?: string | null;
    /**
     * R10 (18 Nov): the simpledoc the analyst had open when Moe's canvas block took its place on screen (the doc panel
     * hidden, the document still the active one). "The simpledoc" in their words is still that one.
     */
    hidden?: string | null;
    /** The analyst's own words ask for a new simpledoc (rule:asks.NEW_SIMPLEDOC). */
    newAsked?: boolean;
  }
): Promise<{ open: string | null; startNew?: true; into?: string } | { line: string }> {
  const results = RESULTS();
  // F1: a simpledoc of the workspace Moe named, once code finds it among the workspace's simpledocs.
  if (input.named) {
    const docs = await filer.simpledocsOf(request, input.thread.workspaceId);
    const hit = input.named.id ? docs.find((d) => d.id === input.named!.id) : undefined;
    if (!hit) return { line: fill(results.not_a_simpledoc, { address: input.named.raw }) };
    return { open: null, into: hit.id };
  }
  const own = stateOf(input.messages).state.documentId;
  // R10: with no simpledoc of its own, the one open beside the chat, else the one the analyst had open until a canvas
  // block hid it, is the candidate. Only a simpledoc of this workspace counts.
  const beside = own ? null : await besideOf(fastify, filer, request, input);
  // R10, T12 (data loss: 18 Nov E48, 26 Nov E68): the simpledoc in play (the chat's own, else the one beside it) is the one
  // a filing goes into. Moe's "new" starts another only when the analyst's own words ask for a new simpledoc, or Moe
  // asked them and they chose not to use this one (`instead_of`); else nothing is filed and Moe hears which one is in
  // play. Checked before any title match, so "new" never lands in another simpledoc of the workspace either. "New"
  // again in the turn that started one goes on into it.
  if (input.into === "new" && !input.newAsked && !(own && own === input.startedHere)) {
    const inPlay = own ? await ownOf(fastify, filer, request, own) : beside;
    if (inPlay && !sameDoc(input.insteadOf ?? null, inPlay.id))
      return {
        line: fill(own ? results.new_not_asked_own : results.new_not_asked, {
          title: inPlay.title,
          address: addressOf(inPlay.id),
        }),
      };
  }
  // F1: a filing that would start a new simpledoc is checked against the workspace's titles first. The same title (case,
  // spacing and punctuation aside) goes into that one; a close one, or several the same, is said back for Moe to ask
  // the analyst once. The one they chose not to use (`instead_of`) is left out of the check.
  const makesNew = own
    ? input.into === "new" && own !== input.startedHere
    : !beside || input.into === "new";
  if (makesNew && input.title) {
    const docs = (await filer.simpledocsOf(request, input.thread.workspaceId)).filter(
      (d) => d.id !== own && d.id !== input.startedHere
    );
    const m = titleMatches(input.title, docs, input.insteadOf ?? null);
    if (m.same.length === 1) return { open: null, into: m.same[0]!.id };
    const ask = m.same[0] ?? m.near[0];
    if (ask)
      return { line: fill(results.similar, { title: ask.title, address: addressOf(ask.id) }) };
  }
  if (own)
    return input.into === "new" && own !== input.startedHere
      ? { open: null, startNew: true }
      : { open: input.open };
  if (!beside || input.into === "new") return { open: null };
  if (input.into === "open") return { open: beside.id };
  return { line: fill(results.which, { title: beside.title, address: addressOf(beside.id) }) };
}

/**
 * R2b: keeps the answer an `answer` call named in the chat's state when the call is sent back for Moe to ask the
 * analyst, so the call again in the next turn files that answer; null lets it go once it is used or filed. Best
 * effort: without it, the call resolves as Moe wrote it.
 */
async function holdAnswer(
  fastify: FastifyInstance,
  ctx: Parameters<typeof loadThreadMessages>[1],
  threadId: string,
  found: ReturnType<typeof stateOf>,
  held: HeldAnswer | null
): Promise<void> {
  const same = found.state.heldAnswer ?? null;
  if (same?.seq === held?.seq && same?.askedAt === held?.askedAt) return;
  try {
    await saveState(fastify.db, ctx, threadId, found, { ...found.state, heldAnswer: held });
  } catch (err) {
    fastify.log.warn(
      { err, runId: threadId },
      held ? "moe: could not hold the answer to file" : "moe: could not let go of the held answer"
    );
  }
}

/** The chat's own simpledoc, with its title for Moe's line (T12); null when it can no longer be read. */
async function ownOf(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  id: string
): Promise<{ id: string; title: string } | null> {
  const doc = await filer.portFor(fastify, request).load(id);
  return doc.ok ? { id, title: doc.map.title ?? doc.title ?? "the simpledoc" } : null;
}

/**
 * R10: the document still counted as open beside the chat though the doc panel is hidden: the active one, when this
 * chat's previous turn had it open beside the chat (a canvas block Moe placed since took its place on screen). A
 * document the chat never saw open never counts.
 */
export function stillOpenDoc(
  before: { docPanelOpen?: boolean; activeDocumentId: string | null } | null,
  now: { docPanelOpen: boolean; activeDocumentId: string | null }
): string | null {
  if (now.docPanelOpen || !now.activeDocumentId) return null;
  return before?.docPanelOpen && before.activeDocumentId === now.activeDocumentId
    ? now.activeDocumentId
    : null;
}

/** The `instead_of` Moe gave names this simpledoc (an address or a bare id). */
const sameDoc = (insteadOf: string | null, id: string): boolean =>
  !!insteadOf && (simpledocIdOf(insteadOf) ?? insteadOf.trim()) === id;

/**
 * The simpledoc beside a chat that has none (R10): the one open beside it, else the one the analyst had open until a
 * canvas block hid it. Null when neither is a simpledoc of the chat's workspace.
 */
async function besideOf(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  input: { thread: ThreadRow; open: string | null; hidden?: string | null }
): Promise<{ id: string; title: string } | null> {
  for (const id of [input.open, input.hidden ?? null]) {
    if (!id) continue;
    const doc = await filer.portFor(fastify, request).load(id);
    if (doc.ok && doc.workspaceId === input.thread.workspaceId)
      return { id, title: doc.map.title ?? doc.title ?? "the simpledoc" };
  }
  return null;
}

/** The simple.doc open beside the chat becomes the report only when the thread has none and it is one of its workspace. */
async function openReport(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  thread: ThreadRow,
  messages: ThreadMessageRow[],
  open: string | null
): Promise<string | null> {
  if (!open || stateOf(messages).state.documentId) return open;
  const doc = await filer.portFor(fastify, request).load(open);
  return doc.ok && doc.workspaceId === thread.workspaceId ? open : null;
}

/** An empty balance: nothing filed, the line in the chat voice's words (the gate's own when the voice has none). */
async function refused(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  input: {
    thread: ThreadRow;
    messages: ThreadMessageRow[];
    reason: string;
    forMessageId?: string;
    owner?: TurnOwner;
  }
): Promise<PutOutcome> {
  const line = await filer.refusedLine(input.reason);
  const stored = filer.notFiledFiling(input.thread, stateOf(input.messages).state.documentId, line);
  if (input.forMessageId) stored.filing.forMessageId = input.forMessageId;
  await appendFiling(fastify.db, filer.ctxOf(request), input.thread.id, stored, input.owner);
  return { stored, line };
}

/** Put one answer of the thread into its report. Runs inside the thread's filing queue. */
export async function putAnswer(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  input: {
    thread: ThreadRow;
    seq: number;
    openDocumentId: string | null;
    /** Moe's title for the work: a new simpledoc's name, when this filing starts one. Else the answer's own. */
    title?: string | null;
    /** A new simpledoc even though the chat has its own (placeOf): the chat follows it. */
    startNew?: boolean;
    /** F1: a simpledoc of the workspace placeOf chose (named, or the same title): the chat follows it. */
    into?: string;
    /** The running turn that files it (put_in_report), else a button. */
    owner?: TurnOwner;
    /** The question whose turn files it (put_in_report): its charge is that question's (asks.ts turnAsk). */
    ask?: string;
    /** The answer's calculations, when it is filed as it is saved (before its run summary is). */
    turnCalcs?: TurnCalcs;
  }
): Promise<PutOutcome> {
  const ctx = filer.ctxOf(request);
  const { thread, seq } = input;
  const messages = await loadThreadMessages(fastify.db, ctx, thread.id);
  const results = RESULTS();
  const answer = messages.find((m) => m.sequenceNum === seq && m.role === "assistant" && textOf(m));
  if (!answer) return { stored: null, line: results.no_answer };
  const open = await openReport(fastify, filer, request, thread, messages, input.openDocumentId);
  const billing = await filer.billingGate(request, thread.workspaceId);
  if ("refused" in billing)
    return refused(fastify, filer, request, {
      thread,
      messages,
      reason: billing.refused,
      forMessageId: answer.id,
      ...(input.owner ? { owner: input.owner } : {}),
    });
  const sources = await loadSessionSources(fastify.db, ctx, thread, {
    sourceIds: citedSourceIds(messages),
  });
  const report = await filer.reportFor(request, {
    thread,
    messages,
    sources,
    seq,
    ...(input.title ? { title: shortTitle(input.title) } : {}),
    openDocumentId: open,
    ...(input.startNew ? { startNew: true } : {}),
    ...(input.into ? { into: input.into } : {}),
  });
  if (!report.ok) return { stored: null, line: plainError(results, report.error) };
  const created = report.createdReport ? { created: report.documentId } : {};
  const stored = await filer.fileNow(request, {
    thread,
    documentId: report.documentId,
    forceSeq: seq,
    createdReport: report.createdReport,
    billing,
    forMessageId: answer.id,
    ...(input.owner ? { owner: input.owner } : {}),
    ...(input.ask ? { ask: input.ask } : {}),
    ...(input.turnCalcs ? { turnCalcs: input.turnCalcs } : {}),
  });
  // The filing marked the answer covered (as the buttons' do), so the filing after the next answer skips it.
  return { stored, line: stored ? putLine(stored.filing) : results.nothing, ...created };
}

/**
 * Put content Moe wrote this turn into the thread's report. A contents list becomes planned parts (no model call);
 * anything else is filed as an answer is, where Moe named, else where it fits. Runs inside the thread's filing queue.
 */
export async function putContent(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  input: {
    thread: ThreadRow;
    content: string;
    title: string | null;
    part: string | null;
    /** What the turn read: the content's citation ids resolve against it. */
    ev: EvidenceStore;
    /** The analyst's latest message: the question the content's material answers (never the new simpledoc's title). */
    message: string;
    openDocumentId: string | null;
    /** A new simpledoc even though the chat has its own (placeOf): the chat follows it. */
    startNew?: boolean;
    /** F1: a simpledoc of the workspace placeOf chose (named, or the same title): the chat follows it. */
    into?: string;
    /** The running turn that files it (put_in_report); none from a workflow's hand-off. */
    owner?: TurnOwner;
    /** The question whose turn files it (put_in_report): its charge is that question's (asks.ts turnAsk). */
    ask?: string;
  }
): Promise<PutOutcome> {
  const ctx = filer.ctxOf(request);
  const { thread } = input;
  const results = RESULTS();
  const messages = await loadThreadMessages(fastify.db, ctx, thread.id);
  const open = await openReport(fastify, filer, request, thread, messages, input.openDocumentId);
  const contents = input.part ? null : contentsOf(input.content);
  // The analyst's own contents list goes in as they wrote it (3.5.18): a heading Moe renamed or left out is sent back
  // once, named, before anything is written; the same list sent again goes in (the analyst may have asked for it).
  const renamed = ownContentsHeld(thread.id, [...analystSaid(messages), input.message], {
    entries: contents ? contents.entries.map((e) => e.title) : headingsOf(input.content),
  });
  if (renamed) return { stored: null, line: renamed };
  // The simpledoc it goes into, when there is one already: never a source of what goes into it.
  const into = input.into ?? (input.startNew ? null : (stateOf(messages).state.documentId ?? open));
  // What Moe read of it in an earlier turn, as the chat stored it: the links its passages cite are read there.
  const selfRow = into
    ? (
        await loadSessionSources(fastify.db, ctx, thread, { sourceIds: citedSourceIds(messages) })
      ).find((s) => s.url === documentUrl(into))
    : undefined;
  const prepared = contents
    ? null
    : prepareContent(input.content, input.ev, input.message || null, {
        // Every message of the analyst's in this chat: a rate they gave earlier still backs a forecast.
        said: analystSaid(messages),
        self: into ? documentUrl(into) : null,
        selfText: selfRow?.bodyText ?? selfRow?.excerpt ?? null,
        // T12: a table row whose figure cites nothing goes in as written, named for the analyst to check.
        filing: true,
      });
  const left = prepared ? droppedLine(prepared.leftOut) : "";
  if (prepared && !prepared.material.answers.length)
    return { stored: null, line: `Nothing was added.${left}` };

  const billing = await filer.billingGate(request, thread.workspaceId);
  if ("refused" in billing)
    return refused(fastify, filer, request, {
      thread,
      messages,
      reason: billing.refused,
      ...(input.owner ? { owner: input.owner } : {}),
    });
  const report = await filer.reportFor(request, {
    thread,
    messages,
    sources: [],
    seq: null,
    title: reportTitle({
      title: input.title,
      contentTitle: contents?.title ?? null,
      content: input.content,
    }),
    openDocumentId: open,
    ...(input.startNew ? { startNew: true } : {}),
    ...(input.into ? { into: input.into } : {}),
  });
  if (!report.ok) return { stored: null, line: plainError(results, report.error) };
  const created = report.createdReport ? { created: report.documentId } : {};
  const port = filer.portFor(fastify, request);
  const doc = await port.load(report.documentId);
  if (!doc.ok) return { stored: null, line: results.document_not_found, ...created };
  const docInput = {
    json: doc.json,
    map: doc.map,
    analystEdited: doc.analystEdited,
    title: doc.title,
  };

  if (contents) {
    const stored = await fileContents({
      filingId: newFilingId(thread.id),
      threadId: thread.id,
      documentId: report.documentId,
      docTitle: doc.map.title ?? doc.title,
      doc: docInput,
      entries: contents.entries,
      createdReport: report.createdReport,
      port,
      now: filer.now,
    });
    await appendFiling(fastify.db, ctx, thread.id, stored, input.owner);
    return { stored, line: putLine(stored.filing), ...created };
  }

  // A title that named the new report is not a part's too.
  const material = prepared!.material;
  const changes = contentChanges(
    docInput,
    { part: input.part, title: report.createdReport ? null : input.title },
    material.answers.map((a) => a.id)
  );
  const stored = await filer.fileNow(request, {
    thread,
    documentId: report.documentId,
    forceSeq: null,
    createdReport: report.createdReport,
    billing,
    content: {
      material,
      ...(changes ? { changes } : {}),
      ...(prepared!.leftOut.length ? { leftOut: prepared!.leftOut } : {}),
      ...(prepared!.unchecked.length ? { unchecked: prepared!.unchecked } : {}),
    },
    ...(input.owner ? { owner: input.owner } : {}),
    ...(input.ask ? { ask: input.ask } : {}),
  });
  // The filing's own notes (it was given what was left out of the content) are in its line.
  return {
    stored,
    line: stored ? putLine(stored.filing) : `${results.nothing_in_content}${left}`,
    ...created,
  };
}

/**
 * Chart a table already in the thread's report (filing/chart.ts plans it; no model, no charge). Nothing is added when
 * the report has no such table or its figures have no source; the line says which. Runs inside the thread's filing
 * queue.
 */
export async function putChart(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  input: { thread: ThreadRow; ask: ChartAsk; openDocumentId: string | null; owner?: TurnOwner }
): Promise<PutOutcome> {
  const ctx = filer.ctxOf(request);
  const { thread } = input;
  const messages = await loadThreadMessages(fastify.db, ctx, thread.id);
  const open = await openReport(fastify, filer, request, thread, messages, input.openDocumentId);
  const documentId = stateOf(messages).state.documentId ?? open;
  const results = RESULTS();
  if (!documentId) return { stored: null, line: results.no_report_to_chart };
  const port = filer.portFor(fastify, request);
  const doc = await port.load(documentId);
  if (!doc.ok) return { stored: null, line: results.document_not_found };
  const made = await fileChart({
    filingId: newFilingId(thread.id),
    threadId: thread.id,
    documentId,
    docTitle: doc.map.title ?? doc.title,
    doc: { json: doc.json, map: doc.map, analystEdited: doc.analystEdited, title: doc.title },
    ask: input.ask,
    port,
    now: filer.now,
  });
  if (!made.stored) return { stored: null, line: made.line };
  await appendFiling(fastify.db, ctx, thread.id, made.stored, input.owner);
  return { stored: made.stored, line: putLine(made.stored.filing) };
}

export type PutInReportTurn = {
  /** The tool as the turn offers it (moe-next/tools.ts `ToolCtx.putInReport`). */
  tool: PutInReport;
  /**
   * After the answer is saved: files it when Moe asked for "this", puts the line of content filed this turn under it,
   * and covers the answer when Moe filed anything this turn, so "add everything" never files it again. Never throws.
   */
  finish(answer: { id: string; sequenceNum: number }, calcs?: TurnCalcs): Promise<void>;
  /** Whether Moe already asked for "this" answer (it is filed at finish, with Moe's own place and title). */
  thisAsked(): boolean;
  /**
   * N5 (re-review of #1401): at the end of the turn, lets go of an answer held by an earlier turn (`held`, the chat's
   * hold as the turn read it; undefined: not read, so read now) that is still held: this turn did not use it, and a
   * hold is for the turn right after the asking one only. A hold this turn made stays for the next. Never throws.
   */
  release(held: HeldAnswer | null | undefined): Promise<void>;
};

/**
 * The analyst asked for this answer in the simpledoc, but Moe wrote it with no tools (the chat at its budget, or the
 * turn out of rounds or time: a forced write never offers put_in_report), and nothing was filed this turn. Walk 11 Nov:
 * "…and put it into the simpledoc" was answered at the chat's budget and never filed. Then code asks for it as Moe's
 * put_in_report "this" would, and it is filed once the answer is saved, as the button would file it (a filing is not
 * research, and is charged as one). Only on the analyst's own ask words (rule:asks.REPORT_WORDS), never on a guess.
 */
export function fileForcedAnswer(input: {
  forcedWrite: boolean;
  filedThisTurn: number;
  /** Moe already asked for "this" earlier in the turn: its own request (place, title) stands. */
  thisAsked: boolean;
  message: string;
  before?: string | undefined;
}): boolean {
  return (
    input.forcedWrite &&
    input.filedThisTurn === 0 &&
    !input.thisAsked &&
    askMatches(input.message, input.before).report !== null
  );
}

/**
 * Where code's filing of an answer written with no tools goes (fileForcedAnswer): Moe cannot be asked back then, so
 * code says it. "new" when the analyst's words ask for a new simpledoc (rule:asks.NEW_SIMPLEDOC), else "open": the
 * chat's own simpledoc, else the one open beside the chat, which is "the simpledoc" the analyst sees. Staging 12 Nov,
 * thread 152cf6dd round 6ef4ad0c: code's call named neither, was refused with the question meant for Moe, and the
 * answer that had been told it was going in was rewritten by the correction round (5¢ → 9¢) to file it.
 */
export function forcedInto(message: string, before?: string): "open" | "new" {
  return asksForNewSimpledoc(message, before) ? "new" : "open";
}

export function putInReportTurn(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  input: {
    threadId: string;
    /** The turn's question: "previous" is the newest answer before it. */
    questionSeq: number;
    /**
     * The turn's round id: its filings are stored hidden once another turn owns the chat (Stop, then send), so none
     * shows under the next question and each keeps its Undo.
     */
    roundId?: string;
    /** The analyst's latest message: logged with every filing, and a new report's title when Moe gives none. */
    message: string;
    /** Moe's own last message: a short yes to it counts as the ask it made (moe-next/asks.ts). */
    before?: string | undefined;
    /** The simple.doc open beside the chat, if any. */
    openDocumentId: string | null;
    /**
     * R10: the document the analyst had open when the doc panel was hidden (a canvas block Moe placed takes its place
     * on screen) and this chat saw it open on its previous turn. Used only to choose where a filing goes, and only when
     * it is a simpledoc of the workspace.
     */
    hiddenDocumentId?: string | null | Promise<string | null>;
    /**
     * Shows a filing's line under the answer it filed (`current`: the answer of this turn, whose id is not known
     * yet).
     */
    emit: (out: { filing: Filing; messageId?: string; current: boolean }) => void;
    /** A line in the turn's steps. */
    step: (text: string) => void;
    /** H4: the turn's one guard, asked right before a filing is written: a stopped turn files nothing. */
    guard?: () => Promise<void>;
    /**
     * The Moe bench's record of a call, told for its own `args`: the ask words the analyst's message held (none is a
     * warning, never a refusal), the kind of ask, a missing thread or answer. Absent: nothing is worked out for it.
     */
    decided?: (args: Record<string, unknown>, d: TraceDecision) => void;
    /**
     * Whether an earlier answer was put in during this turn, in any of its rounds (the first pass and the correction
     * each have their own tool): then "this" answer is the reply about it, and is never filed too.
     */
    filedEarlierAnswer?: () => boolean;
  }
): PutInReportTurn {
  const ctx = filer.ctxOf(request);
  const owner: { owner?: TurnOwner } = input.roundId
    ? { owner: { roundId: input.roundId, lost: "hide" } }
    : {};
  // Everything this turn files is part of the question that asked for it (walk 11 Nov: one Billing row per question,
  // not an Answer row and five "Added to simpledoc" rows): its charges carry the question's ask, as the answer's do.
  const charge = { ask: turnAsk(input.threadId, input.questionSeq) };
  let thread: ThreadRow | null = null;
  let thisAnswer = false;
  /**
   * "this": where it goes (the open document it may join, null: a new one; `startNew`: a new one though the chat has
   * its own) and Moe's title, settled at the call.
   */
  let thisPlace: { open: string | null; title: string | null; startNew?: true; into?: string } = {
    open: input.openDocumentId,
    title: null,
  };
  let filed = false;
  /** This tool put an earlier answer in (the turn's other rounds are asked through `filedEarlierAnswer`). */
  let earlierFiled = false;
  const answerFiledThisTurn = () => earlierFiled || (input.filedEarlierAnswer?.() ?? false);
  /**
   * The simpledoc a filing of this turn started (even when nothing was stored in it: the chat follows it already):
   * Moe's "new" again this turn goes on into it.
   */
  let startedHere: string | null = null;
  const noteStarted = (out: PutOutcome) => {
    if (out.created) startedHere = out.created;
  };
  /** Content filed this turn: its line belongs under this turn's answer, named once the answer is saved. */
  const contentFilings: string[] = [];
  const threadOf = async () => (thread ??= await loadThread(fastify.db, ctx, input.threadId));
  // Every filing Moe makes, with whether the analyst's message held the ask words (never their words): a filing on Moe's
  // judgement alone shows here.
  const logFiled = (stored: StoredFiling, what: string) =>
    fastify.log.info(
      {
        runId: input.threadId,
        filingId: stored.filing.id,
        what,
        entries: stored.filing.entries.length,
        analystChars: input.message.length,
        askWords: askMatches(input.message, input.before).report !== null,
      },
      "moe: filed"
    );

  const decide = (args: Record<string, unknown>, d: Omit<TraceDecision, "matched">) =>
    input.decided?.(args, { ...d, matched: askMatches(input.message, input.before).report });
  /**
   * A call that goes ahead, on the record with the ask words its message held (rule:asks.REPORT_WORDS). None is a
   * warning for the Bench, never a refusal: the analyst asks in their own words ("keep this", "give me the brief as a
   * .docx"), and Moe's judgement decides.
   */
  const goAhead = (args: Record<string, unknown>, why: string) =>
    decide(
      args,
      askMatches(input.message, input.before).report !== null
        ? { guard: "askWords", verdict: "pass", why }
        : { guard: "askWords", verdict: "warn", why: `${why}; no ask words in the message` }
    );

  const tool: PutInReport = async (args, ev) => {
    const ask = putAsk(args);
    if (ask.kind === "wrong") {
      decide(args, { guard: "putAsk", verdict: "refused", why: ask.line });
      return { text: ask.line };
    }
    // Where it goes is settled now, while Moe can still ask the analyst (11 Nov): read inside the thread's queue.
    const place = async (t: ThreadRow, a: { into: PutInto; title: string | null } & PutNamed) =>
      placeOf(fastify, filer, request, {
        thread: t,
        messages: await loadThreadMessages(fastify.db, ctx, t.id),
        open: input.openDocumentId,
        hidden: (await input.hiddenDocumentId) ?? null,
        newAsked: asksForNewSimpledoc(input.message, input.before),
        into: a.into,
        startedHere,
        named: a.named,
        insteadOf: a.insteadOf,
        title: a.title,
      });
    /** Nothing filed: Moe is told which simpledoc to name, or why not a new one. */
    const unplaced = (args: Record<string, unknown>, line: string) => {
      decide(args, { guard: "simpledoc", verdict: "refused", why: line.slice(0, 200) });
      return { text: line };
    };
    if (ask.kind === "this") {
      // One ask, one filing (staging 12 Nov, thread 152cf6dd round 4a35af2c): a turn that put an earlier answer in
      // never files its own reply about it as well.
      if (answerFiledThisTurn()) {
        const line = RESULTS().this_after_answer;
        decide(args, { guard: "turn", verdict: "refused", why: line.slice(0, 200) });
        return { text: line };
      }
      const t = await threadOf();
      if (t) {
        const where = await filer.queue.run(t.id, () => place(t, ask));
        if ("line" in where) return unplaced(args, where.line);
        thisPlace = {
          open: where.open,
          title: ask.title,
          ...(where.startNew ? { startNew: where.startNew } : {}),
          ...(where.into ? { into: where.into } : {}),
        };
      }
      goAhead(args, "answer: this; filed when the answer is saved");
      thisAnswer = true;
      return { text: thisResult(), filed: { as: "this" }, step: STEP_LINES().this };
    }
    const t = await threadOf();
    if (!t) {
      decide(args, {
        guard: "thread",
        verdict: "refused",
        why: "the chat's thread can't be found",
      });
      return { text: RESULTS().no_thread };
    }
    goAhead(args, `ask: ${ask.kind}`);

    if (ask.kind === "chart") {
      const out = await filer.queue.run(t.id, async () => {
        // H4: nothing is filed after Stop.
        await input.guard?.();
        return putChart(fastify, filer, request, {
          thread: t,
          ask: ask.ask,
          openDocumentId: input.openDocumentId,
          ...owner,
        });
      });
      if (out.stored) {
        filed = true;
        contentFilings.push(out.stored.filing.id);
        logFiled(out.stored, "a chart");
        input.emit({ filing: out.stored.filing, current: true });
      }
      return {
        text: out.line,
        step: out.stored ? STEP_LINES().chart : undefined,
        ...(out.stored ? { filed: { as: "chart" as const, filingId: out.stored.filing.id } } : {}),
      };
    }

    if (ask.kind === "content") {
      const out = await filer.queue.run(t.id, async (): Promise<PutOutcome | { line: string }> => {
        const where = await place(t, ask);
        if ("line" in where) return where;
        await input.guard?.();
        return putContent(fastify, filer, request, {
          thread: t,
          content: ask.content,
          title: ask.title,
          part: ask.part,
          ev: ev ?? newEvidence(),
          message: input.message,
          openDocumentId: where.open,
          ...(where.startNew ? { startNew: true } : {}),
          ...(where.into ? { into: where.into } : {}),
          ...owner,
          ...charge,
        });
      });
      if (!("stored" in out)) return unplaced(args, out.line);
      noteStarted(out);
      if (out.stored) {
        filed = true;
        contentFilings.push(out.stored.filing.id);
        logFiled(out.stored, "content");
        input.emit({ filing: out.stored.filing, current: true });
      }
      const step = out.stored?.filing.entries.length ? STEP_LINES().content : undefined;
      return {
        text: out.line,
        step,
        checks: out.stored?.internals.checks,
        ...(out.stored?.filing.entries.length
          ? { filed: { as: "content" as const, filingId: out.stored.filing.id } }
          : {}),
      };
    }

    const back = ask.back;
    type AnswerOut = (PutOutcome & { messageId: string | null }) | { unplaced: string };
    const out = await filer.queue.run(t.id, async (): Promise<AnswerOut> => {
      const messages = await loadThreadMessages(fastify.db, ctx, t.id);
      const rows = messages.map((m) => ({
        role: m.role,
        sequenceNum: m.sequenceNum,
        text: textOf(m),
        asks: m.role === "assistant" && asksBack(m),
      }));
      const found = stateOf(messages);
      // R2b: the call again after the analyst said where it goes files the answer the first call named, never the
      // question Moe asked them in between ("previous" now).
      const held = found.state.heldAnswer;
      const resolved = earlierAnswerSeq(rows, input.questionSeq, back);
      const seq = heldAnswerSeq(rows, held, input.questionSeq, resolved);
      if (seq === null) return { stored: null, line: RESULTS().no_answer, messageId: null };
      // R2b: Moe's own question in the turn that asked the analyst is no answer: filed, the writer would write that it
      // found nothing. Anywhere else an answer that ends on a question is filed (the writer's refusal is caught).
      if (asksInAskingTurn(rows, held, seq))
        return { stored: null, line: RESULTS().only_asks, messageId: null };
      const where = await placeOf(fastify, filer, request, {
        thread: t,
        messages,
        open: input.openDocumentId,
        hidden: (await input.hiddenDocumentId) ?? null,
        newAsked: asksForNewSimpledoc(input.message, input.before),
        into: ask.into,
        startedHere,
        named: ask.named,
        insteadOf: ask.insteadOf,
        title: ask.title,
      });
      if ("line" in where) {
        // Sent back for Moe to ask the analyst: the answer it named is held for the call again (heldAnswerSeq). A
        // stopped turn holds nothing.
        await input.guard?.();
        await holdAnswer(fastify, ctx, t.id, found, { seq, askedAt: input.questionSeq });
        return { unplaced: where.line };
      }
      await input.guard?.();
      const put = await putAnswer(fastify, filer, request, {
        thread: t,
        seq,
        openDocumentId: where.open,
        title: ask.title,
        ...(where.startNew ? { startNew: true } : {}),
        ...(where.into ? { into: where.into } : {}),
        ...owner,
        ...charge,
      });
      // The held answer went in (the call again was redirected to it, or named it): it is held no longer. Not before:
      // a call refused (billing, nothing new) and made again still files it.
      if (held && put.stored && (seq !== resolved || seq === held.seq))
        await holdAnswer(
          fastify,
          ctx,
          t.id,
          stateOf(await loadThreadMessages(fastify.db, ctx, t.id)),
          null
        );
      return { ...put, messageId: messages.find((m) => m.sequenceNum === seq)!.id };
    });
    if ("unplaced" in out) return unplaced(args, out.unplaced);
    noteStarted(out);
    if (out.stored && out.messageId) {
      filed = true;
      if (out.stored.filing.entries.length) earlierFiled = true;
      logFiled(out.stored, "an earlier answer");
      input.emit({ filing: out.stored.filing, messageId: out.messageId, current: false });
    }
    const step = out.stored ? STEP_LINES().answer : undefined;
    return {
      text: out.line,
      step,
      checks: out.stored?.internals.checks,
      ...(out.stored?.filing.entries.length && out.messageId
        ? { filed: { as: "answer" as const, filingId: out.stored.filing.id } }
        : {}),
    };
  };

  const finish = async (answer: { id: string; sequenceNum: number }, calcs?: TurnCalcs) => {
    if (!thisAnswer && !filed) return;
    try {
      const t = await threadOf();
      if (!t) return;
      await filer.queue.run(t.id, async () => {
        // "this" asked before an earlier answer went in, in the same turn: the earlier answer was the ask.
        if (thisAnswer && answerFiledThisTurn())
          fastify.log.info(
            { runId: input.threadId },
            "moe: this answer not filed, the turn put an earlier one in"
          );
        else if (thisAnswer) {
          input.step(STEP_LINES().putting);
          const put = await putAnswer(fastify, filer, request, {
            thread: t,
            seq: answer.sequenceNum,
            openDocumentId: thisPlace.open,
            title: thisPlace.title,
            // A new simpledoc this turn already started (content, an earlier answer) is the one "new" meant.
            ...(thisPlace.startNew && !startedHere ? { startNew: true } : {}),
            ...(thisPlace.into ? { into: thisPlace.into } : {}),
            ...charge,
            // Its calculations: the run summary that keeps them is saved after this filing.
            ...(calcs ? { turnCalcs: calcs } : {}),
          });
          if (put.stored) {
            logFiled(put.stored, "this answer");
            input.emit({ filing: put.stored.filing, messageId: answer.id, current: true });
          }
        }
        // Content filed during the turn was stored before its answer: it names the answer, so a reload shows its
        // line there.
        for (const id of contentFilings) {
          const found = await findFiling(fastify.db, ctx, id);
          if (found)
            await updateFiling(fastify.db, ctx, found.messageId, {
              ...found.stored,
              filing: { ...found.stored.filing, forMessageId: answer.id },
            });
        }
        // Covered whatever came of it: the answer was put in, or it was about putting another one in.
        await filer.coverThrough(request, t.id, answer.sequenceNum);
      });
    } catch (err) {
      fastify.log.warn(
        { err, runId: input.threadId },
        "moe: put_in_report after the answer failed"
      );
    }
  };

  const release = async (seen: HeldAnswer | null | undefined) => {
    if (seen === null || (seen && seen.askedAt >= input.questionSeq)) return;
    try {
      const t = await threadOf();
      if (!t) return;
      await filer.queue.run(t.id, async () => {
        const found = stateOf(await loadThreadMessages(fastify.db, ctx, t.id));
        const held = found.state.heldAnswer;
        if (held && held.askedAt < input.questionSeq)
          await holdAnswer(fastify, ctx, t.id, found, null);
      });
    } catch (err) {
      fastify.log.warn({ err, runId: input.threadId }, "moe: could not let go of the held answer");
    }
  };

  return { tool, finish, thisAsked: () => thisAnswer, release };
}
