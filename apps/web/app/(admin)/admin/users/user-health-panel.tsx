"use client";

/**
 * UserHealthPanel — activity & user health (Sprint 4 / item C,
 * Admin.pdf Goal 1). Sits above the existing /admin/users directory
 * table. Backed by GET /admin/users/health.
 *
 * Honesty: `loginEventsAvailable=false` means the Clerk `session.created`
 * webhook hasn't produced any rows yet (dashboard not configured to send
 * that event, or simply zero logins since this shipped) — every logins-
 * derived number renders "awaiting data", never a fake 0. See
 * routes/admin/user-health.ts's header comment for the full honesty
 * contract this mirrors (same posture as the Spend tile).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { tierDisplayName } from "@/lib/tier-display";

type WindowKey = "1h" | "24h" | "7d" | "30d" | "all" | "custom";

const WINDOW_TABS: ReadonlyArray<{ key: WindowKey; label: string }> = [
  { key: "1h", label: "1 Hour" },
  { key: "24h", label: "24 Hours" },
  { key: "7d", label: "1 Week" },
  { key: "30d", label: "1 Month" },
  { key: "all", label: "All Time" },
  { key: "custom", label: "Custom" },
];

interface PowerUserRow {
  userId: string;
  email: string;
  name: string;
  plan: string;
  isPaid: boolean;
  moeRuns: number;
  documents: number;
  logins: number | null;
  lastActiveAt: string | null;
}

interface HealthResponse {
  window: { key: WindowKey; sinceIso: string | null; untilIso: string | null };
  loginEventsAvailable: boolean;
  totals: {
    totalUsers: number;
    freeUsers: number;
    paidUsers: number;
    activeUsers: number | null;
  };
  powerUsers: PowerUserRow[];
  otherUsers: { count: number; moeRuns: number; documents: number; logins: number | null };
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3">
      <div className="text-[10px] font-medium uppercase tracking-wider text-gray-500">{label}</div>
      <div className="mt-0.5 text-xl font-semibold text-gray-900">{value}</div>
      {sub ? <div className="mt-0.5 text-[11px] text-gray-500">{sub}</div> : null}
    </div>
  );
}

function toDateInputValue(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function UserHealthPanel() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [window_, setWindow] = useState<WindowKey>("7d");
  const [customFrom, setCustomFrom] = useState(() =>
    toDateInputValue(new Date(Date.now() - 30 * 86400000))
  );
  const [customTo, setCustomTo] = useState(() => toDateInputValue(new Date()));
  const [data, setData] = useState<HealthResponse | null>(null);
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
    apiFetch<HealthResponse>(`/admin/users/health?${params.toString()}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load user health");
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, window_, customFrom, customTo]);

  return (
    <section className="mb-6 overflow-hidden rounded-lg border border-gray-200 bg-gray-50">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
        <h2 className="text-sm font-semibold text-gray-900">Activity &amp; user health</h2>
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
      </header>

      {window_ === "custom" ? (
        <div className="flex items-center gap-2 border-b border-gray-200 bg-white px-4 py-2 text-xs text-gray-600">
          <label htmlFor="user-health-from">From</label>
          <input
            id="user-health-from"
            type="date"
            value={customFrom}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="rounded border border-gray-300 px-1.5 py-0.5"
          />
          <label htmlFor="user-health-to">To</label>
          <input
            id="user-health-to"
            type="date"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            className="rounded border border-gray-300 px-1.5 py-0.5"
          />
        </div>
      ) : null}

      <div className="p-4">
        {error ? (
          <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {error}
          </div>
        ) : !data ? (
          <div className="p-4 text-sm text-gray-500">Loading…</div>
        ) : (
          <>
            <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard label="Total users" value={data.totals.totalUsers.toLocaleString()} />
              <StatCard label="Never purchased" value={data.totals.freeUsers.toLocaleString()} />
              <StatCard label="Purchased" value={data.totals.paidUsers.toLocaleString()} />
              <StatCard
                label="Active (logins)"
                value={
                  data.totals.activeUsers !== null ? data.totals.activeUsers.toLocaleString() : "—"
                }
                sub={data.loginEventsAvailable ? undefined : "Awaiting login data"}
              />
            </div>

            {!data.loginEventsAvailable ? (
              <div className="mb-3 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">
                Login tracking hasn&apos;t recorded any sessions yet — Moe runs and documents below
                are real; the Logins column will fill in once Clerk sessions start arriving. This
                view never backfills historical logins.
              </div>
            ) : null}

            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
              Power users — top 10 by activity in this window
            </h3>
            {data.powerUsers.length === 0 ? (
              <div className="rounded border border-gray-200 bg-white p-4 text-sm text-gray-500">
                No activity in this window.
              </div>
            ) : (
              <div className="overflow-hidden rounded border border-gray-200 bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">User</th>
                      <th className="px-3 py-2 font-medium">Plan</th>
                      <th className="px-3 py-2 font-medium">Purchased</th>
                      <th className="px-3 py-2 text-right font-medium">Moe</th>
                      <th className="px-3 py-2 text-right font-medium">Docs</th>
                      <th className="px-3 py-2 text-right font-medium">Logins</th>
                      <th className="px-3 py-2 font-medium">Last active</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.powerUsers.map((u) => (
                      <tr key={u.userId} className="hover:bg-gray-50">
                        <td className="px-3 py-2">
                          <Link
                            href={`/admin/users/${u.userId}`}
                            className="font-medium text-red-700 hover:underline"
                          >
                            {u.name || u.email}
                          </Link>
                          <div className="text-xs text-gray-500">{u.email}</div>
                        </td>
                        <td className="px-3 py-2 text-gray-700">{tierDisplayName(u.plan)}</td>
                        <td className="px-3 py-2">
                          {u.isPaid ? (
                            <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-green-100 text-green-700">
                              Purchased
                            </span>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right text-gray-700">{u.moeRuns}</td>
                        <td className="px-3 py-2 text-right text-gray-700">{u.documents}</td>
                        <td className="px-3 py-2 text-right text-gray-700">
                          {u.logins !== null ? u.logins : "—"}
                        </td>
                        <td className="px-3 py-2 text-gray-700">{formatDate(u.lastActiveAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                  {data.otherUsers.count > 0 ? (
                    <tfoot className="border-t border-gray-200 bg-gray-50 text-xs text-gray-500">
                      <tr>
                        <td className="px-3 py-2" colSpan={3}>
                          +{data.otherUsers.count} other user
                          {data.otherUsers.count === 1 ? "" : "s"}
                        </td>
                        <td className="px-3 py-2 text-right">{data.otherUsers.moeRuns}</td>
                        <td className="px-3 py-2 text-right">{data.otherUsers.documents}</td>
                        <td className="px-3 py-2 text-right">
                          {data.otherUsers.logins !== null ? data.otherUsers.logins : "—"}
                        </td>
                        <td className="px-3 py-2" />
                      </tr>
                    </tfoot>
                  ) : null}
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export default UserHealthPanel;
