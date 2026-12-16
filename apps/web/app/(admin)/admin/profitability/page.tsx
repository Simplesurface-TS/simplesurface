"use client";

/**
 * /admin/profitability — Phase 7 (longitudinal margin).
 *
 * The founder's unit-economics view: REVENUE (paid payments) − COGS
 * (real inference spend) = gross margin, over a configurable window
 * (30/90/365 days). Hits GET /admin/profitability.
 *
 *   1. KPI cards (revenue USD-equiv, COGS, gross margin, margin %)
 *   2. Secondary stats (per-currency revenue, paid payments, runs,
 *      outstanding credit liability, disclosed FX rate)
 *   3. Daily series — revenue / COGS / margin, newest first
 *
 * Text-first per Joshua's "simple is beautiful" directive; the data
 * shape stays stable so a chart can layer on later. Revenue mixing
 * INR + USD is made honest by a DISCLOSED FX rate (shown in the UI),
 * never a hidden conversion.
 */

import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { toFiniteNumber } from "@/lib/num";

interface ProfitTotals {
  revenueUsd: number;
  revenueByCurrency: { USD: number; INR: number };
  cogsUsd: number;
  grossMarginUsd: number;
  marginPct: number | null;
  paidPayments: number;
  runs: number;
  outstandingCredits: number;
}

interface ProfitDay {
  date: string;
  revenueUsd: number;
  cogsUsd: number;
  marginUsd: number;
}

interface CostByType {
  cloudUsd: number;
  fixedUsd: number;
  variableUsd: number;
  perUser: { cloudUsd: number; fixedUsd: number; variableUsd: number } | null;
}

interface BreakEven {
  monthlyCostsUsd: number;
  avgRevenuePerSaleUsd: number | null;
  avgRevenuePerPayingUserUsd: number | null;
  salesNeeded: number | null;
  usersNeeded: number | null;
}

interface CostInputs {
  monthlyCloudCostUsd: number;
  monthlyFixedCostUsd: number;
  variableCostPerUserUsd: number;
  seeded: boolean;
}

interface ProfitResponse {
  days: number;
  usdInrRate: number;
  totals: ProfitTotals;
  dailySeries: ProfitDay[];
  totalUsers: number;
  costInputs: CostInputs;
  costByType: CostByType;
  breakEven: BreakEven;
}

const WINDOW_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

function formatUsd(value: number | null | undefined): string {
  const n = toFiniteNumber(value);
  const neg = n < 0;
  const v = Math.abs(n);
  const body = v < 0.01 && v > 0 ? v.toFixed(4) : v.toFixed(2);
  return `${neg ? "-" : ""}$${body}`;
}

function formatInr(value: number): string {
  return `₹${value.toFixed(2)}`;
}

function fetchProfitability(days: number) {
  return apiFetch<ProfitResponse>(`/admin/profitability?days=${days}`);
}

export default function AdminProfitabilityPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [days, setDays] = useState(90);
  const [data, setData] = useState<ProfitResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refetch = () => {
    if (!clerkLoaded || !isSignedIn) return Promise.resolve();
    setError(null);
    return fetchProfitability(days)
      .then((res) => setData(res))
      .catch((err: Error) => setError(err.message ?? "Failed to load profitability"));
  };

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchProfitability(days)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load profitability");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, days]);

  const marginPositive = (data?.totals.grossMarginUsd ?? 0) >= 0;

  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold">Profitability</h1>
          <p className="mt-1 text-sm text-gray-500">
            Revenue (paid top-ups &amp; plans) minus real inference cost. INR converted to USD at a
            disclosed rate for the margin view.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded border border-gray-200 bg-white p-1 text-sm">
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt.days}
              type="button"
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
          Loading profitability…
        </div>
      ) : (
        <>
          {/* KPI cards */}
          <div className="mb-3 grid grid-cols-4 gap-3">
            <KpiCard label="Revenue (USD-equiv)" value={formatUsd(data.totals.revenueUsd)} />
            <KpiCard label="COGS (inference)" value={formatUsd(data.totals.cogsUsd)} />
            <KpiCard
              label="Gross margin"
              value={formatUsd(data.totals.grossMarginUsd)}
              tone={marginPositive ? "good" : "bad"}
            />
            <KpiCard
              label="Margin %"
              value={data.totals.marginPct === null ? "—" : `${data.totals.marginPct.toFixed(1)}%`}
              tone={data.totals.marginPct === null ? undefined : marginPositive ? "good" : "bad"}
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
              Paid payments:{" "}
              <span className="font-medium text-gray-900">{data.totals.paidPayments}</span>
            </span>
            {/* Sprint M3-D (M1-R2) — "Skill runs" was legacy wording from the
                retired skills system. The count is COUNT(DISTINCT
                moe_run_id/legacy_skill_run_id) over metered_usage_events
                (see admin/profitability.ts) — a metered Moe-run count, not
                a "skill" concept that still exists. */}
            <span>
              Moe runs: <span className="font-medium text-gray-900">{data.totals.runs}</span>
            </span>
            <span>
              Outstanding credits:{" "}
              <span className="font-medium text-gray-900">
                {data.totals.outstandingCredits.toLocaleString()}
              </span>
            </span>
          </div>

          {/* Cost-by-type + break-even (item D) */}
          <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <CostInputsForm
              costInputs={data.costInputs}
              totalUsers={data.totalUsers}
              costByType={data.costByType}
              onSaved={refetch}
            />
            <BreakEvenCard breakEven={data.breakEven} />
          </div>

          {/* Daily series */}
          <div className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 className="text-sm font-semibold text-gray-900">
                Daily revenue vs cost · newest first
              </h2>
            </div>
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
                <tr>
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 font-medium text-right">Revenue</th>
                  <th className="px-4 py-2 font-medium text-right">COGS</th>
                  <th className="px-4 py-2 font-medium text-right">Margin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.dailySeries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-gray-500">
                      No revenue or runs in this window.
                    </td>
                  </tr>
                ) : (
                  data.dailySeries.map((row) => (
                    <tr key={row.date} className="hover:bg-gray-50">
                      <td className="px-4 py-2 font-mono text-xs text-gray-700">{row.date}</td>
                      <td className="px-4 py-2 text-right text-gray-700">
                        {formatUsd(row.revenueUsd)}
                      </td>
                      <td className="px-4 py-2 text-right text-gray-700">
                        {formatUsd(row.cogsUsd)}
                      </td>
                      <td
                        className={`px-4 py-2 text-right font-medium ${
                          row.marginUsd >= 0 ? "text-green-700" : "text-red-700"
                        }`}
                      >
                        {formatUsd(row.marginUsd)}
                      </td>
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

function KpiCard({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
  const valueColor =
    tone === "good" ? "text-green-700" : tone === "bad" ? "text-red-700" : "text-gray-900";
  return (
    <div className="rounded border border-gray-200 bg-white p-4 shadow-sm">
      <div className="text-xs uppercase tracking-wider text-gray-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${valueColor}`}>{value}</div>
    </div>
  );
}

/**
 * Admin-editable cost-by-type inputs (item D). Cloud + fixed are
 * monthly totals; variable is already per-user. Saving PUTs the
 * singleton row and re-fetches the parent's profitability data so the
 * break-even card recomputes off the new numbers immediately.
 */
function CostInputsForm({
  costInputs,
  totalUsers,
  costByType,
  onSaved,
}: {
  costInputs: CostInputs;
  totalUsers: number;
  costByType: CostByType;
  onSaved: () => Promise<void>;
}) {
  const [cloud, setCloud] = useState(String(costInputs.monthlyCloudCostUsd));
  const [fixed, setFixed] = useState(String(costInputs.monthlyFixedCostUsd));
  const [variable, setVariable] = useState(String(costInputs.variableCostPerUserUsd));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      await apiFetch("/admin/profitability/cost-inputs", {
        method: "PUT",
        body: JSON.stringify({
          monthlyCloudCostUsd: Number(cloud) || 0,
          monthlyFixedCostUsd: Number(fixed) || 0,
          variableCostPerUserUsd: Number(variable) || 0,
        }),
      });
      await onSaved();
    } catch (err) {
      setSaveError((err as Error).message ?? "Failed to save cost inputs");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="text-sm font-semibold text-gray-900">Cost by type (amortized, per user)</h2>
      <p className="mt-1 text-xs text-gray-500">
        Costs metering doesn&apos;t capture — set once, editable anytime. {totalUsers} current user
        {totalUsers === 1 ? "" : "s"}.
      </p>

      <div className="mt-3 grid grid-cols-3 gap-3">
        <label className="text-xs text-gray-600">
          Cloud / mo ($)
          <input
            type="number"
            min={0}
            step="0.01"
            value={cloud}
            onChange={(e) => setCloud(e.target.value)}
            className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-sm"
          />
          <div className="mt-0.5 text-gray-400">
            {costByType.perUser ? `${formatUsd(costByType.perUser.cloudUsd)}/user` : "—"}
          </div>
        </label>
        <label className="text-xs text-gray-600">
          Fixed / mo ($)
          <input
            type="number"
            min={0}
            step="0.01"
            value={fixed}
            onChange={(e) => setFixed(e.target.value)}
            className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-sm"
          />
          <div className="mt-0.5 text-gray-400">
            {costByType.perUser ? `${formatUsd(costByType.perUser.fixedUsd)}/user` : "—"}
          </div>
        </label>
        <label className="text-xs text-gray-600">
          Variable ($/user)
          <input
            type="number"
            min={0}
            step="0.01"
            value={variable}
            onChange={(e) => setVariable(e.target.value)}
            className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-sm"
          />
          <div className="mt-0.5 text-gray-400">{formatUsd(costByType.variableUsd)} total</div>
        </label>
      </div>

      <button
        type="button"
        onClick={() => void save()}
        disabled={saving}
        className="mt-3 rounded bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50"
      >
        {saving ? "Saving…" : "Save"}
      </button>
      {saveError ? <div className="mt-2 text-xs text-red-700">{saveError}</div> : null}
      {!costInputs.seeded ? (
        <div className="mt-2 text-xs text-amber-700">
          Not set yet — showing zeros until saved once.
        </div>
      ) : null}
    </div>
  );
}

/** Break-even (item D) — null figures render "—", never a fake number. */
function BreakEvenCard({ breakEven }: { breakEven: BreakEven }) {
  return (
    <div className="rounded border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="text-sm font-semibold text-gray-900">Break-even</h2>
      <dl className="mt-3 space-y-2 text-sm">
        <div className="flex items-baseline justify-between">
          <dt className="text-gray-500">Monthly costs</dt>
          <dd className="font-medium text-gray-900">{formatUsd(breakEven.monthlyCostsUsd)}</dd>
        </div>
        <div className="flex items-baseline justify-between">
          <dt className="text-gray-500">Avg revenue / sale</dt>
          <dd className="font-medium text-gray-900">
            {breakEven.avgRevenuePerSaleUsd === null
              ? "—"
              : formatUsd(breakEven.avgRevenuePerSaleUsd)}
          </dd>
        </div>
        <div className="flex items-baseline justify-between">
          <dt className="text-gray-500">Avg revenue / paying user</dt>
          <dd className="font-medium text-gray-900">
            {breakEven.avgRevenuePerPayingUserUsd === null
              ? "—"
              : formatUsd(breakEven.avgRevenuePerPayingUserUsd)}
          </dd>
        </div>
        <div className="flex items-baseline justify-between border-t border-gray-100 pt-2">
          <dt className="text-gray-700 font-medium">Sales needed to break even</dt>
          <dd className="font-semibold text-gray-900">
            {breakEven.salesNeeded === null ? "—" : breakEven.salesNeeded.toLocaleString()}
          </dd>
        </div>
        <div className="flex items-baseline justify-between">
          <dt className="text-gray-700 font-medium">Users needed to break even</dt>
          <dd className="font-semibold text-gray-900">
            {breakEven.usersNeeded === null ? "—" : breakEven.usersNeeded.toLocaleString()}
          </dd>
        </div>
      </dl>
    </div>
  );
}
