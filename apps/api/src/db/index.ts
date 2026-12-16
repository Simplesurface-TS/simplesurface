import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createIamTokenCache } from "./iam-token.js";
import * as schema from "./schema.js";

// Sprint 10.1 follow-up: strip `host` from the URL's query string.
//
// The runtime Cloud SQL URL is shaped
//   postgresql://<user>@localhost/blitz_staging?host=/cloudsql/<conn>
// Postgres.js v3.4 parses unknown query-string keys into
// `options.parameters` and sends each one to the server at connect
// time as a startup parameter (equivalent to `SET <name> = <value>`).
// Cloud SQL rejects the `host` name with
//   42704: unrecognized configuration parameter "host"
// once IAM auth succeeds (which is why the bug only surfaced after
// the IAM-token fix above — the empty-password FATAL used to cut
// the connection earlier). We strip the query param here and rely
// on the `host` OPTION (below) to point postgres.js at the Cloud
// Run unix socket.
function stripHostQueryParam(url: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete("host");
    // Use toString() rather than rebuilding from origin+pathname —
    // Node's URL treats `postgresql:` as a non-special scheme and
    // returns `"null"` for `origin`, which would corrupt the URL.
    // toString() serialises the full URL correctly.
    return u.toString();
  } catch {
    // URL constructor only rejects truly broken strings; if the env
    // var is malformed let the downstream postgres() call throw with
    // its own clearer diagnostic.
    return url;
  }
}

const connectionString = stripHostQueryParam(process.env.DATABASE_URL!);

// Cloud Run provides Cloud SQL sockets at /cloudsql/<connection-name>.
// The postgres.js driver accepts the socket path via the `host` option.
// A Cloud Run Job sets CLOUD_RUN_JOB (never K_SERVICE, which only a Cloud Run
// *service* sets) — the engine-runs job (apps/api/src/engine-runs/job.ts) needs
// the same Cloud SQL socket detection a service instance gets, or it falls
// through to a plain TCP connect and never finds /cloudsql/<connection-name>
// (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.5 finding (g)).
const isCloudRun = process.env.K_SERVICE !== undefined || process.env.CLOUD_RUN_JOB !== undefined;
const cloudSqlSocket = process.env.CLOUD_SQL_CONNECTION_NAME
  ? `/cloudsql/${process.env.CLOUD_SQL_CONNECTION_NAME}`
  : undefined;

// Sprint 10.1 fix: Cloud SQL IAM database authentication requires the
// client to pass an OAuth 2.0 access token AS the PostgreSQL password
// (see https://cloud.google.com/sql/docs/postgres/iam-logins#access-tokens).
// Before this fix, DATABASE_URL had no password, postgres-js sent the
// empty string, and Cloud SQL's pg_hba.conf rejected every runtime
// connection with "FATAL 28P01: empty password returned by client".
// The webhook handler + every DB-touching request was 500ing.
//
// postgres-js accepts `password` as an async function that's invoked
// at connection time, which lets us mint fresh access tokens without
// rotating the secret or recreating the pool. In-flight connections
// stay authenticated for their lifetime (pg_hba is only checked at
// connect time); only NEW connections ever call the callback.
//
// Sprint 16 Phase 2 D3 cycle 3 audit fix: the cache now trusts the
// auth library's server-reported `expiry_date` instead of hardcoding
// 55 minutes. The previous hardcode broke staging when access tokens
// came back with shorter-than-1h lifetimes — see iam-token.ts header.
//
// The token path is gated on isCloudRun so local dev (which uses a
// password-backed role via .env) is unaffected. `MIGRATIONS_DATABASE_URL`
// is password-based too (the `postgres` superuser) and therefore
// doesn't go through the IAM callback — migrations stay working.
const iamTokenCache = createIamTokenCache({
  onMint: ({ expiresAt, ttlMs }) => {
    // Structured one-liner to stdout so Cloud Logging captures actual
    // token lifetimes. The audit found we lacked this signal entirely;
    // this line is the canary for any future TTL surprise.
    console.log(
      JSON.stringify({
        msg: "cloud_sql_iam_token_minted",
        expiresAtIso: new Date(expiresAt).toISOString(),
        ttlMs,
      })
    );
  },
});

// Sprint 17.x (CTPO backend audit §7) — pool ceiling math.
//
// Cloud SQL tier `db-custom-1-3840` (1 vCPU, 3.75 GB) provides
// `max_connections ≈ 25 × memory_GB ≈ 94`. Cloud Run scales the API
// service to max=10 instances. Pre-17.x config (db max=10 + admin
// max=4 = 14 per instance × 10 instances = 140 worst-case
// connections) overshot the Cloud SQL ceiling — under burst load
// the autoscaler hits its instance ceiling AFTER PG starts refusing
// "remaining connection slots are reserved" errors, surfacing as
// intermittent 500s to users.
//
// Post-17.x: db max=5 + admin max=3 = 8 per instance × 10 instances
// = 80 worst-case. Leaves ~15% headroom (94 - 80) on the Cloud SQL
// allowance, plus we share with Cloud SQL's own bg processes
// (autovacuum, replication) and any concurrent migration-replay
// burst during a deploy. Per-request, postgres-js queues callers
// when the pool saturates (idle_timeout: 20s); latency degrades
// before requests start failing.
//
// PgBouncer comes when we cross > 2 instances steady-state OR move
// to a higher Cloud SQL tier. Not yet — this drop is the cheapest
// safety win.
const client = postgres(connectionString, {
  ...(isCloudRun && cloudSqlSocket ? { host: cloudSqlSocket } : {}),
  // Only apply the IAM token callback in Cloud Run. Local dev's
  // DATABASE_URL already carries a password.
  ...(isCloudRun ? { password: () => iamTokenCache.getToken() } : {}),
  idle_timeout: 20,
  max: 5,
});

export const db = drizzle(client, { schema });
export type Database = typeof db;

/**
 * Sprint 7.2: elevated DB handle used by routes that intentionally
 * bypass RLS. Three kinds of callers:
 *
 *   - /admin/* routes: app-level admin reads across all tenants
 *     (e.g. user list with workspace counts). Setting per-request
 *     session variables would scope the admin to their own org,
 *     which is the opposite of what these routes exist for.
 *   - OnlyOffice service endpoints (/onlyoffice-download,
 *     /onlyoffice-save): service-to-service calls from the
 *     DocumentServer gated by HMAC + JWT, not by a user session.
 *     There is no `userId`/`orgId` to plumb into `withRLS`.
 *   - Webhook org sync + the Clerk lazy org-upsert in the auth
 *     plugin: both run before any user session exists (webhooks are
 *     signature-authenticated; the auth hook has no RLS context
 *     yet), and `orgs` is FORCE-RLS'd since migration 0084 with no
 *     write policy for the runtime role. `users` remains RLS-free
 *     and its upserts stay on `fastify.db`.
 *
 * In dev + prod `adminDb` is the `MIGRATIONS_DATABASE_URL` (backed
 * by the `blitz_migrator` role with BYPASSRLS). If the env var is
 * missing we fall back to `DATABASE_URL` — a degraded CI path
 * where a single URL is provisioned and RLS isn't under test.
 *
 * Sprint 10.1 note: MIGRATIONS_DATABASE_URL is password-based
 * (backed by the `postgres` superuser in staging), so the IAM
 * token callback is NOT applied to the admin client. Only the
 * runtime client (above) needs the token.
 */
// Strip `?host=...` for the same reason as above. MIGRATIONS_DATABASE_URL
// also carries the Cloud SQL socket via the query param; postgres-js
// would forward it as a startup parameter and Cloud SQL would reject.
const adminConnectionString = stripHostQueryParam(
  process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL!
);
// Sprint 17.x (§7) — admin pool dropped from 4 → 3 as part of the
// same connection-ceiling math (see runtime `client` above for
// rationale). adminClient is used by webhooks + OnlyOffice service
// callbacks + admin routes + boot-time seeders; all are low-frequency
// short-lived operations. max=3 is generous for the workload while
// shaving 10 connections off the 10-instance worst case.
const adminClient = postgres(adminConnectionString, {
  ...(isCloudRun && cloudSqlSocket ? { host: cloudSqlSocket } : {}),
  idle_timeout: 20,
  max: 3,
});
export const adminDb = drizzle(adminClient, { schema });
