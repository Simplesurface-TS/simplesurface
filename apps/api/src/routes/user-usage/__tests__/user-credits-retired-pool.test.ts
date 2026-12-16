/**
 * GET /user/credits — Billing's Recent charges after the one-balance move (#1102, walk 11 Nov), real DB.
 *
 *   - Charges a solo analyst paid from their old company balance (now retired, plan 'org_retired') are still in their
 *     Billing history, at their own cost; a colleague's charge on that pool, and the pool's "moved out" row, are not.
 *   - The move into the personal balance reads the amount that really moved ($2.92 for 30 credits with 0.832 of a
 *     credit carried), labelled "moved", never "+$3.00 Balance adjusted".
 *
 * Gated by DATABASE_URL (+ SKIP_DB_TESTS opt-out), as the other real-DB route tests.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import userUsageRoutes from "../index.js";
import { creditAccounts, creditLedger } from "../../../db/schema.js";
import type { Database } from "../../../db/index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("GET /user/credits — a retired company pool's history", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;
  const suffix = Math.random().toString(36).slice(2, 10);

  const meId = randomUUID();
  const otherId = randomUUID();
  const personalOrgId = randomUUID();
  const oldOrgId = randomUUID();
  let personalId = "";
  let poolId = "";

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${meId}, ${`retired_me_${suffix}@test.local`}, 'Solo Analyst', ${`retired_me_${suffix}`}),
      (${otherId}, ${`retired_other_${suffix}@test.local`}, 'Someone Else', ${`retired_other_${suffix}`})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal) VALUES
      (${personalOrgId}, ${`retired_personal_${suffix}`}, 'Personal', 'individual', true),
      (${oldOrgId}, ${`retired_old_${suffix}`}, 'Old company', 'individual', true)`;
    const [personal] = await db
      .insert(creditAccounts)
      .values({
        ownerType: "user",
        ownerId: meId,
        plan: "payg",
        balanceCredits: 33,
        topupBalanceCredits: 33,
        pendingCreditFraction: "0.8357400000",
      })
      .returning({ id: creditAccounts.id });
    personalId = personal!.id;
    const [pool] = await db
      .insert(creditAccounts)
      .values({ ownerType: "org", ownerId: oldOrgId, plan: "org_retired", balanceCredits: 0 })
      .returning({ id: creditAccounts.id });
    poolId = pool!.id;

    const t = (min: number) => new Date(Date.UTC(2026, 10, 11, 17, min));
    const shared = {
      source: "solo_pool_merge",
      credits: 30,
      transferId: randomUUID(),
      fromAccountId: poolId,
      toAccountId: personalId,
      pendingCreditFractionMoved: "0.8320700000",
    };
    await db.insert(creditLedger).values([
      // My answer and its correction round, paid from the old pool before the move: one row at their sum.
      {
        accountId: poolId,
        kind: "debit",
        credits: -1,
        balanceAfter: 64,
        action: "moe_chat",
        description: "Moe metered usage",
        spentByUserId: meId,
        metadata: { customerCostUsd: 0.064602, asks: ["run-1:turn-23"] },
        createdAt: t(10),
      },
      {
        accountId: poolId,
        kind: "debit",
        credits: 0,
        balanceAfter: 64,
        action: "moe_chat",
        description: "Moe metered usage (correction)",
        spentByUserId: meId,
        metadata: { customerCostUsd: 0.062679, asks: ["run-1:turn-23"] },
        createdAt: t(11),
      },
      // Someone else's charge on the same pool: never on my Billing.
      {
        accountId: poolId,
        kind: "debit",
        credits: -2,
        balanceAfter: 62,
        action: "moe_chat",
        description: "Moe metered usage",
        spentByUserId: otherId,
        metadata: { customerCostUsd: 0.2, asks: ["run-9:turn-1"] },
        createdAt: t(12),
      },
      // The move's two halves.
      {
        accountId: poolId,
        kind: "adjustment",
        credits: -30,
        balanceAfter: 0,
        action: "solo_pool_merge",
        description: "Moved to the member's personal balance: one balance for a solo analyst",
        metadata: { ...shared, side: "from" },
        createdAt: t(37),
      },
      {
        accountId: personalId,
        kind: "adjustment",
        credits: 30,
        balanceAfter: 33,
        action: "solo_pool_merge",
        description: "Moved from your workspace's company balance: one balance",
        metadata: { ...shared, side: "to" },
        createdAt: t(37),
      },
      // A charge on the personal balance after the move.
      {
        accountId: personalId,
        kind: "debit",
        credits: -6,
        balanceAfter: 27,
        action: "moe_chat",
        description: "Moe metered usage",
        spentByUserId: meId,
        metadata: { customerCostUsd: 0.584082, asks: ["run-2:turn-1"] },
        createdAt: t(50),
      },
    ]);
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id IN (${personalId}, ${poolId})`;
    await migrator`DELETE FROM credit_accounts WHERE id IN (${personalId}, ${poolId})`;
    await migrator`DELETE FROM users WHERE id IN (${meId}, ${otherId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${personalOrgId}, ${oldOrgId})`;
    await migrator.end();
  });

  async function app(): Promise<FastifyInstance> {
    const fastify = Fastify({ logger: false });
    fastify.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("authenticate", async (request) => {
      request.authUser = {
        id: meId,
        clerkUserId: `retired_me_${suffix}`,
        email: `retired_me_${suffix}@test.local`,
        displayName: null,
        activeOrgId: personalOrgId,
        activeClerkOrgId: `retired_personal_${suffix}`,
      };
    });
    await fastify.register(userUsageRoutes);
    return fastify;
  }

  it("lists my charges from the retired pool, the move at what really moved, and nothing that isn't mine", async () => {
    const res = await (await app()).inject({ method: "GET", url: "/user/credits" });
    expect(res.statusCode).toBe(200);
    const recent = (res.json() as { recent: Array<{ what: string; usd: number }> }).recent;
    expect(recent.map((r) => [r.what, r.usd])).toEqual([
      ["answer", -0.584082],
      ["moved", 2.916793],
      ["answer", -0.127281],
    ]);
  });
});
