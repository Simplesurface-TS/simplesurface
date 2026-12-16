"use client";

/**
 * /admin/payments — the cockpit "Payments" tile.
 *
 * Read-only RazorPay top-up analytics from GET /admin/payments:
 *   1. KPI cards (revenue USD-equiv, paid top-ups, credits sold, conversion %)
 *   2. Secondary stats (per-currency raw, disclosed FX, status breakdown,
 *      gateway config state)
 *   3. Top buyers (by credits purchased) — each links to the user drill-in
 *   4. Daily paid series, newest first
 *   5. Top-up pack catalogue (gateway config)
 *
 * Text-first per the "simple is beautiful" directive; shapes stay stable
 * so a chart can layer on later. Revenue mixing INR + USD is made honest
 * by a DISCLOSED FX rate (shown), never a hidden conversion. Subscriptions
 * aren't wired, so this is honestly top-ups only.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { toFiniteNumber } from "@/lib/num";

interface Pack {
  id: string;
  credits: number;
  inrMinor: number;
  usdMinor: number;
}
interface Gateway {
  configured: boolean;
  webhookConfigured: boolean;
  packs: Pack[];
}
interface StatusCounts {
  created: number;
  paid: number;
  failed: number;
}
interface PaymentTotals {
  revenueByCurrency: { USD: number; INR: number };
  revenueUsdEquiv: number;
  creditsSold: number;
  paidPayments: number;
  initiatedPayments: number;
  statusCounts: StatusCounts;
  conversionPct: number | null;
}
interface PaidDay {
  date: string;
  payments: number;
  credits: number;
  usd: number;
  inr: number;
}
interface Buyer {
  userId: string;
  email: string;
  name: string | null;
  payments: number;
  credits: number;
  usd: number;
  inr: number;
}
interface PaymentsResponse {
  days: number;
  usdInrRate: number;
  gateway: Gateway;
  totals: PaymentTotals;
  dailySeries: PaidDay[];
  topBuyers: Buyer[];
}

const WINDOW_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

function formatUsd(value: number | null | undefined): string {
  return `$${toFiniteNumber(value).toFixed(2)}`;
}
function formatInr(value: number | null | undefined): string {
  return `₹${toFiniteNumber(value).toFixed(2)}`;
}

export default function AdminPaymentsPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [days, setDays] = useState(90);
  const [data, setData] = useState<PaymentsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiFetch<PaymentsResponse>(`/admin/payments?days=${days}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load payments");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, days]);

  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold">Payments</h1>
          <p className="mt-1 text-sm text-gray-500">
            Razorpay top-up activity — revenue, conversion, and who&apos;s buying. INR shown raw and
            as a USD-equivalent at a disclosed rate.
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
          Loading payments…
        </div>
      ) : (
        <>
          {/* KPI cards */}
          <div className="mb-3 grid grid-cols-4 gap-3">
            <KpiCard label="Revenue (USD-equiv)" value={formatUsd(data.totals.revenueUsdEquiv)} />
            <KpiCard label="Paid top-ups" value={data.totals.paidPayments.toLocaleString()} />
            <KpiCard label="Credits sold" value={data.totals.creditsSold.toLocaleString()} />
            <KpiCard
              label="Conversion"
              value={
                data.totals.conversionPct === null
                  ? "—"
                  : `${data.totals.conversionPct.toFixed(1)}%`
              }
            />
          </div>

          {/* Secondary stats */}
          <div className="mb-6 flex flex-wrap gap-x-6 gap-y-1 rounded border border-gray-200 bg-white px-4 py-3 text-xs text-gray-600">
            <span>
              Revenue raw:{" "}
              <span className="font-medium text-gray-900">
                {formatUsd(data.totals.revenueByCurrency.USD)}
              </span>{" "}
              +{" "}
              <span className="font-medium text-gray-900">
                {formatInr(data.totals.revenueByCurrency.INR)}
              </span>
            </span>
            <span>
              FX: <span className="font-medium text-gray-900">₹{data.usdInrRate}/$</span>
            </span>
            <span>
              Initiated:{" "}
              <span className="font-medium text-gray-900">{data.totals.initiatedPayments}</span> (
              {data.totals.statusCounts.paid} paid · {data.totals.statusCounts.created} created ·{" "}
              {data.totals.statusCounts.failed} failed)
            </span>
            <span>
              Gateway:{" "}
              <span
                className={`font-medium ${
                  data.gateway.configured ? "text-green-700" : "text-amber-700"
                }`}
              >
                {data.gateway.configured ? "configured" : "not configured"}
              </span>
              {data.gateway.configured ? (
                <span className="text-gray-500">
                  {" "}
                  · webhook {data.gateway.webhookConfigured ? "on" : "off"}
                </span>
              ) : null}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Top buyers */}
            <section className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-100 px-4 py-3">
                <h2 className="text-sm font-semibold text-gray-900">Top buyers · by credits</h2>
              </div>
              <table className="w-full text-sm" aria-label="Top buyers by credits">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
                  <tr>
                    <th className="px-4 py-2 font-medium">User</th>
                    <th className="px-4 py-2 text-right font-medium">Top-ups</th>
                    <th className="px-4 py-2 text-right font-medium">Credits</th>
                    <th className="px-4 py-2 text-right font-medium">Paid</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.topBuyers.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-gray-500">
                        No paid top-ups in this window.
                      </td>
                    </tr>
                  ) : (
                    data.topBuyers.map((b) => (
                      <tr key={b.userId} className="hover:bg-gray-50">
                        <td className="px-4 py-2">
                          <Link
                            href={`/admin/users/${b.userId}`}
                            className="font-medium text-red-700 hover:underline"
                          >
                            {b.name || b.email}
                          </Link>
                          <div className="text-xs text-gray-500">{b.email}</div>
                        </td>
                        <td className="px-4 py-2 text-right text-gray-700">{b.payments}</td>
                        <td className="px-4 py-2 text-right font-medium text-gray-900">
                          {b.credits.toLocaleString()}
                        </td>
                        <td className="px-4 py-2 text-right text-gray-700">
                          {formatUsd(b.usd)} + {formatInr(b.inr)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>

            {/* Top-up pack catalogue */}
            <section className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-100 px-4 py-3">
                <h2 className="text-sm font-semibold text-gray-900">Top-up packs</h2>
              </div>
              <table className="w-full text-sm" aria-label="Top-up pack catalogue">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
                  <tr>
                    <th className="px-4 py-2 font-medium">Pack</th>
                    <th className="px-4 py-2 text-right font-medium">Credits</th>
                    <th className="px-4 py-2 text-right font-medium">INR</th>
                    <th className="px-4 py-2 text-right font-medium">USD</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.gateway.packs.map((p) => (
                    <tr key={p.id} className="hover:bg-gray-50">
                      <td className="px-4 py-2 capitalize text-gray-700">{p.id}</td>
                      <td className="px-4 py-2 text-right text-gray-900">
                        {p.credits.toLocaleString()}
                      </td>
                      <td className="px-4 py-2 text-right text-gray-700">
                        {formatInr(p.inrMinor / 100)}
                      </td>
                      <td className="px-4 py-2 text-right text-gray-700">
                        {formatUsd(p.usdMinor / 100)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>

          {/* Daily series */}
          <div className="mt-6 overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 className="text-sm font-semibold text-gray-900">
                Daily paid top-ups · newest first
              </h2>
            </div>
            <table className="w-full text-sm" aria-label="Daily paid top-ups">
              <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
                <tr>
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 text-right font-medium">Top-ups</th>
                  <th className="px-4 py-2 text-right font-medium">Credits</th>
                  <th className="px-4 py-2 text-right font-medium">USD</th>
                  <th className="px-4 py-2 text-right font-medium">INR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.dailySeries.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-gray-500">
                      No paid top-ups in this window.
                    </td>
                  </tr>
                ) : (
                  data.dailySeries.map((row) => (
                    <tr key={row.date} className="hover:bg-gray-50">
                      <td className="px-4 py-2 font-mono text-xs text-gray-700">{row.date}</td>
                      <td className="px-4 py-2 text-right text-gray-700">{row.payments}</td>
                      <td className="px-4 py-2 text-right text-gray-700">
                        {row.credits.toLocaleString()}
                      </td>
                      <td className="px-4 py-2 text-right text-gray-700">{formatUsd(row.usd)}</td>
                      <td className="px-4 py-2 text-right text-gray-700">{formatInr(row.inr)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function KpiCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-gray-200 bg-white p-4 shadow-sm">
      <div className="text-xs uppercase tracking-wider text-gray-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-gray-900">{value}</div>
    </div>
  );
}
