/**
 * One-off backfill (11 Nov): a solo analyst who was given a "company" balance gets one balance again: the pool's whole
 * balance moves to their personal account, with ledger rows on both sides, and their workspace org becomes personal.
 * The logic and its checks are in src/lib/backfill/solo-company-pools.ts; read that first.
 *
 * DRY RUN BY DEFAULT: prints what it would move and writes nothing.
 *
 *   pnpm --filter @simplesurface/api backfill:solo-company-pools                         # dry run
 *   pnpm --filter @simplesurface/api backfill:solo-company-pools -- --apply --limit 5    # change at most 5 orgs
 *   ... --exclude-user <our user id> (repeatable; platform admins are excluded anyway)
 *   ... --include-org <our org id> (repeatable): an org the dry run skipped as `looks_like_a_firm` or
 *       `pool_funded_by_us` that a person has checked is one analyst's. Never pass one you haven't checked.
 *
 * Needs MIGRATIONS_DATABASE_URL (BYPASSRLS: balances and ledger rows are privileged writes) and CLERK_SECRET_KEY for
 * the same environment. Run it while the accounts it lists are idle. Keep the printed org and account ids: they are the
 * record of what moved. A second run changes nothing.
 */
import "dotenv/config";
import { createClerkClient } from "@clerk/backend";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../src/db/index.js";
import {
  runSoloCompanyPoolBackfill,
  type BackfillClerk,
} from "../src/lib/backfill/solo-company-pools.js";

function args(argv: string[]) {
  const apply = argv.includes("--apply");
  const limitAt = argv.indexOf("--limit");
  const limit = limitAt >= 0 ? Number(argv[limitAt + 1]) : undefined;
  if (apply && !(Number.isInteger(limit) && (limit as number) > 0)) {
    throw new Error(
      "--apply needs --limit N (a positive whole number): move balances in small batches"
    );
  }
  const excludeUserIds: string[] = [];
  argv.forEach((a, i) => {
    if (a === "--exclude-user" && argv[i + 1]) excludeUserIds.push(argv[i + 1]!);
  });
  const includeOrgIds: string[] = [];
  argv.forEach((a, i) => {
    if (a === "--include-org" && argv[i + 1]) includeOrgIds.push(argv[i + 1]!);
  });
  return { apply, limit, excludeUserIds, includeOrgIds };
}

async function main() {
  const { apply, limit, excludeUserIds, includeOrgIds } = args(process.argv.slice(2));
  const url = process.env.MIGRATIONS_DATABASE_URL;
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!url || !secretKey)
    throw new Error("MIGRATIONS_DATABASE_URL and CLERK_SECRET_KEY must be set");

  const clerkApi = createClerkClient({ secretKey });
  const clerk: BackfillClerk = {
    async getOrganization(id) {
      try {
        const o = await clerkApi.organizations.getOrganization({ organizationId: id });
        return {
          id: o.id,
          name: o.name,
          publicMetadata: (o.publicMetadata ?? null) as Record<string, unknown> | null,
        };
      } catch {
        return null;
      }
    },
    async listMembers(id) {
      const list = await clerkApi.organizations.getOrganizationMembershipList({
        organizationId: id,
        limit: 10,
      });
      return list.data.map((m) => ({
        clerkUserId: m.publicUserData?.userId ?? "",
        role: String(m.role ?? ""),
      }));
    },
    async countPendingInvitations(id) {
      const list = await clerkApi.organizations.getOrganizationInvitationList({
        organizationId: id,
        status: ["pending"],
      });
      return list.data.length;
    },
    async mergePublicMetadata(id, patch) {
      await clerkApi.organizations.updateOrganizationMetadata(id, { publicMetadata: patch });
    },
  };

  const client = postgres(url, { max: 2, idle_timeout: 5 });
  try {
    const report = await runSoloCompanyPoolBackfill(drizzle(client) as unknown as Database, clerk, {
      apply,
      limit,
      excludeUserIds,
      includeOrgIds,
      clerkDelayMs: 200,
      log: (line) => console.log(line),
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
