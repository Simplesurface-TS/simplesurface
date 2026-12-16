"use client";

/**
 * The Report tab: the thread's report (a simple.doc) as read-only
 * markdown, in the same plain renderer as the thread. Refetched when a
 * turn completes.
 */

import { useCallback, useEffect, useState } from "react";

import { apiGetSimpleDoc } from "@/lib/api";
import { apiGetThreadReportState } from "@/lib/api-filing";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { BenchMarkdown } from "@/lib/moe-bench/thread";

type ReportState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "none" }
  | { kind: "error"; message: string }
  | { kind: "ready"; markdown: string; version: number; wordCount: number };

export function ReportPanel({ runId, refreshKey }: { runId: string | null; refreshKey: number }) {
  const [state, setState] = useState<ReportState>({ kind: "idle" });
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    if (!runId) {
      setState({ kind: "idle" });
      return;
    }
    let cancelled = false;
    setState({ kind: "loading" });
    (async () => {
      try {
        const report = await apiGetThreadReportState(runId);
        if (cancelled) return;
        if (!report.documentId) {
          setState({ kind: "none" });
          return;
        }
        const doc = await apiGetSimpleDoc(report.documentId);
        if (cancelled) return;
        setState({
          kind: "ready",
          markdown: doc.markdown,
          version: doc.version,
          wordCount: doc.wordCount,
        });
      } catch (err) {
        if (!cancelled) {
          setState({ kind: "error", message: errorLine(err, "Could not load the document.") });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runId, refreshKey, reloads]);

  const reload = useCallback(() => setReloads((n) => n + 1), []);

  if (state.kind === "idle") {
    return <p className="text-sm text-gray-500">Ask Moe something, or open a past run.</p>;
  }
  if (state.kind === "loading")
    return <p className="text-sm text-gray-500">Loading the simpledoc…</p>;
  if (state.kind === "error") {
    return <p className="text-sm text-red-700">{state.message}</p>;
  }
  if (state.kind === "none") {
    return (
      <div>
        <p className="rounded border border-gray-200 bg-white p-4 text-sm text-gray-500">
          No simpledoc yet.
        </p>
        <button type="button" onClick={reload} className="mt-2 text-xs text-gray-600 underline">
          Check again
        </button>
      </div>
    );
  }
  return (
    <div>
      <div className="mb-2 flex items-center gap-3 text-xs text-gray-500">
        <span>
          Version {state.version} · {state.wordCount} words · read-only
        </span>
        <button type="button" onClick={reload} className="underline">
          Reload
        </button>
      </div>
      <div className="rounded border border-gray-200 bg-white p-4 text-sm">
        <BenchMarkdown>{state.markdown}</BenchMarkdown>
      </div>
    </div>
  );
}
