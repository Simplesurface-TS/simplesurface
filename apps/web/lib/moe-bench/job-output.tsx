"use client";

/**
 * A finished file job's parts the Bench shows: one laid-out slide page (the chat card's renderer), the Download button,
 * and the ended job's line (result, cost, time).
 */

import { useRef, useState } from "react";
import { SLIDE_H, SLIDE_W } from "@simplesurface/shared/design";

import { DesignedSlide } from "@/components/slide-design/designed-slide";
import type { FileJob, SlidePreviewPage } from "@/lib/api-files";

import { downloadBenchDocument, errorLine, formatUsd } from "./bench-api";

export function SlidePage({
  page,
  width,
}: {
  page: Pick<SlidePreviewPage, "layout">;
  width: number;
}) {
  const scale = width / SLIDE_W;
  return (
    <div
      className="overflow-hidden rounded-sm border border-gray-200 bg-white"
      style={{ width, height: SLIDE_H * scale }}
    >
      <div style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}>
        <DesignedSlide layout={page.layout} paper="#FFFFFF" />
      </div>
    </div>
  );
}

export function DownloadButton({
  workspaceId,
  documentId,
  fileName,
}: {
  workspaceId: string;
  documentId: string;
  fileName: string;
}) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          // One download per click, however fast the clicks.
          if (busyRef.current) return;
          busyRef.current = true;
          setBusy(true);
          setError(null);
          downloadBenchDocument(workspaceId, documentId, fileName)
            .catch((err: unknown) => setError(errorLine(err, "The download failed.")))
            .finally(() => {
              busyRef.current = false;
              setBusy(false);
            });
        }}
        className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
      >
        {busy ? "Downloading…" : "Download"}
      </button>
      {error ? <span className="text-xs text-red-700">{error}</span> : null}
    </span>
  );
}

/** "2 min 10 s" between the job's first and last write. */
function jobTime(job: Pick<FileJob, "createdAt" | "updatedAt">): string {
  const ms = Date.parse(job.updatedAt) - Date.parse(job.createdAt);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

/** The result line, cost and time of an ended job, in one plain line. */
export function jobEndedLine(job: FileJob): string {
  if (job.status === "done") {
    const parts = [
      job.resultLine || (job.units ? `Made: ${job.units}.` : "Made."),
      formatUsd(job.chargedUsd),
      jobTime(job),
    ];
    return parts.filter(Boolean).join(" · ");
  }
  return job.endedNote || `File ${job.status}.`;
}
