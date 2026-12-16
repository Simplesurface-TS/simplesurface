"use client";

/**
 * "Review" — Moe checks the open deck slide by slide for outdated or incorrect facts (and the whole deck for
 * contradictions), and puts each finding on its slide as an ordinary comment. The analyst works the comments like a
 * colleague's: reply "go ahead" and Moe edits the slide and resolves the comment; ask a question and Moe answers in
 * the thread. An icon-only button inside the active PPTX tab (a check-list icon); its state is its tooltip and its
 * accessible name ("Review with Moe: …", "Moe is reviewing these slides: 2 of 5 checked …", "Moe review: 3 comments …").
 *
 * The review runs on the server (lib/report-review.ts); this polls its progress and, through the OnlyOffice bridge,
 * adds any finding not yet on the deck and reads the deck's comments for replies to Moe. Which findings are already
 * on the deck is tracked server-side (ReviewState.posted), so a reload, a second tab, or the analyst deleting a
 * comment never brings a finding back as a duplicate.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ListChecks, Loader2 } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  toast,
} from "@simplesurface/ui";
import { getEditorRef } from "@/lib/document-editor-ref";
import { billingRefusalLine, ORG_BALANCE_NOT_SET_UP, orgRefusalLine } from "@/lib/org-billing-copy";
import {
  commentKey,
  describeEditOutcome,
  findingsSummary,
  findingsOnDeck,
  findingsToPost,
  getReview,
  getReviewEstimate,
  markReviewPosted,
  parseEditorComment,
  pendingReply,
  replyToReviewComment,
  reviewEstimateLine,
  startReview,
  type EditorComment,
  type ReviewEstimate,
  type ReviewFinding,
  type ReviewState,
} from "@/lib/report-review";

const POLL_MS = 5000;
const BATCH = 20;

const statusOf = (err: unknown) =>
  typeof err === "object" && err && "status" in err
    ? Number((err as { status: unknown }).status)
    : 0;

/** A company-balance refusal (launch A-N5) in plain words: who to ask, or where to set it up. */
const companyLineOf = (err: unknown): string | null =>
  orgRefusalLine((err as { body?: unknown } | null)?.body) ??
  // A company refusal without the body's role (never expected) still never shows its code.
  ((err as { body?: { error?: unknown } } | null)?.body?.error === ORG_BALANCE_NOT_SET_UP
    ? billingRefusalLine(err)
    : null);

export function ReportReviewButton({ documentId }: { documentId: string }) {
  const [review, setReview] = useState<ReviewState | null>(null);
  const [estimate, setEstimate] = useState<ReviewEstimate | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const findingsRef = useRef<ReviewFinding[]>([]);
  const posting = useRef(false);
  /** Ids of findings this page knows are on the deck — seeded from the server (ReviewState.posted) so a reload or a
   * deleted comment is never re-posted; grown locally the moment a batch is added, ahead of the next server poll. */
  const postedRef = useRef<Set<string>>(new Set());
  const handledReplies = useRef(new Set<string>());

  // The saved review for this deck, if any.
  useEffect(() => {
    let alive = true;
    setReview(null);
    postedRef.current = new Set();
    getReview(documentId)
      .then((r) => alive && setReview(r))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [documentId]);

  // Actionable findings (see isActionableFinding) the deck does not show yet go on as comments. Retried every few
  // seconds until the deck has them all, so an editor that was still loading (or a comment call that failed) catches
  // up. Posting is marked on the server as it happens — and so is any finding the deck already shows, which repairs
  // reviews saved before this was tracked — so a reload, or the analyst deleting a comment, never brings it back.
  const postFindings = useCallback(async () => {
    const findings = findingsRef.current;
    const handle = getEditorRef("slide");
    if (!findings.length || posting.current || !handle?.isReady()) return;
    posting.current = true;
    try {
      const res = (await handle.sendCommand({ type: "getComments" })) as { comments?: unknown[] };
      const existing = (res?.comments ?? [])
        .map(parseEditorComment)
        .filter((c): c is NonNullable<typeof c> => !!c)
        .map((c) => c.text);
      const seen = findingsOnDeck(findings, existing, postedRef.current);
      const todo = findingsToPost(findings, existing, postedRef.current);
      if (!todo.length && !seen.length) return;
      for (let i = 0; i < todo.length; i += BATCH) {
        await handle.sendCommand({
          type: "addSlideComments",
          comments: todo
            .slice(i, i + BATCH)
            .map((f) => ({ slideIndex: f.slide - 1, text: f.comment })),
        });
      }
      const marked = [...seen, ...todo];
      marked.forEach((f) => postedRef.current.add(f.id));
      try {
        await markReviewPosted(
          documentId,
          marked.map((f) => f.id)
        );
      } catch {
        /* the server didn't record it; the next poll's text-match check still stops a duplicate while this tab stays open */
      }
    } catch {
      /* the editor was busy or closed; the next poll tries again */
    } finally {
      posting.current = false;
    }
  }, [documentId]);

  useEffect(() => {
    findingsRef.current = review?.findings ?? [];
    postedRef.current = new Set([...postedRef.current, ...(review?.posted ?? [])]);
    void postFindings();
  }, [review, postFindings]);

  // Progress while the review runs.
  useEffect(() => {
    if (review?.status !== "running") return;
    const timer = setInterval(() => {
      getReview(documentId)
        .then((r) => {
          setReview(r);
          if (r?.status === "done") {
            const { actionable, suppressed } = findingsSummary(r.findings);
            toast(
              `Moe finished reviewing the slides: ${actionable} comment${actionable === 1 ? "" : "s"} on the slides` +
                (suppressed
                  ? ` · ${suppressed} check${suppressed === 1 ? "" : "s"} with nothing to act on.`
                  : ".")
            );
          }
        })
        .catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [documentId, review?.status]);

  // Replies to Moe's comments: make the edit, look further, or answer — in the same thread. The slide editor gives
  // plugins no comment events (DS 9.4), so the deck's comments are read on a timer while it has Moe's findings. A
  // reply is handled once; if Moe can't answer, the analyst replies again.
  const answerReplies = useCallback(async () => {
    const handle = getEditorRef("slide");
    if (!findingsRef.current.length || !handle?.isReady()) return;
    let comments: EditorComment[];
    try {
      const res = (await handle.sendCommand({ type: "getComments" })) as { comments?: unknown[] };
      comments = (res?.comments ?? [])
        .map(parseEditorComment)
        .filter((c): c is EditorComment => !!c);
    } catch {
      return;
    }
    for (const comment of comments) {
      const reply = pendingReply(comment, { id: handle.userId(), name: handle.userName() });
      if (!reply) continue;
      const key = `${comment.id}:${reply.count}`;
      if (handledReplies.current.has(key)) continue;
      const finding = findingsRef.current.find(
        (f) => commentKey(f.comment) === commentKey(comment.text)
      );
      if (!finding) continue;
      handledReplies.current.add(key);
      void (async () => {
        try {
          const res = await replyToReviewComment(documentId, {
            slide: finding.slide,
            comment: comment.text,
            reply: reply.text,
          });
          // Truth gate: only claim the edit happened, and only resolve the comment, when the slide actually
          // changed. The plugin's replaceSlideText reports `changed`, how many paragraphs it actually rewrote — a
          // `find` string split across separate text boxes matches nothing and changes zero, even though the API's
          // own edit looked valid against the flattened slide text. Moe must never say "Done." over that gap.
          const changed: number[] = [];
          for (const edit of res.edits) {
            const editRes = (await handle.sendCommand({
              type: "replaceSlideText",
              slideIndex: finding.slide - 1,
              find: edit.find,
              replace: edit.replace,
            })) as { changed?: number } | undefined;
            changed.push(editRes?.changed ?? 0);
          }
          const outcome = describeEditOutcome(res.edits, changed, res.reply);
          await handle.sendCommand({
            type: "replyToComment",
            text: comment.text,
            reply: outcome.reply,
            resolve: outcome.resolve,
          });
        } catch (err) {
          toast(
            companyLineOf(err) ??
              (statusOf(err) === 402
                ? "Your balance is too low for Moe to answer. Add funds, then reply again."
                : "Moe couldn't answer that comment. Try replying again.")
          );
        }
      })();
    }
  }, [documentId]);

  // Every few seconds while the deck has Moe's findings: put on any it does not show yet, and answer replies.
  const hasFindings = !!review?.findings.length;
  useEffect(() => {
    if (!hasFindings) return;
    const timer = setInterval(() => {
      void postFindings();
      void answerReplies();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [hasFindings, postFindings, answerReplies]);

  async function openDialog() {
    setDialogOpen(true);
    setEstimate(null);
    try {
      setEstimate(await getReviewEstimate(documentId));
    } catch {
      setDialogOpen(false);
      toast("Couldn't read these slides. Make sure they have been saved, then try again.");
    }
  }

  async function begin() {
    setStarting(true);
    try {
      setReview(await startReview(documentId));
      setDialogOpen(false);
      toast("Moe is reviewing the slides. Comments appear on each slide as it is checked.");
    } catch (err) {
      const status = statusOf(err);
      toast(
        companyLineOf(err) ??
          (status === 402
            ? "Your balance is too low for this review. Add funds to continue."
            : status === 409
              ? "A review of these slides is already running."
              : status === 503
                ? "Slide review isn't available yet."
                : "Couldn't start the review. Try again.")
      );
    } finally {
      setStarting(false);
    }
  }

  const running = review?.status === "running";
  const resumable = review?.status === "failed";
  const summary = review?.status === "done" ? findingsSummary(review.findings) : null;
  // Icon-only (22 Oct): the state the old pill printed is the button's accessible name and its tooltip.
  const label = running
    ? `Moe is reviewing these slides: ${review.reviewed.length} of ${review.toReview.length} checked. Comments appear on each slide as it is checked`
    : summary
      ? `Moe review: ${summary.actionable} comment${summary.actionable === 1 ? "" : "s"} on the slides` +
        (summary.suppressed
          ? ` · ${summary.suppressed} check${summary.suppressed === 1 ? "" : "s"} with nothing to act on`
          : "") +
        ". Review again"
      : resumable
        ? "Continue the Moe review of these slides"
        : "Review with Moe: check these slides for outdated or incorrect information";

  return (
    <>
      <button
        type="button"
        onClick={() => (running ? undefined : void openDialog())}
        disabled={running}
        data-testid="doc-panel-review-button"
        aria-label={label}
        title={label}
        // Icon-only, sized like the tab's other controls (reload, full screen, close) but amber, the accent the editor
        // toolbars use for an action, so it still reads as Moe's action and not as tab chrome.
        className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded bg-accent-amber/20 text-accent-amber-dark hover:bg-accent-amber/30 transition-colors duration-fast cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 disabled:cursor-default"
      >
        {running ? (
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        ) : (
          <ListChecks size={13} aria-hidden="true" />
        )}
        {summary && summary.actionable > 0 ? (
          // Findings to act on: a small dot, the count is in the tooltip.
          <span
            aria-hidden="true"
            data-testid="doc-panel-review-dot"
            className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-accent-amber"
          />
        ) : null}
      </button>
      <span className="sr-only" aria-live="polite">
        {running ? `Reviewing ${review.reviewed.length} of ${review.toReview.length} slides` : ""}
      </span>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent size="sm" className="max-w-[460px]" data-testid="report-review-dialog">
          <DialogHeader>
            <DialogTitle>
              {resumable ? "Continue the review" : "Review these slides with Moe"}
            </DialogTitle>
            <DialogDescription>
              Moe checks each slide&apos;s facts against current public sources, flags anything
              outdated or wrong, and looks for slides that contradict each other. Findings appear as
              comments on the slides. Reply &ldquo;go ahead&rdquo; on a comment and Moe updates the
              slide.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-ink-dark" data-testid="report-review-estimate">
            {estimate ? reviewEstimateLine(estimate) : "Reading the slides…"}
          </p>
          <p className="text-xs text-ink-light mt-2">
            {resumable
              ? "Picks up where the last review stopped; slides already checked keep their comments."
              : "Uses the last saved version of the slides. Forecasts and your own ratings are marked, not researched."}
          </p>
          <DialogFooter>
            <Button variant="secondary" size="sm" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => void begin()}
              disabled={!estimate || !estimate.available || starting}
            >
              {starting ? "Starting…" : resumable ? "Continue review" : "Start review"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
