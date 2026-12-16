"use client";

/**
 * /admin/runs/:id — per-run drill-down.
 *
 * The full forensic view of one Moe chat run: agent, model, status,
 * cost/token breakdown, timing, the raw error message, and the full
 * message transcript (segments + tool calls). Hits GET /admin/moe/runs/:id.
 *
 * PR agent-identity (§B.2) — this page used to show a skill run's
 * input/output/refusal JSON (the Skills system was deleted in PR-DEL, so
 * it could never actually load one). Repointed at the real per-run data:
 * `moe_runs` + its `moe_messages` transcript. There's no 1:1 analog for
 * "input/output JSON" on a multi-turn chat run, so the transcript (each
 * message's segments + normalized tool calls) is rendered as the
 * equivalent forensic detail — same idea, chat shape instead of a single
 * request/response pair.
 */

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { toFiniteNumber } from "@/lib/num";

interface RunMessage {
  id: string;
  role: string;
  segments: unknown;
  tool_calls: unknown;
  sequence_num: number;
  created_at: string;
}

interface RunDetail {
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
  cacheCreationTokens: number;
  errorMessage: string | null;
  stopReason: string | null;
  fallbackUsed: boolean;
  startedAt: string;
  lastMessageAt: string;
  endedAt: string | null;
  user: { id: string | null; email: string | null; name: string | null };
  workspaceId: string;
  messages: RunMessage[];
}

function formatUsd(value: number | null | undefined): string {
  const v = toFiniteNumber(value);
  if (v === 0) return "$0";
  // Drill-down view shows 4dp throughout for forensic precision.
  return `$${v.toFixed(4)}`;
}

function formatDuration(startIso: string, endIso: string | null): string {
  if (!endIso) return "—";
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s - m * 60)}s`;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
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
    <span className={`inline-block rounded px-2 py-0.5 text-sm font-medium ${cls}`}>{status}</span>
  );
}

function RoleBadge({ role }: { role: string }) {
  const cls = role === "user" ? "bg-blue-100 text-blue-700" : "bg-purple-100 text-purple-700";
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${cls}`}>{role}</span>
  );
}

/**
 * One message's JSON, closed until opened: nothing is stringified or laid out for a closed block. A long eval chat has
 * hundreds of messages, and printing every one of them up front held the tab's renderer for seconds.
 */
function JsonBlock({ title, value }: { title: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  if (value == null) return null;
  return (
    <details
      className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer border-b border-gray-100 px-4 py-2 text-sm font-semibold text-gray-900">
        {title}
      </summary>
      {open ? (
        <pre className="max-h-96 overflow-auto bg-gray-50 px-4 py-3 text-xs leading-relaxed text-gray-800">
          {JSON.stringify(value, null, 2)}
        </pre>
      ) : null}
    </details>
  );
}

export default function AdminRunDetailPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState<RunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn || !id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiFetch<RunDetail>(`/admin/moe/runs/${id}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load run");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, id]);

  return (
    <div className="p-6">
      <button
        type="button"
        onClick={() => router.push("/admin/runs")}
        className="mb-4 text-sm text-gray-500 hover:text-gray-800"
      >
        ← Back to runs
      </button>

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : loading || !data ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading run…
        </div>
      ) : (
        <div className="space-y-5">
          {/* Header */}
          <div className="flex items-center gap-3">
            <h1 className="text-lg font-semibold text-gray-900">{data.title || "Untitled chat"}</h1>
            <StatusBadge status={data.status} />
            <span className="text-xs text-gray-400">{data.agentName ?? "Moe"}</span>
          </div>

          {/* KPI strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Kpi label="Cost" value={formatUsd(data.costUsd)} />
            <Kpi label="Duration" value={formatDuration(data.startedAt, data.endedAt)} />
            <Kpi label="Input tokens" value={data.inputTokens.toLocaleString()} />
            <Kpi label="Output tokens" value={data.outputTokens.toLocaleString()} />
            <Kpi label="Cache creation" value={data.cacheCreationTokens.toLocaleString()} />
            <Kpi
              label="Model"
              value={data.modelLabel ?? data.modelId ?? "Platform default"}
              small
            />
            <Kpi label="Started" value={formatDate(data.startedAt)} small />
            <Kpi label="Last message" value={formatDate(data.lastMessageAt)} small />
          </div>

          {/* Meta */}
          <div className="rounded border border-gray-200 bg-white px-4 py-3 text-sm shadow-sm">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
              <MetaRow label="Run id" value={data.id} mono />
              <MetaRow
                label="User"
                value={data.user.email ? `${data.user.name ?? ""} <${data.user.email}>` : "—"}
              />
              <MetaRow label="Workspace id" value={data.workspaceId} mono />
              <MetaRow label="Agent" value={data.agentName ?? "Moe (default)"} />
              <MetaRow label="Stop reason" value={data.stopReason ?? "—"} />
              <MetaRow label="Fallback model used" value={data.fallbackUsed ? "Yes" : "No"} />
            </dl>
          </div>

          {/* Error — prominent when present */}
          {data.errorMessage ? (
            <div className="overflow-hidden rounded border border-red-200 bg-red-50 shadow-sm">
              <div className="border-b border-red-100 px-4 py-2 text-sm font-semibold text-red-800">
                Error
              </div>
              <pre className="max-h-72 overflow-auto px-4 py-3 text-xs leading-relaxed text-red-700">
                {data.errorMessage}
              </pre>
            </div>
          ) : null}

          {/* Transcript — the chat-run equivalent of a skill run's input/output.
              Each message's raw segments + normalized tool calls, in order. */}
          <div className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
            <div className="border-b border-gray-100 px-4 py-2 text-sm font-semibold text-gray-900">
              Transcript ({data.messages.length} message{data.messages.length === 1 ? "" : "s"})
            </div>
            {data.messages.length === 0 ? (
              <div className="px-4 py-6 text-center text-sm text-gray-500">
                No messages persisted for this run.
              </div>
            ) : (
              <div className="divide-y divide-gray-100">
                {data.messages.map((m) => (
                  <div key={m.id} className="px-4 py-3">
                    <div className="mb-1.5 flex items-center gap-2">
                      <RoleBadge role={m.role} />
                      <span className="text-xs text-gray-400">#{m.sequence_num}</span>
                      <span className="text-xs text-gray-400">{formatDate(m.created_at)}</span>
                    </div>
                    <JsonBlock title="Segments" value={m.segments} />
                    {Array.isArray(m.tool_calls) && m.tool_calls.length > 0 ? (
                      <div className="mt-2">
                        <JsonBlock title="Tool calls" value={m.tool_calls} />
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, small }: { label: string; value: string; small?: boolean }) {
  return (
    <div className="rounded border border-gray-200 bg-white p-3 shadow-sm">
      <div className="text-xs uppercase tracking-wider text-gray-500">{label}</div>
      <div className={`mt-1 font-semibold text-gray-900 ${small ? "text-xs" : "text-lg"}`}>
        {value}
      </div>
    </div>
  );
}

function MetaRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-2 py-0.5">
      <dt className="w-40 shrink-0 text-gray-500">{label}</dt>
      <dd className={`break-all text-gray-800 ${mono ? "font-mono text-xs" : ""}`}>{value}</dd>
    </div>
  );
}
