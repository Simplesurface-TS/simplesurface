"use client";

/**
 * The one Start card (CEO ruling, 22 Oct): the parts of the file offer card that every job started from the chat
 * shares. A file (file-offer.tsx) and a workflow job (workflow-start.tsx) both draw through these, so there is one card,
 * with one look and one behaviour: Moe is the one run surface, and a job starts from its Start button only.
 *   StartOffer   the offer: heading, its lines, the sign-off line, Start / Not now, the start error;
 *   RunningLine  while it runs: what it is doing, Stop, the quieter step line;
 *   EndedLine    how it ended (what was kept and charged), its actions and Why.
 * Every data-testid is `${testId}-…`, so the file card keeps its ids byte for byte.
 */

import { useState, type ReactNode } from "react";
import { Dot, Choices } from "@/components/moe/lead/parts";
import { LEAD, LINK } from "@/components/moe/lead/styles";

export function StartOffer({
  testId,
  heading,
  children,
  signOff,
  estimate,
  start,
  onNotNow,
  starting,
  error,
  label = "Make it",
  aside,
}: {
  testId: string;
  heading: ReactNode;
  /** The offer's own lines (notes, questions). */
  children?: ReactNode;
  /** The sign-off line, when the card asks for one. */
  signOff?: string | null;
  /** About how long it takes, when the card knows (a deck: "About 6-8 minutes for 14 new slides."). */
  estimate?: string | null;
  /**
   * `disabled`: Start waits (a deck's outline still has a row with nothing to draw on); Not now stays. Null: no Start
   * at all while the card waits (a change card, chat-copy-1); Not now stays.
   */
  start: { id: string; text: string; onPick: () => void; disabled?: boolean } | null;
  onNotNow: () => void;
  starting?: boolean;
  error?: ReactNode;
  /** The Start choices' accessible name. */
  label?: string;
  /** A short pointer beside the choices (a deck's "waits for slide 7"). Absent: the choices alone, as before. */
  aside?: ReactNode;
}) {
  return (
    <div data-testid={testId} className="mt-2 grid gap-2 text-[13px]">
      {heading}
      {children}
      {estimate ? (
        <p data-testid={`${testId}-estimate`} className="text-[12.5px] text-ink-medium">
          {estimate}
        </p>
      ) : null}
      {signOff ? (
        <p data-testid={`${testId}-sign-off`} className="text-[12.5px] text-ink-medium">
          {signOff}
        </p>
      ) : null}
      {/* One tree whether or not a pointer shows beside the choices, so the buttons stay the same elements. */}
      <div className="flex flex-wrap items-baseline gap-x-2">
        <Choices
          label={label}
          testId={testId}
          disabled={starting}
          choices={[
            ...(start ? [start] : []),
            { id: "not-now", text: "Not now", onPick: onNotNow },
          ]}
        />
        {aside ?? null}
      </div>
      {error ?? null}
    </div>
  );
}

export function RunningLine({
  testId,
  line,
  step,
  onStop,
  stopping,
  stopError,
  children,
}: {
  testId: string;
  line: ReactNode;
  step?: ReactNode;
  /** Absent: no Stop (a job made in another chat). */
  onStop?: () => void;
  stopping?: boolean;
  stopError?: string | null;
  children?: ReactNode;
}) {
  return (
    <div data-testid={`${testId}-running`} role="status" className={LEAD}>
      <div>
        <span data-testid={`${testId}-line`}>{line}</span>
        {onStop ? (
          <>
            <Dot />
            <button
              type="button"
              data-testid={`${testId}-stop`}
              className={LINK}
              disabled={stopping}
              onClick={onStop}
            >
              {stopping ? "Stopping…" : "Stop"}
            </button>
          </>
        ) : null}
      </div>
      {step !== undefined ? (
        <div data-testid={`${testId}-step`} className="text-[12px] text-ink-light">
          {step}
        </div>
      ) : null}
      {stopError ? <div>{stopError}</div> : null}
      {children}
    </div>
  );
}

export function EndedLine({
  testId,
  status,
  text,
  actions = [],
  why,
  note,
}: {
  testId: string;
  status: string;
  /** What was kept and what was charged, in plain words. */
  text: ReactNode;
  actions?: { id: string; text: string; onClick: () => void; disabled?: boolean }[];
  /** Why it ended; null when nothing was recorded. Absent: no Why link. */
  why?: string | null;
  note?: string | null;
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  return (
    <div data-testid={`${testId}-ended`} data-status={status} className={LEAD}>
      <div data-testid={`${testId}-ended-line`}>{text}</div>
      <div>
        {actions.map((a) => (
          <span key={a.id}>
            <button
              type="button"
              data-testid={`${testId}-${a.id}`}
              className={LINK}
              disabled={a.disabled}
              onClick={a.onClick}
            >
              {a.text}
            </button>
            <Dot />
          </span>
        ))}
        {why !== undefined ? (
          <button
            type="button"
            data-testid={`${testId}-why`}
            className={LINK}
            aria-expanded={whyOpen}
            onClick={() => setWhyOpen((v) => !v)}
          >
            Why
          </button>
        ) : null}
      </div>
      {whyOpen ? (
        <div data-testid={`${testId}-why-text`}>{why || "No reason was recorded."}</div>
      ) : null}
      {note ? <div role="status">{note}</div> : null}
    </div>
  );
}
