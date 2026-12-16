"use client";

/**
 * A file Moe offered, as one compact row in the bench thread: format, units, the answers already picked
 * (read-only), what blocks it, and a Start button. The offer is read from the server like the chat's offer card
 * does; Start sends the same request that card sends, with the picked answers. A file starts only from this
 * button. After Start the job is followed here until it ends.
 */

import { useEffect, useRef, useState } from "react";

import {
  apiGetFileJob,
  apiGetFileOffer,
  apiStartFileJob,
  type FileJob,
  type FileOffer,
} from "@/lib/api-files";
import { fileWords, offerQuestionLine } from "@/components/moe/files/file-words";

import { errorLine } from "./bench-api";
import { FILE_POLL_MS, FILE_TIMEOUT_MS, jobStep, waitForJob } from "./eval-runner";
import { jobEndedLine } from "./job-output";

export function OfferRow({
  offerId,
  startable,
  onSettled,
}: {
  offerId: string;
  /** The newest offer on the thread: the only one that can start. */
  startable: boolean;
  /** The job ended: read the thread and files again. */
  onSettled?: () => void;
}) {
  const [offer, setOffer] = useState<FileOffer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [job, setJob] = useState<FileJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [capUsd, setCapUsd] = useState<number | null>(null);
  const live = useRef(true);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    apiGetFileOffer(offerId)
      .then((o) => live.current && setOffer(o))
      .catch(
        (err: unknown) =>
          live.current && setLoadError(errorLine(err, "Could not read the file offer."))
      );
  }, [offerId]);

  // An offer already started (a reloaded thread): show its job.
  const startedJobId = offer?.jobId ?? null;
  useEffect(() => {
    if (!startedJobId) return;
    apiGetFileJob(startedJobId)
      .then((j) => live.current && setJob(j))
      .catch(() => undefined);
  }, [startedJobId]);

  if (loadError) return <p className="mt-2 text-xs text-red-700">{loadError}</p>;
  if (!offer) return <p className="mt-2 text-xs text-gray-500">Loading the file offer…</p>;

  const w = fileWords(offer.format);
  const leavesOut =
    offer.format === "pptx" &&
    offer.partsWithMaterial > 0 &&
    offer.partsWithMaterial < offer.partsTotal;

  const start = async () => {
    setStarting(true);
    setRefusal(null);
    try {
      const res = await apiStartFileJob({
        offerId,
        answers: Object.fromEntries(offer.questions.map((q) => [q.id, q.picked])),
        onlyPartsWithMaterial: leavesOut,
        // A deck of 40+ slides is refused until its cap is shown; the next press accepts it.
        ...(capUsd !== null ? { acceptCapUsd: capUsd } : {}),
      });
      if (!live.current) return;
      if (!res.ok) {
        setRefusal(res.message);
        if (res.signOff) setCapUsd(res.signOff.capUsd);
        return;
      }
      setJob(res.job);
      setOffer({ ...offer, status: "started", jobId: res.job.id });
      const waited = await waitForJob(res.job, {
        pollMs: FILE_POLL_MS,
        timeoutMs: FILE_TIMEOUT_MS,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        onJob: (j) => live.current && setJob(j),
        stopped: () => !live.current,
      });
      if (!live.current) return;
      if ("job" in waited) setJob(waited.job);
      else setRefusal("The file job did not finish in time. Check the Files tab.");
      onSettledRef.current?.();
    } catch (err) {
      if (live.current) setRefusal(errorLine(err, "Could not start it. Nothing was charged."));
    } finally {
      if (live.current) setStarting(false);
    }
  };

  // A one-option question reads as the card's line ("For The board"); a choice as "label: picked".
  const picked = offer.questions.map((q) => offerQuestionLine(q) ?? `${q.label}: ${q.picked}`);
  const head = [w.kind, offer.units, ...picked].filter(Boolean).join(" · ");
  const status = job
    ? job.status === "running"
      ? [jobStep(job) || "Making the file", job.progress?.label].filter(Boolean).join(" · ")
      : jobEndedLine(job)
    : offer.status === "declined"
      ? "Declined"
      : offer.status === "replaced"
        ? "Replaced by a newer card"
        : offer.status === "started"
          ? "Started"
          : !startable
            ? "Superseded by a newer offer"
            : "";

  return (
    <div
      data-testid="offer-row"
      className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-gray-200 bg-gray-50 px-2 py-1.5 text-xs text-gray-700"
    >
      <span className="font-medium text-gray-900">File offer</span>
      <span>{head}</span>
      {offer.blocked ? <span className="text-amber-900">{offer.blocked.text}</span> : null}
      {status ? <span data-testid="offer-status">{status}</span> : null}
      {offer.status === "open" && startable && !job && !offer.blocked ? (
        <button
          type="button"
          disabled={starting}
          onClick={() => void start()}
          className="rounded border border-gray-300 bg-white px-2 py-0.5 font-medium text-gray-800 hover:bg-gray-100 disabled:opacity-50"
        >
          {starting ? "Starting…" : "Start"}
        </button>
      ) : null}
      {refusal ? (
        <span role="status" className="basis-full text-red-700">
          {refusal}
          {capUsd !== null && offer.status === "open" ? " Press Start again to accept it." : ""}
        </span>
      ) : null}
    </div>
  );
}
