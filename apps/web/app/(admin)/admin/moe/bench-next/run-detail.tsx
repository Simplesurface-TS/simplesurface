"use client";

/**
 * One run on Check a run (B4): what was asked, the content it ran on, what the analyst saw (the reply as saved on the
 * chat, with any file offer and its Start button), the file it made (real slide pictures for a deck; a card for Word
 * and Excel), and for a filing turn each part before and after, with a link to the simpledoc.
 *
 * Everything is read once per run, never on a timer: the reply through the ordinary workspace routes (the bench made
 * the workspace as you, so another admin's bench chat can't be read here: the trace still has it), the filings through
 * the chat read, the file through the job routes. Slide pictures come from the file the job produced
 * (…/jobs/:jobId/thumbnails); when the server can't draw them, the job's laid-out pages are drawn instead.
 */

import { useEffect, useMemo, useState } from "react";
import type { BenchJobThumbnailsResponse } from "@simplesurface/shared";

import { splitImageSegments } from "@/lib/message-segments";
import { fetchSessionDetail } from "@/lib/sessions-api";
import { fetchSessionSources, type SessionSource } from "@/lib/sources-api";
import {
  apiGetFileJob,
  apiGetSlidesPreview,
  type FileJob,
  type SlidePreviewPage,
} from "@/lib/api-files";
import { ChatImages } from "@/components/moe/images/chat-images";
import { errorLine, getBenchChat } from "@/lib/moe-bench/bench-api";
import {
  getBenchJobThumbnails,
  partLines,
  unavailableMode,
  useFilingDoc,
} from "@/lib/moe-bench/docs-api";
import { DownloadButton, SlidePage } from "@/lib/moe-bench/job-output";
import { OfferRow } from "@/lib/moe-bench/offer-row";
import {
  BenchMarkdown,
  offerIdsOf,
  segmentsToMarkdown,
  type ThreadSegment,
} from "@/lib/moe-bench/thread";
import { caps, edTitle, linkClass } from "./bench-next-ui";
import { TurnPanels } from "./turn-panels";
import type { Run, RunTone } from "./types";

const DETAIL_COPY = {
  asked: "What was asked",
  saw: "What the analyst saw",
  reading: "Reading the reply…",
  noReply: "No reply was saved for this run.",
  replyUnread:
    "The reply could not be read here (a bench workspace can be read only by the admin who made it). The trace has it.",
  running: "Still running. The reply shows here when it ends.",
  onDrafts: (n: number) => `Ran on your drafts: ${n} ${n === 1 ? "key" : "keys"}`,
  onLive: "Ran on live content",
  ignored:
    "Asked to run on your drafts, but the server ran it on live content. Drafts apply only for a platform admin, in a workspace named “bench …”.",
  noContent: "The record does not say which content it ran on.",
  slides: (n: number) => `${n} ${n === 1 ? "slide" : "slides"}`,
  ready: "ready",
  open: "Open",
  previewBusy: "The slide pictures are busy being drawn for someone else. Try again in a moment.",
  tryAgain: "Try again",
  layoutNote: "Drawn from the job's laid-out pages (no picture of the file on this server).",
  deleted: "This file was deleted.",
  filed: "Filed into the simpledoc",
  openDoc: "Open the simpledoc",
  partTitle: (number: string, title: string) => `${number ? `${number}. ` : ""}${title}`,
  before: "Before",
  after: "After",
  notThere: "(not in the simpledoc)",
  noParts:
    "This filing's record keeps no parts before and after (filed before the Bench kept them, or it wrote nothing).",
} as const;

const TONE_CLASS: Record<RunTone, string> = {
  ok: "font-semibold text-[var(--bn-ok-ink)]",
  bad: "font-semibold text-[var(--bn-bad-ink)]",
  ask: "font-semibold text-ink-dark",
};

export const toneClass = (t: RunTone) => TONE_CLASS[t];

type Reply =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      segments: ThreadSegment[][];
      sources: SessionSource[];
      newestOffer: string | null;
    };

/** The run's saved answer: the assistant messages of its round, read once (again when it stops running). */
function useReply(run: Run): Reply {
  const [state, setState] = useState<{ key: string; v: Reply } | null>(null);
  const key = `${run.id}:${run.running ? "r" : "d"}`;
  useEffect(() => {
    let alive = true;
    Promise.all([
      fetchSessionDetail(run.workspaceId, run.runId),
      fetchSessionSources(run.workspaceId, run.runId).catch(() => [] as SessionSource[]),
    ])
      .then(([detail, sources]) => {
        if (!alive) return;
        const msgs = [...detail.messages].sort((a, b) => a.sequence_num - b.sequence_num);
        const segs = (m: (typeof msgs)[number]) =>
          (Array.isArray(m.segments) ? m.segments : []) as ThreadSegment[];
        const mine = msgs.filter((m) => m.role === "assistant" && m.round_id === run.id).map(segs);
        // Only the thread's newest offer can start, as in the chat.
        const newestOffer = msgs.flatMap((m) => offerIdsOf(segs(m))).pop() ?? null;
        setState({ key, v: { status: "ready", segments: mine, sources, newestOffer } });
      })
      .catch(() => alive && setState({ key, v: { status: "error" } }));
    return () => {
      alive = false;
    };
  }, [key, run.id, run.runId, run.workspaceId]);
  return state?.key === key ? state.v : { status: "loading" };
}

function ReplyView({ run, onFileSettled }: { run: Run; onFileSettled: () => void }) {
  const reply = useReply(run);
  if (reply.status === "loading")
    return <p className="m-0 text-ink-medium">{DETAIL_COPY.reading}</p>;
  if (reply.status === "error")
    return <p className="m-0 text-ink-medium">{DETAIL_COPY.replyUnread}</p>;
  if (!reply.segments.length)
    return (
      <p className="m-0 text-ink-medium">
        {run.running ? DETAIL_COPY.running : DETAIL_COPY.noReply}
      </p>
    );
  return (
    <>
      {reply.segments.map((segments, i) => {
        const markdown = segmentsToMarkdown(segments, reply.sources);
        const { images } = splitImageSegments(segments);
        return (
          <div key={i} className={i ? "mt-2.5" : ""}>
            {markdown ? <BenchMarkdown>{markdown}</BenchMarkdown> : null}
            <ChatImages images={images} />
            {offerIdsOf(segments).map((id) => (
              <OfferRow
                key={id}
                offerId={id}
                startable={id === reply.newestOffer}
                onSettled={onFileSettled}
              />
            ))}
          </div>
        );
      })}
    </>
  );
}

type Deck =
  | { kind: "loading" }
  | { kind: "thumbs"; res: BenchJobThumbnailsResponse }
  | { kind: "pages"; res: BenchJobThumbnailsResponse; pages: SlidePreviewPage[] }
  | { kind: "none"; res: BenchJobThumbnailsResponse | null; message: string | null };

/** A deck's slide pictures, read once per job (a retry asks again): the file's, else the job's laid-out pages. */
function useDeck(jobId: string | null, attempt: number): Deck {
  const [state, setState] = useState<{ key: string; v: Deck } | null>(null);
  const key = `${jobId}:${attempt}`;
  useEffect(() => {
    if (!jobId) return;
    let alive = true;
    const set = (v: Deck) => alive && setState({ key, v });
    getBenchJobThumbnails(jobId)
      .then(async (res) => {
        if (res.available && res.slides.length) return set({ kind: "thumbs", res });
        if (unavailableMode(res) === "layout") {
          try {
            return set({ kind: "pages", res, pages: await apiGetSlidesPreview(jobId) });
          } catch {
            // Fall through to the server's line.
          }
        }
        set({ kind: "none", res, message: res.message ?? null });
      })
      .catch((err: unknown) =>
        set({ kind: "none", res: null, message: errorLine(err, "Could not load the slides.") })
      );
    return () => {
      alive = false;
    };
  }, [jobId, key]);
  return state?.key === key ? state.v : { kind: "loading" };
}

const THUMB_W = 300;

function FileCard({ run, job }: { run: Run; job: FileJob }) {
  const isDeck = job.format === "pptx";
  const [attempt, setAttempt] = useState(0);
  const deck = useDeck(isDeck && job.status === "done" ? job.id : null, attempt);
  const res = deck.kind === "loading" ? null : deck.res;
  const deleted = res?.reason === "deleted";
  const documentId = job.documentId ?? res?.documentId ?? null;
  const fileName = job.fileName ?? res?.fileName ?? `${job.id}.${job.format}`;
  const count =
    deck.kind === "thumbs"
      ? deck.res.slides.length
      : deck.kind === "pages"
        ? deck.pages.length
        : (job.counts?.made ?? null);
  return (
    <div data-testid="run-file">
      {isDeck && deck.kind === "thumbs" ? (
        <ul
          aria-label="Slides"
          className="m-0 mt-2.5 grid max-w-[640px] list-none grid-cols-2 gap-2.5 p-0"
        >
          {deck.res.slides.map((s) => (
            <li key={s.n}>
              {/* A data: URL from the API: next/image has nothing to optimise. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={s.png}
                alt={`Slide ${s.n}`}
                width={THUMB_W}
                height={Math.round((THUMB_W * 9) / 16)}
                className="block h-auto w-full rounded-md border border-paper-parchment bg-white"
              />
            </li>
          ))}
        </ul>
      ) : isDeck && deck.kind === "pages" ? (
        <>
          <ul
            aria-label="Slides"
            className="m-0 mt-2.5 grid max-w-[640px] list-none grid-cols-2 gap-2.5 p-0"
          >
            {deck.pages.map((p) => (
              <li key={p.page}>
                <SlidePage page={p} width={THUMB_W} />
              </li>
            ))}
          </ul>
          <p className="m-0 mt-1 text-[12px] text-ink-medium">{DETAIL_COPY.layoutNote}</p>
        </>
      ) : isDeck && deck.kind === "none" && res?.reason === "busy" ? (
        <p className="m-0 mt-2.5 text-[12px] text-ink-medium">
          {DETAIL_COPY.previewBusy}{" "}
          <button type="button" className={linkClass} onClick={() => setAttempt((n) => n + 1)}>
            {DETAIL_COPY.tryAgain}
          </button>
        </p>
      ) : isDeck && deck.kind === "none" && deck.message ? (
        <p className="m-0 mt-2.5 text-[12px] text-ink-medium">
          {deleted ? DETAIL_COPY.deleted : deck.message}
        </p>
      ) : null}
      <div className="mt-2.5 flex flex-wrap items-center gap-3 rounded-lg border border-paper-parchment bg-paper-white px-3 py-2.5">
        <span className="font-semibold">{fileName}</span>
        <span className="text-[12px] text-ink-medium">
          {[
            isDeck && count !== null ? DETAIL_COPY.slides(count) : job.units,
            job.status === "done" ? DETAIL_COPY.ready : job.endedNote || job.status,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span className="flex-1" />
        {documentId && job.status === "done" && !deleted ? (
          <>
            <a
              href={`/workspace/${encodeURIComponent(run.workspaceId)}?doc=${encodeURIComponent(documentId)}`}
              target="_blank"
              rel="noreferrer"
              className={linkClass}
            >
              {DETAIL_COPY.open}
            </a>
            <DownloadButton
              workspaceId={run.workspaceId}
              documentId={documentId}
              fileName={fileName}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

/** The file the run's offer made: its job, read once (again when the screen says it settled). */
function useJob(jobId: string | null, version: number): FileJob | null {
  const [job, setJob] = useState<{ key: string; job: FileJob } | null>(null);
  const key = `${jobId}:${version}`;
  useEffect(() => {
    if (!jobId) return;
    let alive = true;
    apiGetFileJob(jobId)
      .then((j) => alive && setJob({ key, job: j }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [jobId, key]);
  return job?.key === key ? job.job : null;
}

/** The filings this run's round made (their `fil-…` ids), from the chat read. */
function useFilings(run: Run): string[] | null {
  const [ids, setIds] = useState<{ id: string; filings: string[] } | null>(null);
  useEffect(() => {
    if (run.filed <= 0) return;
    let alive = true;
    getBenchChat(run.runId)
      .then((chat) => {
        const filings = [
          ...new Set(
            chat.records
              .filter((r) => r.scope === "filing" && r.forRoundId === run.id && r.jobId)
              .map((r) => r.jobId!)
          ),
        ];
        if (alive) setIds({ id: run.id, filings });
      })
      .catch(() => alive && setIds({ id: run.id, filings: [] }));
    return () => {
      alive = false;
    };
  }, [run.id, run.runId, run.filed]);
  return ids?.id === run.id ? ids.filings : null;
}

const ADD = "bg-accent-amber/16 shadow-[inset_3px_0_0_var(--color-accent-amber-muted)]";
const DEL = "bg-[var(--bn-bad-tint)] text-[var(--bn-bad-ink)] line-through";

function FilingParts({ filingId, workspaceId }: { filingId: string; workspaceId: string }) {
  const doc = useFilingDoc(filingId);
  const parts = useMemo(
    () =>
      doc.status === "ready" ? doc.value.snapshot.parts.map((p) => ({ p, ...partLines(p) })) : [],
    [doc]
  );
  if (doc.status === "loading" || doc.status === "idle")
    return <p className="m-0 text-[12px] text-ink-medium">{DETAIL_COPY.reading}</p>;
  if (doc.status === "missing")
    return <p className="m-0 text-[12px] text-ink-medium">{DETAIL_COPY.noParts}</p>;
  if (doc.status === "error")
    return <p className="m-0 text-[12px] text-[var(--bn-bad-ink)]">{doc.message}</p>;
  const documentId = doc.value.snapshot.documentId;
  const side = (title: string, lines: ReturnType<typeof partLines>["before"], empty: boolean) => (
    <div className="min-w-0 rounded-md border border-paper-sand bg-[var(--bn-field)]">
      <div className={`border-b border-paper-sand px-2.5 py-1 ${caps}`}>{title}</div>
      {empty ? (
        <p className="m-0 px-2.5 py-1.5 text-[12px] text-ink-medium">{DETAIL_COPY.notThere}</p>
      ) : (
        <ol className="m-0 list-none p-0 text-[12px] leading-[18px]">
          {lines.map((l) => (
            <li
              key={l.n}
              data-mark={l.mark}
              className={`px-2.5 py-0.5 whitespace-pre-wrap break-words ${l.mark === "add" ? ADD : l.mark === "del" ? DEL : ""}`}
            >
              {l.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
  return (
    <div className="flex flex-col gap-2.5">
      {parts.map(({ p, before, after }) => (
        <div key={p.sid} data-testid="filing-part" data-change={p.change}>
          <b className="text-[13px]">{DETAIL_COPY.partTitle(p.number, p.title)}</b>
          <div className="mt-1 grid grid-cols-2 gap-2">
            {side(DETAIL_COPY.before, before, p.before === null)}
            {side(DETAIL_COPY.after, after, p.after === null)}
          </div>
        </div>
      ))}
      <a
        href={`/workspace/${encodeURIComponent(workspaceId)}?doc=${encodeURIComponent(documentId)}`}
        target="_blank"
        rel="noreferrer"
        className={linkClass}
      >
        {DETAIL_COPY.openDoc} ↗
      </a>
    </div>
  );
}

/** The content line: on your drafts (how many), live, or drafts ignored, said plainly (R3). */
function ContentLine({ run }: { run: Run }) {
  const c = run.content;
  const text = !c
    ? DETAIL_COPY.noContent
    : c.mode === "draft"
      ? DETAIL_COPY.onDrafts(c.drafts.length)
      : c.mode === "ignored"
        ? DETAIL_COPY.ignored
        : DETAIL_COPY.onLive;
  return (
    <div
      data-testid="run-content"
      data-mode={c?.mode ?? "unknown"}
      className={`mt-1.5 text-[12px] ${c?.mode === "ignored" ? "font-semibold text-[var(--bn-bad-ink)]" : c?.mode === "draft" ? "font-semibold text-[var(--bn-draft-ink)]" : "text-ink-medium"}`}
      role={c?.mode === "ignored" ? "alert" : undefined}
    >
      {text}
    </div>
  );
}

export function RunDetail({
  run,
  fileVersion,
  onFileSettled,
  onPickTurn,
}: {
  run: Run;
  /** Bumped when a file started here ends: the file card reads the job again. */
  fileVersion: number;
  onFileSettled: () => void;
  /** A turn picked from the chat's list becomes the run on the page. */
  onPickTurn: (turn: Run) => void;
}) {
  const jobId = run.file?.kind === "job" ? run.file.id : null;
  const job = useJob(jobId, fileVersion);
  const filings = useFilings(run);
  return (
    <>
      <div className={caps}>{DETAIL_COPY.asked}</div>
      <h2 className={`${edTitle} my-1`}>&quot;{run.ask}&quot;</h2>
      <div className="text-[12px] text-ink-medium">
        {run.workspace} · {run.when} · {run.duration} · {run.cost} ·{" "}
        <span className={toneClass(run.tone)}>{run.outcome}</span>
      </div>
      <ContentLine run={run} />
      <div className={`mb-1.5 mt-4 ${caps}`}>{DETAIL_COPY.saw}</div>
      <div className="rounded-lg border border-paper-sand bg-[var(--bn-field)] px-[14px] py-3 leading-[1.6]">
        <div className="mb-1 text-[12px] font-semibold text-ink-medium">Moe</div>
        <ReplyView run={run} onFileSettled={onFileSettled} />
        {job ? <FileCard run={run} job={job} /> : null}
      </div>
      {filings?.length ? (
        <>
          <div className={`mb-1.5 mt-4 ${caps}`}>{DETAIL_COPY.filed}</div>
          <div className="flex flex-col gap-3">
            {filings.map((f) => (
              <FilingParts key={f} filingId={f} workspaceId={run.workspaceId} />
            ))}
          </div>
        </>
      ) : null}
      {/* H6: any turn of this chat: its steps, what Moe knew, what it did, and an eval made from it. */}
      <TurnPanels run={run} onPick={onPickTurn} />
    </>
  );
}
