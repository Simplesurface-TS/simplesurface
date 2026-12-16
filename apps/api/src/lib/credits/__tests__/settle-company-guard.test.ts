/**
 * Launch A-N5, review B1 — a charge settled after the fact never makes a personal balance for a company member.
 *
 * `recordAndSettleStandaloneUsage` (canvas summaries, summarize-if-missing, PDF region extraction, Sidekick, report
 * review, file jobs) lazily provisions a personal pay-as-you-go account when the caller has none. In a company org
 * with no shared balance that silently moved the member onto a personal $2 they never chose, after which no gate
 * ever asked about the company again. Run on the runtime role inside withRLS, exactly as the routes call it.
 *
 * DB-backed; skips without DATABASE_URL.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import { withRLS } from "../../../db/with-rls.js";
import { recordAndSettleStandaloneUsage } from "../metered-usage.js";
import { provisionAccount } from "../provisioning.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("standalone settle — never a personal balance in a company org (B1)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const runtime = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
  const migratorDb = drizzle(migrator) as unknown as Database;
  const runtimeDb = drizzle(runtime) as unknown as Database;
  const suffix = Math.random().toString(36).slice(2, 10);

  const memberId = randomUUID();
  const soloId = randomUUID();
  const companyOrgId = randomUUID();
  const personalOrgId = randomUUID();
  const ensureAccount = async (userId: string) => {
    await provisionAccount(migratorDb, { ownerType: "user", ownerId: userId });
  };

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${memberId}, ${`b1_member_${suffix}@test.local`}, 'B1 Member', ${`b1_member_${suffix}`}),
      (${soloId}, ${`b1_solo_${suffix}@test.local`}, 'B1 Solo', ${`b1_solo_${suffix}`})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal) VALUES
      (${companyOrgId}, ${`b1_company_${suffix}`}, 'B1 Company', 'team', false),
      (${personalOrgId}, ${`b1_personal_${suffix}`}, 'B1 Solo workspace', 'individual', true)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM metered_usage_events WHERE user_id IN (${memberId}, ${soloId})`;
    await migrator`DELETE FROM credit_ledger WHERE account_id IN
      (SELECT id FROM credit_accounts WHERE owner_id IN (${memberId}, ${soloId}))`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id IN (${memberId}, ${soloId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${companyOrgId}, ${personalOrgId})`;
    await migrator`DELETE FROM users WHERE id IN (${memberId}, ${soloId})`;
    await migrator.end();
    await runtime.end();
  });

  const settle = (userId: string, orgId: string) =>
    withRLS(runtimeDb, { userId, orgId }, (tx) =>
      recordAndSettleStandaloneUsage(
        tx,
        {
          idempotencyKey: `b1:${randomUUID()}`,
          userId,
          orgId,
          provider: "google_document_ai",
          tool: "pdf_extract",
          operation: "docai.extract",
          providerCostUsd: 0.05,
          action: "pdf_extract",
          description: "PDF region extraction (Document AI)",
        },
        { ensureAccount }
      )
    );

  it("a company member with no shared balance: the event records, no personal account appears", async () => {
    await settle(memberId, companyOrgId);
    const accounts = await migrator`SELECT id FROM credit_accounts WHERE owner_id = ${memberId}`;
    expect(accounts).toHaveLength(0);
    const [event] = await migrator`
      SELECT account_id FROM metered_usage_events WHERE user_id = ${memberId}`;
    expect(event).toBeDefined();
    expect(event!.account_id).toBeNull();
  });

  it("a solo analyst in a personal workspace still gets the lazy pay-as-you-go account (no regression)", async () => {
    await settle(soloId, personalOrgId);
    const accounts = await migrator`SELECT plan FROM credit_accounts WHERE owner_id = ${soloId}`;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.plan).toBe("payg");
  });
});
