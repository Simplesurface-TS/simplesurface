"use client";

/**
 * Moe's name line over an answer (release #73, contract §2 "Byline"), and under the answer its links
 * "Copy · Put on canvas · Add to simpledoc" (Joshua, 14 Oct: below the answer, not beside the name). The links show on
 * hover or focus of the answer, and always at ≤640px and on touch screens, so the answer itself reads clean. Add to
 * report shows only when the answer has no filed line. Replaces the row of boxed buttons that sat under every answer.
 *
 * The answer's wrapper carries `group/answer` (and is focusable) so hovering or focusing anywhere in it shows the
 * links.
 */

import type { ReactNode } from "react";
import { FEEDBACK_COPY, useFeedbackStore } from "@/lib/comms";
import { Dot } from "./parts";

const LINKS_VISIBILITY =
  "opacity-0 transition-opacity duration-150 group-hover/answer:opacity-100 group-focus-within/answer:opacity-100 max-[640px]:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none";

export const BYLINE_LINK =
  "font-normal text-ink-light hover:text-ink-dark hover:underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 rounded-sm";

export interface BylineActions {
  copied: boolean;
  onCopy: () => void;
  /** The Put on canvas link (it reads the canvas to say "On canvas" when the answer is there). */
  canvasLink: ReactNode;
  /** Null when the answer has a filed line. */
  onAddToReport: (() => void) | null;
  addDisabled?: boolean;
  /** "Branch from here": a side chat with everything up to this answer. Absent on an answer not saved yet. */
  onBranch?: () => void;
  /** "Roll back to here": absent on the chat's last answer (nothing comes after it) and on one not saved yet. */
  onRewind?: () => void;
  /** Branch and Roll back wait while Moe is answering or filing. */
  chatActionsDisabled?: boolean;
  /** "Something wrong?": feedback with this answer attached (cm-fb). Absent on an answer not saved yet, and shown
   * only where the feedback dialog is mounted. */
  onSomethingWrong?: () => void;
}

export function AnswerByline({ icon, name }: { icon: ReactNode; name: string }) {
  return (
    <div
      data-testid="moe-byline"
      className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-[11px] font-medium text-accent-amber-dark"
    >
      <span className="inline-flex items-center gap-1">
        {icon}
        {name}
      </span>
    </div>
  );
}

/** The answer's links, under its body. Null for a turn with nothing to act on: a question Moe asks, a status line,
 * one still streaming. */
export function AnswerActions({ actions }: { actions: BylineActions | null }) {
  // "Something wrong?" only where the feedback dialog is mounted (the app shell).
  const feedbackHosted = useFeedbackStore((s) => s.hosted);
  if (!actions) return null;
  return (
    <div
      role="group"
      aria-label="Answer actions"
      data-testid="moe-byline-links"
      className={`mt-1 text-[11px] font-medium ${LINKS_VISIBILITY}`}
    >
      <button
        type="button"
        data-testid="moe-copy-answer"
        onClick={actions.onCopy}
        title="Copy this answer, with its formatting and sources"
        className={BYLINE_LINK}
      >
        {actions.copied ? "Copied" : "Copy"}
      </button>
      <Dot />
      {actions.canvasLink}
      {actions.onAddToReport ? (
        <>
          <Dot />
          <button
            type="button"
            data-testid="moe-add-to-report"
            onClick={actions.onAddToReport}
            disabled={actions.addDisabled}
            title="Add this answer to the simpledoc"
            className={BYLINE_LINK}
          >
            Add to simpledoc
          </button>
        </>
      ) : null}
      {actions.onBranch ? (
        <>
          <Dot />
          <button
            type="button"
            data-testid="moe-branch-from-here"
            onClick={actions.onBranch}
            disabled={actions.chatActionsDisabled}
            title="Start a side chat that keeps everything up to this answer"
            className={BYLINE_LINK}
          >
            Branch from here
          </button>
        </>
      ) : null}
      {actions.onRewind ? (
        <>
          <Dot />
          <button
            type="button"
            data-testid="moe-roll-back-to-here"
            onClick={actions.onRewind}
            disabled={actions.chatActionsDisabled}
            title="Take the messages after this answer out of the chat"
            className={BYLINE_LINK}
          >
            Roll back to here
          </button>
        </>
      ) : null}
      {actions.onSomethingWrong && feedbackHosted ? (
        <>
          <Dot />
          <button
            type="button"
            data-testid="moe-something-wrong"
            onClick={actions.onSomethingWrong}
            title={FEEDBACK_COPY.bylineTitle}
            className={BYLINE_LINK}
          >
            {FEEDBACK_COPY.bylineLink}
          </button>
        </>
      ) : null}
    </div>
  );
}
