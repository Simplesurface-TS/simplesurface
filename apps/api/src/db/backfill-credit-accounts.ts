import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import { isNull } from "drizzle-orm";
import postgres from "postgres";
import { users } from "./schema.js";
import * as schema from "./schema.js";
import { DEFAULT_PLAN } from "../lib/credits/burn-table.js";
import { provisionAccount } from "../lib/credits/provisioning.js";

/**
 * Backfill credit accounts (migration 0051, Phase 1).
 *
 * Provisions a `trial`-plan credit account (200-credit grant) for every
 * existing, non-deleted user so the runtime's debit at the completed
 * settle point has somewhere to land from go-live. Idempotent —
 * `provisionAccount` no-ops when an account already exists, so this is
 * safe to re-run.
 *
 * We deliberately do NOT replay historical skill_runs into the ledger:
 * those would drive balances deeply negative for beta users who were
 * never on a paid plan, and the profitability dashboard already reads
 * historical COGS straight from `skill_runs.cost_usd`. The ledger
 * accrues real debits from go-live forward.
 *
 * Runs through the migrator role (MIGRATIONS_DATABASE_URL, BYPASSRLS)
 * because grants are privileged writes the runtime role cannot perform.
 *
 * Usage: `pnpm --filter @simplesurface/api db:backfill-credit-accounts`
 */
async function main() {
  const connectionString = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    console.error(
      "MIGRATIONS_DATABASE_URL or DATABASE_URL must be set. Copy .env.example to apps/api/.env and retry."
    );
    process.exit(1);
  }

  const client = postgres(connectionString, { idle_timeout: 5, max: 2 });
  const db = drizzle(client, { schema });

  let provisioned = 0;
  let existing = 0;
  try {
    const allUsers = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(isNull(users.deletedAt));

    console.log(`[backfill-credit-accounts] ${allUsers.length} active users found`);

    for (const u of allUsers) {
      const result = await provisionAccount(db, {
        ownerType: "user",
        ownerId: u.id,
        plan: DEFAULT_PLAN,
      });
      if (result.created) {
        provisioned += 1;
        console.log(`  + provisioned ${DEFAULT_PLAN} account for ${u.email} (${result.accountId})`);
      } else {
        existing += 1;
      }
    }

    console.log(
      `[backfill-credit-accounts] done — provisioned ${provisioned}, already existed ${existing}`
    );
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error("[backfill-credit-accounts] failed:", err);
  process.exit(1);
});
