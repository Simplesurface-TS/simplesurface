/**
 * The briefing, gathered (LEAD-CONTRACT.md §1). Reads what the server knows — the workspace's files, which of them
 * Moe read in this chat, the thread's report and state, the canvas — and joins it with the facts only the web knows
 * (the run request's `workspace`: open tabs, the document panel, the canvas). moe-next/briefing.ts formats it.
 *
 * Used by the run (orchestrator.ts, the second block of the system prompt) and by the filing (file.ts, the lead's
 * input). A few small reads, no model call.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { CanvasBlock } from "@simplesurface/shared";
import { and, desc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { canvasStates, documents, fileJobs, moeSources } from "../../db/schema.js";
import { briefingLine, type FileOutcome } from "../../file-maker/outcome.js";
import { withRLS } from "../../db/with-rls.js";
import { documentUrl } from "../../moe-next/evidence.js";
import { cardFacts, deckMaxNow, designCheckFor } from "./artefact-read.js";
import { answerNumbers, researchAnswers, textOf } from "../../moe-next/update/material.js";
import { headingOf } from "../../document-agents/deck-material.js";
import {
  EARLIER_REPORTS_SHOWN,
  kindWord,
  simplesheetKind,
  reportFacts,
  reportIsEmpty,
  type BriefingAnswer,
  type BriefingCard,
  type BriefingFile,
  type BriefingImage,
  type BriefingFileJob,
  type BriefingInput,
  type BriefingOpenOffer,
  type ReportFacts,
} from "../../moe-next/briefing.js";
import type { DocInput } from "../../moe-next/update/engine.js";
import type { RunPersistContext } from "./persistence.js";
import { inProcessDocPort } from "./update-doc-port.js";
import { filingsOf, stateOf, type FoundFiling, type StoredFacts } from "./file-store.js";
import type { ThreadMessageRow } from "./update-store.js";
import { defineNumber, defineTable, fill } from "../../moe-content/store.js";
import { collabEnabled } from "../../moe-content/collab.js";
import { readRoom } from "../../lib/collab/room.js";
import { authorOf, isColleagueBlock } from "../../moe-next/room.js";
import { canvasIsOpen } from "../../moe-next/canvas.js";
import { listSavedSources } from "./saved-sources.js";
import { signOffFor } from "../../lib/file-jobs.js";

/** FILES lists up to 20; a few more are read so the briefing can say how many it left out. */
const FILES_READ = 50;
const CANVAS_TITLES = 8;
/** The newest file jobs of the chat the briefing names. */
const FILE_JOBS_SHOWN = 4;
/** The chat's open (not started) file offers the briefing names: the newest offer's, when it is still open. */
const OPEN_OFFERS_SHOWN = 3;
// content/quickwins: how much the briefing reads are settings, read once per gather.
const filesRead = defineNumber("setting:briefing.files_read", FILES_READ);
const canvasTitlesRead = defineNumber("setting:briefing.canvas_titles_read", CANVAS_TITLES);
const fileJobsShown = defineNumber("setting:briefing.file_jobs_shown", FILE_JOBS_SHOWN);
const openOffersShown = defineNumber("setting:briefing.open_offers_shown", OPEN_OFFERS_SHOWN);

/**
 * A file job's status in the briefing's words (content/quickwins): one word per status, and the line they make, with
 * what the job made or why it ended in brackets when there is one.
 */
const jobStatus = defineTable("prompt:briefing.JOB_STATUS", {
  running: "being made now",
  done: "made",
  failed: "not made",
  stopped: "stopped",
  line: "{{status}}.",
  line_extra: "{{status}} ({{extra}}).",
});
// content/quickwins: the kind words are one list (moe-next/briefing.ts prompt:briefing.KIND_WORDS, `jobs.*`).

/** One file job as the briefing names it: what happened, in code's words from the stored outcome. */
export function fileJobLine(row: {
  id: string;
  format: string;
  status: string;
  detail: unknown;
  resultDocumentId?: string | null;
}): BriefingFileJob {
  const d = (row.detail ?? {}) as {
    title?: string;
    result?: FileOutcome | null;
    endedNote?: string | null;
    units?: string | null;
    edited?: { line?: string; unchanged?: true } | null;
    answers?: Record<string, string>;
  };
  const status =
    (["running", "done", "failed", "stopped"] as const).find((s) => s === row.status) ?? "failed";
  const w = jobStatus();
  // A change whose every part was declined made nothing (its line says why), so Moe never reads it as made.
  const words = status === "done" && d.edited?.unchanged ? w.failed : w[status];
  // A change to slides made earlier (decks S4): what changed, once the file holds it; while it runs, only "running".
  const extra =
    status === "done" ? (d.edited?.line ?? d.units) : status === "running" ? null : d.endedNote;
  const line = d.result
    ? status === "running"
      ? fill(w.line, { status: w.running })
      : briefingLine(d.result, { provenance: false })
    : extra
      ? fill(w.line_extra, { status: words, extra })
      : fill(w.line, { status: words });
  // The design check's line (C6), after the job's line and never cut; none on a job from before it.
  const design = designCheckFor(row.detail).line;
  // A made simplesheet's sourcing, per figure: said apart from the line, so the line's cut never reaches it.
  const sourcing =
    status !== "running" && d.result?.provenance && d.result.outcome !== "failed"
      ? d.result.provenance
      : null;
  return {
    id: row.id,
    ...(row.resultDocumentId ? { fileId: row.resultDocumentId } : {}),
    // A model built as a simplesheet is named one, so Moe tells it from a workbook of the same subject (walk 18 Nov).
    kind: d.answers?.sheet === "simplesheet" ? simplesheetKind() : kindWord("jobs", row.format),
    format: row.format,
    title: d.title || "Untitled",
    status,
    line,
    ...(design ? { design } : {}),
    ...(sourcing ? { sourcing } : {}),
  };
}
/**
 * One open offer as the briefing names it: a change card also names the deck it changes, and the card's contents (its
 * rows and their flags, or its changes, what holds Make back) come with it (C2), read as the card read does.
 */
export function openOfferLine(
  row: {
    id: string;
    format: string;
    detail: unknown;
  },
  deckMax: number | null = deckMaxNow()
): BriefingOpenOffer {
  const d = (row.detail ?? {}) as {
    documentTitle?: string;
    hints?: { firstOutline?: unknown; edit?: unknown } | null;
  };
  const c = cardFacts(row.detail, deckMax);
  // A new deck's first outline, before research (S6): its card says the researching turn brings it back (28 Nov).
  const first = d.hints?.firstOutline === true && !d.hints.edit && !!c.rows?.length;
  const card: BriefingCard = {
    ...(c.rows?.length
      ? {
          rows: c.rows.map((r) => ({
            title: r.title,
            flag: r.flag ?? null,
            ...(r.typed ? { typed: true as const } : {}),
          })),
        }
      : {}),
    // 28 Nov: who the card is for, and whether the analyst set it; their own one sentence.
    ...(c.reader && c.rows?.length
      ? { reader: { who: c.reader, ...(c.readerTheirs ? { theirs: true as const } : {}) } }
      : {}),
    ...(c.added && c.rows?.length ? { added: c.added } : {}),
    ...(c.thesisTheirs ? { thesisTheirs: c.thesisTheirs } : {}),
    ...(c.changes?.length ? { changes: c.changes } : {}),
    ...(c.newTitle ? { newTitle: c.newTitle } : {}),
    ...(c.blocked ? { blocked: c.blocked } : {}),
    // Every deck's card carries its cap now (live 23 Nov); Moe is told Make waits only where it does: a deck of
    // SIGN_OFF_SLIDES or more, which the analyst must OK first.
    ...(c.signOff && signOffFor(c.signOff.slides) ? { signOff: c.signOff } : {}),
    ...(c.edited ? { edited: true } : {}),
    ...(first ? { first: true as const } : {}),
  };
  return {
    id: row.id,
    kind: kindWord("jobs", row.format),
    format: row.format,
    title: d.documentTitle || "Untitled",
    ...(c.deck ? { fileId: c.deck } : {}),
    ...(Object.keys(card).length ? { card } : {}),
  };
}

/**
 * THREAD's answers, by the one numbering (update/material.ts researchAnswers): each with its first heading (as the
 * outline card names it, deck-material.ts headingOf), else the question it answered.
 */
export function answerList(messages: ThreadMessageRow[]): BriefingAnswer[] {
  return researchAnswers(messages).map(({ m, question }, i) => ({
    n: i + 1,
    label: (headingOf(String(i + 1), textOf(m)) ?? question ?? "").replace(/\s+/g, " ").trim(),
  }));
}
/** Where a workspace file Moe read sits among the session's sources (evidence.ts documentUrl). */
const DOCUMENT_URL_PREFIX = documentUrl("");

type CanvasBlockRow = {
  type?: unknown;
  data?: { title?: unknown; label?: unknown; name?: unknown; type?: unknown; imageId?: unknown };
};

/**
 * The pictures Moe drew in this chat, oldest first, each with the answer it came in and whether the canvas holds it
 * now (an image block with its id), else what the drawing said (H3). A picture is pointed to by its id.
 */
export function chatImages(
  messages: readonly {
    role: string;
    segments: readonly { type: string; [k: string]: unknown }[];
  }[],
  blocks: readonly CanvasBlockRow[] | null
): BriefingImage[] {
  const onBoard = new Set(
    (blocks ?? []).flatMap((b) => (typeof b.data?.imageId === "string" ? [b.data.imageId] : []))
  );
  const out: BriefingImage[] = [];
  // The one numbering (update/material.ts answerNumbers): a picture is in the answer its message is. A turn that ended
  // before its answer has no number; its pictures take the number that answer would have had.
  const numbers = answerNumbers(messages as Parameters<typeof answerNumbers>[0]);
  let seen = 0;
  messages.forEach((m, i) => {
    const n = numbers.get(i);
    if (n !== undefined) seen = n;
    if (m.role !== "assistant") return;
    const images = m.segments.filter(
      (s) => s.type === "image" && typeof s.imageId === "string"
    ) as unknown as { imageId: string; alt?: unknown; onCanvas?: unknown }[];
    const turn = n ?? seen + 1;
    for (const s of images)
      out.push({
        id: s.imageId,
        alt: typeof s.alt === "string" ? s.alt : "",
        onCanvas: blocks ? onBoard.has(s.imageId) : s.onCanvas === true,
        turn,
      });
  });
  return out;
}

/**
 * The simpledocs this chat filed into before the one it files into now (`current`), newest first, at most
 * EARLIER_REPORTS_SHOWN: those a filing wrote into or started (put_in_report "new" moves the chat to a new one, 11 Nov).
 */
function earlierReportIds(filings: FoundFiling[], current: string | null): string[] {
  const out: string[] = [];
  for (let i = filings.length - 1; i >= 0 && out.length < EARLIER_REPORTS_SHOWN; i--) {
    const f = filings[i]!.stored.filing;
    if (!f.documentId || f.documentId === current || out.includes(f.documentId)) continue;
    if (f.createdReport || f.entries.length) out.push(f.documentId);
  }
  return out;
}

export async function gatherBriefing(
  fastify: FastifyInstance,
  request: FastifyRequest,
  input: {
    workspaceId: string;
    /** The thread (Moe run) id; its messages are `messages`. */
    threadId: string;
    messages: ThreadMessageRow[];
    /** The facts the app sent with this question (run) or with the newest one (filing). */
    facts: StoredFacts | null;
    /** The facts sent with the question before, for "opened since the last question". */
    previousFacts?: StoredFacts | null;
    /** The report, when the caller has already loaded it (the filing has). */
    report?: { documentId: string; doc: DocInput } | null;
    /**
     * The canvas as the turn read it (H3: moe-next/situation.ts reads it once for the whole turn). Absent: the
     * briefing reads the saved canvas itself (the filing).
     */
    canvasBlocks?: Promise<readonly CanvasBlockRow[] | null>;
    /**
     * K8: read the room (the people and the check-outs) for a chat turn. Only with collaboration on and two or more
     * people in the workspace does the briefing get it; the filing never asks.
     */
    room?: boolean;
    /** f-sr6: list the workspace's saved sources (a chat turn). The filing never asks. */
    savedSources?: boolean;
  }
): Promise<BriefingInput> {
  const ctx: RunPersistContext = {
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
  };
  const { state } = stateOf(input.messages);
  const allFilings = filingsOf(input.messages);
  const earlierIds = earlierReportIds(allFilings, state.documentId);
  const lim = {
    files: filesRead(),
    titles: canvasTitlesRead(),
    jobs: fileJobsShown(),
    offers: openOffersShown(),
  };
  const [docs, read, canvas, jobs, offers, earlierDocs] = await withRLS(
    fastify.db,
    ctx,
    async (tx) =>
      [
        await tx
          .select({
            id: documents.id,
            title: documents.title,
            format: documents.format,
            createdAt: documents.createdAt,
          })
          .from(documents)
          .where(and(eq(documents.workspaceId, input.workspaceId), isNull(documents.deletedAt)))
          .orderBy(desc(documents.createdAt))
          .limit(lim.files),
        await tx
          .select({ url: moeSources.url })
          .from(moeSources)
          .where(
            and(
              eq(moeSources.sessionId, input.threadId),
              like(moeSources.url, `${DOCUMENT_URL_PREFIX}%`)
            )
          ),
        input.canvasBlocks
          ? null
          : await tx
              .select({ blocks: canvasStates.blocks })
              .from(canvasStates)
              // K4 — the asker's own canvas (one per person).
              .where(
                and(
                  eq(canvasStates.workspaceId, input.workspaceId),
                  eq(canvasStates.userId, ctx.userId)
                )
              )
              .limit(1),
        await tx
          .select({
            id: fileJobs.id,
            format: fileJobs.format,
            status: fileJobs.status,
            detail: fileJobs.detail,
            resultDocumentId: fileJobs.resultDocumentId,
          })
          .from(fileJobs)
          .where(and(eq(fileJobs.threadId, input.threadId), eq(fileJobs.kind, "job")))
          .orderBy(desc(fileJobs.createdAt))
          .limit(lim.jobs),
        await tx
          .select({ id: fileJobs.id, format: fileJobs.format, detail: fileJobs.detail })
          .from(fileJobs)
          .where(
            and(
              eq(fileJobs.threadId, input.threadId),
              eq(fileJobs.kind, "offer"),
              eq(fileJobs.status, "open"),
              // A newer offer replaces an older one: the chat shows only the newest (moe-prompt.tsx lastOfferAt), so
              // Moe is never told of an offer whose button is gone (launch blocker A-2).
              sql`NOT EXISTS (SELECT 1 FROM file_jobs newer WHERE newer.thread_id = ${fileJobs.threadId} AND newer.kind = 'offer' AND newer.created_at > ${fileJobs.createdAt})`
            )
          )
          .orderBy(desc(fileJobs.createdAt))
          .limit(lim.offers),
        // The chat's earlier simpledocs, by their names now (one that was deleted is left out).
        earlierIds.length
          ? await tx
              .select({ id: documents.id, title: documents.title })
              .from(documents)
              .where(
                and(
                  inArray(documents.id, earlierIds),
                  eq(documents.workspaceId, input.workspaceId),
                  isNull(documents.deletedAt)
                )
              )
          : [],
      ] as const
  );
  // Best effort: without them the briefing has no SAVED SOURCES block, and the turn reads as before.
  const savedSources = input.savedSources
    ? await listSavedSources(fastify.db, ctx, input.workspaceId).catch((err: unknown) => {
        request.log.warn({ err }, "moe: could not read the workspace's saved sources");
        return null;
      })
    : null;
  const readIds = new Set(read.map((r) => r.url.slice(DOCUMENT_URL_PREFIX.length)));
  const files: BriefingFile[] = docs.map((d) => ({
    documentId: d.id,
    name: d.title,
    format: d.format,
    addedAt: d.createdAt,
    readByMoe: readIds.has(d.id),
  }));

  // The chat's report, else the simple.doc open beside the chat: the one Add to report and put_in_report file into
  // (file-store.ts fileTarget), so Moe answers "the report" from it before anything has been added.
  let report: ReportFacts | null = null;
  let reportIsOpenDoc = false;
  const openId = input.facts?.docPanelOpen ? input.facts.activeDocumentId : null;
  const openDoc = docs.find((d) => d.id === openId && d.format === "simpledoc");
  const reportId = state.documentId ?? openDoc?.id ?? null;
  // The filing passes the report it writes into, empty or not; the turn's own briefing treats an empty report as none
  // (reportIsEmpty), so neither Moe, the start line nor the check reads a titled empty report as one.
  if (input.report) report = reportFacts(input.report.documentId, input.report.doc);
  else if (reportId) {
    const loaded = await inProcessDocPort(fastify, request).load(reportId);
    if (loaded.ok && loaded.workspaceId === input.workspaceId) {
      const facts = reportFacts(reportId, loaded);
      if (!reportIsEmpty(facts)) {
        report = facts;
        reportIsOpenDoc = !state.documentId;
      }
    }
  }

  // The newest filing that wrote something, for "Last added to" and whether the report was opened since: into the
  // chat's simpledoc now, never an earlier one this chat filed into (11 Nov).
  const intoNow = state.documentId
    ? allFilings.filter((f) => f.stored.filing.documentId === state.documentId)
    : allFilings;
  const filings = intoNow.filter((f) => !f.stored.filing.undone && f.stored.filing.entries.length);
  const lastFiling = filings[filings.length - 1]?.stored.filing ?? null;
  const takenBack = intoNow.filter(
    (f) => f.stored.filing.undone && f.stored.filing.entries.length
  ).length;
  const titleOf = new Map(earlierDocs.map((d) => [d.id, d.title]));
  const earlierReports = earlierIds.flatMap((id) =>
    titleOf.has(id) ? [{ documentId: id, title: titleOf.get(id)! }] : []
  );
  const newest = allFilings.at(-1)?.stored.filing ?? null;
  const pending =
    newest?.question && !newest.question.answer
      ? newest.question.text
      : newest?.offPlan && !newest.offPlan.answer
        ? newest.offPlan.text
        : null;

  const given = input.canvasBlocks ? await input.canvasBlocks : null;
  const blocks = (
    input.canvasBlocks ? (given ?? []) : Array.isArray(canvas?.[0]?.blocks) ? canvas[0]!.blocks : []
  ) as CanvasBlockRow[];
  const images = chatImages(input.messages, input.canvasBlocks && !given ? null : blocks);
  const titles = blocks
    .map((b) => b.data?.title ?? b.data?.label ?? b.data?.name)
    .filter((t): t is string => typeof t === "string" && !!t.trim())
    .slice(-lim.titles)
    .reverse();

  // K8: who else is here and what is checked out. Best effort: without it the turn reads as a workspace of one.
  const room =
    input.room && collabEnabled() === 1
      ? await withRLS(fastify.db, ctx, (tx) =>
          readRoom(tx, {
            workspaceId: input.workspaceId,
            userId: ctx.userId,
            authors: (blocks as Pick<CanvasBlock, "author" | "ask">[])
              .filter((b) => isColleagueBlock(b, ctx.userId))
              .map(authorOf),
          })
        ).catch((err: unknown) => {
          request.log.warn({ err }, "moe: could not read who is in the workspace");
          return null;
        })
      : null;

  const facts = input.facts;
  const answers = answerList(input.messages);
  return {
    files,
    ...(savedSources ? { savedSources } : {}),
    ...(jobs.length ? { filesMade: jobs.map(fileJobLine) } : {}),
    ...(offers.length ? { openOffers: offers.map((o) => openOfferLine(o)) } : {}),
    report,
    ...(reportIsOpenDoc ? { reportIsOpenDoc } : {}),
    ...(earlierReports.length ? { earlierReports } : {}),
    ...(takenBack ? { takenBack } : {}),
    lastAddedTo: lastFiling?.entries.at(-1)?.where ?? null,
    lastFiledAt: lastFiling?.createdAt ?? null,
    attention: facts
      ? {
          activeDocumentId: facts.activeDocumentId,
          docPanelOpen: facts.docPanelOpen,
          openTabs: facts.openTabs,
          previousOpenTabIds: input.previousFacts
            ? input.previousFacts.openTabs.map((t) => t.documentId)
            : null,
        }
      : null,
    canvas: { open: canvasIsOpen(facts), blockCount: blocks.length, titles },
    ...(images.length ? { images } : {}),
    ...(room ? { room } : {}),
    thread: {
      exploring: state.exploring,
      answers: answers.length,
      answerList: answers,
      nudges: state.nudges,
      questionPending: pending,
    },
  };
}
