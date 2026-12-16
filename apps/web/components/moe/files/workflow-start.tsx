"use client";

/**
 * A workflow job in the chat: the one Start card (start-card.tsx, the file offer card generalised), then its running
 * line with Stop, then how it ended. Read from the server by id (GET /moe/workflows/jobs/:id), so a reloaded chat shows
 * the same thing, and a running job is followed again. Every word on it comes from the server: the Start card's lines
 * and the progress line are bench content (copy:wf.*), and the ended line says what was kept and what was charged.
 * A job starts from its Start button only; a typed yes never starts it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { broadcastCreditsRefresh } from "@/lib/credits-events";
import { noteEndedCharge } from "@/lib/file-jobs-store";
import { benchMarker } from "@/lib/moe-bench-dock";
import { LINK, QUIET } from "@/components/moe/lead/styles";
import { EndedLine, RunningLine, StartOffer } from "./start-card";
import { isFromAnotherChat } from "./file-offer";

export type WorkflowJobView = {
  id: string;
  threadId: string;
  status:
    | "offered"
    | "running"
    | "done"
    | "failed"
    | "stopped"
    | "capped"
    | "interrupted"
    | "declined";
  title: string;
  card: { title: string; line: string; signOff: string | null; button: string };
  progressLine: string | null;
  kept: number;
  total: number;
  chargedUsd: number;
  line: string | null;
  result: { text: string; documentId?: string | null } | null;
};

/** How often a running job is read while the tab is in view (a hidden tab skips the read). */
export const POLL_MS = 5_000;
const path = (id: string, action = "") =>
  `/moe/workflows/jobs/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;
/** An end with items left to do: "Start the rest". */
const RESTARTABLE = new Set(["stopped", "failed", "capped", "interrupted"]);

function refusalOf(err: unknown): string {
  const b = (err as { body?: { message?: unknown } } | null)?.body;
  return typeof b?.message === "string" && b.message ? b.message : "Couldn't start it. Try again.";
}

export function useWorkflowJob(jobId: string) {
  const [job, setJob] = useState<WorkflowJobView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const j = await apiFetch<WorkflowJobView>(path(jobId));
      if (alive.current) {
        setJob(j);
        setLoadError(null);
      }
    } catch {
      if (alive.current) setLoadError("Couldn't load this. Try again.");
    }
  }, [jobId]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  // Followed while it runs, and while the tab is in view: a hidden tab's tick reads nothing.
  const running = job?.status === "running";
  // Money M2: a job seen running has just ended, and it is charged as it ends: the balance is read again, once.
  const wasRunning = useRef(false);
  // What the job had charged when this page first saw it: its charge is the whole job's (every session of it), and the
  // chat's saved total, read when the chat opened, already holds that part.
  const chargedAtFirstSight = useRef<number | null>(null);
  useEffect(() => {
    if (job && chargedAtFirstSight.current === null) chargedAtFirstSight.current = job.chargedUsd;
    if (wasRunning.current && job && !running) {
      noteEndedCharge(
        `workflow:${job.id}`,
        job.threadId,
        job.chargedUsd - (chargedAtFirstSight.current ?? 0)
      );
      broadcastCreditsRefresh();
    }
    wasRunning.current = running;
  }, [running, job]);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  const act = useCallback(
    async (action: "start" | "stop" | "decline", body: Record<string, unknown> = {}) => {
      setBusy(true);
      setNote(null);
      try {
        const j = await apiFetch<WorkflowJobView>(path(jobId, action), {
          method: "POST",
          body: JSON.stringify({ ...body, ...benchMarker() }),
        });
        setJob(j);
      } catch (err) {
        setNote(action === "start" ? refusalOf(err) : "That didn't go through. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [jobId]
  );

  return { job, loadError, busy, note, load, act };
}

export function WorkflowJobCard({
  jobId,
  onOpen,
  superseded = false,
  chatId = null,
}: {
  jobId: string;
  /** Open a document the job wrote. */
  onOpen: (documentId: string) => void;
  /** A newer turn started after this card: an unanswered Start card then shows nothing. */
  superseded?: boolean;
  chatId?: string | null;
}) {
  const { job, loadError, busy, note, load, act } = useWorkflowJob(jobId);

  if (!job) {
    if (!loadError) return null;
    return (
      <p data-testid="moe-wf-error" className={QUIET}>
        {loadError}{" "}
        <button type="button" className={LINK} onClick={() => void load()}>
          Try again
        </button>
      </p>
    );
  }
  const readOnly = isFromAnotherChat(job.threadId, chatId);
  const error = note ? (
    <p data-testid="moe-wf-start-error" role="status" className="text-ink-medium">
      {note}
    </p>
  ) : null;

  if (job.status === "offered") {
    if (superseded) return null;
    if (readOnly) return <p className={QUIET}>{job.card.title}</p>;
    return (
      <StartOffer
        testId="moe-wf"
        heading={
          <p data-testid="moe-wf-title" className="font-medium text-ink-dark">
            {job.card.title}
          </p>
        }
        signOff={job.card.signOff}
        start={{
          id: "start",
          text: job.card.button,
          onPick: () => void act("start", job.card.signOff ? { acceptSignOff: true } : {}),
        }}
        onNotNow={() => void act("decline")}
        starting={busy}
        error={error}
        label="Start it"
      >
        <p data-testid="moe-wf-line" className="text-[12.5px] text-ink-medium">
          {job.card.line}
        </p>
      </StartOffer>
    );
  }

  if (job.status === "declined")
    return (
      <p data-testid="moe-wf-declined" className={QUIET}>
        Not started.
      </p>
    );

  if (job.status === "running")
    return (
      <RunningLine
        testId="moe-wf"
        line={job.progressLine ?? job.card.title}
        {...(readOnly ? {} : { onStop: () => void act("stop") })}
        stopping={busy}
        stopError={note}
      />
    );

  const doc = job.result?.documentId ?? null;
  return (
    <EndedLine
      testId="moe-wf"
      status={job.status}
      text={job.line ?? ""}
      actions={[
        ...(doc ? [{ id: "open", text: "Open", onClick: () => onOpen(doc) }] : []),
        ...(!readOnly && RESTARTABLE.has(job.status)
          ? [
              {
                id: "rest",
                text: "Start the rest",
                disabled: busy,
                onClick: () => void act("start", job.card.signOff ? { acceptSignOff: true } : {}),
              },
            ]
          : []),
      ]}
      note={note}
    />
  );
}
