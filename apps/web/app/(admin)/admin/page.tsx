"use client";

/**
 * /admin: Today. What needs the founder, then how the picked window went: active people, chats, what AI cost us
 * and what customers were charged, how it's used (sign-ups, first questions, files made, money added), AI cost per
 * day, and the organizations and people who cost the most. Each
 * organization or person is a one-click drill-in (/admin/tenants/:orgId, /admin/users/:userId).
 *
 * Data: GET /admin/overview?days=N (apps/api/src/routes/admin/overview.ts), one round-trip. Everything follows the
 * range picker except the team spend line in "Needs you", which is today's.
 *
 * The (admin) layout already gated the route on admin status; the `useAuth().isLoaded` check guards apiFetch
 * against the Clerk-hydration race on a hard refresh (same pattern as every other admin page).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { toFiniteNumber } from "@/lib/num";
import { AiCostLine, type AiCostPoint } from "./ai-cost-line";
import { NeedsYouStrip, needsYouItems, type NeedsYouData } from "./needs-you-strip";
import { UsageBand, type UsageData } from "./usage-band";

interface OverviewResponse {
  days: number;
  counts: { orgs: number; users: number; workspaces: number; activeUsers: number };
  totals: { chats: number; aiCostUsd: number; chargedUsd: number };
  dailySeries: AiCostPoint[];
  topOrgs: Array<{
    orgId: string;
    name: string;
    isPersonal: boolean;
    chats: number;
    aiCostUsd: number;
    chargedUsd: number;
  }>;
  topUsers: Array<{
    userId: string;
    email: string;
    name: string;
    chats: number;
    aiCostUsd: number;
    chargedUsd: number;
  }>;
  needsYou: NeedsYouData;
  usage: UsageData;
}

const WINDOW_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
];

function formatUsd(value: number | null | undefined): string {
  return `$${toFiniteNumber(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatInt(value: number): string {
  return value.toLocaleString();
}

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wider text-gray-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-gray-900">{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-gray-500">{sub}</div> : null}
    </div>
  );
}

function TopTable({
  title,
  firstColumn,
  rows,
}: {
  title: string;
  firstColumn: string;
  rows: ReadonlyArray<{
    key: string;
    href: string;
    label: string;
    note?: string;
    tag?: string;
    chats: number;
    aiCostUsd: number;
    chargedUsd: number;
  }>;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
      <header className="border-b border-gray-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
      </header>
      {rows.length === 0 ? (
        <div className="p-6 text-sm text-gray-500">No activity in this window.</div>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-500">
            <tr>
              <th className="px-4 py-2 font-medium">{firstColumn}</th>
              <th className="px-4 py-2 text-right font-medium">Chats</th>
              <th className="px-4 py-2 text-right font-medium">AI cost</th>
              <th className="px-4 py-2 text-right font-medium">Charged</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((row) => (
              <tr key={row.key} className="hover:bg-gray-50">
                <td className="px-4 py-2">
                  <Link href={row.href} className="font-medium text-red-700 hover:underline">
                    {row.label}
                  </Link>
                  {row.tag ? (
                    <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500">
                      {row.tag}
                    </span>
                  ) : null}
                  {row.note ? <div className="text-xs text-gray-500">{row.note}</div> : null}
                </td>
                <td className="px-4 py-2 text-right text-gray-700">{formatInt(row.chats)}</td>
                <td className="px-4 py-2 text-right font-medium text-gray-900">
                  {formatUsd(row.aiCostUsd)}
                </td>
                <td className="px-4 py-2 text-right text-gray-700">{formatUsd(row.chargedUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export default function AdminTodayPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [days, setDays] = useState(30);
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    setData(null);
    setError(null);
    apiFetch<OverviewResponse>(`/admin/overview?days=${days}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Could not load today's numbers.");
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, days]);

  return (
    <div className="p-6">
      <div className="mb-5 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Today</h1>
          <p className="mt-1 text-sm text-gray-500">
            What needs you, and how the last {days} days went.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-gray-200 bg-white p-0.5">
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt.days}
              type="button"
              onClick={() => setDays(opt.days)}
              className={`rounded px-3 py-1 text-sm transition-colors ${
                days === opt.days
                  ? "bg-red-600 text-white"
                  : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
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
      ) : !data ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading…
        </div>
      ) : (
        <div className="space-y-6">
          <NeedsYouStrip items={needsYouItems(data.needsYou, data.days)} />

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <KpiCard
              label="Active people"
              value={formatInt(data.counts.activeUsers)}
              sub={`of ${formatInt(data.counts.users)} people`}
            />
            <KpiCard label="Chats" value={formatInt(data.totals.chats)} />
            <KpiCard label="AI cost" value={formatUsd(data.totals.aiCostUsd)} sub="what we pay" />
            <KpiCard
              label="Charged to customers"
              value={formatUsd(data.totals.chargedUsd)}
              sub="for their use"
            />
          </div>

          <UsageBand usage={data.usage} activeUsers={data.counts.activeUsers} />

          <section className="rounded-lg border border-gray-200 bg-white shadow-sm">
            <header className="border-b border-gray-100 px-4 py-3">
              <h2 className="text-sm font-semibold text-gray-900">AI cost per day</h2>
            </header>
            <div className="px-2 py-4">
              <AiCostLine points={data.dailySeries} />
            </div>
          </section>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <TopTable
              title="Organizations by AI cost"
              firstColumn="Organization"
              rows={data.topOrgs.map((org) => ({
                key: org.orgId,
                href: `/admin/tenants/${org.orgId}`,
                label: org.name,
                tag: org.isPersonal ? "personal" : undefined,
                chats: org.chats,
                aiCostUsd: org.aiCostUsd,
                chargedUsd: org.chargedUsd,
              }))}
            />
            <TopTable
              title="People by AI cost"
              firstColumn="Person"
              rows={data.topUsers.map((user) => ({
                key: user.userId,
                href: `/admin/users/${user.userId}`,
                label: user.name || user.email,
                note: user.name ? user.email : undefined,
                chats: user.chats,
                aiCostUsd: user.aiCostUsd,
                chargedUsd: user.chargedUsd,
              }))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
