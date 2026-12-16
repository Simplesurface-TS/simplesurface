import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import { canvasStates, orgs, users, workspaceMembers, workspaces } from "./schema.js";

/**
 * Dev-only seed script — Sprint 7 shape.
 *
 * Creates a deterministic Clerk-shaped dev user, a personal org for
 * that user, one workspace inside the org, and an owner membership
 * row. Idempotent: re-runs are no-ops past the first.
 *
 * Usage: `pnpm --filter @simplesurface/api db:seed-dev`
 *
 * The route-test harness + manual local-dev both authenticate
 * against this row via the `x-test-user-id` header bypass (see
 * `plugins/clerk-auth.ts`). The Clerk production path isn't
 * exercised locally; that kicks in once a real Clerk dev instance
 * is configured and CLERK_SECRET_KEY is set.
 *
 * Hard-coded ids keep the seed stable across re-runs so tests can
 * rely on `DEV_USER_ID` / `DEV_WS_ID` / `DEV_ORG_ID` as fixture
 * handles. Don't use these ids in production code paths.
 */
const DEV_USER_ID = "00000000-0000-0000-0000-00000000d001";
const DEV_ORG_ID = "00000000-0000-0000-0000-00000000d003";
const DEV_WS_ID = "00000000-0000-0000-0000-00000000d002";
// Synthetic Clerk subject. In production the `clerk_user_id` column
// holds the real Clerk `user_...` id; the `dev_seed_` prefix is a
// convention that never collides with real Clerk ids.
const DEV_CLERK_USER_ID = "dev_seed_001";
const DEV_CLERK_ORG_ID = "dev_personal_dev_seed_001";
const DEV_EMAIL = "dev@localhost.test";

async function main() {
  // Sprint 7.1: seed writes fixture rows across tenant-scoped tables
  // (workspaces, workspace_members, canvas_states) — any of which the
  // runtime role's RLS would reject without a user/org session context.
  // Seed-dev is fixture plumbing, not a request handler, so we go
  // through the migrator role that has BYPASSRLS.
  const connectionString = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    console.error(
      "MIGRATIONS_DATABASE_URL or DATABASE_URL must be set. Copy .env.example to apps/api/.env and retry."
    );
    process.exit(1);
  }
  if (process.env.NODE_ENV === "production") {
    console.error("Refusing to run seed-dev in NODE_ENV=production.");
    process.exit(1);
  }

  const client = postgres(connectionString, { idle_timeout: 5, max: 2 });
  const db = drizzle(client);

  try {
    // User — keyed by clerk_user_id (the new unique constraint).
    const existingUser = await db
      .select()
      .from(users)
      .where(eq(users.clerkUserId, DEV_CLERK_USER_ID));
    if (existingUser.length === 0) {
      await db.insert(users).values({
        id: DEV_USER_ID,
        email: DEV_EMAIL,
        name: "Dev User",
        clerkUserId: DEV_CLERK_USER_ID,
        role: "member",
      });
      console.log(`✓ created user ${DEV_EMAIL} (id=${DEV_USER_ID}, clerk=${DEV_CLERK_USER_ID})`);
    } else {
      console.log(`✓ user ${DEV_EMAIL} already exists (id=${existingUser[0].id})`);
    }

    // Personal org.
    const existingOrg = await db.select().from(orgs).where(eq(orgs.clerkOrgId, DEV_CLERK_ORG_ID));
    if (existingOrg.length === 0) {
      await db.insert(orgs).values({
        id: DEV_ORG_ID,
        clerkOrgId: DEV_CLERK_ORG_ID,
        name: "Dev Org (personal)",
        plan: "individual",
        isPersonal: true,
      });
      console.log(`✓ created personal org (id=${DEV_ORG_ID}, clerk=${DEV_CLERK_ORG_ID})`);
    } else {
      console.log(`✓ personal org already exists (id=${existingOrg[0].id})`);
    }

    // Workspace inside the org.
    const existingWs = await db.select().from(workspaces).where(eq(workspaces.id, DEV_WS_ID));
    if (existingWs.length === 0) {
      await db.insert(workspaces).values({
        id: DEV_WS_ID,
        name: "Dev Workspace",
        description: "Seed workspace for local dev. Safe to delete or repopulate.",
        ownerId: DEV_USER_ID,
        orgId: DEV_ORG_ID,
      });
      console.log(`✓ created workspace "Dev Workspace" (id=${DEV_WS_ID}) in org ${DEV_ORG_ID}`);
    } else {
      console.log(`✓ workspace "Dev Workspace" already exists (id=${DEV_WS_ID})`);
    }

    // Membership — explicit target on the composite PK so re-runs
    // are a clean no-op (see Sprint 6 flag on Drizzle's default).
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: DEV_WS_ID, userId: DEV_USER_ID, role: "owner" })
      .onConflictDoNothing({
        target: [workspaceMembers.workspaceId, workspaceMembers.userId],
      });
    console.log(`✓ membership: ${DEV_USER_ID} is owner of ${DEV_WS_ID}`);

    // Empty canvas row.
    await db
      .insert(canvasStates)
      .values({
        workspaceId: DEV_WS_ID,
        userId: DEV_USER_ID,
        blocks: [],
        connections: [],
        viewport: { zoom: 1, panX: 0, panY: 0 },
        version: 1,
        updatedBy: DEV_USER_ID,
      })
      .onConflictDoNothing();
    console.log(`✓ canvas_states row present for workspace ${DEV_WS_ID}`);

    console.log("\nDev seed complete.");
    console.log(`   User id:      ${DEV_USER_ID}`);
    console.log(`   Clerk user:   ${DEV_CLERK_USER_ID}`);
    console.log(`   Org id:       ${DEV_ORG_ID}`);
    console.log(`   Clerk org:    ${DEV_CLERK_ORG_ID}`);
    console.log(`   Workspace id: ${DEV_WS_ID}`);
    console.log(`\n   Test auth via: curl -H "x-test-user-id: ${DEV_USER_ID}" ...`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("seed-dev failed:", err);
  process.exit(1);
});
