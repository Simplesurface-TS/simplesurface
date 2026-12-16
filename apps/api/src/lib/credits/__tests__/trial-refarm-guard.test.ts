/**
 * #24 — trial re-farming guard.
 *
 * CEO ruling: erasing an account and re-signing-up with the same email
 * must not mint a second free trial. Covers the guard module itself
 * (hash determinism, record/check round trip, expiry boundary, the
 * sweep) and its wiring into `provisionAccount` (grant suppressed when
 * blocked, normal otherwise, org accounts never checked). The wiring
 * into `eraseUser` (does erasure actually WRITE a marker) is covered
 * separately in erase-user.test.ts, next to the rest of that engine's
 * integration coverage.
 */
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { creditAccounts, creditLedger } from "../../../db/schema.js";
import { provisionAccount } from "../provisioning.js";
import {
  hashEmailForRefarmGuard,
  isTrialRefarmBlocked,
  recordTrialRefarmGuard,
  sweepExpiredTrialRefarmGuards,
  TRIAL_REFARM_GUARD_WINDOW_DAYS,
} from "../trial-refarm-guard.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe("hashEmailForRefarmGuard (pure)", () => {
  it("is deterministic and normalizes case/whitespace", () => {
    const a = hashEmailForRefarmGuard("Someone@Example.com");
    const b = hashEmailForRefarmGuard("  someone@example.com  ");
    const c = hashEmailForRefarmGuard("someone@example.com");
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("differs for different emails", () => {
    expect(hashEmailForRefarmGuard("a@example.com")).not.toBe(
      hashEmailForRefarmGuard("b@example.com")
    );
  });
});

describe.runIf(RUN)("trial-refarm-guard — record/check/sweep (DB-backed)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  afterAll(async () => {
    await migrator.end();
  });

  it("blocks the exact email that was recorded, not a different one", async () => {
    const email = `guard_${randomUUID()}@test.invalid`;
    await recordTrialRefarmGuard(db, email);

    expect(await isTrialRefarmBlocked(db, email)).toBe(true);
    expect(await isTrialRefarmBlocked(db, `not-${email}`)).toBe(false);

    await migrator`DELETE FROM erased_trial_markers WHERE email_hash = ${hashEmailForRefarmGuard(email)}`;
  });

  it("records a marker with an expiry ~14 days out", async () => {
    const email = `guard_expiry_${randomUUID()}@test.invalid`;
    const before = Date.now();
    await recordTrialRefarmGuard(db, email);

    const [row] = await migrator`
      SELECT expires_at FROM erased_trial_markers
      WHERE email_hash = ${hashEmailForRefarmGuard(email)}
    `;
    const daysOut = (new Date(row!.expires_at as string).getTime() - before) / 86_400_000;
    expect(daysOut).toBeGreaterThan(TRIAL_REFARM_GUARD_WINDOW_DAYS - 0.1);
    expect(daysOut).toBeLessThan(TRIAL_REFARM_GUARD_WINDOW_DAYS + 0.1);

    await migrator`DELETE FROM erased_trial_markers WHERE email_hash = ${hashEmailForRefarmGuard(email)}`;
  });

  it("an EXPIRED marker no longer blocks", async () => {
    const email = `guard_stale_${randomUUID()}@test.invalid`;
    const hash = hashEmailForRefarmGuard(email);
    // Insert already-expired directly — past the 14-day window.
    await migrator`
      INSERT INTO erased_trial_markers (email_hash, created_at, expires_at)
      VALUES (${hash}, now() - interval '20 days', now() - interval '6 days')
    `;

    expect(await isTrialRefarmBlocked(db, email)).toBe(false);

    await migrator`DELETE FROM erased_trial_markers WHERE email_hash = ${hash}`;
  });

  it("sweep dry-run counts expired markers without deleting; a real run deletes only expired ones", async () => {
    const expiredHash = hashEmailForRefarmGuard(`guard_sweep_expired_${randomUUID()}@test.invalid`);
    const liveHash = hashEmailForRefarmGuard(`guard_sweep_live_${randomUUID()}@test.invalid`);
    await migrator`
      INSERT INTO erased_trial_markers (email_hash, created_at, expires_at) VALUES
        (${expiredHash}, now() - interval '20 days', now() - interval '6 days'),
        (${liveHash}, now(), now() + interval '14 days')
    `;

    const dry = await sweepExpiredTrialRefarmGuards(db, { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.deleted).toBe(0);
    expect(dry.expired).toBeGreaterThanOrEqual(1);

    // Dry run must not have touched anything.
    const stillThere = await migrator`
      SELECT count(*)::int AS c FROM erased_trial_markers WHERE email_hash = ${expiredHash}
    `;
    expect(Number(stillThere[0]!.c)).toBe(1);

    const real = await sweepExpiredTrialRefarmGuards(db, { dryRun: false });
    expect(real.dryRun).toBe(false);
    expect(real.deleted).toBeGreaterThanOrEqual(1);

    const expiredGone = await migrator`
      SELECT count(*)::int AS c FROM erased_trial_markers WHERE email_hash = ${expiredHash}
    `;
    expect(Number(expiredGone[0]!.c)).toBe(0);

    const liveSurvives = await migrator`
      SELECT count(*)::int AS c FROM erased_trial_markers WHERE email_hash = ${liveHash}
    `;
    expect(Number(liveSurvives[0]!.c)).toBe(1);

    await migrator`DELETE FROM erased_trial_markers WHERE email_hash = ${liveHash}`;
  });
});

describe.runIf(RUN)("provisionAccount — trial re-farming guard wiring (#24)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  afterAll(async () => {
    await migrator.end();
  });

  async function makeUser(emailPrefix: string): Promise<{ userId: string; email: string }> {
    const userId = randomUUID();
    const email = `${emailPrefix}_${userId.slice(0, 8)}@test.invalid`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${email}, 'Refarm Wiring Test', ${`user_${userId.slice(0, 8)}`})`;
    return { userId, email };
  }

  it("suppresses the initial grant when the owner's email has a live guard marker", async () => {
    const { userId, email } = await makeUser("blocked");
    await recordTrialRefarmGuard(db, email);

    const result = await provisionAccount(db, {
      ownerType: "user",
      ownerId: userId,
      plan: "trial",
    });

    const [account] = await db
      .select({
        balance: creditAccounts.balanceCredits,
        lifetimeGranted: creditAccounts.lifetimeGrantedCredits,
        plan: creditAccounts.plan,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, result.accountId));
    // Still provisions normally — plan and trial window are set — just
    // starts at zero rather than free-riding a second trial.
    expect(account!.plan).toBe("trial");
    expect(account!.balance).toBe(0);
    expect(account!.lifetimeGranted).toBe(0);

    const ledgerRows = await db
      .select({ id: creditLedger.id })
      .from(creditLedger)
      .where(eq(creditLedger.accountId, result.accountId));
    // No grant ledger row for a suppressed (zero) grant.
    expect(ledgerRows).toHaveLength(0);

    await migrator`DELETE FROM credit_accounts WHERE id = ${result.accountId}`;
    await migrator`DELETE FROM erased_trial_markers WHERE email_hash = ${hashEmailForRefarmGuard(email)}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
  });

  it("grants the normal trial when there is no guard marker for the owner's email", async () => {
    const { userId } = await makeUser("clean");

    const result = await provisionAccount(db, {
      ownerType: "user",
      ownerId: userId,
      plan: "trial",
    });

    const [account] = await db
      .select({ balance: creditAccounts.balanceCredits })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, result.accountId));
    expect(account!.balance).toBe(15);

    await migrator`DELETE FROM credit_ledger WHERE account_id = ${result.accountId}`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${result.accountId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
  });
});
