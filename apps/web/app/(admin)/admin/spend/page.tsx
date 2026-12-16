"use client";

/**
 * /admin/spend — the cockpit "Spend" tile.
 *
 * Real GCP infrastructure cost from the BigQuery billing export (GET
 * /admin/spend): net cost by service, a daily series, and a monthly
 * run-rate projection. Until the export populates (~24h after enabling)
 * the tile honestly shows an "awaiting data" state — never a fake $0.
 *
 * Text-first per the "simple is beautiful" directive.
 */

import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { toFiniteNumber } from "@/lib/num";

interface ServiceCost {
  service: string;
  cost: number;
}
interface SpendDay {
  date: string;
  cost: number;
}
interface SpendResponse {
  days: number;
  available: boolean;
  reason?: string;
  currency?: string;
  totalCost?: number;
  projectedMonthlyCost?: number | null;
  byService?: ServiceCost[];
  dailySeries?: SpendDay[];
}

const WINDOW_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
];

function money(currency: string, value: number | null | undefined): string {
  const n = toFiniteNumber(value);
  return `${currency} ${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function reasonText(reason: string | undefined): string {
  if (reason === "awaiting_export")
    return "Awaiting billing-export data — Google populates the table within ~24h of enabling the export. This tile will fill in automatically.";
  if (reason === "no_gcp_token")
    return "Cost data unavailable — the API couldn't obtain a GCP token.";
  if (reason === "query_timeout")
    return "BigQuery did not finish within the request window — try a narrower time window or retry in a moment.";
  if (reason === "bad_bq_identifier")
    return "Billing export dataset/table is misconfigured — check the BILLING_BQ_DATASET / BILLING_BQ_TABLE env.";
  return reason ?? "Cost data is not available yet.";
}

export default function AdminSpendPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [days, setDays] = useState(30);
  const [data, setData] = useState<SpendResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiFetch<SpendResponse>(`/admin/spend?days=${days}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load spend");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, days]);

  const currency = data?.currency ?? "USD";
  const peak = data?.dailySeries?.length ? Math.max(0, ...data.dailySeries.map((d) => d.cost)) : 0;

  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold">Spend</h1>
          <p className="mt-1 text-sm text-gray-500">
            GCP infrastructure cost (net of credits) from the BigQuery billing export — distinct
            from inference COGS on Usage / Profitability.
          </p>
        </div>
        <div
          role="group"
          aria-label="Time window"
          className="flex items-center gap-1 rounded border border-gray-200 bg-white p-1 text-sm"
        >
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt.days}
              type="button"
              aria-pressed={days === opt.days}
              onClick={() => setDays(opt.days)}
              className={`rounded px-3 py-1 ${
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
          Loading spend…
        </div>
      ) : !data.available ? (
        <div className="rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          {reasonText(data.reason)}
        </div>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3">
            <div className="rounded border border-gray-200 bg-white p-4 shadow-sm">
              <div className="text-xs uppercase tracking-wider text-gray-500">
                Total · {data.days}d
              </div>
              <div className="mt-1 text-2xl font-semibold text-gray-900">
                {money(currency, data.totalCost)}
              </div>
            </div>
            <div className="rounded border border-gray-200 bg-white p-4 shadow-sm">
              <div className="text-xs uppercase tracking-wider text-gray-500">
                Projected monthly
              </div>
              {data.projectedMonthlyCost == null ? (
                <>
                  <div className="mt-1 text-lg font-medium text-gray-400">—</div>
                  <div className="mt-0.5 text-xs text-gray-500">
                    Need ≥3 days of data to project honestly
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-1 text-2xl font-semibold text-gray-900">
                    {money(currency, data.projectedMonthlyCost)}
                  </div>
                  <div className="mt-0.5 text-xs text-gray-500">at current run-rate</div>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-100 px-4 py-3">
                <h2 className="text-sm font-semibold text-gray-900">By service</h2>
              </div>
              <table className="w-full text-sm" aria-label="Cost by service">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
                  <tr>
                    <th className="px-4 py-2 font-medium">Service</th>
                    <th className="px-4 py-2 text-right font-medium">Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(data.byService ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={2} className="px-4 py-6 text-center text-gray-500">
                        No cost in this window.
                      </td>
                    </tr>
                  ) : (
                    (data.byService ?? []).map((s) => (
                      <tr key={s.service} className="hover:bg-gray-50">
                        <td className="px-4 py-2 text-gray-700">{s.service}</td>
                        <td className="px-4 py-2 text-right font-medium text-gray-900">
                          {money(currency, s.cost)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>

            <section className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-100 px-4 py-3">
                <h2 className="text-sm font-semibold text-gray-900">Daily · newest first</h2>
              </div>
              <table className="w-full text-sm" aria-label="Daily spend">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
                  <tr>
                    <th className="px-4 py-2 font-medium">Date</th>
                    <th className="px-4 py-2 text-right font-medium">Cost</th>
                    <th className="w-1/3 px-4 py-2 font-medium">Relative</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(data.dailySeries ?? []).map((d) => (
                    <tr key={d.date} className="hover:bg-gray-50">
                      <td className="px-4 py-2 font-mono text-xs text-gray-700">{d.date}</td>
                      <td className="px-4 py-2 text-right text-gray-900">
                        {money(currency, d.cost)}
                      </td>
                      <td className="px-4 py-2">
                        <div className="h-2 w-full rounded bg-gray-100">
                          <div
                            className="h-2 rounded bg-gray-500"
                            style={{
                              width: peak > 0 ? `${Math.round((d.cost / peak) * 100)}%` : "0%",
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
