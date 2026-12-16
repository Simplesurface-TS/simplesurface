"use client";

/**
 * cm-alert — one quiet line under the top bar while a service problem is posted (Moe slow or down, a provider out).
 * Dismissable per person; it comes back if the admin updates the notice. Nothing when there is no problem.
 *
 * It also keeps the notices fresh for the bell (lib/comms.ts): on load, when the window comes back into focus (at most
 * once a minute), and every five minutes. It is mounted with the shell, so it is the one place that asks.
 */

import { useEffect } from "react";
import { X } from "lucide-react";
import { NOTICE_COPY, useNoticesStore } from "@/lib/comms";

const POLL_MS = 5 * 60_000;
const FOCUS_GAP_MS = 60_000;

export function NoticeLine() {
  const problem = useNoticesStore((s) => s.problem);
  const load = useNoticesStore((s) => s.load);
  const dismiss = useNoticesStore((s) => s.dismiss);

  useEffect(() => {
    let last = Date.now();
    void load();
    const refresh = () => {
      if (Date.now() - last < FOCUS_GAP_MS) return;
      last = Date.now();
      void load();
    };
    const timer = setInterval(() => {
      last = Date.now();
      void load();
    }, POLL_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  if (!problem) return null;
  const serious = problem.severity === "serious";
  return (
    <div
      role="status"
      data-testid="notice-line"
      className={
        serious
          ? "flex items-center gap-2 bg-red-50 px-4 py-1.5 text-xs text-red-800 dark:bg-red-950 dark:text-red-200"
          : "flex items-center gap-2 bg-paper-parchment px-4 py-1.5 text-xs text-ink-dark"
      }
    >
      <p
        className="min-w-0 flex-1 truncate text-center"
        title={problem.body ? `${problem.title} — ${problem.body}` : problem.title}
      >
        <span className="font-semibold">{problem.title}</span>
        {problem.body ? <span> — {problem.body}</span> : null}
      </p>
      <button
        type="button"
        onClick={() => dismiss(problem.id)}
        aria-label={NOTICE_COPY.dismiss}
        title={NOTICE_COPY.dismiss}
        className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  );
}
