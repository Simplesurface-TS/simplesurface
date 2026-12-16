import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { loadCompanyOrg } from "./org-billing.js";
import type { Database } from "../../db/index.js";
import {
  billingSettings,
  creditAccounts,
  creditLedger,
  meteredUsageEvents,
  users,
  type MeteredUsageEventRow,
} from "../../db/schema.js";
import type { EnforcementMode } from "./enforcement.js";
import { isUnmeteredUser } from "./enforcement.js";
import { debitAccountCredits, resolveBillingAccountId, type BillingAccount } from "./ledger.js";
import type { Payer } from "./payer.js";
export {
  DEFAULT_CREDIT_VALUE_USD,
  DEFAULT_MARGIN_PCT,
  donePriceUsd,
  estimateCreditsForCost,
  type UsageCreditEstimate,
} from "./metered-usage-math.js";
import {
  DEFAULT_CREDIT_VALUE_USD,
  DEFAULT_MARGIN_PCT,
  estimateCreditsForCost,
  floorCreditFraction,
} from "./metered-usage-math.js";

export const DEFAULT_FREE_DOMAINS = ["simplesurface.ai"] as const;

export interface BillingPolicy {
  marginPct: number;
  creditValueUsd: number;
  enforcementMode: EnforcementMode;
  freeDomains: string[];
  providerPriceOverrides: Record<string, unknown>;
}

function toFiniteNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function roundUsd(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value * 1_000_000) / 1_000_000);
}

/**
 * Missing row or unknown value → "enforce" (launch blocker 4): failing
 * open would let a balance run past $0 unnoticed.
 */
function normalizeEnforcementMode(value: unknown): EnforcementMode {
  return value === "off" || value === "warn" || value === "enforce" ? value : "enforce";
}

function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/^@/, "");
}

export async function getBillingPolicy(db: Database): Promise<BillingPolicy> {
  const [row] = await db.select().from(billingSettings).where(eq(billingSettings.key, "default"));
  return {
    marginPct: Math.max(0, toFiniteNumber(row?.marginPct, DEFAULT_MARGIN_PCT)),
    creditValueUsd: Math.max(
      0.000001,
      toFiniteNumber(row?.creditValueUsd, DEFAULT_CREDIT_VALUE_USD)
    ),
    enforcementMode: normalizeEnforcementMode(row?.enforcementMode),
    freeDomains:
      Array.isArray(row?.freeDomains) && row.freeDomains.length > 0
        ? row.freeDomains.map(normalizeDomain).filter(Boolean)
        : [...DEFAULT_FREE_DOMAINS],
    providerPriceOverrides:
      row?.providerPriceOverrides && typeof row.providerPriceOverrides === "object"
        ? (row.providerPriceOverrides as Record<string, unknown>)
        : {},
  };
}

export async function updateBillingPolicy(
  db: Database,
  args: Partial<{
    marginPct: number;
    creditValueUsd: number;
    enforcementMode: EnforcementMode;
    freeDomains: string[];
    providerPriceOverrides: Record<string, unknown>;
  }>
): Promise<BillingPolicy> {
  const current = await getBillingPolicy(db);
  const next = {
    marginPct: Math.max(0, args.marginPct ?? current.marginPct).toFixed(4),
    creditValueUsd: Math.max(0.000001, args.creditValueUsd ?? current.creditValueUsd).toFixed(6),
    enforcementMode: normalizeEnforcementMode(args.enforcementMode ?? current.enforcementMode),
    freeDomains:
      args.freeDomains?.map(normalizeDomain).filter(Boolean) ??
      current.freeDomains.map(normalizeDomain).filter(Boolean),
    providerPriceOverrides: args.providerPriceOverrides ?? current.providerPriceOverrides,
    updatedAt: new Date(),
  };

  await db
    .insert(billingSettings)
    .values({ key: "default", ...next })
    .onConflictDoUpdate({
      target: billingSettings.key,
      set: next,
    });

  return getBillingPolicy(db);
}

export async function resolveUsageBillability(
  db: Database,
  args: { userId: string | null; accountId?: string | null; policy?: BillingPolicy }
): Promise<{ billable: boolean; freeReason: string | null; policy: BillingPolicy }> {
  const policy = args.policy ?? (await getBillingPolicy(db));
  if (!args.userId) return { billable: false, freeReason: "system", policy };
  if (!args.accountId) return { billable: false, freeReason: "no_account", policy };

  const [user] = await db
    .select({ email: users.email, role: users.role, isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, args.userId))
    .limit(1);

  if (!user) return { billable: false, freeReason: "unknown_user", policy };
  if (user.role === "admin" || user.isAdmin === true) {
    return { billable: false, freeReason: "internal", policy };
  }

  const domain = typeof user.email === "string" ? user.email.split("@").pop()?.toLowerCase() : "";
  if (domain && policy.freeDomains.map(normalizeDomain).includes(domain)) {
    return { billable: false, freeReason: "internal_domain", policy };
  }

  return { billable: true, freeReason: null, policy };
}

/**
 * Whether this account's work is charged (money M1): the one rule, the same `resolveUsageBillability` every metered
 * event is recorded by (admins, the free domains and no account are never charged). Every line that says
 * "· not charged" reads this, never the admin check alone: the gate that refuses a run keeps `isUnmeteredUser`, only
 * "is this charged" reads here.
 */
export async function chargeStatus(
  db: Database,
  args: { userId: string | null; accountId?: string | null; policy?: BillingPolicy }
): Promise<{ charged: boolean }> {
  const { billable } = await resolveUsageBillability(db, args);
  return { charged: billable };
}

export interface RecordUsageEventArgs {
  idempotencyKey: string;
  userId: string | null;
  orgId?: string | null;
  workspaceId?: string | null;
  accountId?: string | null;
  moeRunId?: string | null;
  legacySkillRunId?: string | null;
  provider: string;
  model?: string | null;
  tool?: string | null;
  operation: string;
  units?: Record<string, unknown>;
  providerCostUsd: number;
  status?: "pending" | "succeeded" | "failed" | "aborted";
  billable?: boolean;
  freeReason?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordUsageEvent(
  db: Database,
  args: RecordUsageEventArgs
): Promise<MeteredUsageEventRow | null> {
  if (!Number.isFinite(args.providerCostUsd) || args.providerCostUsd < 0) return null;

  const billability = await resolveUsageBillability(db, {
    userId: args.userId,
    accountId: args.accountId,
  });
  const status = args.status ?? "succeeded";
  // One billability rule for every path (B-4): who is never charged is decided by resolveUsageBillability (admins,
  // the free domains, no account). A caller may only turn billing off (an unmetered account's `internal` row), never
  // on: a chat turn used to pass `billable: true` and so charged a free-domain account every other path left free.
  const billable = billability.billable && args.billable !== false && status === "succeeded";
  const freeReason = billable ? null : (args.freeReason ?? billability.freeReason ?? status);
  const estimate = billable
    ? estimateCreditsForCost(args.providerCostUsd, billability.policy)
    : { providerCostUsd: roundUsd(args.providerCostUsd), customerCostUsd: 0, credits: 0 };

  const values = {
    idempotencyKey: args.idempotencyKey,
    userId: args.userId,
    orgId: args.orgId ?? null,
    workspaceId: args.workspaceId ?? null,
    accountId: args.accountId ?? null,
    moeRunId: args.moeRunId ?? null,
    legacySkillRunId: args.legacySkillRunId ?? null,
    provider: args.provider,
    model: args.model ?? null,
    tool: args.tool ?? null,
    operation: args.operation,
    units: args.units ?? {},
    providerCostUsd: estimate.providerCostUsd.toFixed(6),
    customerCostUsd: estimate.customerCostUsd.toFixed(6),
    creditsCharged: estimate.credits,
    marginPct: billability.policy.marginPct.toFixed(4),
    creditValueUsd: billability.policy.creditValueUsd.toFixed(6),
    status,
    billable,
    freeReason,
    metadata: args.metadata ?? {},
    updatedAt: new Date(),
  };

  const [inserted] = await db
    .insert(meteredUsageEvents)
    .values(values)
    .onConflictDoNothing({ target: meteredUsageEvents.idempotencyKey })
    .returning();

  if (inserted) return inserted;

  const [existing] = await db
    .select()
    .from(meteredUsageEvents)
    .where(eq(meteredUsageEvents.idempotencyKey, args.idempotencyKey))
    .limit(1);
  return existing ?? null;
}

/**
 * What one turn of a run spent, as metered: the provider and customer cost of its events in metered_usage_events (the
 * run's rows with this turn's idempotency keys; a run is a whole conversation, so the keys keep earlier turns out).
 * Zeros when the turn recorded nothing.
 */
export async function turnUsageTotals(
  db: Database,
  args: { moeRunId: string; idempotencyKeys: string[] }
): Promise<{ providerCostUsd: number; customerCostUsd: number }> {
  if (!args.idempotencyKeys.length) return { providerCostUsd: 0, customerCostUsd: 0 };
  const [row] = await db
    .select({
      provider: sql<string>`coalesce(sum(${meteredUsageEvents.providerCostUsd}), 0)`,
      customer: sql<string>`coalesce(sum(${meteredUsageEvents.customerCostUsd}), 0)`,
    })
    .from(meteredUsageEvents)
    .where(
      and(
        eq(meteredUsageEvents.moeRunId, args.moeRunId),
        inArray(meteredUsageEvents.idempotencyKey, args.idempotencyKeys)
      )
    );
  const num = (v: unknown) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
  };
  return { providerCostUsd: num(row?.provider), customerCostUsd: num(row?.customer) };
}

export interface SettleUsageForRunResult {
  ledgerId: string | null;
  creditsCharged: number;
  providerCostUsd: number;
  customerCostUsd: number;
  alreadySettled: boolean;
  /**
   * Sprint 2 / Item E — the account's credit balance AFTER this debit, when a
   * debit actually happened (the ledger row's balanceAfter). Null on the
   * no-op paths (already settled, no billable events, zero charge) — there is
   * no fresh balance to report. Surfaced so the caller can emit the
   * `spend:settled` SSE frame without a second balance read.
   */
  balanceAfter: number | null;
}

/**
 * Fold this settlement's credit fraction into the account's carried
 * remainder, floor the sum exactly once, and persist whatever's left.
 *
 * Locks the account row FOR UPDATE. `debitAccountCredits` (ledger.ts)
 * takes its OWN lock on the same row right after this returns — that is
 * a re-entrant grant within the same transaction, not a second wait, so
 * this does not introduce a new lock-ordering hazard.
 *
 * The remainder is intentionally billing-currency-free: it lives in
 * CREDIT units, never USD. Every event already converts its own
 * provider cost at its own snapshotted `creditValueUsd` before it
 * reaches here (mixed-peg safe — see `creditFraction` below), so a
 * carried remainder survives a later re-peg unchanged. A USD-denominated
 * remainder would need to be re-converted at the NEXT settlement using
 * an ambiguous choice of peg; this sidesteps that entirely.
 */
async function settleAccountCreditFraction(
  tx: Database,
  accountId: string,
  creditFraction: number
): Promise<{ creditsCharged: number; pendingBefore: number; pendingAfter: number }> {
  const [locked] = await tx
    .select({ pending: creditAccounts.pendingCreditFraction })
    .from(creditAccounts)
    .where(eq(creditAccounts.id, accountId))
    .for("update");
  if (!locked) {
    throw new Error(`credit_account_not_found:${accountId}`);
  }

  const pendingBefore = toFiniteNumber(locked.pending, 0);
  const due = pendingBefore + creditFraction;
  const { creditsCharged, remainder: pendingAfter } = floorCreditFraction(due);

  await tx
    .update(creditAccounts)
    .set({ pendingCreditFraction: pendingAfter.toFixed(10), updatedAt: new Date() })
    .where(eq(creditAccounts.id, accountId));

  return { creditsCharged, pendingBefore, pendingAfter };
}

/**
 * Floor-and-carry settlement tail, shared by every caller that has
 * already claimed (`FOR UPDATE`) the exact set of unsettled events it
 * intends to settle together — `settleUsageForRun` (moe_run-scoped),
 * `settleStandaloneUsageBatch` (#32, idempotency-key-scoped — a canvas
 * summarize batch has no moe_run to key off), and (2026-09-04)
 * `recordAndSettleStandaloneUsage`'s single-event settlement. All three
 * hand their event set here so "how many credits does this cost" means
 * the same thing on every path, not a per-path reimplementation.
 *
 * 2026-09-04 — replaces the CEO-ruled 2026-07-16 "1 credit minimum per
 * billable settlement" policy. That ceiled every settlement's fractional
 * credits up to at least 1, so identical work billed differently
 * depending on which entry point happened to record it: a canvas
 * block-summarize call folded into a 30-block batch (one settlement,
 * one ceil) cost 1 credit total, while the SAME per-block cost settled
 * alone through `recordAndSettleStandaloneUsage` cost 1 credit EACH —
 * ~30x apart for identical work. Floor-and-carry fixes this at the
 * account level: sum every event's fractional credits at its own
 * snapshotted peg (mixed-peg safe across a re-peg — unchanged from
 * before), add the account's carried remainder, floor the total exactly
 * once, debit that many whole credits, and carry whatever's left. A
 * settlement can now legitimately debit ZERO credits while still being
 * marked settled — the cost was real and is now reflected in the
 * account's remainder, just not yet large enough to bill.
 */
function settleClaimedEvents(
  tx: Database,
  events: MeteredUsageEventRow[],
  args: { userId: string; moeRunId?: string | null; action: string; description: string }
): Promise<SettleUsageForRunResult> {
  return (async () => {
    const accountId = events.find((event) => event.accountId)?.accountId ?? null;
    const providerCostUsd = events.reduce(
      (sum, event) => sum + toFiniteNumber(event.providerCostUsd, 0),
      0
    );
    const customerCostUsd = events.reduce(
      (sum, event) => sum + toFiniteNumber(event.customerCostUsd, 0),
      0
    );
    const creditFraction = events.reduce((sum, event) => {
      const cost = toFiniteNumber(event.customerCostUsd, 0);
      if (cost <= 0) return sum;
      const cv = Math.max(0.000001, toFiniteNumber(event.creditValueUsd, DEFAULT_CREDIT_VALUE_USD));
      return sum + cost / cv;
    }, 0);

    // Nothing billable at all (e.g. every event in this set cost $0) —
    // identical to the pre-floor-and-carry early return. There is
    // nothing to carry and nothing to mark settled; leaving these
    // events unsettled is correct, same as today.
    if (!accountId || creditFraction <= 0 || events.length === 0) {
      return {
        ledgerId: null,
        creditsCharged: 0,
        providerCostUsd: roundUsd(providerCostUsd),
        customerCostUsd: roundUsd(customerCostUsd),
        alreadySettled: false,
        balanceAfter: null,
      };
    }

    const { creditsCharged, pendingBefore, pendingAfter } = await settleAccountCreditFraction(
      tx,
      accountId,
      creditFraction
    );

    // Bucket-aware debit (bundle first, then top-ups) — ledger.ts owns
    // the split math; this site owns the ledger row + event marking.
    // No-ops cleanly (no write, no lock) when creditsCharged is 0 — the
    // whole settlement was absorbed into the carried remainder.
    const { balanceAfter } = await debitAccountCredits(tx, {
      accountId,
      credits: creditsCharged,
    });
    const eventIds = events.map((event) => event.id);
    // Always write a ledger row, even for a zero-credit settlement.
    // These events' cost has been folded into the account's remainder
    // (recorded in metadata below) and MUST be marked settled — leaving
    // settledLedgerId null would let a later reconciliation sweep
    // re-query these same events and double-count their cost into a
    // fresh remainder.
    const [ledger] = await tx
      .insert(creditLedger)
      .values({
        accountId,
        kind: "debit",
        credits: -creditsCharged,
        balanceAfter,
        costUsd: roundUsd(providerCostUsd).toFixed(6),
        moeRunId: args.moeRunId ?? null,
        spentByUserId: args.userId,
        action: args.action,
        description: args.description,
        metadata: {
          source: "metered_usage_events",
          usageEventIds: eventIds,
          providerCostUsd: roundUsd(providerCostUsd),
          customerCostUsd: roundUsd(customerCostUsd),
          creditsCharged,
          pendingCreditFractionBefore: pendingBefore,
          pendingCreditFractionAfter: pendingAfter,
          // The asks this debit settles (money M2, lib/credits/asks.ts): Billing labels the charge by them.
          asks: [
            ...new Set(
              events.flatMap((event) => {
                const ask = (event.metadata as { ask?: unknown } | null)?.ask;
                return typeof ask === "string" ? [ask] : [];
              })
            ),
          ],
        },
      })
      .returning({ id: creditLedger.id });

    const ledgerId = ledger!.id;
    if (eventIds.length > 0) {
      await tx
        .update(meteredUsageEvents)
        .set({ settledLedgerId: ledgerId, updatedAt: new Date() })
        .where(inArray(meteredUsageEvents.id, eventIds));
    }

    return {
      ledgerId,
      creditsCharged,
      providerCostUsd: roundUsd(providerCostUsd),
      customerCostUsd: roundUsd(customerCostUsd),
      alreadySettled: false,
      balanceAfter,
    };
  })();
}

export async function settleUsageForRun(
  db: Database,
  args: {
    moeRunId: string;
    userId: string;
    idempotencyKeys?: string[];
    action?: string;
    description?: string;
  }
): Promise<SettleUsageForRunResult> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    if (!args.idempotencyKeys) {
      const [existingLedger] = await tx
        .select({ id: creditLedger.id })
        .from(creditLedger)
        .where(and(eq(creditLedger.kind, "debit"), eq(creditLedger.moeRunId, args.moeRunId)))
        .limit(1);

      if (existingLedger) {
        return {
          ledgerId: existingLedger.id,
          creditsCharged: 0,
          providerCostUsd: 0,
          customerCostUsd: 0,
          alreadySettled: true,
          balanceAfter: null,
        };
      }
    } else if (args.idempotencyKeys.length === 0) {
      return {
        ledgerId: null,
        creditsCharged: 0,
        providerCostUsd: 0,
        customerCostUsd: 0,
        alreadySettled: false,
        balanceAfter: null,
      };
    }

    // `FOR UPDATE` atomically CLAIMS this turn's unsettled events. A concurrent
    // settlement of the SAME events blocks here, then re-evaluates the
    // `settled_ledger_id IS NULL` predicate after the first commits and finds
    // zero rows — so it no-ops instead of inserting a duplicate debit. This is
    // what makes per-turn settlement exactly-once now that the per-run debit
    // unique index is gone (migration 0090): a conversation is one run row
    // across many turns, each turn settling its own disjoint event set into its
    // own debit row. Disjoint turns don't contend (different rows); the same
    // turn can never double-charge.
    const events = await tx
      .select()
      .from(meteredUsageEvents)
      .where(
        and(
          eq(meteredUsageEvents.moeRunId, args.moeRunId),
          eq(meteredUsageEvents.billable, true),
          eq(meteredUsageEvents.status, "succeeded"),
          isNull(meteredUsageEvents.settledLedgerId),
          ...(args.idempotencyKeys
            ? [inArray(meteredUsageEvents.idempotencyKey, args.idempotencyKeys)]
            : [])
        )
      )
      .for("update");

    return settleClaimedEvents(tx, events, {
      userId: args.userId,
      moeRunId: args.moeRunId,
      action: args.action ?? "moe_chat",
      description: args.description ?? "Moe metered usage",
    });
  }) as Promise<SettleUsageForRunResult>;
}

/**
 * Settle a batch of already-recorded standalone events (#32) into ONE
 * floor-and-carry debit — the standalone-path equivalent of
 * `settleUsageForRun`, for call sites that record N events outside any
 * moe_run before they know how many there will be (canvas
 * block-summarize: a single debounced batch can summarize several
 * oversize blocks, each its own `recordUsageEvent` call). Selecting by
 * explicit `idempotencyKeys` rather than a moeRunId is the only
 * structural difference from `settleUsageForRun` — same `FOR UPDATE`
 * claim, same re-evaluate-under-lock exactly-once guarantee, same
 * shared `settleClaimedEvents` tail.
 *
 * Callers that settle a single standalone event immediately (source
 * snapshot, PDF extraction, sidekick draft) should keep using
 * `recordAndSettleStandaloneUsage` — same external contract, still one
 * record + one settle in one transaction; as of 2026-09-04 it also
 * routes through `settleClaimedEvents` rather than debiting its own
 * per-event estimate. This function is for the batch case where
 * recording and settling are deliberately split across the block loop.
 */
export async function settleStandaloneUsageBatch(
  db: Database,
  args: { idempotencyKeys: string[]; userId: string; action: string; description: string }
): Promise<SettleUsageForRunResult> {
  if (args.idempotencyKeys.length === 0) {
    return {
      ledgerId: null,
      creditsCharged: 0,
      providerCostUsd: 0,
      customerCostUsd: 0,
      alreadySettled: false,
      balanceAfter: null,
    };
  }

  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    const events = await tx
      .select()
      .from(meteredUsageEvents)
      .where(
        and(
          inArray(meteredUsageEvents.idempotencyKey, args.idempotencyKeys),
          eq(meteredUsageEvents.billable, true),
          eq(meteredUsageEvents.status, "succeeded"),
          isNull(meteredUsageEvents.settledLedgerId)
        )
      )
      .for("update");

    return settleClaimedEvents(tx, events, {
      userId: args.userId,
      moeRunId: null,
      action: args.action,
      description: args.description,
    });
  }) as Promise<SettleUsageForRunResult>;
}

/**
 * #17's lazy-provisioning decision, extracted so #32's batch-record path
 * (canvas block-summarize — see `settleStandaloneUsageBatch`) can resolve
 * an account ONCE per batch instead of once per block, without
 * duplicating the admin-guard logic. Behaviorally identical to what
 * `recordAndSettleStandaloneUsage` always did inline; see that function's
 * doc comment below for the full rationale (why `isUnmeteredUser` and not
 * the free-domain check, why provisioning is best-effort, the implicit-
 * trial-start side effect).
 */
export async function resolveOrProvisionAccount(
  db: Database,
  args: { userId: string; orgId?: string | null },
  deps: { ensureAccount: (userId: string) => Promise<void> }
): Promise<BillingAccount | null> {
  let account = await resolveBillingAccountId(db, {
    userId: args.userId,
    orgId: args.orgId ?? null,
  });
  if (!account) {
    const unmetered = await isUnmeteredUser(db, args.userId);
    // Launch A-N5 (review B1): in a company org, a charge settled after the fact never makes a personal balance —
    // that would silently move a company member (or admin) onto money they never chose, and every gate would then
    // see an account. Same rule as GET /user/credits. The event records with no account (freeReason "no_account").
    // `db` is the caller's withRLS handle, which can read its active org (orgs_isolation, migration 0084).
    const company = unmetered ? null : await loadCompanyOrg(db, args.orgId ?? null);
    if (!unmetered && !company) {
      try {
        await deps.ensureAccount(args.userId);
        account = await resolveBillingAccountId(db, {
          userId: args.userId,
          orgId: args.orgId ?? null,
        });
      } catch {
        // Best-effort: provisioning failed, fall through with account
        // still null — same as the pre-#17 "no_account" path. The
        // decorator already logs unexpected errors; nothing more to do
        // here without risking the already-sent response.
      }
    }
  }
  return account;
}

/**
 * Record + immediately settle a paid provider call that happens OUTSIDE
 * a moe_run (repo-review C3 — Document AI PDF extraction was the first
 * such surface; it captured real cost but never touched the billing
 * spine). Same spine as the chat path — `recordUsageEvent` writes the
 * auditable event row, then an atomic credit-account debit + ledger row
 * — inside one transaction, so the event and its settlement can't
 * diverge.
 *
 * Billability is resolved exactly like the chat path: admin/internal
 * and free-domain users record a non-billable event with no debit.
 *
 * #17 — lazy provisioning, single choke point (now `resolveOrProvisionAccount`
 * above). Before this, a user whose *first* billable touch was one of
 * these standalone routes (never started a Moe run) had no credit
 * account, `resolveBillingAccountId` returned null forever, and every
 * future call here kept recording freeReason "no_account" — permanently
 * unmetered real provider spend. Mirrors the orchestrator's own
 * lazy-provision (orchestrator.ts): if no account exists AND the user
 * isn't unmetered (admin/isAdmin — same `isUnmeteredUser` check,
 * deliberately NOT the free-domain check, which only ever gates
 * billability downstream), provision one via the injected
 * `deps.ensureAccount` (the BYPASSRLS decorator — this module has no
 * Fastify instance and the grant-ledger insert can't run under the
 * RLS-scoped `db` handle every caller here passes in) and re-resolve. An
 * admin still never gets an account provisioned, by any path.
 *
 * Provisioning is a best-effort side step, not a precondition: these
 * routes all promise metering failures never block the (already-sent)
 * response, and that includes this new step. `deps.ensureAccount` itself
 * already swallows everything but logs unexpected errors (plugins/db.ts)
 * and never throws — `resolveOrProvisionAccount`'s try/catch is
 * defensive belt-and-braces so a failure, from any implementation of the
 * callback, degrades to exactly today's pre-#17 behavior (account stays
 * null, event still records as freeReason "no_account") instead of
 * aborting the write.
 *
 * Known side effect, accepted (same as the orchestrator path): a fresh
 * account is provisioned with a seeded trial, so a user whose first-ever
 * billable touch is a background summarize or PDF extraction — never
 * having opened Moe — starts their 14-day trial clock right there.
 *
 * The `idempotencyKey` makes replays safe — a key that was already
 * settled returns `alreadySettled` instead of double-charging.
 */
/**
 * The standalone charge's dependencies: the lazy provision, and (K6) the payer when the caller resolved one. With a
 * workspace payer, the call must run on that payer's handle (`payer.run`).
 */
export interface StandaloneDeps {
  ensureAccount: (userId: string) => Promise<void>;
  payer?: Payer;
}

export async function recordAndSettleStandaloneUsage(
  db: Database,
  args: {
    idempotencyKey: string;
    userId: string;
    orgId?: string | null;
    workspaceId?: string | null;
    provider: string;
    model?: string | null;
    tool?: string | null;
    operation: string;
    units?: Record<string, unknown>;
    providerCostUsd: number;
    action: string;
    description: string;
    metadata?: Record<string, unknown>;
  },
  deps: StandaloneDeps
): Promise<SettleUsageForRunResult> {
  // K6: the workspace's funding pays for a member on the switch (lib/credits/payer.ts). Its account is the payer's,
  // and `db` is then the payer's privileged handle (the member check already ran in its transaction).
  const account =
    deps.payer?.kind === "workspace"
      ? deps.payer.account
      : await resolveOrProvisionAccount(
          db,
          { userId: args.userId, orgId: args.orgId ?? null },
          deps
        );

  return db.transaction(async (rawTx) => {
    // Same cast withRLS uses (with-rls.ts) — the PgTransaction handle
    // exposes the full query surface these helpers need.
    const tx = rawTx as unknown as Database;

    const event = await recordUsageEvent(tx, {
      idempotencyKey: args.idempotencyKey,
      userId: args.userId,
      orgId: args.orgId ?? null,
      workspaceId: args.workspaceId ?? null,
      accountId: account?.accountId ?? null,
      provider: args.provider,
      model: args.model ?? null,
      tool: args.tool ?? null,
      operation: args.operation,
      units: args.units,
      providerCostUsd: args.providerCostUsd,
      metadata: args.metadata,
    });

    if (!event) {
      return {
        ledgerId: null,
        creditsCharged: 0,
        providerCostUsd: 0,
        customerCostUsd: 0,
        alreadySettled: false,
        balanceAfter: null,
      };
    }
    if (event.settledLedgerId) {
      return {
        ledgerId: event.settledLedgerId,
        creditsCharged: 0,
        providerCostUsd: 0,
        customerCostUsd: 0,
        alreadySettled: true,
      };
    }

    // 2026-09-04 — floor-and-carry (queue item 03). This used to debit
    // `event.creditsCharged` directly: `estimateCreditsForCost` CEILS
    // every positive cost up to at least 1 credit, so a lone standalone
    // event (a canvas block-summarize call outside the batch path, a
    // PDF extraction) always billed a full credit even when its real
    // cost was a fraction of a cent — while the SAME per-event cost,
    // folded into `settleStandaloneUsageBatch`'s batch, billed a
    // fraction of one shared credit. Routing through the SAME
    // `settleClaimedEvents` every batch settlement uses means one
    // event's cost is now judged by the account's carried remainder,
    // not by ceiling itself in isolation — "one billable settlement,
    // one charge" means the same thing on every path, including this
    // one. `event.billable`/`status`/`accountId` are still checked by
    // `settleClaimedEvents` internally (via `customerCostUsd`, which is
    // 0 for a non-billable event) — no separate guard needed here.
    return settleClaimedEvents(tx, [event], {
      userId: args.userId,
      moeRunId: null,
      action: args.action,
      description: args.description,
    });
  }) as Promise<SettleUsageForRunResult>;
}

/*
 * ─────────────────────────── The one billing rule ───────────────────────────
 *
 * CEO, 22 Oct 2026: "you pay what is easiest for us to calculate". Everything metered up to a stop, a failure or the
 * end is charged at cost plus the billing margin, and the amount is shown to the analyst. One rule for chat answers,
 * file jobs and workflow jobs:
 *   - no "finished parts only", no "free on our restart", no non-billable stop or failure;
 *   - a stopped or failed answer or job always says what it charged;
 *   - the balance gate is the only money stop: a running answer or job finishes, the next run is refused at a balance
 *     of 0 or below, and a negative balance comes off the next top-up.
 * Who is never charged is decided in one place, `resolveUsageBillability` (admins, the free domains, no account). The
 * two helpers below are the only ways a piece of work is charged.
 */

export interface ChargeWorkArgs {
  /** One key per piece of work (`file-job:<id>`, `workflow-job:<id>:<session>`): a replay never charges twice. */
  idempotencyKey: string;
  userId: string;
  orgId?: string | null;
  workspaceId?: string | null;
  provider: string;
  model?: string | null;
  tool?: string | null;
  operation: string;
  units?: Record<string, unknown>;
  /** What the work metered, in provider US$ (capped by the caller where a cap was signed). */
  providerCostUsd: number;
  action: string;
  description: string;
  metadata?: Record<string, unknown>;
}

export interface ChargeWorkResult {
  /** What the analyst was charged, in US$ (cost plus the margin); 0 for an account that is never charged. */
  chargedUsd: number;
  /**
   * False for an account that is never charged (an admin, a free domain, no account): the cost row is written, nothing
   * is charged, and the line says what it would have cost with "· not charged".
   */
  charged: boolean;
  /** True when this key was settled before (a replay, or another instance ending the same work). */
  alreadySettled: boolean;
}

/**
 * Charges one piece of work outside a chat turn (a file job, a workflow job) under the one billing rule: what it
 * metered, at cost plus the margin, whatever way it ended. An unmetered (team) account's spend is still written, as a
 * row that charges nothing (`internal`), so cost reports hold every dollar. `db` is the owner's RLS handle.
 */
export async function chargeMeteredWork(
  db: Database,
  args: ChargeWorkArgs,
  deps: StandaloneDeps
): Promise<ChargeWorkResult> {
  if (!(args.providerCostUsd > 0)) return { chargedUsd: 0, charged: false, alreadySettled: false };
  if (await isUnmeteredUser(db, args.userId)) {
    await recordUsageEvent(db, {
      idempotencyKey: args.idempotencyKey,
      userId: args.userId,
      orgId: args.orgId ?? null,
      workspaceId: args.workspaceId ?? null,
      accountId: null,
      provider: args.provider,
      model: args.model ?? null,
      tool: args.tool ?? null,
      operation: args.operation,
      units: args.units,
      providerCostUsd: args.providerCostUsd,
      billable: false,
      freeReason: "internal",
      metadata: args.metadata,
    });
    return { chargedUsd: 0, charged: false, alreadySettled: false };
  }
  const settled = await recordAndSettleStandaloneUsage(db, args, deps);
  // Whether it was charged is what its own cost row says (`billable`, set by resolveUsageBillability when it was
  // recorded): a free-domain account, or one with no account, is "not charged" like an admin, never "charged $0".
  const [row] = await db
    .select({
      customerCostUsd: meteredUsageEvents.customerCostUsd,
      billable: meteredUsageEvents.billable,
    })
    .from(meteredUsageEvents)
    .where(eq(meteredUsageEvents.idempotencyKey, args.idempotencyKey))
    .limit(1);
  const charged = row ? row.billable : settled.customerCostUsd > 0;
  if (settled.alreadySettled) {
    // Ended twice (a replay, or two instances ending the same work): say what the key charged the first time.
    return {
      chargedUsd: roundUsd(toFiniteNumber(row?.customerCostUsd, 0)),
      charged,
      alreadySettled: true,
    };
  }
  return {
    chargedUsd: charged ? settled.customerCostUsd : 0,
    charged,
    alreadySettled: settled.alreadySettled,
  };
}

/**
 * Charges one chat turn under the one billing rule, however it ended (answered, stopped by the analyst, failed, cut
 * off by the deadline or a restart): every event the turn metered (`succeeded`) is settled at cost plus the margin;
 * an event that never completed (`pending`, `failed`) cost nothing and is closed as not billable. Returns the
 * settlement (null for an unmetered account, which is never debited).
 */
export async function settleTurnUsage(
  db: Database,
  args: {
    moeRunId: string;
    userId: string;
    idempotencyKeys: string[];
    unmetered: boolean;
    description: string;
  }
): Promise<SettleUsageForRunResult | null> {
  const settled = args.unmetered
    ? null
    : await settleUsageForRun(db, {
        moeRunId: args.moeRunId,
        userId: args.userId,
        idempotencyKeys: args.idempotencyKeys,
        action: "moe_chat",
        description: args.description,
      });
  await closeUnfinishedUsage(db, {
    moeRunId: args.moeRunId,
    idempotencyKeys: args.idempotencyKeys,
  });
  return settled;
}

/**
 * The turn's events that never completed (a call cut off mid-flight): marked not billable, so a later settlement never
 * picks them up. Completed (`succeeded`) events are never touched: they are what the turn metered.
 */
async function closeUnfinishedUsage(
  db: Database,
  args: { moeRunId: string; idempotencyKeys: string[] }
): Promise<number> {
  if (!args.idempotencyKeys.length) return 0;
  const rows = await db
    .update(meteredUsageEvents)
    .set({
      billable: false,
      freeReason: "not_completed",
      customerCostUsd: "0.000000",
      creditsCharged: 0,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(meteredUsageEvents.moeRunId, args.moeRunId),
        inArray(meteredUsageEvents.idempotencyKey, args.idempotencyKeys),
        isNull(meteredUsageEvents.settledLedgerId),
        ne(meteredUsageEvents.status, "succeeded")
      )
    )
    .returning({ id: meteredUsageEvents.id });
  return rows.length;
}
