/**
 * pnpm admin:grant <email>
 *
 * Sprint 19 (Admin role) PR 1 — the ONLY supported path for
 * granting Platform Owner privileges.
 *
 * Rationale (per the locked PR 1 architectural decision):
 *
 *   - Never expose admin promotion as a UI button. A misclick on a
 *     "Make admin" toggle would let any logged-in admin promote the
 *     wrong account in seconds; making promotion a CLI-only operation
 *     forces an out-of-band intent (open a terminal, run a command).
 *   - Refuses to run in CI (`process.env.CI` set). Removes the
 *     possibility of a malicious or accidental CI job running this
 *     script against a deployed DB.
 *   - Uses `adminDb` (BYPASSRLS) because `users` is RLS-free but the
 *     admin_audit_log INSERT path requires BYPASSRLS by design (see
 *     migration 0039 write-boundary rationale).
 *
 * Behaviour:
 *
 *   - Sets `users.role = 'admin'` AND `users.is_admin = true` so
 *     both the legacy + new admin signals match `requireAdmin()`'s
 *     OR check in lib/authz.ts.
 *   - Writes an audit row with `action = 'admin.grant.cli'`,
 *     `actor_role = 'platform'`, and `metadata` capturing the CLI
 *     host + invoking OS user — the paper trail for "who promoted
 *     whom from where".
 *   - The audit row's `actor_user_id` is the system-admin seed row
 *     (UUID `00000000-0000-0000-0000-0000000bbbbb` from migration
 *     0021). The CLI has no Clerk user to attribute the action to,
 *     and the FK on `actor_user_id` is NOT NULL — using the system
 *     admin row is the same shape the daily hard-delete-sweep cron
 *     uses for the same reason.
 *
 * Exit codes:
 *   0  success
 *   1  refused (CI), bad args, user not found, or any thrown error
 *
 * Example:
 *
 *   pnpm admin:grant you@example.com
 */

import "dotenv/config";
import os from "node:os";
import { eq } from "drizzle-orm";
import { adminDb } from "../src/db/index.js";
import { adminAuditLog, users } from "../src/db/schema.js";

const SYSTEM_ADMIN_USER_ID = "00000000-0000-0000-0000-0000000bbbbb";

async function main(): Promise<void> {
  // Refuse to run in CI. The admin-grant operation is intentionally
  // a human-driven action — no automation should perform it.
  if (process.env.CI) {
    console.error(
      "admin:grant refused — `CI` env var is set. This script is human-only by design (Sprint 19 PR 1 locked decision)."
    );
    process.exit(1);
  }

  const email = process.argv[2];
  if (!email || !email.includes("@")) {
    console.error("usage: pnpm admin:grant <email>");
    process.exit(1);
  }

  const normalisedEmail = email.trim().toLowerCase();

  // Look up the existing user. We REFUSE to create a row — admin
  // grants are a promotion of an existing analyst, not an account
  // bootstrap (Clerk owns sign-up). If the user hasn't logged in
  // yet, the operator can ask them to do so first.
  const rows = await adminDb
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      isAdmin: users.isAdmin,
    })
    .from(users)
    .where(eq(users.email, normalisedEmail))
    .limit(1);

  if (rows.length === 0) {
    console.error(
      `admin:grant: no users row for email=${normalisedEmail}. Ask them to log in to the app once (Clerk → first-touch lazy-upsert), then retry.`
    );
    process.exit(1);
  }

  const user = rows[0];
  const wasAlreadyAdmin = user.role === "admin" || user.isAdmin === true;

  await adminDb
    .update(users)
    .set({ role: "admin", isAdmin: true, updatedAt: new Date() })
    .where(eq(users.id, user.id));

  const metadata = {
    grantedVia: "cli",
    cliHost: os.hostname(),
    cliInvoker: os.userInfo().username,
    targetEmail: normalisedEmail,
    targetUserId: user.id,
    wasAlreadyAdmin,
  };

  // Cloud Logging line — structured so it joins the same
  // `admin_audit` filter as the runtime audit emits. Bypasses
  // pino (we're not in a Fastify request) but matches the shape
  // pino would write so Cloud Logging queries see one stream.
  console.log(
    JSON.stringify({
      msg: "admin_audit",
      action: "admin.grant.cli",
      actorUserId: SYSTEM_ADMIN_USER_ID,
      actorRole: "platform",
      targetType: "user",
      targetId: user.id,
      metadata,
    })
  );

  // DB row — the queryable audit index, same as the runtime path.
  await adminDb.insert(adminAuditLog).values({
    actorUserId: SYSTEM_ADMIN_USER_ID,
    actorRole: "platform",
    action: "admin.grant.cli",
    targetType: "user",
    targetId: user.id,
    metadata,
  });

  console.log(
    `admin:grant OK — ${normalisedEmail} (user id ${user.id}) is now Platform Owner${
      wasAlreadyAdmin ? " (was already admin — re-affirmed; audit row written)" : ""
    }.`
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("admin:grant failed:", err);
    process.exit(1);
  });
