"use client";

/**
 * The Files tab: every file the thread made or offered, from its document,
 * file_job and file_offer segments. A file job is read from the server (and
 * followed while it runs); a finished one shows its previews and Download.
 */

import { useEffect, useMemo, useState } from "react";

import { apiGetFileJob, type FileJob } from "@/lib/api-files";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { DownloadButton, jobEndedLine } from "@/lib/moe-bench/job-output";
import { waitForJob } from "@/lib/moe-bench/eval-runner";
import { JobOutput } from "./job-output";
import type { BenchMessage } from "./use-bench-run";

interface DocumentEntry {
  key: string;
  documentId: string;
  title: string;
  format: string;
}

/** Document segments and the ids of file jobs and offers, in message order, each once. */
export function filesFromMessages(messages: BenchMessage[]): {
  documents: DocumentEntry[];
  jobIds: string[];
  offers: number;
} {
  const documents: DocumentEntry[] = [];
  const jobIds: string[] = [];
  let offers = 0;
  const seenDocs = new Set<string>();
  for (const m of messages) {
    for (const seg of m.segments) {
      if (seg.type === "document" && typeof seg.documentId === "string") {
        if (seenDocs.has(seg.documentId)) continue;
        seenDocs.add(seg.documentId);
        documents.push({
          key: seg.documentId,
          documentId: seg.documentId,
          title: typeof seg.title === "string" ? seg.title : "Untitled",
          format: typeof seg.format === "string" ? seg.format : "file",
        });
      } else if (seg.type === "file_job" && typeof seg.jobId === "string") {
        if (!jobIds.includes(seg.jobId)) jobIds.push(seg.jobId);
      } else if (seg.type === "file_offer") {
        offers += 1;
      }
    }
  }
  return { documents, jobIds, offers };
}

/** One file job: read now, followed while it runs, then its line, previews and Download. */
export function FileJobItem({
  workspaceId,
  jobId,
  refreshKey = 0,
  onDocument,
}: {
  workspaceId: string;
  jobId: string;
  refreshKey?: number;
  /** Told the finished file's document id, so the panel lists it once. */
  onDocument?: (jobId: string, documentId: string) => void;
}) {
  const [job, setJob] = useState<FileJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGetFileJob(jobId)
      .then(async (first) => {
        if (cancelled) return;
        setJob(first);
        setError(null);
        const waited = await waitForJob(first, {
          pollMs: 3000,
          timeoutMs: 15 * 60 * 1000,
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          onJob: (j) => !cancelled && setJob(j),
          stopped: () => cancelled,
        });
        if (!cancelled && "job" in waited) setJob(waited.job);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorLine(err, "Could not read the file job."));
      });
    return () => {
      cancelled = true;
    };
  }, [jobId, refreshKey]);

  const documentId = job?.documentId ?? null;
  useEffect(() => {
    if (documentId) onDocument?.(jobId, documentId);
    // The callback is a state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, jobId]);

  return (
    <li className="p-3 text-sm">
      <div className="font-medium text-gray-900">
        {job?.fileName ?? `File job ${jobId.slice(0, 8)}`}
      </div>
      <div className="text-xs text-gray-500">
        {job
          ? `${job.format} · ${job.status}${job.units ? ` · ${job.units}` : ""}`
          : error
            ? ""
            : "Loading…"}
      </div>
      {job && job.status !== "running" ? (
        <div className="text-xs text-gray-600">{jobEndedLine(job)}</div>
      ) : null}
      {error ? <div className="text-xs text-red-700">{error}</div> : null}
      {job ? <JobOutput workspaceId={workspaceId} job={job} /> : null}
    </li>
  );
}

export function FilesPanel({
  workspaceId,
  messages,
  refreshKey,
}: {
  workspaceId: string | null;
  messages: BenchMessage[];
  refreshKey: number;
}) {
  const { documents, jobIds, offers } = useMemo(() => filesFromMessages(messages), [messages]);
  const [jobDocs, setJobDocs] = useState<Record<string, string>>({});

  // A job's finished file is also a document segment on the message; list it once, as the job.
  const looseDocs = documents.filter((d) => !Object.values(jobDocs).includes(d.documentId));

  if (!workspaceId || (documents.length === 0 && jobIds.length === 0 && offers === 0)) {
    return (
      <p className="rounded border border-gray-200 bg-white p-4 text-sm text-gray-500">
        No files yet.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-gray-100 rounded border border-gray-200 bg-white">
      {jobIds.map((id) => (
        <FileJobItem
          key={id}
          workspaceId={workspaceId}
          jobId={id}
          refreshKey={refreshKey}
          onDocument={(jobId, documentId) =>
            setJobDocs((d) => (d[jobId] === documentId ? d : { ...d, [jobId]: documentId }))
          }
        />
      ))}
      {looseDocs.map((d) => (
        <li key={d.key} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <div className="min-w-0">
            <div className="font-medium text-gray-900">{d.title}</div>
            <div className="text-xs text-gray-500">{d.format}</div>
          </div>
          <DownloadButton
            workspaceId={workspaceId}
            documentId={d.documentId}
            fileName={`${d.title}.${d.format === "simpledoc" ? "md" : d.format}`}
          />
        </li>
      ))}
      {offers > 0 ? (
        <li className="p-3 text-sm text-gray-500">
          {offers === 1 ? "1 file was offered" : `${offers} files were offered`}.
        </li>
      ) : null}
    </ul>
  );
}
