/**
 * Launch A-N5, review S6 — the one-off solo-workspace backfill, against a real database with a fake Clerk.
 * DB-backed; skips without DATABASE_URL. Never run against anything but a scratch database.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import { runPersonalOrgBackfill, type BackfillClerk } from "../personal-orgs.js";
import { STARTING_BALANCE_CREDITS } from "../../credits/burn-table.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("personal-org backfill (review S6)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;
  const s = Math.random().toString(36).slice(2, 10);

  // One user and one org per case.
  const cases = ["solo", "shared", "admin", "excluded", "invited", "two", "pooled"] as const;
  type Case = (typeof cases)[number];
  const user = Object.fromEntries(cases.map((c) => [c, randomUUID()])) as Record<Case, string>;
  const org = Object.fromEntries(cases.map((c) => [c, randomUUID()])) as Record<Case, string>;
  const clerkOrg = (c: Case) => `bf_org_${c}_${s}`;
  const clerkUser = (c: Case) => `bf_user_${c}_${s}`;
  const otherUser = randomUUID();
  const sharedWs = randomUUID();

  const metadataWrites: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const clerk: BackfillClerk = {
    async getOrganization(id) {
      const c = cases.find((k) => clerkOrg(k) === id);
      return c ? { id, name: `Clerk name ${c}`, publicMetadata: {} } : null;
    },
    async listMembers(id) {
      const c = cases.find((k) => clerkOrg(k) === id)!;
      const me = { clerkUserId: clerkUser(c), role: "org:admin" };
      return c === "two" ? [me, { clerkUserId: "someone", role: "org:member" }] : [me];
    },
    async countPendingInvitations(id) {
      return id === clerkOrg("invited") ? 1 : 0;
    },
    async mergePublicMetadata(id, patch) {
      metadataWrites.push({ id, patch });
    },
  };

  beforeAll(async () => {
    for (const c of cases) {
      await migrator`INSERT INTO users (id, email, name, clerk_user_id, is_admin)
        VALUES (${user[c]}, ${`bf_${c}_${s}@test.local`}, ${`BF ${c}`}, ${clerkUser(c)}, ${c === "admin"})`;
      // The "solo" org is still the auth plugin's placeholder: named by its Clerk id.
      await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
        VALUES (${org[c]}, ${clerkOrg(c)}, ${c === "solo" ? clerkOrg(c) : `Org ${c}`}, 'individual', false)`;
    }
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${otherUser}, ${`bf_other_${s}@test.local`}, 'Other', ${`bf_other_${s}`})`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${sharedWs}, 'Shared', ${user.shared}, ${org.shared})`;
    await migrator`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      (${sharedWs}, ${user.shared}, 'owner'), (${sharedWs}, ${otherUser}, 'editor')`;
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan) VALUES ('org', ${org.pooled}, 'org')`;
  });

  afterAll(async () => {
    const ids = [...Object.values(user), otherUser];
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${sharedWs}`;
    await migrator`DELETE FROM workspaces WHERE id = ${sharedWs}`;
    await migrator`DELETE FROM credit_ledger WHERE account_id IN (SELECT id FROM credit_accounts WHERE owner_id IN ${migrator([...ids, ...Object.values(org)])})`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id IN ${migrator([...ids, ...Object.values(org)])}`;
    await migrator`DELETE FROM orgs WHERE id IN ${migrator(Object.values(org))}`;
    await migrator`DELETE FROM users WHERE id IN ${migrator(ids)}`;
    await migrator.end();
  });

  const ours = (r: { orgIds: string[] }) =>
    r.orgIds.filter((id) => Object.values(org).includes(id));

  it("dry run by default: reports the one solo org and writes nothing", async () => {
    const report = await runPersonalOrgBackfill(db, clerk, { excludeUserIds: [user.excluded] });
    expect(ours(report)).toEqual([org.solo]);
    expect(report.changed).toBe(0);
    expect(metadataWrites).toHaveLength(0);
    const [row] = await migrator`SELECT is_personal FROM orgs WHERE id = ${org.solo}`;
    expect(row!.is_personal).toBe(false);
    const accounts = await migrator`SELECT id FROM credit_accounts WHERE owner_id = ${user.solo}`;
    expect(accounts).toHaveLength(0);
  });

  it("apply: Clerk metadata first, then the row, then $2 once; every other case is left alone", async () => {
    const report = await runPersonalOrgBackfill(db, clerk, {
      apply: true,
      limit: 1000,
      excludeUserIds: [user.excluded],
    });
    expect(ours(report)).toEqual([org.solo]);
    expect(metadataWrites).toEqual([{ id: clerkOrg("solo"), patch: { is_personal: true } }]);
    const [row] = await migrator`SELECT is_personal, plan, name FROM orgs WHERE id = ${org.solo}`;
    expect(row).toMatchObject({ is_personal: true, plan: "individual", name: "Clerk name solo" });
    const [acct] =
      await migrator`SELECT plan, balance_credits FROM credit_accounts WHERE owner_id = ${user.solo}`;
    expect(acct).toMatchObject({ plan: "payg", balance_credits: STARTING_BALANCE_CREDITS });

    for (const c of ["shared", "admin", "excluded", "invited", "two", "pooled"] as const) {
      const [r] = await migrator`SELECT is_personal FROM orgs WHERE id = ${org[c]}`;
      expect(r!.is_personal, c).toBe(false);
    }
    const others =
      await migrator`SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id IN ${migrator(
        [user.shared, user.admin, user.excluded, user.invited, user.two, user.pooled]
      )}`;
    expect(others).toHaveLength(0);
  });

  it("is idempotent: a second apply changes nothing and grants nothing", async () => {
    const report = await runPersonalOrgBackfill(db, clerk, {
      apply: true,
      limit: 1000,
      excludeUserIds: [user.excluded],
    });
    expect(ours(report)).toEqual([]);
    const ledger = await migrator`SELECT id FROM credit_ledger WHERE account_id IN
      (SELECT id FROM credit_accounts WHERE owner_id = ${user.solo})`;
    expect(ledger).toHaveLength(1);
  });
});
