/**
 * One-off backfill (11 Nov): a solo analyst who was given a "company" balance gets one balance again.
 *
 * Before the fix, a solo analyst whose workspace org was never marked personal (the old browser bootstrap, or a
 * placeholder org whose Clerk webhook never came) was offered "Set up your company's balance". Adding funds there made
 * an org-owned pool, and from then on every workspace was paid from that pool while the analyst's own personal account
 * sat unused beside it: two balances for one person. The personal-org backfill (personal-orgs.ts) skipped exactly these
 * orgs, because it leaves alone any org with an org-owned credit account.
 *
 * Selection (an org is changed only if EVERY check passes):
 *   - our rows: not deleted, and an org-owned account on plan 'org' or 'org_pending' (a live or pending pool). The org's
 *     own `is_personal` is NOT a filter: once Clerk's metadata is written the webhook may mark the org personal before
 *     our transaction runs, and a pool left behind then would strand the money;
 *   - Clerk (never the webhook-fed mirror): exactly one member, who is `org:admin`; no pending invitations; no
 *     `public_metadata.plan` (a firm we set up on purpose);
 *   - our org row shows a solo shape (already personal, still named by its Clerk id, or plan 'individual'), and the
 *     pool was funded by its member's own top-ups, not by us (an admin-console grant). A named org on another plan, or
 *     a pool we funded, may be a firm we set up that has one member so far: reported as `looks_like_a_firm` or
 *     `pool_funded_by_us`, and moved only when a person names it (`includeOrgIds`, CLI `--include-org`);
 *   - the member is a user we know, not a platform admin or unmetered user, not on the explicit exclude list;
 *   - the pool has no subscription, no carried-over subscription credits, is not overdrawn, and has no unsettled
 *     order from anyone but the member. Any of these is left for a person to look at (reported, never guessed).
 *
 * Writes, per org:
 *   1. Clerk first: merge `is_personal: true` into the org's public metadata (never replace it), so the Clerk webhook
 *      keeps our row personal on every later update.
 *   2. One transaction, in the order the top-up settlement takes its locks (payment row, then account), so a payment
 *      settling at the same moment either lands before the move (and is moved) or after it (on the personal account):
 *      a. the member's personal account, made at $0 if they have none (this backfill moves money, it never grants any);
 *      b. the member's unsettled orders on the pool, and any charge recorded against it but not yet settled (a run
 *         in flight), are pointed at the personal account;
 *      c. the pool is locked and re-checked, then its whole balance moves: whole credits bucket by bucket (top-ups stay
 *         top-ups, the starting/bundle part stays bundle), and the fraction of a credit the pool's ledger was carrying
 *         (`pending_credit_fraction`) is carried on the personal account. If the two carried parts make a whole
 *         credit, that credit is taken as its own ledger row, exactly as a settlement would;
 *      d. ledger rows on both sides (kind 'adjustment', the same transfer id in both rows' metadata), so each account's
 *         balance equals its ledger. The pool's rows and history are kept; the pool is retired (plan 'org_retired'),
 *         so nothing pays from it or into it again;
 *      e. our org row: personal, plan 'individual', the Clerk name if ours is still the placeholder.
 *   The amount the analyst sees is exact: (personal + pool) before = personal after, to the millionth of a dollar.
 *
 * Idempotent: a retired pool is never a candidate again, and the pool is re-checked under its lock. Dry run by
 * default: prints what it would do and writes nothing. `apply` with a `limit` does it in small batches. Run it while the
 * account is idle: a run that picked the pool before the move and records a charge after it still records it against
 * the pool, which then lands on the retired pool; the run's report lists any retired pool left with a balance, for a
 * person to settle by hand. The CLI is scripts/backfill-solo-company-pools.ts.
 */
import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "../../db/index.js";
import {
  bundleCreditGrants,
  creditAccounts,
  creditLedger,
  meteredUsageEvents,
  orgs,
  payments,
  users,
} from "../../db/schema.js";
import { isUnmeteredUser } from "../credits/enforcement.js";
import { DEFAULT_PLAN, planConfig } from "../credits/burn-table.js";
import { ORG_POOL_PENDING_PLAN, ORG_POOL_RETIRED_PLAN } from "../credits/org-billing.js";
import type { BackfillClerk } from "./personal-orgs.js";

export type { BackfillClerk } from "./personal-orgs.js";

/** Written into both ledger rows' metadata: how an audit finds the two halves of one move. */
const SOLO_POOL_MOVE_SOURCE = "solo_pool_merge";

/* ── The money, worked out exactly (pure) ─────────────────────────── */

/** `pending_credit_fraction` is numeric(20,10): kept here as a whole number of 1e-10 credits, so no sum ever rounds. */
const FRACTION_SCALE = 10_000_000_000;

export function fractionToUnits(value: string | number | null | undefined): number {
  const text = typeof value === "number" ? value.toFixed(10) : String(value ?? "0");
  const m = /^\s*(\d*)(?:\.(\d*))?\s*$/.exec(text);
  if (!m) throw new Error(`not a carried fraction: ${text}`);
  const whole = Number(m[1] || "0");
  const decimals = Number(((m[2] ?? "") + "0000000000").slice(0, 10));
  return whole * FRACTION_SCALE + decimals;
}

export function unitsToFraction(units: number): string {
  if (!Number.isInteger(units) || units < 0) throw new Error(`bad carried units: ${units}`);
  return `${Math.floor(units / FRACTION_SCALE)}.${String(units % FRACTION_SCALE).padStart(10, "0")}`;
}

export interface AccountMoney {
  balance: number;
  bundle: number;
  topup: number;
  /** `pending_credit_fraction` as stored. */
  pending: string;
  hasPurchased: boolean;
}

interface PoolMove {
  /** Whole credits that leave the pool and arrive on the personal account. */
  credits: number;
  /** The pool's carried fraction, moved onto the personal account. */
  pendingMoved: string;
  /** 1 when the two carried fractions made a whole credit, taken off the personal account as its own row. */
  carriedCreditTaken: 0 | 1;
  poolAfter: AccountMoney;
  personalAfter: AccountMoney;
}

/**
 * The move, worked out: the pool ends at zero (every bucket, and its carried fraction), the personal account gains
 * exactly what the pool held. What the analyst sees, (credits − carried) × the credit's value, is the same sum before
 * and after. Refuses an overdrawn pool (the caller skips it before getting here).
 */
export function planPoolMove(pool: AccountMoney, personal: AccountMoney): PoolMove {
  if (pool.balance < 0) throw new Error("pool_overdrawn");
  if (
    pool.balance !== pool.bundle + pool.topup ||
    personal.balance !== personal.bundle + personal.topup
  )
    throw new Error("buckets_do_not_add_up");
  const due = fractionToUnits(personal.pending) + fractionToUnits(pool.pending);
  const carriedCreditTaken: 0 | 1 = due >= FRACTION_SCALE ? 1 : 0;
  let bundle = personal.bundle + pool.bundle;
  let topup = personal.topup + pool.topup;
  if (carriedCreditTaken) {
    // The debit's own order (ledger.ts debitAccountCredits): the bundle while it holds anything, then top-ups.
    const topupDraw = Math.min(Math.max(1 - bundle, 0), Math.max(topup, 0));
    topup -= topupDraw;
    bundle -= 1 - topupDraw;
  }
  return {
    credits: pool.balance,
    pendingMoved: unitsToFraction(fractionToUnits(pool.pending)),
    carriedCreditTaken,
    poolAfter: {
      balance: 0,
      bundle: 0,
      topup: 0,
      pending: unitsToFraction(0),
      hasPurchased: pool.hasPurchased,
    },
    personalAfter: {
      balance: personal.balance + pool.balance - carriedCreditTaken,
      bundle,
      topup,
      pending: unitsToFraction(due - carriedCreditTaken * FRACTION_SCALE),
      hasPurchased: personal.hasPurchased || pool.hasPurchased,
    },
  };
}

/** What an account shows, in credits (× the credit's value for dollars): its credits less what its ledger carries. */
export function shownCredits(a: Pick<AccountMoney, "balance" | "pending">): number {
  return (a.balance * FRACTION_SCALE - fractionToUnits(a.pending)) / FRACTION_SCALE;
}

/* ── The run ──────────────────────────────────────────────────────── */

interface SoloPoolBackfillOptions {
  /** Default false: report only, write nothing. */
  apply?: boolean;
  /** At most this many orgs are changed in one run (apply only). */
  limit?: number;
  /** Our user ids never to touch (platform admins are excluded anyway). */
  excludeUserIds?: string[];
  /**
   * Org ids a person has looked at and confirmed are one analyst's, though their org row reads like a firm's (a real
   * name and no solo sign) or their pool was funded by us. Never moved without this.
   */
  includeOrgIds?: string[];
  /** Wait between Clerk calls. */
  clerkDelayMs?: number;
  log?: (line: string) => void;
}

type SoloPoolSkipReason =
  | "not_in_clerk"
  | "clerk_plan_set"
  | "not_one_member"
  | "member_not_admin"
  | "pending_invitations"
  | "unknown_user"
  | "excluded_user"
  | "platform_admin"
  | "pool_subscription"
  | "pool_carryover"
  | "pool_overdrawn"
  | "foreign_unsettled_order"
  | "buckets_do_not_add_up"
  | "looks_like_a_firm"
  | "pool_funded_by_us"
  | "already_moved";

const SKIP_REASONS: SoloPoolSkipReason[] = [
  "not_in_clerk",
  "clerk_plan_set",
  "not_one_member",
  "member_not_admin",
  "pending_invitations",
  "unknown_user",
  "excluded_user",
  "platform_admin",
  "pool_subscription",
  "pool_carryover",
  "pool_overdrawn",
  "foreign_unsettled_order",
  "buckets_do_not_add_up",
  "looks_like_a_firm",
  "pool_funded_by_us",
  "already_moved",
];

interface SoloPoolBackfillReport {
  candidates: number;
  eligible: number;
  changed: number;
  skipped: Record<SoloPoolSkipReason, number>;
  /** Org ids changed (apply) or that would be (dry run). */
  orgIds: string[];
  /** Whole credits moved (apply) or that would be (dry run), summed. */
  creditsMoved: number;
  /** Unsettled orders pointed from a pool to the member's personal account (apply). */
  ordersRepointed: number;
  /** Charges recorded against a pool but not yet settled, pointed at the personal account (apply). */
  chargesRepointed: number;
  /** Retired pools still holding a balance or a carried fraction: a charge that landed during a move. Look at these. */
  retiredPoolsWithResidue: string[];
}

const hashEmail = (email: string) => createHash("sha256").update(email).digest("hex").slice(0, 12);

/** Thrown inside the transaction to roll it back when the pool changed under us (another run got there first). */
class AlreadyMoved extends Error {}

export async function runSoloCompanyPoolBackfill(
  db: Database,
  clerk: BackfillClerk,
  opts: SoloPoolBackfillOptions = {}
): Promise<SoloPoolBackfillReport> {
  const apply = opts.apply === true;
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  const exclude = new Set(opts.excludeUserIds ?? []);
  const include = new Set(opts.includeOrgIds ?? []);
  const log = opts.log ?? (() => undefined);
  const pause = () =>
    opts.clerkDelayMs ? new Promise((r) => setTimeout(r, opts.clerkDelayMs)) : Promise.resolve();

  const skipped = Object.fromEntries(SKIP_REASONS.map((k) => [k, 0])) as Record<
    SoloPoolSkipReason,
    number
  >;

  // Candidates: a live org with a live or pending pool, whatever its is_personal says.
  const candidates = await db
    .select({
      orgId: orgs.id,
      clerkOrgId: orgs.clerkOrgId,
      name: orgs.name,
      plan: orgs.plan,
      isPersonal: orgs.isPersonal,
      poolId: creditAccounts.id,
      poolPlan: creditAccounts.plan,
    })
    .from(orgs)
    .innerJoin(
      creditAccounts,
      and(eq(creditAccounts.ownerType, "org"), eq(creditAccounts.ownerId, orgs.id))
    )
    .where(
      and(isNull(orgs.deletedAt), inArray(creditAccounts.plan, ["org", ORG_POOL_PENDING_PLAN]))
    )
    .orderBy(orgs.createdAt);

  const report: SoloPoolBackfillReport = {
    candidates: candidates.length,
    eligible: 0,
    changed: 0,
    skipped,
    orgIds: [],
    creditsMoved: 0,
    ordersRepointed: 0,
    chargesRepointed: 0,
    retiredPoolsWithResidue: [],
  };
  const skip = (reason: SoloPoolSkipReason, orgId: string) => {
    skipped[reason] += 1;
    log(`skip ${orgId} ${reason}`);
  };

  for (const c of candidates) {
    if (apply && report.changed >= limit) break;

    await pause();
    const clerkOrg = await clerk.getOrganization(c.clerkOrgId);
    if (!clerkOrg) {
      skip("not_in_clerk", c.orgId);
      continue;
    }
    if (typeof clerkOrg.publicMetadata?.["plan"] === "string") {
      skip("clerk_plan_set", c.orgId);
      continue;
    }
    await pause();
    const members = await clerk.listMembers(c.clerkOrgId);
    if (members.length !== 1) {
      skip("not_one_member", c.orgId);
      continue;
    }
    const member = members[0]!;
    if (member.role !== "org:admin" && member.role !== "admin") {
      skip("member_not_admin", c.orgId);
      continue;
    }
    await pause();
    if ((await clerk.countPendingInvitations(c.clerkOrgId)) > 0) {
      skip("pending_invitations", c.orgId);
      continue;
    }
    const [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        and(
          eq(users.clerkUserId, member.clerkUserId),
          isNull(users.deletedAt),
          isNull(users.erasedAt)
        )
      )
      .limit(1);
    if (!user) {
      skip("unknown_user", c.orgId);
      continue;
    }
    if (exclude.has(user.id)) {
      skip("excluded_user", c.orgId);
      continue;
    }
    if (await isUnmeteredUser(db, user.id)) {
      skip("platform_admin", c.orgId);
      continue;
    }
    const poolProblem = await poolProblemOf(db, c.poolId, user.id);
    if (poolProblem) {
      skip(poolProblem, c.orgId);
      continue;
    }
    // A firm we set up may have one member so far. Our own row shows the solo shapes: an org already marked personal,
    // the auth plugin's placeholder (named by its Clerk id), or plan 'individual' (the placeholder's default). A named
    // org with any other plan, or a pool we funded (an admin-console grant), is left for a person to confirm.
    if (!include.has(c.orgId)) {
      const soloShape = c.isPersonal || c.name === c.clerkOrgId || c.plan === "individual";
      if (!soloShape) {
        skip("looks_like_a_firm", c.orgId);
        continue;
      }
      if (await fundedByUs(db, c.poolId)) {
        skip("pool_funded_by_us", c.orgId);
        continue;
      }
    }

    const pool = await readMoney(db, c.poolId);
    const [personalRow] = await db
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, user.id)))
      .limit(1);
    const personal = (personalRow ? await readMoney(db, personalRow.id) : null) ?? NO_MONEY;
    // Worked out now, before anything is written (Clerk included), so an account whose buckets don't add up is
    // reported and left alone rather than half-moved.
    let preview: PoolMove;
    try {
      if (!pool) throw new Error("pool_vanished");
      preview = planPoolMove(pool, personal);
    } catch {
      skip("buckets_do_not_add_up", c.orgId);
      continue;
    }

    report.eligible += 1;
    report.orgIds.push(c.orgId);
    report.creditsMoved += preview.credits;
    log(
      `${apply ? "move" : "would move"} org=${c.orgId} clerk=${c.clerkOrgId} member=${hashEmail(user.email)}` +
        ` pool=${c.poolId} (${c.poolPlan}): ${preview.credits} credits (bundle ${pool.bundle}, top-ups ${pool.topup}),` +
        ` carried ${pool.pending}; personal=${personalRow?.id ?? "(new, $0)"}: shows ${shownCredits(personal)}` +
        ` credits now, ${shownCredits(preview.personalAfter)} after (pool shows ${shownCredits(pool)})` +
        ` signals=[org plan ${c.plan}, ${c.name === c.clerkOrgId ? "placeholder name" : "named"},` +
        ` ${c.isPersonal ? "already personal" : "not personal"}]`
    );
    if (!apply) continue;

    // 1. Clerk first (merge, never replace): the webhook then keeps our row personal on every later update.
    await pause();
    await clerk.mergePublicMetadata(c.clerkOrgId, { is_personal: true });

    // 2. The money and our org row, in one transaction.
    try {
      const repointed = await db.transaction(async (rawTx) => {
        const tx = rawTx as unknown as Database;
        const personalId = await ensurePersonalAccount(tx, user.id);

        // b. The member's unsettled orders on the pool now pay into their personal account. Payment rows are locked
        //    before account rows, the order the top-up settlement takes them in.
        const moved = await tx
          .update(payments)
          .set({ accountId: personalId, updatedAt: new Date() })
          .where(
            and(
              eq(payments.accountId, c.poolId),
              eq(payments.status, "created"),
              eq(payments.userId, user.id)
            )
          )
          .returning({ id: payments.id });
        // Charges already recorded against the pool but not yet settled (a run in flight) settle on the personal
        // account. Event rows are locked before account rows, the order settlement takes them in.
        const charges = await tx
          .update(meteredUsageEvents)
          .set({ accountId: personalId, updatedAt: new Date() })
          .where(
            and(
              eq(meteredUsageEvents.accountId, c.poolId),
              isNull(meteredUsageEvents.settledLedgerId)
            )
          )
          .returning({ id: meteredUsageEvents.id });

        // c. Lock and re-check the pool, then the personal account.
        const [poolNow] = await tx
          .select(moneyFields)
          .from(creditAccounts)
          .where(eq(creditAccounts.id, c.poolId))
          .for("update");
        if (
          !poolNow ||
          (poolNow.plan !== "org" && poolNow.plan !== ORG_POOL_PENDING_PLAN) ||
          poolNow.subscriptionId !== null ||
          poolNow.balance < 0
        )
          throw new AlreadyMoved();
        const [personalNow] = await tx
          .select(moneyFields)
          .from(creditAccounts)
          .where(eq(creditAccounts.id, personalId))
          .for("update");
        if (!personalNow) throw new Error(`personal account vanished: ${personalId}`);

        const move = planPoolMove(asMoney(poolNow), asMoney(personalNow));
        const now = new Date();
        const transferId = randomUUID();

        await tx
          .update(creditAccounts)
          .set({
            balanceCredits: move.poolAfter.balance,
            bundleBalanceCredits: move.poolAfter.bundle,
            topupBalanceCredits: move.poolAfter.topup,
            pendingCreditFraction: move.poolAfter.pending,
            plan: ORG_POOL_RETIRED_PLAN,
            updatedAt: now,
          })
          .where(eq(creditAccounts.id, c.poolId));
        await tx
          .update(creditAccounts)
          .set({
            balanceCredits: move.personalAfter.balance,
            bundleBalanceCredits: move.personalAfter.bundle,
            topupBalanceCredits: move.personalAfter.topup,
            pendingCreditFraction: move.personalAfter.pending,
            hasPurchased: move.personalAfter.hasPurchased,
            updatedAt: now,
          })
          .where(eq(creditAccounts.id, personalId));

        // d. Both halves of the move in the ledger, each row's balance_after its account's balance.
        if (move.credits !== 0 || move.pendingMoved !== unitsToFraction(0)) {
          const shared = {
            source: SOLO_POOL_MOVE_SOURCE,
            transferId,
            orgId: c.orgId,
            fromAccountId: c.poolId,
            toAccountId: personalId,
            credits: move.credits,
            bundleCredits: poolNow.bundle,
            topupCredits: poolNow.topup,
            pendingCreditFractionMoved: move.pendingMoved,
          };
          await tx.insert(creditLedger).values({
            accountId: c.poolId,
            kind: "adjustment",
            credits: -move.credits,
            balanceAfter: move.poolAfter.balance,
            action: SOLO_POOL_MOVE_SOURCE,
            description: "Moved to the member's personal balance: one balance for a solo analyst",
            metadata: {
              ...shared,
              side: "from",
              pendingCreditFractionBefore: poolNow.pending,
              pendingCreditFractionAfter: move.poolAfter.pending,
            },
          });
          await tx.insert(creditLedger).values({
            accountId: personalId,
            kind: "adjustment",
            credits: move.credits,
            balanceAfter: personalNow.balance + move.credits,
            action: SOLO_POOL_MOVE_SOURCE,
            description: "Moved from your workspace's company balance: one balance",
            metadata: {
              ...shared,
              side: "to",
              pendingCreditFractionBefore: personalNow.pending,
              pendingCreditFractionAfter: move.carriedCreditTaken
                ? unitsToFraction(fractionToUnits(move.personalAfter.pending) + FRACTION_SCALE)
                : move.personalAfter.pending,
            },
          });
          if (move.carriedCreditTaken) {
            await tx.insert(creditLedger).values({
              accountId: personalId,
              kind: "adjustment",
              credits: -1,
              balanceAfter: move.personalAfter.balance,
              action: SOLO_POOL_MOVE_SOURCE,
              description: "The carried parts of earlier charges made a whole credit",
              metadata: {
                source: SOLO_POOL_MOVE_SOURCE,
                transferId,
                side: "carry",
                pendingCreditFractionBefore: unitsToFraction(
                  fractionToUnits(move.personalAfter.pending) + FRACTION_SCALE
                ),
                pendingCreditFractionAfter: move.personalAfter.pending,
              },
            });
          }
        }

        // e. Our org row: personal, as personal-org.ts makes it.
        await tx
          .update(orgs)
          .set({
            isPersonal: true,
            plan: "individual",
            name: sql`CASE WHEN ${orgs.name} = ${orgs.clerkOrgId} THEN ${clerkOrg.name} ELSE ${orgs.name} END`,
            updatedAt: now,
          })
          .where(eq(orgs.id, c.orgId));
        return { orders: moved.length, charges: charges.length };
      });
      report.ordersRepointed += repointed.orders;
      report.chargesRepointed += repointed.charges;
      report.changed += 1;
    } catch (err) {
      if (!(err instanceof AlreadyMoved)) throw err;
      report.eligible -= 1;
      report.orgIds.pop();
      report.creditsMoved -= preview.credits;
      skip("already_moved", c.orgId);
    }
  }

  // Retired pools that still hold anything: a charge that had already picked the pool settled during its move.
  const residue = await db
    .select({ id: creditAccounts.id })
    .from(creditAccounts)
    .where(
      and(
        eq(creditAccounts.ownerType, "org"),
        eq(creditAccounts.plan, ORG_POOL_RETIRED_PLAN),
        sql`(${creditAccounts.balanceCredits} <> 0 OR ${creditAccounts.pendingCreditFraction} <> 0)`
      )
    );
  report.retiredPoolsWithResidue = residue.map((r) => r.id);
  for (const r of residue) log(`residue on retired pool ${r.id}: look at it`);

  log(
    `candidates=${report.candidates} eligible=${report.eligible} changed=${report.changed} ` +
      `creditsMoved=${report.creditsMoved} ordersRepointed=${report.ordersRepointed} ` +
      `chargesRepointed=${report.chargesRepointed} ` +
      `skipped=${JSON.stringify(report.skipped)} mode=${apply ? "apply" : "dry-run"}`
  );
  return report;
}

/* ── Helpers ──────────────────────────────────────────────────────── */

const moneyFields = {
  balance: creditAccounts.balanceCredits,
  bundle: creditAccounts.bundleBalanceCredits,
  topup: creditAccounts.topupBalanceCredits,
  pending: creditAccounts.pendingCreditFraction,
  hasPurchased: creditAccounts.hasPurchased,
  plan: creditAccounts.plan,
  subscriptionId: creditAccounts.razorpaySubscriptionId,
};

type MoneyRow = {
  balance: number;
  bundle: number;
  topup: number;
  pending: string;
  hasPurchased: boolean;
};

const NO_MONEY: AccountMoney = {
  balance: 0,
  bundle: 0,
  topup: 0,
  pending: "0",
  hasPurchased: false,
};

const asMoney = (r: MoneyRow): AccountMoney => ({
  balance: r.balance,
  bundle: r.bundle,
  topup: r.topup,
  pending: String(r.pending),
  hasPurchased: r.hasPurchased,
});

async function readMoney(db: Database, accountId: string): Promise<AccountMoney | null> {
  const [row] = await db
    .select(moneyFields)
    .from(creditAccounts)
    .where(eq(creditAccounts.id, accountId))
    .limit(1);
  return row ? asMoney(row) : null;
}

/** Whether we put money into the pool ourselves (the admin console's grant), rather than its member's top-ups. */
async function fundedByUs(db: Database, poolId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: creditLedger.id })
    .from(creditLedger)
    .where(
      and(
        eq(creditLedger.accountId, poolId),
        inArray(creditLedger.kind, ["grant", "admin_grant", "cycle_grant", "reset"]),
        gt(creditLedger.credits, 0)
      )
    )
    .limit(1);
  return Boolean(row);
}

/** Why a pool must be left for a person to look at, or null when it can be moved. */
async function poolProblemOf(
  db: Database,
  poolId: string,
  memberId: string
): Promise<SoloPoolSkipReason | null> {
  const [pool] = await db
    .select({
      balance: creditAccounts.balanceCredits,
      subscriptionId: creditAccounts.razorpaySubscriptionId,
    })
    .from(creditAccounts)
    .where(eq(creditAccounts.id, poolId))
    .limit(1);
  if (!pool) return "already_moved";
  if (pool.subscriptionId !== null) return "pool_subscription";
  if (pool.balance < 0) return "pool_overdrawn";
  const [grant] = await db
    .select({ id: bundleCreditGrants.id })
    .from(bundleCreditGrants)
    .where(
      and(eq(bundleCreditGrants.accountId, poolId), gt(bundleCreditGrants.creditsRemaining, 0))
    )
    .limit(1);
  if (grant) return "pool_carryover";
  const [foreign] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.accountId, poolId),
        eq(payments.status, "created"),
        ne(payments.userId, memberId)
      )
    )
    .limit(1);
  if (foreign) return "foreign_unsettled_order";
  return null;
}

/**
 * The member's personal account id, made at $0 if they have none. This backfill moves money; it never grants the
 * starting balance (that is provisioning's job, once per identity).
 */
async function ensurePersonalAccount(tx: Database, userId: string): Promise<string> {
  const read = () =>
    tx
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, userId)))
      .limit(1);
  let [row] = await read();
  if (!row) {
    const cfg = planConfig(DEFAULT_PLAN);
    await tx
      .insert(creditAccounts)
      .values({
        ownerType: "user",
        ownerId: userId,
        plan: DEFAULT_PLAN,
        balanceCredits: 0,
        bundleBalanceCredits: 0,
        topupBalanceCredits: 0,
        lifetimeGrantedCredits: 0,
        monthlyGrant: cfg.monthlyCredits,
        cycleAnchor: new Date(),
      })
      .onConflictDoNothing();
    [row] = await read();
  }
  if (!row) throw new Error(`could not make a personal account for ${userId}`);
  return row.id;
}
