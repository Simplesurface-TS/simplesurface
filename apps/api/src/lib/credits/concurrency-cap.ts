/**
 * Per-billing-account concurrent-run cap (#16, mitigation C).
 *
 * The credit gate reads the account's balance once at run start
 * (getAccountGateState) and settlement only debits at each run's own
 * finalize — the DB balance never moves mid-run. Nothing stops a caller
 * from starting many runs against the SAME account before any of them
 * finalize: each one sees the identical starting balance, each runs to
 * the end of its answer (there is no in-run credit stop: a running answer
 * finishes, the next run is refused at a balance of 0 or below, and a
 * negative balance comes off the next top-up), and every one settles later,
 * unconditionally, against a balance the others have already driven
 * negative. The account-level rate limiter (20 run-starts/min/account,
 * server.ts) bounds the achievable concurrency at roughly 20 × the 8-
 * minute run wall-clock ceiling — on the order of a hundred-plus
 * simultaneous runs, not a handful.
 *
 * This does not fix that a single run can overrun its own balance (that
 * needs a real reservation at the gate — tracked separately, #16-A). It
 * fixes the MULTIPLIER: capping how many runs one billing account can
 * have in flight at once collapses the worst case from N × (per-run
 * overage) to a small constant × (per-run overage), for a few lines of
 * code and zero interaction with the settlement/reconciler machinery
 * (#9) — this never touches metered_usage_events or credit_ledger, only
 * counts moe_runs rows.
 *
 * Scope is the BILLING ACCOUNT, not the user: the balance at risk is the
 * account's, and an org-pooled account is drawn on by every member. A
 * per-user cap on an org account would let a 10-member org multiply the
 * exploit by 10 (each member independently capped, the shared pool not
 * capped at all) — exactly the failure this exists to prevent. So a
 * personal (owner_type='user') account counts runs by the owning user's
 * id directly; an org (owner_type='org') account counts every running
 * run across every workspace in that org, regardless of which member
 * started it.
 *
 * Gated the same way the credit-balance block already is (enforcement
 * mode = 'enforce', metered callers only) — this exists to protect
 * billing integrity, not to throttle usage in warn/off mode where
 * over-balance runs are already allowed by policy.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { moeRuns } from "../../db/schema.js";

/**
 * Default caps, env-overridable (same pattern as MOE_DAILY_TOKEN_CAP /
 * MOE_EXTRACTION_HOURLY_CAP in lib/cost-caps.ts). Personal default (3) is
 * sized so a healthy-balance analyst running two or three workspaces at
 * once is never spuriously blocked. Org default (10) is a placeholder
 * judgment, not data-driven — org tiers aren't sellable yet (RAZORPAY_
 * PLAN_ID_* unbound for org pools; see tier-registry.ts), so there is no
 * real multi-seat usage pattern to size against. Revisit when org tiers
 * go live.
 */
const DEFAULT_MAX_CONCURRENT_RUNS_PERSONAL = 3;
const DEFAULT_MAX_CONCURRENT_RUNS_ORG = 10;

function readCapFromEnv(envVar: string, fallback: number): number {
  const raw = process.env[envVar];
  if (raw === undefined) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return n;
}

/** The cap in force for an account of this ownership type. */
export function getConcurrentRunCap(ownerType: "user" | "org"): number {
  return ownerType === "org"
    ? readCapFromEnv("MOE_MAX_CONCURRENT_RUNS_ORG", DEFAULT_MAX_CONCURRENT_RUNS_ORG)
    : readCapFromEnv("MOE_MAX_CONCURRENT_RUNS_PERSONAL", DEFAULT_MAX_CONCURRENT_RUNS_PERSONAL);
}

/**
 * Count this billing account's currently-running Moe runs.
 *
 * NOT inside the same row-locked transaction the balance read uses (the
 * gate's two reads — getAccountGateState and this — are separate
 * statements under the same `tx`, but neither takes a row lock over the
 * other's predicate; moe_runs has no natural row to lock here since
 * we're counting, not claiming). A count-then-proceed race exists: two
 * requests landing in the same instant can both count N-1 and both
 * proceed, landing at N+1. Accepted per CPO ruling — the worst case is
 * cap+epsilon, noise against the N≈160 this replaces.
 *
 * Personal accounts count by user_id directly (1:1 with the account).
 * Org accounts count across every workspace under the org. RLS lets a
 * person see only the workspaces they are a member of (migration 0130), so
 * the org count goes through `app_org_running_moe_runs` (SECURITY DEFINER),
 * which counts the whole org but answers only for the caller's own active
 * org (`app_current_org_id()`, set by withRLS).
 */
export async function countRunningRuns(
  tx: Database,
  args: { ownerType: "user" | "org"; userId: string; orgId: string | null }
): Promise<number> {
  if (args.ownerType === "org") {
    if (!args.orgId) return 0; // defensive; resolveBillingAccountId wouldn't return org without orgId
    const rows = (await tx.execute(
      sql`SELECT app_org_running_moe_runs(${args.orgId}::uuid) AS count`
    )) as unknown as Array<{ count: number }>;
    return Number(rows[0]?.count ?? 0);
  }
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(moeRuns)
    .where(and(eq(moeRuns.userId, args.userId), eq(moeRuns.status, "running")));
  return rows[0]?.count ?? 0;
}

export interface ConcurrencyCapDecision {
  blocked: boolean;
  runningCount: number;
  cap: number;
}

/** Pure: should a new run be refused because the account is already at its concurrent-run cap? */
export function decideConcurrencyCap(args: {
  runningCount: number;
  cap: number;
}): ConcurrencyCapDecision {
  return {
    blocked: args.runningCount >= args.cap,
    runningCount: args.runningCount,
    cap: args.cap,
  };
}
