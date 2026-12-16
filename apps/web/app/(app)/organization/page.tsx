/**
 * `/organization` — the Org Console (PR2, enterprise-readiness).
 *
 * Three sections, not five (a business admin thinks in two nouns: the
 * company and the people):
 *   1. Overview — company balance, month-to-date spend, seats in use,
 *      storage (slot — lands in PR3), one 30-day spend trend.
 *   2. Members — the workhorse table. Admin sees every member's row
 *      (sortable/searchable) and can set/clear a monthly cap. A plain
 *      member sees only their own figures — never another member's.
 *   3. Usage — spend over time. Aggregate only; not an analytics
 *      product.
 *
 * Server-side authorization (never trust the client): every fetch
 * below hits an endpoint that re-derives org + role from the verified
 * Clerk JWT. This page just renders what the server was willing to
 * return — a non-admin literally cannot fetch another member's row,
 * regardless of what this component does or doesn't render.
 *
 * Visibility: the account-menu "Organization" entry (app-header.tsx)
 * only appears once GET /org/summary succeeds. Reaching this route
 * directly with no org context (or a personal org) gets redirected
 * to /dashboard rather than an empty/broken page.
 *
 * Invite / role-change / remove-member stay Clerk's own UI — Clerk's
 * is good, free, and already handles the email flows. We don't
 * rebuild it; "Manage members" opens Clerk's organization-profile
 * modal (`clerk.openOrganizationProfile()`), the same proven call the
 * old "My Organization" menu entry used, kept here as a modal rather
 * than mounted inline: `<OrganizationProfile />` DOES support a true
 * inline mount (confirmed against @clerk/nextjs's type export before
 * choosing this), but its own multi-tab chrome (General/Members/
 * Billing) would sit oddly nested inside our own Members section,
 * which already has its own roster table. The modal keeps the two
 * surfaces visually distinct instead of double-chroming one page.
 */
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth, useClerk } from "@clerk/nextjs";
import { ArrowLeft, ArrowUpDown, Loader2, Search } from "lucide-react";
import { Button, Input } from "@simplesurface/ui";
import {
  fetchOrgMe,
  fetchOrgMembers,
  fetchOrgSummary,
  fetchOrgUsage,
  setOrgMemberCap,
  type OrgMeResponse,
  type OrgMemberRow,
  type OrgMemberSortKey,
  type OrgSpendPoint,
  type OrgSummary,
} from "@/lib/org-api";
import { formatBalanceDisplay } from "@/lib/credit-balance-display";
import { formatBalanceUsd, formatSpentUsd, USD_PER_CREDIT } from "@/lib/money-format";
import { TopUpDialog } from "@/components/credits/top-up-dialog";
import { subscribeToCreditsRefresh } from "@/lib/credits-events";
import {
  ORG_BALANCE_NOTE_FOR_ADMIN,
  ORG_SETUP_BODY,
  ORG_SETUP_BUTTON,
  ORG_SETUP_TITLE,
  orgBalanceNoteForMember,
  orgNotSetUpForMember,
} from "@/lib/org-billing-copy";

type TabId = "overview" | "members" | "usage";

const TABS: Array<{ id: TabId; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "members", label: "Members" },
  { id: "usage", label: "Usage" },
];

// Money on screen is US dollars (decision 7 Oct); the API's figures stay
// credits, converted here for display only.
/** The page heading: the company's name, never a raw Clerk id ("org_…"); "Your company" when it has none. */
function orgHeading(name: string | null | undefined): string {
  const n = (name ?? "").trim();
  return n && !/^org_[A-Za-z0-9]+$/.test(n) ? n : "Your company";
}

function fmt(n: number): string {
  return formatBalanceUsd(formatBalanceDisplay(n).display);
}

/** A monthly cap in dollars ("No limit" when the member draws on the company balance freely). TODO(copy). */
function capText(cap: number | null): string {
  return cap === null ? "No limit" : formatBalanceUsd(cap);
}

/** The cap editor's dollars as the API's credits: "$40" → 400. Null when it is not an amount of $0 or more. */
function capCreditsFromDollars(text: string): number | null {
  const dollars = Number(text.trim().replace(/^\$/, "").replace(/,/g, ""));
  if (!text.trim() || !Number.isFinite(dollars) || dollars < 0) return null;
  return Math.round(dollars / USD_PER_CREDIT);
}

/** The API's credits as the cap editor's dollars: 400 → "40.00". */
function capDollarsFromCredits(cap: number): string {
  return (cap * USD_PER_CREDIT).toFixed(2);
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** A plain dependency-free bar strip — this is not an analytics product. */
function SpendTrend({ series }: { series: OrgSpendPoint[] }) {
  if (series.length === 0) {
    return <p className="text-sm text-ink-medium">No spend in the last 30 days.</p>;
  }
  const max = Math.max(1, ...series.map((p) => p.credits));
  return (
    <div className="flex h-24 items-end gap-[2px]" aria-hidden>
      {series.map((p) => (
        <div
          key={p.date}
          title={`${p.date}: ${formatSpentUsd(p.credits)}`}
          className="min-w-[3px] flex-1 rounded-t-sm bg-accent-mustard/70"
          style={{ height: `${Math.max(2, (p.credits / max) * 100)}%` }}
        />
      ))}
    </div>
  );
}

/**
 * Launch A-N5: what the company's balance needs from this viewer. An admin sets it up (or adds funds) right here;
 * a member is told which admin to ask. Never a bare $0.00 with nothing to do.
 */
function CompanyBalanceAction({
  summary,
  onAddFunds,
}: {
  summary: OrgSummary;
  onAddFunds: () => void;
}) {
  const setUp = summary.poolSetUp !== false;
  if (summary.role === "admin") {
    return (
      <div
        data-testid={setUp ? "organization-add-funds" : "organization-setup"}
        className="rounded-lg border border-paper-parchment bg-paper-white p-5"
      >
        {setUp ? (
          <p className="mb-4 text-sm text-ink-medium">{ORG_BALANCE_NOTE_FOR_ADMIN}</p>
        ) : (
          <>
            <h3 className="mb-1 font-display text-lg font-semibold text-ink-black">
              {ORG_SETUP_TITLE}
            </h3>
            <p className="mb-4 text-sm text-ink-medium">{ORG_SETUP_BODY}</p>
          </>
        )}
        <Button
          variant={setUp ? "secondary" : "primary"}
          size="sm"
          onClick={onAddFunds}
          data-testid="organization-add-funds-button"
        >
          {setUp ? "Add funds" : ORG_SETUP_BUTTON}
        </Button>
      </div>
    );
  }
  return (
    <p data-testid="organization-ask-admin" className="text-sm text-ink-medium">
      {setUp ? orgBalanceNoteForMember(summary.admins) : orgNotSetUpForMember(summary.admins)}
    </p>
  );
}

function OverviewTab({ summary, onAddFunds }: { summary: OrgSummary; onAddFunds: () => void }) {
  // Before the company's balance exists, the set-up step above stands in for it: no "$0.00" tile (local walk, 22 Oct).
  const balanceSetUp = summary.poolSetUp !== false;
  return (
    <div className="flex flex-col gap-6">
      <CompanyBalanceAction summary={summary} onAddFunds={onAddFunds} />
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {balanceSetUp ? (
          <div
            data-testid="organization-balance-tile"
            className="rounded-lg border border-paper-parchment bg-paper-white p-5"
          >
            <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
              Company balance
            </div>
            <div className="text-[24px] font-display font-semibold text-ink-black">
              {fmt(summary.poolBalance)}
            </div>
          </div>
        ) : null}
        <div className="rounded-lg border border-paper-parchment bg-paper-white p-5">
          <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
            Spend this month
          </div>
          <div className="text-[24px] font-display font-semibold text-ink-black">
            {fmt(summary.monthToDateSpend)}
          </div>
        </div>
        <div className="rounded-lg border border-paper-parchment bg-paper-white p-5">
          <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
            Seats in use
          </div>
          <div className="text-[24px] font-display font-semibold text-ink-black">
            {summary.seatsUsed}
          </div>
        </div>
        <div className="rounded-lg border border-paper-parchment bg-paper-white p-5">
          <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
            Storage used
          </div>
          <div className="text-[24px] font-display font-semibold text-ink-light">
            {summary.storageUsedBytes === null ? "—" : formatBytes(summary.storageUsedBytes)}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-paper-parchment bg-paper-white p-5">
        <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-4">
          Spend, last 30 days
        </div>
        <SpendTrend series={summary.spendSeries} />
      </div>
    </div>
  );
}

function CapCell({
  row,
  editingUserId,
  draftValue,
  saving,
  onStartEdit,
  onDraftChange,
  onSave,
  onClear,
  onCancel,
}: {
  row: OrgMemberRow;
  editingUserId: string | null;
  draftValue: string;
  saving: boolean;
  onStartEdit: (row: OrgMemberRow) => void;
  onDraftChange: (value: string) => void;
  onSave: (row: OrgMemberRow) => void;
  onClear: (row: OrgMemberRow) => void;
  onCancel: () => void;
}) {
  if (editingUserId !== row.userId) {
    return (
      <div className="flex items-center justify-end gap-2">
        <span className="text-sm text-ink-medium">{capText(row.monthlyCap)}</span>
        <Button variant="ghost" size="sm" onClick={() => onStartEdit(row)}>
          Edit
        </Button>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-end gap-2">
      <span className="text-sm text-ink-medium">$</span>
      <Input
        type="number"
        min={0}
        step={0.1}
        value={draftValue}
        onChange={(e) => onDraftChange(e.target.value)}
        className="w-20 text-right"
        aria-label={`Monthly cap for ${row.name}, in US dollars`}
        disabled={saving}
      />
      <Button size="sm" onClick={() => onSave(row)} disabled={saving}>
        {saving && <Loader2 size={12} className="mr-1 animate-spin" />}
        Save
      </Button>
      <Button variant="secondary" size="sm" onClick={() => onClear(row)} disabled={saving}>
        Clear
      </Button>
      <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
        Cancel
      </Button>
    </div>
  );
}

function MembersAdminView() {
  const [members, setMembers] = useState<OrgMemberRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<OrgMemberSortKey>("name");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState("");
  const [savingUserId, setSavingUserId] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetchOrgMembers({ sort, dir, q: query || undefined })
      .then((res) => setMembers(res.members))
      .catch(() => setError("Couldn't load members. Please try again."));
  }, [sort, dir, query]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleSort = (key: OrgMemberSortKey) => {
    if (sort === key) {
      setDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSort(key);
      setDir("asc");
    }
  };

  const startEdit = (row: OrgMemberRow) => {
    setEditingUserId(row.userId);
    setDraftValue(row.monthlyCap === null ? "" : capDollarsFromCredits(row.monthlyCap));
  };

  const applyCap = async (row: OrgMemberRow, monthlyCap: number | null) => {
    setSavingUserId(row.userId);
    try {
      await setOrgMemberCap(row.userId, monthlyCap);
      setEditingUserId(null);
      load();
    } catch {
      setError(`Couldn't update the cap for ${row.name}. Please try again.`);
    } finally {
      setSavingUserId(null);
    }
  };

  const columns: Array<{ key: OrgMemberSortKey; label: string; align?: "right" }> = [
    { key: "name", label: "Name" },
    { key: "email", label: "Email" },
    { key: "role", label: "Role" },
    { key: "creditsUsedThisMonth", label: "Used this month", align: "right" },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-[320px]">
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-light"
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or email"
            className="pl-8"
            aria-label="Search members"
          />
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-semantic-error/30 bg-semantic-error/5 p-4 text-sm text-semantic-error"
        >
          <p>{error}</p>
          <Button variant="secondary" size="sm" onClick={load} className="mt-3">
            Retry
          </Button>
        </div>
      ) : !members ? (
        <p className="text-sm text-ink-medium">Loading…</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-paper-parchment bg-paper-white">
          <table className="w-full text-sm" data-testid="org-members-table">
            <thead className="border-b border-paper-parchment text-left text-[11px] uppercase tracking-wider text-ink-medium">
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    className={`px-4 py-3 font-medium ${col.align === "right" ? "text-right" : ""}`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(col.key)}
                      className="inline-flex items-center gap-1 hover:text-ink-dark"
                    >
                      {col.label}
                      <ArrowUpDown
                        size={11}
                        className={sort === col.key ? "opacity-100" : "opacity-30"}
                      />
                    </button>
                  </th>
                ))}
                <th className="px-4 py-3 text-right font-medium">Monthly cap</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-paper-parchment">
              {members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-ink-medium">
                    No members found.
                  </td>
                </tr>
              ) : (
                members.map((row) => (
                  <tr key={row.userId}>
                    <td className="px-4 py-3 text-ink-black">{row.name}</td>
                    <td className="px-4 py-3 text-ink-medium">{row.email}</td>
                    <td className="px-4 py-3 text-ink-medium capitalize">{row.role}</td>
                    <td className="px-4 py-3 text-right text-ink-medium">
                      {formatSpentUsd(row.creditsUsedThisMonth)}
                    </td>
                    <td className="px-4 py-3">
                      <CapCell
                        row={row}
                        editingUserId={editingUserId}
                        draftValue={draftValue}
                        saving={savingUserId === row.userId}
                        onStartEdit={startEdit}
                        onDraftChange={setDraftValue}
                        onSave={(r) => {
                          const n = capCreditsFromDollars(draftValue);
                          if (n === null) {
                            setError("Enter an amount in US dollars, $0 or more.");
                            return;
                          }
                          void applyCap(r, n);
                        }}
                        onClear={(r) => void applyCap(r, null)}
                        onCancel={() => setEditingUserId(null)}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function MembersSelfView() {
  const [me, setMe] = useState<OrgMeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetchOrgMe()
      .then(setMe)
      .catch(() => setError("Couldn't load your usage. Please try again."));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-semantic-error/30 bg-semantic-error/5 p-4 text-sm text-semantic-error"
      >
        <p>{error}</p>
        <Button variant="secondary" size="sm" onClick={load} className="mt-3">
          Retry
        </Button>
      </div>
    );
  }
  if (!me) return <p className="text-sm text-ink-medium">Loading…</p>;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-medium">
        Only admins can see other members' figures — here's your own.
      </p>
      <div className="rounded-lg border border-paper-parchment bg-paper-white p-5">
        <div className="grid grid-cols-3 gap-4 text-center">
          <div>
            <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
              Company balance
            </div>
            <div className="text-[20px] font-display font-semibold text-ink-black">
              {fmt(me.poolBalance)}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
              Used this month
            </div>
            <div className="text-[20px] font-display font-semibold text-ink-black">
              {formatSpentUsd(me.creditsUsedThisMonth)}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
              Your monthly cap
            </div>
            <div className="text-[20px] font-display font-semibold text-ink-black">
              {capText(me.monthlyCap)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function UsageTab() {
  const [series, setSeries] = useState<OrgSpendPoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetchOrgUsage(30)
      .then((res) => setSeries(res.series))
      .catch(() => setError("Couldn't load usage. Please try again."));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-semantic-error/30 bg-semantic-error/5 p-4 text-sm text-semantic-error"
      >
        <p>{error}</p>
        <Button variant="secondary" size="sm" onClick={load} className="mt-3">
          Retry
        </Button>
      </div>
    );
  }
  if (!series) return <p className="text-sm text-ink-medium">Loading…</p>;

  return (
    <div className="rounded-lg border border-paper-parchment bg-paper-white p-5">
      <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-4">
        Spend, last 30 days
      </div>
      <SpendTrend series={series} />
      <div className="mt-4 flex flex-col gap-1 text-sm text-ink-medium">
        {series.length === 0 ? (
          <p>No spend in this window.</p>
        ) : (
          [...series].reverse().map((p) => (
            <div
              key={p.date}
              className="flex justify-between border-b border-paper-parchment/60 py-1"
            >
              <span className="font-mono text-xs">{p.date}</span>
              <span>{formatSpentUsd(p.credits)}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export default function OrganizationPage() {
  const router = useRouter();
  const clerk = useClerk();
  const { isLoaded: authLoaded, isSignedIn, sessionId } = useAuth();
  const [tab, setTab] = useState<TabId>("overview");
  const [summary, setSummary] = useState<OrgSummary | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [topUpOpen, setTopUpOpen] = useState(false);

  // Only the latest request's answer is used (review of #910, N3): two summaries in flight across a session change
  // can land out of order.
  const latestSummary = useRef(0);
  const loadSummary = useCallback(() => {
    const seq = ++latestSummary.current;
    setError(null);
    setNotFound(false);
    fetchOrgSummary()
      .then((s) => {
        if (seq === latestSummary.current) setSummary(s);
      })
      .catch((err: Error & { status?: number }) => {
        if (seq !== latestSummary.current) return;
        if (err.status === 404) {
          setNotFound(true);
          return;
        }
        // Neutral words: until the summary answers, the caller may be a solo user (who never sees company words).
        setError("Couldn't load this page. Please try again.");
      });
  }, []);

  // Asked only once Clerk has a session, and again when the session changes (staging smoke, 22 Oct: a token-less
  // first try got a 401 and the page stayed on "Couldn't load your organization" after sign-in arrived).
  useEffect(() => {
    if (!authLoaded || !isSignedIn) return;
    loadSummary();
  }, [authLoaded, isSignedIn, sessionId, loadSummary]);

  // A company top-up settles here or in another tab: re-read the pool.
  useEffect(() => subscribeToCreditsRefresh(loadSummary), [loadSummary]);

  useEffect(() => {
    // No org, or a personal org — this console isn't for them. Redirect
    // rather than render an empty/broken page (the account-menu entry
    // that links here is already hidden for this case; this guard
    // covers a direct URL visit).
    if (notFound) router.replace("/dashboard");
  }, [notFound, router]);

  const isAdmin = summary?.role === "admin";

  const tabPanel = useMemo(() => {
    if (!summary) return null;
    if (tab === "overview")
      return <OverviewTab summary={summary} onAddFunds={() => setTopUpOpen(true)} />;
    if (tab === "members") return isAdmin ? <MembersAdminView /> : <MembersSelfView />;
    return <UsageTab />;
  }, [tab, summary, isAdmin]);

  if (notFound) return null;

  return (
    <div className="min-h-full bg-paper-cream">
      <div className="max-w-[1000px] mx-auto px-6 py-8">
        <div className="mb-8 flex items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => router.push("/dashboard")}
            aria-label="Back to Home"
          >
            <ArrowLeft size={16} className="mr-1.5" />
            Back to Home
          </Button>
          {isAdmin ? (
            <Button variant="secondary" size="sm" onClick={() => clerk.openOrganizationProfile()}>
              Manage members
            </Button>
          ) : null}
        </div>

        {/* Company words only once the summary says this is a company (a solo user on this URL is redirected). */}
        {summary ? (
          <>
            <h1 className="font-display text-2xl text-ink-black mb-1">
              {orgHeading(summary.orgName)}
            </h1>
            <p className="mb-8 text-sm text-ink-medium">
              Your company's shared balance and members.
            </p>
          </>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-semantic-error/30 bg-semantic-error/5 p-4 text-sm text-semantic-error"
          >
            <p>{error}</p>
            <Button variant="secondary" size="sm" onClick={loadSummary} className="mt-3">
              Retry
            </Button>
          </div>
        ) : !summary ? (
          <p className="text-sm text-ink-medium">Loading…</p>
        ) : (
          <>
            <div
              role="tablist"
              data-testid="organization-tabs"
              className="mb-6 flex h-9 items-end border-b border-paper-parchment"
            >
              {TABS.map((t) => {
                const isActive = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    data-testid={`organization-tab-${t.id}`}
                    onClick={() => setTab(t.id)}
                    className={`relative flex h-full min-w-[80px] cursor-pointer items-center justify-center px-3 text-[13px] transition-colors ${
                      isActive ? "text-ink-dark font-medium" : "text-ink-medium hover:text-ink-dark"
                    }`}
                  >
                    {isActive ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 -bottom-px h-[2px] bg-accent-mustard"
                      />
                    ) : null}
                    {t.label}
                  </button>
                );
              })}
            </div>

            {tabPanel}
          </>
        )}
      </div>
      {topUpOpen && isAdmin ? (
        <TopUpDialog
          scope="org"
          onClose={() => {
            setTopUpOpen(false);
            loadSummary();
          }}
        />
      ) : null}
    </div>
  );
}
