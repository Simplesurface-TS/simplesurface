"use client";

/**
 * /admin/inference-costs — provider observability (Sprint 4 / item D,
 * Admin.pdf Goal 2). Total inference cost by time window, by model, by
 * provider, and by step (the metered_usage_events.operation column —
 * llm.chat / llm.citation_judge / docai.extract / etc.).
 *
 * Distinct from /admin/usage (skill_runs-based, coarser) and
 * /admin/profitability (also skill_runs-based, for revenue/margin) —
 * this reads metered_usage_events, the finer-grained per-tool-call cost
 * ledger. See routes/admin/inference-costs.ts's header comment.
 */

import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";

type WindowKey = "1h" | "24h" | "7d" | "30d" | "all" | "custom";

const WINDOW_TABS: ReadonlyArray<{ key: WindowKey; label: string }> = [
  { key: "1h", label: "1 Hour" },
  { key: "24h", label: "24 Hours" },
  { key: "7d", label: "1 Week" },
  { key: "30d", label: "1 Month" },
  { key: "all", label: "All Time" },
  { key: "custom", label: "Custom" },
];

interface Bucket {
  costUsd: number;
  events: number;
}
interface ModelBucket extends Bucket {
  model: string;
}
interface ProviderBucket extends Bucket {
  provider: string;
}
interface StepBucket extends Bucket {
  operation: string;
}
interface DailyBucket extends Bucket {
  date: string;
}

interface InferenceCostsResponse {
  window: { key: WindowKey; sinceIso: string | null; untilIso: string | null };
  totals: Bucket;
  byModel: ModelBucket[];
  byProvider: ProviderBucket[];
  byStep: StepBucket[];
  dailySeries: DailyBucket[];
}

function formatUsd(v: number): string {
  return `$${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

function toDateInputValue(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function BreakdownTable({
  title,
  labelKey,
  totalCostUsd,
  rows,
}: {
  title: string;
  labelKey: string;
  totalCostUsd: number;
  rows: Array<{ label: string; costUsd: number; events: number }>;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
      <header className="border-b border-gray-100 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
      </header>
      {rows.length === 0 ? (
        <div className="p-4 text-sm text-gray-500">No cost in this window.</div>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-500">
            <tr>
              <th className="px-3 py-2 font-medium">{labelKey}</th>
              <th className="px-3 py-2 text-right font-medium">Events</th>
              <th className="px-3 py-2 text-right font-medium">Cost</th>
              <th className="px-3 py-2 text-right font-medium">Share</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((r) => (
              <tr key={r.label} className="hover:bg-gray-50">
                <td className="px-3 py-2 font-mono text-xs text-gray-800">{r.label}</td>
                <td className="px-3 py-2 text-right text-gray-700">{r.events.toLocaleString()}</td>
                <td className="px-3 py-2 text-right text-gray-900">{formatUsd(r.costUsd)}</td>
                <td className="px-3 py-2 text-right text-gray-500">
                  {totalCostUsd > 0 ? `${Math.round((r.costUsd / totalCostUsd) * 100)}%` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function AdminInferenceCostsPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [window_, setWindow] = useState<WindowKey>("7d");
  const [customFrom, setCustomFrom] = useState(() =>
    toDateInputValue(new Date(Date.now() - 30 * 86400000))
  );
  const [customTo, setCustomTo] = useState(() => toDateInputValue(new Date()));
  const [data, setData] = useState<InferenceCostsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    if (window_ === "custom" && (!customFrom || !customTo)) return;
    let cancelled = false;
    setError(null);
    const params = new URLSearchParams({ window: window_ });
    if (window_ === "custom") {
      params.set("fromIso", new Date(customFrom).toISOString());
      params.set("toIso", new Date(`${customTo}T23:59:59.999Z`).toISOString());
    }
    apiFetch<InferenceCostsResponse>(`/admin/inference-costs?${params.toString()}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load inference costs");
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, window_, customFrom, customTo]);

  return (
    <div className="p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Inference costs</h1>
          <p className="mt-1 text-sm text-gray-500">
            Real provider spend from metered_usage_events, by model / provider / step.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-gray-200 bg-white p-0.5">
          {WINDOW_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setWindow(tab.key)}
              className={`rounded px-2.5 py-1 text-xs transition-colors ${
                window_ === tab.key
                  ? "bg-red-600 text-white"
                  : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {window_ === "custom" ? (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-gray-200 bg-white px-3 py-2 text-xs text-gray-600">
          <label htmlFor="ic-from">From</label>
          <input
            id="ic-from"
            type="date"
            value={customFrom}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="rounded border border-gray-300 px-1.5 py-0.5"
          />
          <label htmlFor="ic-to">To</label>
          <input
            id="ic-to"
            type="date"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            className="rounded border border-gray-300 px-1.5 py-0.5"
          />
        </div>
      ) : null}

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : !data ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading…
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <div className="text-xs font-medium uppercase tracking-wider text-gray-500">
                Total cost
              </div>
              <div className="mt-1 text-2xl font-semibold text-gray-900">
                {formatUsd(data.totals.costUsd)}
              </div>
            </div>
            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <div className="text-xs font-medium uppercase tracking-wider text-gray-500">
                Metered events
              </div>
              <div className="mt-1 text-2xl font-semibold text-gray-900">
                {data.totals.events.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <BreakdownTable
              title="By model"
              labelKey="Model"
              totalCostUsd={data.totals.costUsd}
              rows={data.byModel.map((r) => ({
                label: r.model,
                costUsd: r.costUsd,
                events: r.events,
              }))}
            />
            <BreakdownTable
              title="By provider"
              labelKey="Provider"
              totalCostUsd={data.totals.costUsd}
              rows={data.byProvider.map((r) => ({
                label: r.provider,
                costUsd: r.costUsd,
                events: r.events,
              }))}
            />
            <BreakdownTable
              title="By step"
              labelKey="Operation"
              totalCostUsd={data.totals.costUsd}
              rows={data.byStep.map((r) => ({
                label: r.operation,
                costUsd: r.costUsd,
                events: r.events,
              }))}
            />
          </div>

          <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
            <header className="border-b border-gray-100 px-4 py-2.5">
              <h2 className="text-sm font-semibold text-gray-900">Daily cost</h2>
            </header>
            {data.dailySeries.length === 0 ? (
              <div className="p-4 text-sm text-gray-500">No cost in this window.</div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Date</th>
                    <th className="px-3 py-2 text-right font-medium">Events</th>
                    <th className="px-3 py-2 text-right font-medium">Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.dailySeries.map((d) => (
                    <tr key={d.date} className="hover:bg-gray-50">
                      <td className="px-3 py-2 text-gray-700">{d.date}</td>
                      <td className="px-3 py-2 text-right text-gray-700">
                        {d.events.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right text-gray-900">{formatUsd(d.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
