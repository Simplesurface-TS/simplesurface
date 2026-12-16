/**
 * 11 Nov — the solo company-pool backfill, against a real database with a fake Clerk.
 * DB-backed; skips without DATABASE_URL (CI's "DB integration" job runs it). Never run against anything but a scratch
 * database. The money arithmetic on its own is solo-company-pools-math.test.ts.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import { runSoloCompanyPoolBackfill, type BackfillClerk } from "../solo-company-pools.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("solo company-pool backfill (11 Nov)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;
  const s = Math.random().toString(36).slice(2, 10);

  // solo: the staging shape (placeholder name, plan 'individual', not personal, a funded pool, a 30¢ personal
  // account, an unpaid order and an unsettled charge on the pool). nopersonal: no personal account yet. pending: an
  // unpaid 'org_pending' pool on an org the webhook already marked personal. company: two people in Clerk. firm: one
  // person, set up by us (Clerk plan). subscribed: a pool on a subscription. named: one person, but a named org on
  // plan 'team' (may be a firm). granted: the solo shape, but we funded the pool (admin-console grant).
  const cases = [
    "solo",
    "nopersonal",
    "pending",
    "company",
    "firm",
    "subscribed",
    "named",
    "granted",
  ] as const;
  type Case = (typeof cases)[number];
  const movable: Case[] = ["solo", "nopersonal", "pending"];
  const user = Object.fromEntries(cases.map((c) => [c, randomUUID()])) as Record<Case, string>;
  const org = Object.fromEntries(cases.map((c) => [c, randomUUID()])) as Record<Case, string>;
  const pool = Object.fromEntries(cases.map((c) => [c, randomUUID()])) as Record<Case, string>;
  const soloPersonal = randomUUID();
  const clerkOrg = (c: Case) => `sp_org_${c}_${s}`;
  const clerkUser = (c: Case) => `sp_user_${c}_${s}`;
  const orderId = `order_sp_${s}`;
  const chargeId = randomUUID();

  const metadataWrites: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const clerk: BackfillClerk = {
    async getOrganization(id) {
      const c = cases.find((k) => clerkOrg(k) === id);
      if (!c) return null; // anything else in a shared CI database is never touched
      return {
        id,
        name: `Clerk name ${c}`,
        publicMetadata: c === "firm" ? { plan: "org" } : {},
      };
    },
    async listMembers(id) {
      const c = cases.find((k) => clerkOrg(k) === id)!;
      const me = { clerkUserId: clerkUser(c), role: "org:admin" };
      return c === "company" ? [me, { clerkUserId: "someone_else", role: "org:member" }] : [me];
    },
    async countPendingInvitations() {
      return 0;
    },
    async mergePublicMetadata(id, patch) {
      metadataWrites.push({ id, patch });
    },
  };

  beforeAll(async () => {
    for (const c of cases) {
      await migrator`INSERT INTO users (id, email, name, clerk_user_id)
        VALUES (${user[c]}, ${`sp_${c}_${s}@test.local`}, ${`SP ${c}`}, ${clerkUser(c)})`;
      const placeholder = c === "solo" || c === "granted";
      const plan = c === "nopersonal" || c === "pending" ? "individual" : "team";
      await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
        VALUES (${org[c]}, ${clerkOrg(c)}, ${placeholder ? clerkOrg(c) : `Org ${c}`}, ${plan},
                ${c === "pending"})`;
    }
    // The pools. solo: $10 added (100 credits, top-up), the ledger carrying 0.4 of a credit.
    const seedPool = async (
      c: Case,
      topup: number,
      plan: string,
      pending = "0",
      sub: string | null = null
    ) => {
      await migrator`INSERT INTO credit_accounts (id, owner_type, owner_id, plan, balance_credits,
          bundle_balance_credits, topup_balance_credits, pending_credit_fraction, has_purchased,
          razorpay_subscription_id)
        VALUES (${pool[c]}, 'org', ${org[c]}, ${plan}, ${topup}, 0, ${topup}, ${pending}, ${topup > 0}, ${sub})`;
      if (topup > 0)
        await migrator`INSERT INTO credit_ledger (account_id, kind, credits, balance_after, action)
          VALUES (${pool[c]}, 'topup', ${topup}, ${topup}, 'topup')`;
    };
    await seedPool("solo", 100, "org", "0.4");
    await seedPool("nopersonal", 50, "org");
    await seedPool("pending", 0, "org_pending");
    await seedPool("company", 200, "org");
    await seedPool("firm", 200, "org");
    await seedPool("subscribed", 200, "org", "0", `sub_sp_${s}`);
    await seedPool("named", 200, "org");
    // granted: 200 credits we put in from the admin console ("Org pool allocation"), not the member's top-up.
    await migrator`INSERT INTO credit_accounts (id, owner_type, owner_id, plan, balance_credits,
        bundle_balance_credits, topup_balance_credits)
      VALUES (${pool.granted}, 'org', ${org.granted}, 'org', 200, 200, 0)`;
    await migrator`INSERT INTO credit_ledger (account_id, kind, credits, balance_after, action, description)
      VALUES (${pool.granted}, 'grant', 200, 200, 'grant', 'Org pool allocation')`;
    // solo's own account: 30¢ starting balance, carrying 0.7 of a credit.
    await migrator`INSERT INTO credit_accounts (id, owner_type, owner_id, plan, balance_credits,
        bundle_balance_credits, topup_balance_credits, pending_credit_fraction)
      VALUES (${soloPersonal}, 'user', ${user.solo}, 'payg', 3, 3, 0, '0.7')`;
    await migrator`INSERT INTO credit_ledger (account_id, kind, credits, balance_after, action)
      VALUES (${soloPersonal}, 'grant', 3, 3, 'provision')`;
    // An order solo opened on the pool and never paid.
    await migrator`INSERT INTO payments (user_id, account_id, kind, pack, credits, amount_minor, currency, status,
        razorpay_order_id)
      VALUES (${user.solo}, ${pool.solo}, 'topup', 'small', 50, 500, 'USD', 'created', ${orderId})`;
    // A charge recorded against the pool by a run in flight, not settled yet.
    await migrator`INSERT INTO metered_usage_events (id, idempotency_key, user_id, org_id, account_id, provider,
        operation, customer_cost_usd, margin_pct, credit_value_usd)
      VALUES (${chargeId}, ${`sp_charge_${s}`}, ${user.solo}, ${org.solo}, ${pool.solo}, 'test', 'chat', 0.02, 0.2,
        0.1)`;
  });

  afterAll(async () => {
    const owners = [...Object.values(user), ...Object.values(org)];
    await migrator`DELETE FROM metered_usage_events WHERE id = ${chargeId}`;
    await migrator`DELETE FROM payments WHERE user_id = ANY(${Object.values(user)}::uuid[])`;
    await migrator`DELETE FROM credit_ledger WHERE account_id IN
      (SELECT id FROM credit_accounts WHERE owner_id = ANY(${owners}::uuid[]))`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id = ANY(${owners}::uuid[])`;
    await migrator`DELETE FROM orgs WHERE id = ANY(${Object.values(org)}::uuid[])`;
    await migrator`DELETE FROM users WHERE id = ANY(${Object.values(user)}::uuid[])`;
    await migrator.end();
  });

  const ours = (r: { orgIds: string[] }) =>
    r.orgIds.filter((id) => Object.values(org).includes(id)).sort();
  const sorted = (cs: Case[]) => cs.map((c) => org[c]).sort();

  const account = async (id: string) => {
    const [row] =
      await migrator`SELECT plan, balance_credits AS balance, bundle_balance_credits AS bundle,
        topup_balance_credits AS topup, pending_credit_fraction::text AS pending, has_purchased
      FROM credit_accounts WHERE id = ${id}`;
    return row!;
  };
  const personalOf = async (userId: string) => {
    const [row] =
      await migrator`SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    return row ? account(row.id as string).then((a) => ({ ...a, id: row.id as string })) : null;
  };
  /** The ledger of an account: its rows' sum and how many rows. */
  const ledgerOf = async (accountId: string) => {
    const [row] = await migrator`SELECT COALESCE(SUM(credits), 0)::int AS sum, COUNT(*)::int AS n
      FROM credit_ledger WHERE account_id = ${accountId}`;
    return { sum: Number(row!.sum), n: Number(row!.n) };
  };

  it("dry run by default: lists the three solo pools, writes nothing", async () => {
    const report = await runSoloCompanyPoolBackfill(db, clerk);
    expect(ours(report)).toEqual(sorted(movable));
    expect(report.skipped.looks_like_a_firm).toBeGreaterThanOrEqual(1);
    expect(report.skipped.pool_funded_by_us).toBeGreaterThanOrEqual(1);
    expect(report.changed).toBe(0);
    expect(metadataWrites).toHaveLength(0);
    expect(await account(pool.solo)).toMatchObject({ plan: "org", balance: 100 });
    expect(await account(soloPersonal)).toMatchObject({ balance: 3 });
    expect(await personalOf(user.nopersonal)).toBeNull();
    const [o] = await migrator`SELECT is_personal FROM orgs WHERE id = ${org.solo}`;
    expect(o!.is_personal).toBe(false);
  });

  it("apply: the exact amount moves, the ledger balances, the pool is retired and the org is personal", async () => {
    const report = await runSoloCompanyPoolBackfill(db, clerk, { apply: true, limit: 1000 });
    expect(ours(report)).toEqual(sorted(movable));
    expect(metadataWrites.map((w) => w.id).sort()).toEqual(movable.map(clerkOrg).sort());
    expect(metadataWrites.every((w) => w.patch["is_personal"] === true)).toBe(true);

    // solo. Shown before: (100 − 0.4) + (3 − 0.7) = 101.9 credits. The two carried parts make 1.1, so one whole
    // credit is taken as its own row: 3 + 100 − 1 = 102, carrying 0.1. Shown after: 101.9.
    expect(await account(pool.solo)).toMatchObject({
      plan: "org_retired",
      balance: 0,
      bundle: 0,
      topup: 0,
      pending: "0.0000000000",
    });
    const personal = await account(soloPersonal);
    expect(personal).toMatchObject({
      balance: 102,
      bundle: 2,
      topup: 100,
      pending: "0.1000000000",
      has_purchased: true,
    });
    expect(Number(personal.balance) - Number(personal.pending)).toBeCloseTo(101.9, 10);

    // Balance equals ledger, on both sides.
    for (const id of [pool.solo, soloPersonal]) {
      const [acct] = await migrator`SELECT balance_credits FROM credit_accounts WHERE id = ${id}`;
      const l = await ledgerOf(id);
      expect(l.sum, id).toBe(Number(acct!.balance_credits));
    }
    // The two halves of the move carry one transfer id and cancel out.
    const rows =
      await migrator`SELECT account_id, credits, balance_after, metadata FROM credit_ledger
      WHERE metadata->>'source' = 'solo_pool_merge' AND metadata->>'orgId' = ${org.solo}`;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => (r.metadata as { transferId: string }).transferId)).size).toBe(
      1
    );
    expect(rows.reduce((sum, r) => sum + Number(r.credits), 0)).toBe(0);
    expect(rows.find((r) => r.account_id === pool.solo)).toMatchObject({
      credits: -100,
      balance_after: 0,
    });
    expect(rows.find((r) => r.account_id === soloPersonal)).toMatchObject({
      credits: 100,
      balance_after: 103,
    });
    const carry = await migrator`SELECT credits, balance_after FROM credit_ledger
      WHERE account_id = ${soloPersonal} AND metadata->>'side' = 'carry'`;
    expect(carry.map((r) => ({ credits: r.credits, balance_after: r.balance_after }))).toEqual([
      { credits: -1, balance_after: 102 },
    ]);

    // The unpaid order now pays into the personal account.
    const [order] =
      await migrator`SELECT account_id FROM payments WHERE razorpay_order_id = ${orderId}`;
    expect(order!.account_id).toBe(soloPersonal);
    // So does the charge still to settle.
    const [charge] =
      await migrator`SELECT account_id FROM metered_usage_events WHERE id = ${chargeId}`;
    expect(charge!.account_id).toBe(soloPersonal);

    const [o] = await migrator`SELECT is_personal, plan, name FROM orgs WHERE id = ${org.solo}`;
    expect(o).toMatchObject({ is_personal: true, plan: "individual", name: "Clerk name solo" });

    // nopersonal: a personal account made at $0 (no starting grant), then exactly the pool's 50 credits.
    const made = await personalOf(user.nopersonal);
    expect(made).toMatchObject({ plan: "payg", balance: 50, bundle: 0, topup: 50 });
    expect((await ledgerOf(made!.id)).sum).toBe(50);
    expect(await account(pool.nopersonal)).toMatchObject({ plan: "org_retired", balance: 0 });

    // pending: nothing to move, no ledger rows; retired, and the org is personal.
    expect(await account(pool.pending)).toMatchObject({ plan: "org_retired", balance: 0 });
    expect((await ledgerOf(pool.pending)).n).toBe(0);
    // Their one balance from now on: a personal account at $0 (nothing moved, nothing granted).
    const pendingPersonal = await personalOf(user.pending);
    expect(pendingPersonal).toMatchObject({ plan: "payg", balance: 0, bundle: 0, topup: 0 });
    expect((await ledgerOf(pendingPersonal!.id)).n).toBe(0);
  });

  it("leaves real companies, firms (or what may be one), pools we funded, and subscribed pools alone", async () => {
    for (const c of ["company", "firm", "subscribed", "named", "granted"] as const) {
      expect(await account(pool[c]), c).toMatchObject({ plan: "org", balance: 200 });
      const [o] = await migrator`SELECT is_personal FROM orgs WHERE id = ${org[c]}`;
      expect(o!.is_personal, c).toBe(false);
      expect(await personalOf(user[c]), c).toBeNull();
    }
  });

  it("is idempotent: a second run changes nothing", async () => {
    const before = await Promise.all(
      [pool.solo, soloPersonal, pool.nopersonal].map(async (id) => ({
        acct: await account(id),
        ledger: await ledgerOf(id),
      }))
    );
    const writes = metadataWrites.length;
    const report = await runSoloCompanyPoolBackfill(db, clerk, { apply: true, limit: 1000 });
    expect(ours(report)).toEqual([]);
    expect(metadataWrites).toHaveLength(writes);
    const after = await Promise.all(
      [pool.solo, soloPersonal, pool.nopersonal].map(async (id) => ({
        acct: await account(id),
        ledger: await ledgerOf(id),
      }))
    );
    expect(after).toEqual(before);
    expect(report.retiredPoolsWithResidue).not.toContain(pool.solo);
  });
});
