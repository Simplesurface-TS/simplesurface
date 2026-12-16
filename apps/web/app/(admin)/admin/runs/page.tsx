"use client";

/**
 * /admin/runs — Moe backend "Runs Explorer".
 *
 * A filterable, paginated table of every Moe chat run (Moe + custom
 * agents) with agent, model, status, cost, tokens, and a truncated error
 * preview. Click a row → /admin/runs/:id for the full transcript/error
 * drill-down. This is the self-serve replacement for hand-querying
 * moe_runs in the DB.
 *
 * PR agent-identity (§B.2) — this page used to read `skill_runs` and
 * filter on the retired skill taxonomy (research / market-sizing / swot).
 * That system was removed in PR-DEL; nothing has written a skill_runs row
 * since, so the page reported 0 runs across every filter and every date
 * range on accounts with real chat history. Repointed at `moe_runs` (the
 * real chat/agent runs), with an Agent column replacing the removed Skill
 * filter — status/cost/tokens are unchanged in spirit.
 *
 * Hits GET /admin/moe/runs. Text-first, mirrors /admin/usage's idiom
 * (Joshua's "simple is beautiful" directive).
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { toFiniteNumber } from "@/lib/num";

interface RunRow {
  id: string;
  title: string;
  status: string;
  agentId: string | null;
  agentName: string | null;
  modelId: string | null;
  modelLabel: string | null;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
  startedAt: string;
  lastMessageAt: string;
  endedAt: string | null;
  userId: string | null;
  userEmail: string | null;
  userName: string | null;
  workspaceId: string;
}

interface RunsResponse {
  days: number;
  limit: number;
  offset: number;
  total: number;
  statusCounts: Record<string, number>;
  rows: RunRow[];
}

const WINDOW_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 7, label: "7d" },
  { days: 30, label: "30d" },
  { days: 90, label: "90d" },
];

// `failed` is a UI pseudo-status = errored+aborted. moe_runs has no
// "refused" status (that was skill_runs-specific).
const STATUS_FILTERS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "All" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
  { value: "errored", label: "Errored" },
  { value: "aborted", label: "Aborted" },
  { value: "running", label: "Running" },
];

const PAGE_SIZE = 50;

function formatUsd(value: number | null | undefined): string {
  const v = toFiniteNumber(value);
  if (v === 0) return "$0";
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

function formatTokens(value: number): string {
  if (value < 1000) return value.toString();
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}K`;
  return `${(value / 1_000_000).toFixed(2)}M`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function StatusBadge({ status }: { status: string }) {
  const cls =
    status === "completed"
      ? "bg-green-100 text-green-700"
      : status === "errored"
        ? "bg-red-100 text-red-700"
        : status === "aborted"
          ? "bg-gray-200 text-gray-600"
          : status === "running"
            ? "bg-blue-100 text-blue-700"
            : "bg-gray-100 text-gray-600";
  return (
    <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${cls}`}>{status}</span>
  );
}

export default function AdminRunsPage() {
  const router = useRouter();
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [days, setDays] = useState(30);
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<RunsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Reset to the first page whenever a filter changes.
  useEffect(() => {
    setOffset(0);
  }, [days, status]);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      days: String(days),
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    if (status) params.set("status", status);
    apiFetch<RunsResponse>(`/admin/moe/runs?${params.toString()}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load runs");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, days, status, offset]);

  const total = data?.total ?? 0;
  const showingFrom = total === 0 ? 0 : offset + 1;
  const showingTo = Math.min(offset + PAGE_SIZE, total);
  const counts = data?.statusCounts ?? {};
  const failedCount = (counts.errored ?? 0) + (counts.aborted ?? 0);

  return (
    <div className="p-6">
      <div className="mb-4">
        <h1 className="text-xl font-semibold">Moe runs</h1>
        <p className="mt-1 text-sm text-gray-500">
          Every Moe chat run on the backend — agent, model, status, cost, tokens, errors. Click a
          row for the full transcript and error detail.
        </p>
      </div>

      {/* Health strip — status counts over the window. */}
      {data ? (
        <div className="mb-4 flex flex-wrap gap-2 text-xs">
          <CountPill label="Completed" n={counts.completed ?? 0} tone="green" />
          <CountPill label="Errored" n={counts.errored ?? 0} tone="red" />
          <CountPill label="Aborted" n={counts.aborted ?? 0} tone="gray" />
          <CountPill label="Running" n={counts.running ?? 0} tone="blue" />
        </div>
      ) : null}

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded border border-gray-200 bg-white p-1 text-sm">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.value || "all"}
              type="button"
              onClick={() => setStatus(f.value)}
              className={`rounded px-2.5 py-1 ${
                status === f.value ? "bg-gray-900 text-white" : "text-gray-700 hover:bg-gray-100"
              }`}
            >
              {f.label}
              {f.value === "failed" && data ? ` (${failedCount})` : ""}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded border border-gray-200 bg-white p-1 text-sm">
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt.days}
              type="button"
              onClick={() => setDays(opt.days)}
              className={`rounded px-2.5 py-1 ${
                days === opt.days ? "bg-gray-900 text-white" : "text-gray-700 hover:bg-gray-100"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : loading || !data ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading runs…
        </div>
      ) : (
        <div className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">When</th>
                <th className="px-4 py-2 font-medium">Agent</th>
                <th className="px-4 py-2 font-medium">Model</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">User</th>
                <th className="px-4 py-2 font-medium text-right">Cost</th>
                <th className="px-4 py-2 font-medium text-right">Tokens</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-gray-500">
                    No runs match these filters.
                  </td>
                </tr>
              ) : (
                data.rows.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => router.push(`/admin/runs/${r.id}`)}
                    className="cursor-pointer hover:bg-gray-50"
                  >
                    <td className="px-4 py-2 text-xs text-gray-500">{formatDate(r.startedAt)}</td>
                    <td className="px-4 py-2 text-xs text-gray-900">{r.agentName ?? "Moe"}</td>
                    <td className="px-4 py-2 font-mono text-xs text-gray-700">
                      {r.modelLabel ?? r.modelId ?? "—"}
                    </td>
                    <td className="px-4 py-2">
                      <StatusBadge status={r.status} />
                      {r.errorMessage ? (
                        <div
                          className="mt-0.5 max-w-xs truncate text-xs text-red-600"
                          title={r.errorMessage}
                        >
                          {r.errorMessage}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2">
                      <div className="text-xs text-gray-700">{r.userName ?? "—"}</div>
                      <div className="text-xs text-gray-400">{r.userEmail ?? ""}</div>
                    </td>
                    <td className="px-4 py-2 text-right text-gray-700">{formatUsd(r.costUsd)}</td>
                    <td className="px-4 py-2 text-right text-gray-500">
                      {formatTokens(r.inputTokens + r.outputTokens)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          {/* Pager */}
          <div className="flex items-center justify-between border-t border-gray-100 px-4 py-3 text-sm text-gray-600">
            <span>
              {showingFrom}–{showingTo} of {total}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                className="rounded border border-gray-200 px-3 py-1 disabled:opacity-40 enabled:hover:bg-gray-100"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
                className="rounded border border-gray-200 px-3 py-1 disabled:opacity-40 enabled:hover:bg-gray-100"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CountPill({
  label,
  n,
  tone,
}: {
  label: string;
  n: number;
  tone: "green" | "red" | "gray" | "blue";
}) {
  const cls = {
    green: "bg-green-50 text-green-700 border-green-200",
    red: "bg-red-50 text-red-700 border-red-200",
    gray: "bg-gray-50 text-gray-600 border-gray-200",
    blue: "bg-blue-50 text-blue-700 border-blue-200",
  }[tone];
  return (
    <span className={`rounded border px-2 py-1 ${cls}`}>
      {label}: <strong>{n}</strong>
    </span>
  );
}
