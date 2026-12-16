/**
 * One-off backfill: solo workspaces made by the old browser bootstrap become personal (launch A-N5, review S6).
 * The logic and its checks are in src/lib/backfill/personal-orgs.ts; read that first.
 *
 * DRY RUN BY DEFAULT: prints what it would change and writes nothing.
 *
 *   pnpm --filter @simplesurface/api backfill:personal-orgs                         # dry run
 *   pnpm --filter @simplesurface/api backfill:personal-orgs -- --apply --limit 20   # change at most 20 orgs
 *   ... --exclude-user <our user id> (repeatable; platform admins are excluded anyway)
 *
 * Needs MIGRATIONS_DATABASE_URL (BYPASSRLS: org rows and grants are privileged writes) and CLERK_SECRET_KEY for the
 * same environment. Never run against production without Joshua's go: it grants up to $2 per user who never ran Moe.
 * Keep the printed org ids: they are the rollback list.
 */
import "dotenv/config";
import { createClerkClient } from "@clerk/backend";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../src/db/index.js";
import { runPersonalOrgBackfill, type BackfillClerk } from "../src/lib/backfill/personal-orgs.js";

function args(argv: string[]) {
  const apply = argv.includes("--apply");
  const limitAt = argv.indexOf("--limit");
  const limit = limitAt >= 0 ? Number(argv[limitAt + 1]) : undefined;
  if (apply && !(Number.isInteger(limit) && (limit as number) > 0)) {
    throw new Error(
      "--apply needs --limit N (a positive whole number): change orgs in small batches"
    );
  }
  const excludeUserIds: string[] = [];
  argv.forEach((a, i) => {
    if (a === "--exclude-user" && argv[i + 1]) excludeUserIds.push(argv[i + 1]!);
  });
  return { apply, limit, excludeUserIds };
}

async function main() {
  const { apply, limit, excludeUserIds } = args(process.argv.slice(2));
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
    const report = await runPersonalOrgBackfill(drizzle(client) as unknown as Database, clerk, {
      apply,
      limit,
      excludeUserIds,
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
