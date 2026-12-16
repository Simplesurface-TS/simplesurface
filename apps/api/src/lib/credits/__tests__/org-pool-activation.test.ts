/**
 * Launch A-N5, review S4 follow-up: a pending company account becomes the shared pool when money goes in, whether
 * from the first settled top-up or the admin console's provision/grant. Without it, an admin-console grant to a company
 * whose admin had abandoned a checkout landed in an account nothing reads. DB-backed; skips without DATABASE_URL.
 */
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import { activateOrgPool, ORG_POOL_PENDING_PLAN } from "../org-billing.js";
import { provisionAccount } from "../provisioning.js";
import { resolveBillingAccountId } from "../ledger.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("activateOrgPool (review S4 follow-up)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;
  const orgIds: string[] = [];

  afterAll(async () => {
    await migrator`DELETE FROM credit_accounts WHERE owner_id IN ${migrator(orgIds)}`;
    await migrator.end();
  });

  it("the admin console's provision turns a pending company account into the pool the resolver reads", async () => {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const [pending] = await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan)
      VALUES ('org', ${orgId}, ${ORG_POOL_PENDING_PLAN}) RETURNING id`;
    // What /admin/credits/org/provision does: provision (returns the existing row), then activate.
    const { accountId } = await provisionAccount(db, {
      ownerType: "org",
      ownerId: orgId,
      plan: "org",
    });
    expect(accountId).toBe(pending!.id);
    expect(await resolveBillingAccountId(db, { userId: randomUUID(), orgId })).toBeNull();
    await activateOrgPool(db, accountId);
    expect(await resolveBillingAccountId(db, { userId: randomUUID(), orgId })).toEqual({
      accountId,
      ownerType: "org",
    });
  });

  it("never changes an account on another plan", async () => {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const [trial] = await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan)
      VALUES ('org', ${orgId}, 'trial') RETURNING id`;
    await activateOrgPool(db, trial!.id);
    const [row] = await migrator`SELECT plan FROM credit_accounts WHERE id = ${trial!.id}`;
    expect(row!.plan).toBe("trial");
  });
});
