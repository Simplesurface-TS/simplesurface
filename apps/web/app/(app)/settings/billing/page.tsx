/**
 * `/settings/billing` route (Sprint M5 / $-3) — post-purchase account
 * surface: current tier, subscription status, next renewal, credit
 * breakdown (bundle vs top-up), the soonest-expiring carry-over grant
 * (Pro/Pro Max), a cancel action, and self-serve account deletion (#23).
 * Mirrors the standalone-route chrome pattern from `/settings/api-keys`
 * (settings-byok-page.tsx) — cream background, back-to-Studio button,
 * max-w-[800px] container.
 *
 * On screen: US dollars only, pay as you go (decision 7 Oct; money M3). The
 * balance and its parts are the API's dollars, net of what the ledger carries
 * (balanceUsd, bundleUsd, topupUsd). An account whose own work is never
 * charged (an admin, a free domain) reads "· not charged" and no company
 * set-up. Recent charges lists the last ledger rows, each at its own amount:
 * the one place background charges (suggested next questions, canvas
 * summaries) show. The plan card shows only for an account that has a
 * subscription, so it can still be cancelled.
 *
 * Auth gating: `clerkMiddleware()` in `middleware.ts` already gates every
 * `(app)` route at the edge, same as every other `/settings/*` page.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useClerk } from "@clerk/nextjs";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Button, Input } from "@simplesurface/ui";
import { apiFetch } from "@/lib/api";
import { readWithRetry } from "@/lib/api-read";
import { cancelSubscription } from "@/lib/subscription-api";
import { deleteOwnAccount } from "@/lib/account-api";
import { broadcastCreditsRefresh, subscribeToCreditsRefresh } from "@/lib/credits-events";
import { useCameBack } from "@/lib/use-came-back";
import { CREDIT_OVERAGE_EXPLANATION, formatBalanceDisplay } from "@/lib/credit-balance-display";
import { formatBalanceUsd, formatDollars } from "@/lib/money-format";
import {
  MONEY_LINES_DEFAULT,
  recentAmount,
  recentLabel,
  type MoneyLines,
  type RecentCharge,
} from "@simplesurface/shared";
import { ROLLOVER_TIERS, tierDisplayName } from "@/lib/tier-display";
import { TopUpDialog } from "@/components/credits/top-up-dialog";
import { HELP_SLUGS, HelpLink } from "@/components/help/help-link";
import {
  ORG_BALANCE_NOTE_FOR_ADMIN,
  ORG_SETUP_BODY,
  ORG_SETUP_BUTTON,
  ORG_SETUP_TITLE,
  COMPANY_CARD_LABEL,
  orgBalanceNoteForMember,
  personalBalanceLine,
  orgNotSetUpForMember,
} from "@/lib/org-billing-copy";

interface NextExpiringGrant {
  credits: number;
  expiresAt: string;
}

interface CreditsResponse {
  provisioned: boolean;
  /** Org-truthful-billing (PR1): which pool the balance describes. Absent
   * on stale-cached responses; treated as "user" (today's behaviour). */
  scope?: "user" | "org";
  /** Money M2: in US dollars, net of the part of a charge the ledger carries. bundleUsd + topupUsd = balanceUsd. */
  balanceUsd?: number;
  bundleUsd?: number;
  topupUsd?: number;
  /** False for an account whose own work is never charged (an admin, a free domain). */
  charged?: boolean;
  /** The words around every amount (copy:money.LINES). */
  lines?: MoneyLines;
  /** Money M3: the last ledger rows, each as it reads. */
  recent?: RecentCharge[];
  plan?: string;
  trialEndsAt?: string | null;
  monthlyGrant?: number;
  subscriptionStatus?: string | null;
  subscriptionCurrentPeriodEnd?: string | null;
  nextExpiringGrant?: NextExpiringGrant | null;
  hasPurchased?: boolean;
  /** Launch A-N5, only for a real company org: the caller's role (from the verified sign-in) and, for a member,
   * the admins to ask by name. */
  orgName?: string;
  /** 11 Nov: false when the org paying here is one person's (a solo analyst whose workspace org was never marked
   * personal): there is then no second, "personal" balance line. Absent on older responses: treated as a company. */
  orgIsCompany?: boolean;
  orgRole?: "admin" | "member";
  orgAdmins?: string[];
  /** Staging smoke, 22 Oct (S3): the caller pays personally here, and administers a company whose shared balance
   * isn't set up yet. */
  companyBalanceToSetUp?: { orgName: string };
  /** Review of #910, SF-3: in a company's scope, the caller's own balance in dollars (null when they have none). */
  personalBalanceUsd?: number | null;
}

const ACTIVE_STATUSES = new Set(["active", "authenticated"]);
const DELETE_CONFIRM_PHRASE = "DELETE";

function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

/** A Recent row's day and time: "6 Nov, 10:42". */
function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** This page keeps "Free trial" phrasing (locked copy) rather than the
 * shared helper's bare "Trial" — every other tier falls through to it. */
function planLabel(planId: string | undefined): string {
  if (planId === "trial") return "Free trial";
  return tierDisplayName(planId);
}

export default function SettingsBillingPage() {
  const router = useRouter();
  const { signOut } = useClerk();
  const [credits, setCredits] = useState<CreditsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [orgTopUpOpen, setOrgTopUpOpen] = useState(false);

  const load = useCallback(() => {
    setError(null);
    readWithRetry(() => apiFetch<CreditsResponse>("/user/credits"))
      .then(setCredits)
      .catch(() => setError("Couldn't load your billing details. Please try again."));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => subscribeToCreditsRefresh(load), [load]);
  // Money M2: back after a while away (at most once a minute), a charge made meanwhile shows without a reload.
  useCameBack(load);

  const handleCancel = async () => {
    setCancelling(true);
    try {
      await cancelSubscription();
      broadcastCreditsRefresh();
      load();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      setError(`Couldn't cancel your subscription — ${msg}`);
    } finally {
      setCancelling(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteOwnAccount();
      await signOut();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      setDeleteError(`Couldn't delete your account — ${msg}. Please try again.`);
      setDeleting(false);
    }
  };

  const isOrgScope = credits?.scope === "org";
  const isOrgAdmin = isOrgScope && credits?.orgRole === "admin";
  // 11 Nov: one person paying from a "company" pool made before the fix (until the backfill moves it to their own
  // account). It is their one balance: no company label, no company words, no second-balance line.
  const soloPool = isOrgScope && credits?.orgIsCompany === false;
  const isActiveSubscription = ACTIVE_STATUSES.has(credits?.subscriptionStatus ?? "");
  const renewalDate = formatDate(credits?.subscriptionCurrentPeriodEnd);
  const nextExpiring = credits?.nextExpiringGrant ?? null;
  const carriesOver = ROLLOVER_TIERS.has(credits?.plan ?? "");
  const totalBalance = credits?.balanceUsd ?? 0;
  const balanceDisplay = formatBalanceDisplay(totalBalance);
  // An org member's balance is the COMPANY pool, not personal money: never fold it into this account's own
  // delete-forfeiture warning. Their OWN balance (personalBalanceUsd) is, whatever the active org (review SF-3).
  const ownBalance = isOrgScope ? Math.max(0, credits?.personalBalanceUsd ?? 0) : totalBalance;
  const personalBalanceForfeited = ownBalance;
  // Pay as you go: no plan or trial on screen. An account with a subscription still sees it, to cancel it.
  const hasSubscription =
    isActiveSubscription || (credits?.subscriptionStatus === "cancelled" && !!renewalDate);
  const planBalance = Math.max(0, credits?.bundleUsd ?? 0);
  const lines = credits?.lines ?? MONEY_LINES_DEFAULT;
  // The one charge rule (money M1): an account whose own work is never charged says so beside its balance, and has no
  // company balance to set up (its research is never paid from one).
  const notCharged = credits?.charged === false;
  const balanceText = (usd: number) =>
    notCharged ? `${formatDollars(usd)} · ${lines.not_charged}` : formatDollars(usd);
  const recent = credits?.recent ?? [];

  return (
    <div className="min-h-full bg-paper-cream">
      <div className="max-w-[800px] mx-auto px-6 py-8">
        <div className="flex items-center justify-between mb-8">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => router.push("/dashboard")}
            aria-label="Back to Home"
          >
            <ArrowLeft size={16} className="mr-1.5" />
            Back to Home
          </Button>
        </div>

        <h1 className="font-display text-2xl text-ink-black mb-1">Settings</h1>
        <div className="mb-8 flex items-center gap-1">
          <h2 className="font-display text-base font-medium text-ink-dark">Billing</h2>
          {/* Comms: balance, adding funds and what things cost, in a new tab. */}
          <HelpLink slug={HELP_SLUGS.paying} topic="Paying and what things cost" />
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
        ) : !credits ? (
          <p className="text-sm text-ink-medium">Loading…</p>
        ) : !credits.provisioned ? (
          // The API provisions on first read, so "not provisioned" is a real answer (provisioning failed, or an org
          // member whose company has no balance yet), never a wait: say so, don't spin.
          <section
            data-testid="billing-not-provisioned"
            className="rounded-lg border border-paper-parchment bg-paper-white p-5"
          >
            {isOrgAdmin ? (
              // Launch A-N5: the admin sets the company's balance up here (Add funds for the company; the dialog
              // shows the no-refund line before payment). Never "contact your admin" to the admin.
              <div data-testid="billing-org-setup">
                <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
                  Company balance
                </div>
                <h3 className="font-display text-lg font-semibold text-ink-black mb-1">
                  {ORG_SETUP_TITLE}
                </h3>
                <p className="text-sm text-ink-medium mb-4">{ORG_SETUP_BODY}</p>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setOrgTopUpOpen(true)}
                  data-testid="billing-org-setup-add-funds"
                >
                  {ORG_SETUP_BUTTON}
                </Button>
              </div>
            ) : isOrgScope ? (
              <p className="text-sm text-ink-medium" data-testid="billing-org-not-set-up">
                {orgNotSetUpForMember(credits.orgAdmins)}
              </p>
            ) : (
              <>
                <p className="text-sm text-ink-medium">
                  Your balance isn&apos;t set up yet. This usually clears in a minute.
                </p>
                <Button variant="secondary" size="sm" onClick={load} className="mt-3">
                  Check again
                </Button>
              </>
            )}
          </section>
        ) : (
          <div className="flex flex-col gap-6">
            {isOrgScope ? (
              // Org-truthful-billing (PR1): a member of a real org spends
              // the company's shared pool, not a personal subscription —
              // the upgrade CTA, plan card, renewal date and expiring-
              // grant furniture below all describe money that isn't
              // theirs to manage. Replaced with a short, honest branch.
              <section
                data-testid="billing-org-credits-card"
                className="rounded-lg border border-paper-parchment bg-paper-white p-5"
              >
                <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
                  {soloPool ? "Balance" : "Company balance"}
                </div>
                <div
                  data-testid="billing-balance"
                  className="text-[28px] font-display font-semibold text-ink-black mb-3"
                >
                  {balanceText(balanceDisplay.display)}
                </div>
                {notCharged ? (
                  <p className="mb-3 text-sm text-ink-medium">{lines.balance_not_charged}</p>
                ) : null}
                {balanceDisplay.overage !== null ? (
                  <p className="mb-3 text-xs text-accent-amber-dark">
                    {formatDollars(balanceDisplay.overage)} over — {CREDIT_OVERAGE_EXPLANATION}.
                  </p>
                ) : null}
                {isOrgAdmin ? (
                  <>
                    {/* A solo analyst's one balance needs no words about a company paying for everyone. */}
                    {soloPool ? null : (
                      <p className="text-sm text-ink-medium mb-4">{ORG_BALANCE_NOTE_FOR_ADMIN}</p>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setOrgTopUpOpen(true)}
                      data-testid="billing-org-add-funds"
                    >
                      Add funds
                    </Button>
                  </>
                ) : (
                  <p className="text-sm text-ink-medium">
                    {orgBalanceNoteForMember(credits.orgAdmins)}
                  </p>
                )}
                {/* Two balances only in a real company: a solo analyst has one, and is never told about
                    "personal workspaces" they don't have (11 Nov). */}
                {ownBalance > 0 && !soloPool ? (
                  <p
                    data-testid="billing-personal-balance"
                    className="mt-3 text-sm text-ink-medium"
                  >
                    {personalBalanceLine(formatDollars(formatBalanceDisplay(ownBalance).display))}
                  </p>
                ) : null}
              </section>
            ) : (
              <>
                {hasSubscription ? (
                  <section
                    data-testid="billing-plan-card"
                    className="rounded-lg border border-paper-parchment bg-paper-white p-5"
                  >
                    <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
                      Current plan
                    </div>
                    <div className="flex items-center gap-2 mb-1">
                      <div className="text-[20px] font-display font-semibold text-ink-black">
                        {planLabel(credits.plan)}
                      </div>
                      {credits.hasPurchased ? (
                        <span className="rounded-full bg-semantic-success/10 px-2 py-0.5 text-[11px] font-medium text-semantic-success">
                          Purchased ✓
                        </span>
                      ) : null}
                    </div>
                    {isActiveSubscription && renewalDate ? (
                      <p className="text-sm text-ink-medium">Renews {renewalDate}</p>
                    ) : credits.subscriptionStatus === "cancelled" && renewalDate ? (
                      <p className="text-sm text-ink-medium">
                        Cancelled — access continues through {renewalDate}
                      </p>
                    ) : null}

                    {isActiveSubscription ? (
                      <div className="mt-4">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleCancel()}
                          disabled={cancelling}
                        >
                          {cancelling && <Loader2 size={12} className="mr-1.5 animate-spin" />}
                          Cancel subscription
                        </Button>
                        <p className="mt-2 text-xs text-ink-light">
                          You'll keep your plan's access through the end of the period you've
                          already paid for.
                        </p>
                      </div>
                    ) : null}
                  </section>
                ) : null}

                <section
                  data-testid="billing-credits-card"
                  className="rounded-lg border border-paper-parchment bg-paper-white p-5"
                >
                  <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
                    Balance
                  </div>
                  <div
                    data-testid="billing-balance"
                    className="text-[28px] font-display font-semibold text-ink-black mb-3"
                  >
                    {balanceText(balanceDisplay.display)}
                  </div>
                  {notCharged ? (
                    <p className="mb-3 text-sm text-ink-medium">{lines.balance_not_charged}</p>
                  ) : null}
                  {balanceDisplay.overage !== null ? (
                    <p className="mb-3 text-xs text-accent-amber-dark">
                      {formatDollars(balanceDisplay.overage)} over — {CREDIT_OVERAGE_EXPLANATION}.
                    </p>
                  ) : null}
                  <div className="flex flex-col gap-1 text-sm text-ink-medium">
                    {planBalance > 0 ? (
                      <div>
                        {/* Review M2: the bundle bucket is "from your subscription" only while a
                            subscription exists. For pay as you go it holds the starting balance
                            (or a converted trial's leftover), so it says just that. */}
                        {hasSubscription ? (
                          <>
                            {formatDollars(planBalance)} from your subscription
                            {carriesOver ? " (rolls over up to 2 months)" : ""}
                          </>
                        ) : (
                          <>{formatDollars(planBalance)} starting balance</>
                        )}
                      </div>
                    ) : null}
                    <div>
                      {formatDollars(credits.topupUsd ?? 0)} from funds you added (never expires)
                    </div>
                  </div>
                  {nextExpiring ? (
                    <p className="mt-3 text-xs text-accent-amber-dark">
                      {formatBalanceUsd(nextExpiring.credits)} expires on{" "}
                      {formatDate(nextExpiring.expiresAt)} if unused.
                    </p>
                  ) : null}
                </section>
              </>
            )}

            {!isOrgScope && credits.companyBalanceToSetUp && !notCharged ? (
              // S3: Billing shows the balance that pays here (above); an admin whose company has no shared balance
              // yet can also set that up from here.
              <section
                data-testid="billing-company-setup"
                className="rounded-lg border border-paper-parchment bg-paper-white p-5"
              >
                <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
                  {COMPANY_CARD_LABEL}
                </div>
                <h3 className="font-display text-lg font-semibold text-ink-black mb-1">
                  {ORG_SETUP_TITLE}
                </h3>
                <p className="text-sm text-ink-medium mb-4">{ORG_SETUP_BODY}</p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setOrgTopUpOpen(true)}
                  data-testid="billing-company-setup-add-funds"
                >
                  {ORG_SETUP_BUTTON}
                </Button>
              </section>
            ) : null}

            {recent.length > 0 ? (
              // Money M3: every charge shows somewhere. A chat answer, a filing and a file or workflow job say theirs
              // on their own line; the background ones (suggested next questions, canvas summaries) show here.
              <section
                data-testid="billing-recent"
                className="rounded-lg border border-paper-parchment bg-paper-white p-5"
              >
                <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-ink-medium mb-2">
                  Recent charges
                </div>
                <ul className="flex flex-col divide-y divide-paper-parchment text-sm">
                  {recent.map((row, i) => (
                    <li
                      key={`${row.at}-${i}`}
                      data-testid="billing-recent-row"
                      className="flex items-baseline gap-3 py-1.5"
                    >
                      <span className="w-24 flex-shrink-0 text-xs text-ink-light">
                        {formatShortDate(row.at)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-ink-dark">
                        {recentLabel(row, lines)}
                        {row.by ? <span className="text-ink-light"> · {row.by}</span> : null}
                      </span>
                      <span className="font-mono text-ink-dark">{recentAmount(row.usd)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {/* #23 — self-serve account deletion. Copy is a placeholder
                pending CEO sign-off (product ruling, 2026-07-17); the
                forfeiture warning and typed confirmation are the load-
                bearing part, exact wording is not. */}
            <section
              data-testid="billing-delete-account-card"
              className="rounded-lg border border-semantic-error/30 bg-paper-white p-5"
            >
              <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-semantic-error mb-2">
                Danger zone
              </div>
              <div className="text-sm font-medium text-ink-black mb-1">Delete account</div>
              <p className="text-sm text-ink-medium mb-3">
                This permanently deletes your account and all its content. This cannot be undone.
                {personalBalanceForfeited > 0 ? (
                  <>
                    {" "}
                    You have{" "}
                    <strong>{formatDollars(personalBalanceForfeited)} of unused balance</strong> —
                    it will be forfeited and cannot be refunded.
                  </>
                ) : null}
              </p>
              <label
                htmlFor="delete-account-confirm"
                className="block text-xs text-ink-medium mb-1.5"
              >
                Type "{DELETE_CONFIRM_PHRASE}" to confirm
              </label>
              <Input
                id="delete-account-confirm"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder={DELETE_CONFIRM_PHRASE}
                disabled={deleting}
                className="mb-3 max-w-[240px]"
                autoComplete="off"
              />
              {deleteError ? (
                <p role="alert" className="mb-3 text-sm text-semantic-error">
                  {deleteError}
                </p>
              ) : null}
              <Button
                variant="danger"
                size="sm"
                onClick={() => void handleDeleteAccount()}
                disabled={deleting || deleteConfirmText !== DELETE_CONFIRM_PHRASE}
              >
                {deleting && <Loader2 size={12} className="mr-1.5 animate-spin" />}
                Delete my account
              </Button>
            </section>
          </div>
        )}
      </div>
      {orgTopUpOpen && (isOrgAdmin || !!credits?.companyBalanceToSetUp) ? (
        <TopUpDialog
          scope="org"
          onClose={() => {
            setOrgTopUpOpen(false);
            load();
          }}
        />
      ) : null}
    </div>
  );
}
