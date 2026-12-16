import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { adminDb, db, type Database } from "../db/index.js";
import { isUniqueViolation } from "../db/pg-error.js";
import { listOrgAdminNames } from "../lib/credits/org-billing.js";
import { provisionAccount } from "../lib/credits/provisioning.js";
import { dbTraceStore, type TraceStore } from "../moe-next/trace.js";
import { scopedRecords, type RecordStarter } from "../moe-next/scoped-record.js";
import { initFounderAlerts } from "../lib/founder-alerts.js";

declare module "fastify" {
  interface FastifyInstance {
    db: Database;
    /**
     * Sprint 7.2: elevated (BYPASSRLS) handle for routes that cannot
     * use `withRLS` because they have no per-request user/org context
     * — admin endpoints and HMAC-gated OnlyOffice service callbacks.
     * See `db/index.ts` for the full rationale. Every other tenant
     * route MUST go through `fastify.db` inside a `withRLS(...)`
     * block so the least-privilege runtime role applies policies.
     */
    adminDb: Database;
    /**
     * Lazily ensure the caller's PERSONAL credit account exists.
     *
     * Provisioning writes a `kind:'grant'` ledger row (the trial seed),
     * which the least-privilege runtime role CANNOT insert under RLS
     * (migration 0051 restricts it to debit/refund) — so this must run on
     * the BYPASSRLS handle. Encapsulating it as a decorator keeps that
     * handle OUT of tenant routes (the moe run-gate calls this, not
     * `fastify.adminDb`), so the BYPASSRLS guard stays tight.
     *
     * Idempotent + concurrency-safe: a unique-violation from a racing
     * create is swallowed. The caller re-resolves the account under RLS
     * afterwards; this returns nothing.
     */
    ensureUserBillingAccount(userId: string): Promise<void>;
    /**
     * Display names of a company org's admins (lib/credits/org-billing.ts), for the run gates' "ask your admin"
     * refusal. Reads other members' rows, so it runs on the BYPASSRLS handle; decorated here so the Moe routes
     * never reach for `adminDb` themselves. The org id comes from the verified JWT. Never throws: [] on failure
     * (the words then say "your company's admin").
     */
    orgAdminNames(orgId: string): Promise<string[]>;
    /**
     * Where the Moe bench's turn record is written (moe-next/trace.ts, on only with MOE_TRACE=1): `moe_run_steps`
     * through the BYPASSRLS handle, decorated here so the Moe routes never reach for `adminDb` themselves.
     */
    moeTraceStore: TraceStore;
    /**
     * The Moe bench's records written outside a turn (moe-next/scoped-record.ts: file jobs, offers, filings, next
     * questions and replies), through the BYPASSRLS handle like `moeTraceStore`, so the routes never reach for
     * `adminDb` themselves.
     */
    moeRecords: RecordStarter;
  }
}

export default fp(async function dbPlugin(fastify: FastifyInstance) {
  fastify.decorate("db", db);
  fastify.decorate("adminDb", adminDb);
  // Founder alerts (lib/founder-alerts.ts) read and write through the BYPASSRLS handle; wired once here.
  initFounderAlerts({ db: adminDb });
  fastify.decorate("moeTraceStore", dbTraceStore(adminDb));
  fastify.decorate("moeRecords", scopedRecords(adminDb, { log: fastify.log }));
  fastify.decorate("orgAdminNames", async (orgId: string): Promise<string[]> => {
    try {
      return await listOrgAdminNames(adminDb, orgId);
    } catch (err) {
      fastify.log.warn({ err, orgId }, "org admin names lookup failed");
      return [];
    }
  });
  fastify.decorate("ensureUserBillingAccount", async (userId: string): Promise<void> => {
    try {
      await provisionAccount(adminDb, { ownerType: "user", ownerId: userId });
    } catch (err) {
      // 23505 = unique violation: a concurrent request already created the
      // account — fine, the caller re-reads. Anything else is real.
      if (!isUniqueViolation(err)) {
        fastify.log.error({ err, userId }, "lazy credit-account provision failed");
      }
    }
  });
});
