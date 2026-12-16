"use client";

import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { tierDisplayName } from "@/lib/tier-display";

type EnforcementMode = "off" | "warn" | "enforce";

interface BillingSettings {
  marginPct: number;
  creditValueUsd: number;
  enforcementMode: EnforcementMode;
  freeDomains: string[];
  providerPriceOverrides: Record<string, unknown>;
}

interface BillingOverview {
  days: number;
  settings: BillingSettings;
  totals: {
    revenueUsd: number;
    providerCogsUsd: number;
    customerCostUsd: number;
    creditsCharged: number;
    internalCogsUsd: number;
    nonbillableCogsUsd: number;
    failedRunCogsUsd: number;
    fixedCostUsd: number;
    paymentFeesUsd: number;
    grossMarginUsd: number;
    netMarginUsd: number;
    outstandingCredits: number;
    outstandingCreditLiabilityUsd: number;
    events: number;
    payments: number;
  };
  byProvider: Array<{
    provider: string;
    service: string;
    providerCostUsd: number;
    customerCostUsd: number;
    creditsCharged: number;
    events: number;
  }>;
}

interface UsageResponse {
  events: Array<{
    id: string;
    createdAt: string;
    email: string | null;
    moeRunId: string | null;
    provider: string;
    model: string | null;
    tool: string | null;
    operation: string;
    status: string;
    billable: boolean;
    freeReason: string | null;
    providerCostUsd: number;
    creditsCharged: number;
    settled: boolean;
  }>;
}

interface ReconciliationResponse {
  checks: Array<{ check: string; count: number; ok: boolean }>;
}

interface UserGrantResponse {
  accountId: string;
  userId: string;
  email: string;
  accountCreated: boolean;
  balanceAfter: number;
  ledgerId: string;
}

// Sprint M5 ($-3) — read-only per-user billing lookup (GET /admin/billing/user).
interface UserBillingLookup {
  userId: string;
  email: string;
  account: {
    accountId: string;
    plan: string;
    balance: number;
    bundleBalance: number;
    topupBalance: number;
    hasPurchased: boolean;
    trialEndsAt: string | null;
    subscriptionStatus: string | null;
    subscriptionCurrentPeriodEnd: string | null;
    razorpaySubscriptionId: string | null;
  } | null;
  liveBundleGrants?: Array<{
    id: string;
    tier: string;
    creditsGranted: number;
    creditsRemaining: number;
    grantedAt: string;
    expiresAt: string;
  }>;
  recentLedger?: Array<{
    kind: string;
    credits: number;
    balanceAfter: number;
    description: string;
    createdAt: string;
  }>;
}

const WINDOW_OPTIONS = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
];

function usd(value: number | null | undefined): string {
  return `$${(Number.isFinite(value) ? Number(value) : 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded border border-gray-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wider text-gray-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-gray-900">{value}</div>
      {sub ? <div className="mt-1 text-xs text-gray-500">{sub}</div> : null}
    </div>
  );
}

function Badge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`rounded border px-2 py-0.5 text-xs font-medium ${
        ok ? "border-green-200 bg-green-50 text-green-700" : "border-red-200 bg-red-50 text-red-700"
      }`}
    >
      {label}
    </span>
  );
}

export default function AdminBillingPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [days, setDays] = useState(30);
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationResponse | null>(null);
  const [settings, setSettings] = useState<BillingSettings | null>(null);
  const [freeDomainsText, setFreeDomainsText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // E2 (M3-E) — per-user admin credit grant, the support remedy for a
  // stranded account (e.g. paid-but-blocked). Kept local to this page:
  // it's a one-off write, not part of the loaded overview state.
  const [grantEmail, setGrantEmail] = useState("");
  const [grantCredits, setGrantCredits] = useState("");
  const [grantReason, setGrantReason] = useState("");
  const [granting, setGranting] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [grantResult, setGrantResult] = useState<UserGrantResponse | null>(null);

  // Sprint M5 ($-3) — read-only "look up a user" panel: tier, subscription
  // status/renewal, credit breakdown, live carry-over grants + expiries.
  const [lookupEmail, setLookupEmail] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<UserBillingLookup | null>(null);

  const load = useMemo(
    () => async () => {
      setLoading(true);
      setError(null);
      try {
        const [overviewRes, usageRes, reconciliationRes] = await Promise.all([
          apiFetch<BillingOverview>(`/admin/billing/overview?days=${days}`),
          apiFetch<UsageResponse>(`/admin/billing/usage?days=${days}&limit=50`),
          apiFetch<ReconciliationResponse>(`/admin/billing/reconciliation?days=${days}`),
        ]);
        setOverview(overviewRes);
        setUsage(usageRes);
        setReconciliation(reconciliationRes);
        setSettings(overviewRes.settings);
        setFreeDomainsText(overviewRes.settings.freeDomains.join(", "));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load billing");
      } finally {
        setLoading(false);
      }
    },
    [days]
  );

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    void load();
  }, [clerkLoaded, isSignedIn, load]);

  async function saveSettings() {
    if (!settings) return;
    setSaving(true);
    setError(null);
    try {
      const next = await apiFetch<BillingSettings>("/admin/billing/settings", {
        method: "PATCH",
        body: JSON.stringify({
          marginPct: settings.marginPct,
          creditValueUsd: settings.creditValueUsd,
          enforcementMode: settings.enforcementMode,
          freeDomains: freeDomainsText
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean),
        }),
      });
      setSettings(next);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save billing settings");
    } finally {
      setSaving(false);
    }
  }

  async function submitGrant() {
    const credits = Number(grantCredits);
    setGrantError(null);
    if (!grantEmail.trim()) {
      setGrantError("Email is required.");
      return;
    }
    if (!Number.isInteger(credits) || credits <= 0) {
      setGrantError("Credits must be a positive whole number.");
      return;
    }
    if (grantReason.trim().length < 3) {
      setGrantError("Reason is required (min 3 characters) — this is audited.");
      return;
    }
    setGranting(true);
    setGrantResult(null);
    try {
      const result = await apiFetch<UserGrantResponse>("/admin/credits/user/grant", {
        method: "POST",
        body: JSON.stringify({
          email: grantEmail.trim().toLowerCase(),
          credits,
          reason: grantReason.trim(),
        }),
      });
      setGrantResult(result);
      setGrantEmail("");
      setGrantCredits("");
      setGrantReason("");
      await load();
    } catch (err) {
      setGrantError(err instanceof Error ? err.message : "Failed to grant credits");
    } finally {
      setGranting(false);
    }
  }

  async function submitLookup() {
    setLookupError(null);
    if (!lookupEmail.trim()) {
      setLookupError("Email is required.");
      return;
    }
    setLookingUp(true);
    setLookupResult(null);
    try {
      const result = await apiFetch<UserBillingLookup>(
        `/admin/billing/user?email=${encodeURIComponent(lookupEmail.trim().toLowerCase())}`
      );
      setLookupResult(result);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : "Failed to look up user");
    } finally {
      setLookingUp(false);
    }
  }

  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold">Billing</h1>
          <p className="mt-1 text-sm text-gray-500">
            Metered provider costs, customer credit burn, internal COGS, and profitability controls.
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
        <div className="mb-4 rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      {loading || !overview || !settings ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading billing...
        </div>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Kpi
              label="Revenue"
              value={usd(overview.totals.revenueUsd)}
              sub={`${overview.totals.payments} paid payments`}
            />
            <Kpi
              label="Provider COGS"
              value={usd(overview.totals.providerCogsUsd)}
              sub={`${overview.totals.events} metered events`}
            />
            <Kpi label="Gross margin" value={usd(overview.totals.grossMarginUsd)} />
            <Kpi
              label="Net margin"
              value={usd(overview.totals.netMarginUsd)}
              sub="Includes fixed costs + payment fees env inputs"
            />
            <Kpi
              label="Credits charged"
              value={overview.totals.creditsCharged.toLocaleString()}
              sub={usd(overview.totals.customerCostUsd)}
            />
            <Kpi
              label="Internal COGS"
              value={usd(overview.totals.internalCogsUsd)}
              sub="Admin + free-domain usage"
            />
            <Kpi
              label="Failed-run COGS"
              value={usd(overview.totals.failedRunCogsUsd)}
              sub="Tracked, not billed"
            />
            <Kpi
              label="Credit liability"
              value={usd(overview.totals.outstandingCreditLiabilityUsd)}
              sub={`${overview.totals.outstandingCredits.toLocaleString()} outstanding credits`}
            />
          </div>

          <div className="mb-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
            <section className="rounded border border-gray-200 bg-white p-4 shadow-sm">
              <h2 className="mb-3 text-sm font-semibold text-gray-900">Billing settings</h2>
              <label className="mb-3 block text-sm">
                <span className="mb-1 block text-gray-500">Margin %</span>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={settings.marginPct}
                  onChange={(event) =>
                    setSettings({ ...settings, marginPct: Number(event.currentTarget.value) })
                  }
                  className="w-full rounded border border-gray-300 px-3 py-2"
                />
              </label>
              <label className="mb-3 block text-sm">
                <span className="mb-1 block text-gray-500">USD per credit</span>
                <input
                  type="number"
                  min={0.000001}
                  step={0.000001}
                  value={settings.creditValueUsd}
                  onChange={(event) =>
                    setSettings({ ...settings, creditValueUsd: Number(event.currentTarget.value) })
                  }
                  className="w-full rounded border border-gray-300 px-3 py-2"
                />
              </label>
              <label className="mb-3 block text-sm">
                <span className="mb-1 block text-gray-500">Enforcement</span>
                <select
                  value={settings.enforcementMode}
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      enforcementMode: event.currentTarget.value as EnforcementMode,
                    })
                  }
                  className="w-full rounded border border-gray-300 px-3 py-2"
                >
                  <option value="warn">warn</option>
                  <option value="enforce">enforce</option>
                  <option value="off">off</option>
                </select>
              </label>
              <label className="mb-4 block text-sm">
                <span className="mb-1 block text-gray-500">Free domains</span>
                <input
                  type="text"
                  value={freeDomainsText}
                  onChange={(event) => setFreeDomainsText(event.currentTarget.value)}
                  className="w-full rounded border border-gray-300 px-3 py-2"
                  placeholder="simplesurface.ai"
                />
              </label>
              <button
                type="button"
                onClick={() => void saveSettings()}
                disabled={saving}
                className="rounded bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save settings"}
              </button>
            </section>

            <section className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm xl:col-span-2">
              <div className="border-b border-gray-100 px-4 py-3">
                <h2 className="text-sm font-semibold text-gray-900">Provider / service cost</h2>
              </div>
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
                  <tr>
                    <th className="px-4 py-2 font-medium">Provider</th>
                    <th className="px-4 py-2 font-medium">Service</th>
                    <th className="px-4 py-2 text-right font-medium">COGS</th>
                    <th className="px-4 py-2 text-right font-medium">Credits</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {overview.byProvider.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-gray-500">
                        No metered usage in this window.
                      </td>
                    </tr>
                  ) : (
                    overview.byProvider.map((row) => (
                      <tr key={`${row.provider}:${row.service}`}>
                        <td className="px-4 py-2 text-gray-900">{row.provider}</td>
                        <td className="px-4 py-2 text-gray-600">{row.service}</td>
                        <td className="px-4 py-2 text-right">{usd(row.providerCostUsd)}</td>
                        <td className="px-4 py-2 text-right">{row.creditsCharged}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </div>

          <div className="mb-6 grid grid-cols-1 gap-6 xl:grid-cols-2">
            <section className="rounded border border-gray-200 bg-white p-4 shadow-sm">
              <h2 className="mb-1 text-sm font-semibold text-gray-900">Grant credits</h2>
              <p className="mb-3 text-xs text-gray-500">
                Support remedy for a stranded account (e.g. paid-but-blocked). Lands as a
                never-expiring &quot;admin_grant&quot; ledger entry and is audit-logged.
              </p>
              <label className="mb-3 block text-sm">
                <span className="mb-1 block text-gray-500">User email</span>
                <input
                  type="email"
                  value={grantEmail}
                  onChange={(event) => setGrantEmail(event.currentTarget.value)}
                  className="w-full rounded border border-gray-300 px-3 py-2"
                  placeholder="customer@example.com"
                />
              </label>
              <label className="mb-3 block text-sm">
                <span className="mb-1 block text-gray-500">Credits</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={grantCredits}
                  onChange={(event) => setGrantCredits(event.currentTarget.value)}
                  className="w-full rounded border border-gray-300 px-3 py-2"
                  placeholder="50"
                />
              </label>
              <label className="mb-3 block text-sm">
                <span className="mb-1 block text-gray-500">Reason (required, audited)</span>
                <input
                  type="text"
                  value={grantReason}
                  onChange={(event) => setGrantReason(event.currentTarget.value)}
                  className="w-full rounded border border-gray-300 px-3 py-2"
                  placeholder="Paid-but-blocked incident — order #1234"
                />
              </label>
              {grantError ? (
                <div className="mb-3 rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700">
                  {grantError}
                </div>
              ) : null}
              {grantResult ? (
                <div className="mb-3 rounded border border-green-200 bg-green-50 p-2 text-xs text-green-700">
                  Granted. {grantResult.email} new balance: {grantResult.balanceAfter} credits
                  {grantResult.accountCreated ? " (account provisioned)" : ""}.
                </div>
              ) : null}
              <button
                type="button"
                onClick={() => void submitGrant()}
                disabled={granting}
                className="rounded bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {granting ? "Granting..." : "Grant credits"}
              </button>
            </section>

            {/* Sprint M5 ($-3) — read-only per-user lookup: tier, subscription
                status/renewal, credit breakdown, live carry-over grants +
                expiries. Coexists cleanly with the grant panel above (this
                never writes; admin_grant credits still land in the
                never-expiring top-up bucket, untouched by bundle grants). */}
            <section className="rounded border border-gray-200 bg-white p-4 shadow-sm">
              <h2 className="mb-1 text-sm font-semibold text-gray-900">Look up user</h2>
              <p className="mb-3 text-xs text-gray-500">
                Tier, subscription status, renewal, credit breakdown, and live carry-over grant
                expiries for a single user — read-only.
              </p>
              <div className="mb-3 flex gap-2">
                <input
                  type="email"
                  value={lookupEmail}
                  onChange={(event) => setLookupEmail(event.currentTarget.value)}
                  className="flex-1 rounded border border-gray-300 px-3 py-2 text-sm"
                  placeholder="customer@example.com"
                />
                <button
                  type="button"
                  onClick={() => void submitLookup()}
                  disabled={lookingUp}
                  className="rounded bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {lookingUp ? "Looking up..." : "Look up"}
                </button>
              </div>
              {lookupError ? (
                <div className="mb-3 rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700">
                  {lookupError}
                </div>
              ) : null}
              {lookupResult && !lookupResult.account ? (
                <div className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-700">
                  {lookupResult.email} — no credit account provisioned yet.
                </div>
              ) : null}
              {lookupResult?.account ? (
                <div className="space-y-3 text-xs text-gray-700">
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                    <div className="text-gray-500">Plan</div>
                    <div className="text-right font-medium">
                      {tierDisplayName(lookupResult.account.plan)}
                    </div>
                    <div className="text-gray-500">Subscription status</div>
                    <div className="text-right font-medium">
                      {lookupResult.account.subscriptionStatus ?? "—"}
                    </div>
                    <div className="text-gray-500">Renews / lapses</div>
                    <div className="text-right font-medium">
                      {lookupResult.account.subscriptionCurrentPeriodEnd
                        ? new Date(
                            lookupResult.account.subscriptionCurrentPeriodEnd
                          ).toLocaleDateString()
                        : "—"}
                    </div>
                    <div className="text-gray-500">Balance</div>
                    <div className="text-right font-medium">{lookupResult.account.balance}</div>
                    <div className="text-gray-500">Bundle / Top-up</div>
                    <div className="text-right font-medium">
                      {lookupResult.account.bundleBalance} / {lookupResult.account.topupBalance}
                    </div>
                    <div className="text-gray-500">Has purchased</div>
                    <div className="text-right font-medium">
                      {lookupResult.account.hasPurchased ? "Yes" : "No"}
                    </div>
                  </div>

                  {lookupResult.liveBundleGrants && lookupResult.liveBundleGrants.length > 0 ? (
                    <div>
                      <div className="mb-1 font-semibold text-gray-900">Live carry-over grants</div>
                      {lookupResult.liveBundleGrants.map((g) => (
                        <div
                          key={g.id}
                          className="flex justify-between border-t border-gray-100 py-1"
                        >
                          <span>
                            {g.tier}: {g.creditsRemaining}/{g.creditsGranted} credits
                          </span>
                          <span className="text-gray-500">
                            expires {new Date(g.expiresAt).toLocaleDateString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {lookupResult.recentLedger && lookupResult.recentLedger.length > 0 ? (
                    <div>
                      <div className="mb-1 font-semibold text-gray-900">Recent ledger</div>
                      {lookupResult.recentLedger.map((row, i) => (
                        <div key={i} className="flex justify-between border-t border-gray-100 py-1">
                          <span>
                            {row.kind}: {row.credits > 0 ? "+" : ""}
                            {row.credits}
                          </span>
                          <span className="text-gray-500">
                            {new Date(row.createdAt).toLocaleDateString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>
          </div>

          <div className="mb-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
            <section className="rounded border border-gray-200 bg-white p-4 shadow-sm">
              <h2 className="mb-3 text-sm font-semibold text-gray-900">Reconciliation</h2>
              <div className="space-y-2">
                {(reconciliation?.checks ?? []).map((check) => (
                  <div
                    key={check.check}
                    className="flex items-center justify-between gap-3 text-sm"
                  >
                    <span className="text-gray-600">{check.check.replaceAll("_", " ")}</span>
                    <Badge ok={check.ok} label={String(check.count)} />
                  </div>
                ))}
              </div>
            </section>

            <section className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm xl:col-span-2">
              <div className="border-b border-gray-100 px-4 py-3">
                <h2 className="text-sm font-semibold text-gray-900">Recent metered events</h2>
              </div>
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
                  <tr>
                    <th className="px-4 py-2 font-medium">When</th>
                    <th className="px-4 py-2 font-medium">User</th>
                    <th className="px-4 py-2 font-medium">Operation</th>
                    <th className="px-4 py-2 text-right font-medium">COGS</th>
                    <th className="px-4 py-2 text-right font-medium">Credits</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(usage?.events ?? []).map((event) => (
                    <tr key={event.id}>
                      <td className="px-4 py-2 font-mono text-xs text-gray-500">
                        {new Date(event.createdAt).toLocaleString()}
                      </td>
                      <td className="max-w-[180px] truncate px-4 py-2 text-gray-700">
                        {event.email ?? event.freeReason ?? "system"}
                      </td>
                      <td className="px-4 py-2 text-gray-700">
                        {event.provider} / {event.tool ?? event.model ?? event.operation}
                      </td>
                      <td className="px-4 py-2 text-right">{usd(event.providerCostUsd)}</td>
                      <td className="px-4 py-2 text-right">{event.creditsCharged}</td>
                      <td className="px-4 py-2">
                        <span className="text-gray-700">{event.status}</span>
                        {event.billable ? null : (
                          <span className="ml-1 text-xs text-gray-400">({event.freeReason})</span>
                        )}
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
