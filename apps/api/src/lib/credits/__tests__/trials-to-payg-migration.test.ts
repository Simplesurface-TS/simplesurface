/**
 * Migration 0125 (trials → pay as you go). DB-backed: runs the REAL
 * migration file, twice, against seeded accounts, inside a transaction
 * that is always rolled back, so rows other test files seed on the same
 * database are never changed by this test.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import postgres from "postgres";
import { shouldBlockForTrialExpiry } from "../enforcement.js";

const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
const RUN =
  typeof MIGRATOR_URL === "string" && MIGRATOR_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL("../../../../drizzle/0125_trials_to_payg.sql", import.meta.url)),
  "utf8"
);

class Rollback extends Error {}

interface Seed {
  key: string;
  plan: string;
  trialEndsAt: Date | null;
  balance: number;
  bundle: number;
  topup: number;
  hasPurchased: boolean;
  ownerDeleted?: boolean;
  /** Default 'user'. */
  ownerType?: "user" | "org";
}

const DAY = 86_400_000;
const past = new Date(Date.now() - 3 * DAY);
const future = new Date(Date.now() + 5 * DAY);

const SEEDS: Seed[] = [
  // Locked only by the trial clock: the case this migration exists for.
  {
    key: "expired",
    plan: "trial",
    trialEndsAt: past,
    balance: 7,
    bundle: 7,
    topup: 0,
    hasPurchased: false,
  },
  // Still inside its 14 days.
  {
    key: "active",
    plan: "trial",
    trialEndsAt: future,
    balance: 15,
    bundle: 15,
    topup: 0,
    hasPurchased: false,
  },
  // Expired trial that bought a top-up (already exempt from the clock).
  {
    key: "buyer",
    plan: "trial",
    trialEndsAt: past,
    balance: 110,
    bundle: 10,
    topup: 100,
    hasPurchased: true,
  },
  // Expired trial with nothing left: unlocked from the clock, still stopped by its balance.
  {
    key: "empty",
    plan: "trial",
    trialEndsAt: past,
    balance: 0,
    bundle: 0,
    topup: 0,
    hasPurchased: false,
  },
  // Owner deleted / pending erasure: must be left exactly as it is.
  {
    key: "deleted",
    plan: "trial",
    trialEndsAt: past,
    balance: 5,
    bundle: 5,
    topup: 0,
    hasPurchased: false,
    ownerDeleted: true,
  },
  // An ORGANISATION-owned trial: firm accounts stay as they are (review M5).
  {
    key: "org",
    plan: "trial",
    trialEndsAt: past,
    balance: 40,
    bundle: 40,
    topup: 0,
    hasPurchased: false,
    ownerType: "org",
  },
  // Not trials: untouched.
  {
    key: "payg",
    plan: "payg",
    trialEndsAt: null,
    balance: 20,
    bundle: 20,
    topup: 0,
    hasPurchased: false,
  },
  {
    key: "pro",
    plan: "pro",
    trialEndsAt: null,
    balance: 220,
    bundle: 220,
    topup: 0,
    hasPurchased: true,
  },
];

interface Row {
  key: string;
  plan: string;
  trial_ends_at: Date | null;
  balance_credits: number;
  bundle_balance_credits: number;
  topup_balance_credits: number;
  has_purchased: boolean;
  updated_at: Date;
}

describe.runIf(RUN)("migration 0125 — existing trials become pay as you go", () => {
  it("moves trial accounts to payg, keeps every balance, skips deleted owners, and is safe to re-run", async () => {
    const sql = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    const tag = randomUUID().slice(0, 8);
    let checked = false;
    try {
      await sql
        .begin(async (tx) => {
          const ids = new Map<string, string>();
          for (const s of SEEDS) {
            const uid = randomUUID();
            ids.set(s.key, uid);
            await tx`INSERT INTO users (id, email, name, clerk_user_id, deleted_at)
              VALUES (${uid}, ${`t2p_${s.key}_${tag}@test.local`}, ${"T2P " + s.key},
                      ${`t2p_${s.key}_${tag}`}, ${s.ownerDeleted ? new Date() : null})`;
            await tx`INSERT INTO credit_accounts
                (owner_type, owner_id, plan, trial_ends_at, balance_credits,
                 bundle_balance_credits, topup_balance_credits, has_purchased, updated_at)
              VALUES (${s.ownerType ?? "user"}, ${uid}, ${s.plan}, ${s.trialEndsAt}, ${s.balance},
                      ${s.bundle}, ${s.topup}, ${s.hasPurchased}, '2026-01-01T00:00:00Z')`;
          }
          const read = async (): Promise<Map<string, Row>> => {
            const out = new Map<string, Row>();
            for (const [key, uid] of ids) {
              const [r] = await tx<Omit<Row, "key">[]>`
                SELECT plan, trial_ends_at, balance_credits, bundle_balance_credits,
                       topup_balance_credits, has_purchased, updated_at
                FROM credit_accounts WHERE owner_id = ${uid}`;
              out.set(key, { key, ...r! });
            }
            return out;
          };

          // Before: the expired, unpurchased trials are locked by the clock.
          const before = await read();
          for (const k of ["expired", "empty"]) {
            const r = before.get(k)!;
            expect(
              shouldBlockForTrialExpiry({
                plan: r.plan,
                trialEndsAt: r.trial_ends_at,
                hasPurchased: r.has_purchased,
              })
            ).toBe(true);
          }

          await tx.unsafe(MIGRATION_SQL);
          const once = await read();
          await tx.unsafe(MIGRATION_SQL); // re-run: must change nothing
          const twice = await read();

          for (const s of SEEDS) {
            const b = before.get(s.key)!;
            const a = once.get(s.key)!;
            // Balances and the purchase flag never move, for any account.
            expect(a.balance_credits).toBe(b.balance_credits);
            expect(a.bundle_balance_credits).toBe(b.bundle_balance_credits);
            expect(a.topup_balance_credits).toBe(b.topup_balance_credits);
            expect(a.has_purchased).toBe(b.has_purchased);
            // Re-run safety: the second pass is a no-op, row for row.
            expect(twice.get(s.key)).toEqual(a);
          }

          for (const k of ["expired", "active", "buyer", "empty"]) {
            const a = once.get(k)!;
            expect(a.plan).toBe("payg");
            expect(a.trial_ends_at).toBeNull();
            expect(
              shouldBlockForTrialExpiry({
                plan: a.plan,
                trialEndsAt: a.trial_ends_at,
                hasPurchased: a.has_purchased,
              })
            ).toBe(false);
          }
          // Unlocked from the clock, but an empty balance still has nothing to spend.
          expect(once.get("empty")!.balance_credits).toBe(0);

          // Left exactly as they were: deleted owner, org-owned trial, payg, pro.
          expect(once.get("org")!.plan).toBe("trial");
          for (const k of ["deleted", "org", "payg", "pro"]) {
            expect(once.get(k)).toEqual(before.get(k));
          }

          checked = true;
          throw new Rollback();
        })
        .catch((err) => {
          if (!(err instanceof Rollback)) throw err;
        });
    } finally {
      await sql.end();
    }
    expect(checked).toBe(true);
  });
});
