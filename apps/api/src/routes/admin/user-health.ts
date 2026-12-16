/**
 * Admin user health & activity — Sprint 4 / item C (Admin.pdf Goal 1).
 *
 *   GET /admin/users/health?window=1h|24h|7d|30d|all|custom&fromIso=&toIso=
 *
 * Returns, for the selected time window:
 *   - totals: total/free/paid users, + activeUsers (distinct logins in
 *     the window — null when no login data exists yet, see below)
 *   - powerUsers: top 10 users ranked by combined activity (Moe runs +
 *     documents + logins) in the window, each metric broken out
 *   - otherUsers: aggregate stats for everyone outside the top 10
 *
 * Honesty (house style, matches the Spend tile's `available: false`
 * pattern): `loginEventsAvailable` is false until the FIRST row lands in
 * `user_login_events` (written by the Clerk `session.created` webhook
 * case — itself inert until the Clerk dashboard is configured to send
 * that event, see migration 0094). While false, `activeUsers` and every
 * per-user `logins` count are `null`, not 0 — the frontend must render
 * "awaiting data", never a fake zero.
 *
 * Plan vs purchased (plan-label-coherence fix): these are two orthogonal
 * facts, never collapsed into one label. `plan` is read straight off
 * `credit_accounts.plan` (defaults to 'trial' pre-purchase; LEFT JOINed
 * per user, since not every user has a provisioned account yet).
 * "Purchased" comes from `credit_accounts.hasPurchased` — the same
 * denormalized flag the trial-enforcement gate and ledger use (set on
 * first top-up or subscription, or by an admin comp grant standing in
 * for one) — NOT re-derived from a `payments` table lookup, so this
 * can't drift from what actually exempts the account from the trial
 * hard-stop.
 *
 * Small user count (pre-launch) — computing per-user counts for EVERY
 * user and ranking in JS is simpler and just as fast as a windowed SQL
 * TOP-N here; revisit if the user table crosses a few thousand rows.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import type { Database } from "../../db/index.js";

const WINDOW_KEYS = ["1h", "24h", "7d", "30d", "all", "custom"] as const;
type WindowKey = (typeof WINDOW_KEYS)[number];

const querySchema = z
  .object({
    window: z.enum(WINDOW_KEYS).optional().default("7d"),
    fromIso: z.string().datetime().optional(),
    toIso: z.string().datetime().optional(),
  })
  .refine((v) => v.window !== "custom" || (v.fromIso && v.toIso), {
    message: "custom window requires fromIso and toIso",
  });

/**
 * Window bounds as ISO-8601 STRINGS, not `Date` objects.
 *
 * These are bound as parameters into a raw `sql` template and cast with
 * `::timestamptz`. Passing a `Date` there makes the driver throw
 *   `The "string" argument must be of type string or an instance of Buffer
 *    or ArrayBuffer. Received an instance of Date`
 * which surfaced as a blanket 500 / `internal_error` on the admin Users
 * health panel for EVERY window except "all" (whose bounds are null, so
 * nothing gets bound). Postgres parses the ISO string into timestamptz
 * itself, so the cast does the work the driver won't.
 */
export function windowBounds(
  window: WindowKey,
  fromIso?: string,
  toIso?: string
): { since: string | null; until: string | null } {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 60 * 60 * 1000).toISOString();
  switch (window) {
    case "1h":
      return { since: hoursAgo(1), until: null };
    case "24h":
      return { since: hoursAgo(24), until: null };
    case "7d":
      return { since: hoursAgo(24 * 7), until: null };
    case "30d":
      return { since: hoursAgo(24 * 30), until: null };
    case "all":
      return { since: null, until: null };
    case "custom":
      return { since: new Date(fromIso!).toISOString(), until: new Date(toIso!).toISOString() };
  }
}

// `type` (not `interface`) — type aliases get an implicit index
// signature, satisfying drizzle's `execute<T extends Record<string,
// unknown>>` constraint; interfaces don't (see profitability.ts).
type PerUserRow = {
  id: string;
  email: string;
  name: string;
  plan: string;
  has_purchased: boolean;
  moe_runs: number;
  documents: number;
  logins: number;
  last_active_at: string | null;
};

const normalizeRows = <T>(rows: T[] | { rows: T[] }): T[] =>
  Array.isArray(rows) ? rows : rows.rows;

/**
 * One row per LIVE user (`deleted_at IS NULL`) in the activity window,
 * with `plan` + `has_purchased` LEFT JOINed from `credit_accounts`
 * (plan-label-coherence fix — see the module doc comment above for why
 * `has_purchased` is the canonical purchase signal, not a `payments`
 * re-derivation). Exported so the join + filter are proved against a
 * real Postgres in a DB-backed test, not just asserted by reading the
 * SQL.
 */
export async function fetchUserHealthPerUserRows(
  adminDb: Database,
  since: string | null,
  until: string | null
): Promise<PerUserRow[]> {
  const rows = await adminDb.execute<PerUserRow>(sql`
    SELECT
      u.id, u.email, u.name,
      COALESCE(ca.plan, 'payg')             AS plan,
      COALESCE(ca.has_purchased, false)      AS has_purchased,
      COALESCE(runs.cnt, 0)::int    AS moe_runs,
      COALESCE(docs.cnt, 0)::int    AS documents,
      COALESCE(logins.cnt, 0)::int  AS logins,
      GREATEST(runs.last, docs.last, logins.last) AS last_active_at
    FROM users u
    LEFT JOIN credit_accounts ca
      ON ca.owner_type = 'user' AND ca.owner_id = u.id
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS cnt, MAX(mr.started_at) AS last
      FROM moe_runs mr
      WHERE mr.user_id = u.id
        AND (${since}::timestamptz IS NULL OR mr.started_at >= ${since}::timestamptz)
        AND (${until}::timestamptz IS NULL OR mr.started_at <= ${until}::timestamptz)
    ) runs ON true
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS cnt, MAX(d.created_at) AS last
      FROM documents d
      WHERE d.uploaded_by = u.id AND d.deleted_at IS NULL
        AND (${since}::timestamptz IS NULL OR d.created_at >= ${since}::timestamptz)
        AND (${until}::timestamptz IS NULL OR d.created_at <= ${until}::timestamptz)
    ) docs ON true
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS cnt, MAX(l.occurred_at) AS last
      FROM user_login_events l
      WHERE l.user_id = u.id
        AND (${since}::timestamptz IS NULL OR l.occurred_at >= ${since}::timestamptz)
        AND (${until}::timestamptz IS NULL OR l.occurred_at <= ${until}::timestamptz)
    ) logins ON true
    WHERE u.deleted_at IS NULL
  `);
  return normalizeRows(rows);
}

export default async function adminUserHealthRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/users/health",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.users.health",
        getMetadata: (req) => ({ query: req.query }),
      }),
    },
    async (request, reply) => {
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_query", details: parsed.error.flatten() });
      }
      const { window, fromIso, toIso } = parsed.data;
      const { since, until } = windowBounds(window, fromIso, toIso);

      const [loginAvailableRows, perUser] = await Promise.all([
        fastify.adminDb.execute<{ exists: boolean }>(
          sql`SELECT EXISTS (SELECT 1 FROM user_login_events LIMIT 1) AS exists`
        ),
        fetchUserHealthPerUserRows(fastify.adminDb, since, until),
      ]);

      const loginEventsAvailable = normalizeRows(loginAvailableRows)[0]?.exists === true;

      const totalUsers = perUser.length;
      const paidUsers = perUser.filter((u) => u.has_purchased).length;
      const freeUsers = totalUsers - paidUsers;
      const activeUsers = loginEventsAvailable ? perUser.filter((u) => u.logins > 0).length : null;

      const ranked = [...perUser].sort((a, b) => {
        const scoreA = a.moe_runs + a.documents + a.logins;
        const scoreB = b.moe_runs + b.documents + b.logins;
        if (scoreB !== scoreA) return scoreB - scoreA;
        const lastA = a.last_active_at ? new Date(a.last_active_at).getTime() : 0;
        const lastB = b.last_active_at ? new Date(b.last_active_at).getTime() : 0;
        return lastB - lastA;
      });

      const top = ranked.slice(0, 10);
      const rest = ranked.slice(10);

      return reply.send({
        window: {
          key: window,
          // Already ISO strings — see windowBounds.
          sinceIso: since,
          untilIso: until,
        },
        loginEventsAvailable,
        totals: { totalUsers, freeUsers, paidUsers, activeUsers },
        powerUsers: top.map((u) => ({
          userId: u.id,
          email: u.email,
          name: u.name,
          plan: u.plan,
          isPaid: u.has_purchased,
          moeRuns: u.moe_runs,
          documents: u.documents,
          logins: loginEventsAvailable ? u.logins : null,
          lastActiveAt: u.last_active_at,
        })),
        otherUsers: {
          count: rest.length,
          moeRuns: rest.reduce((s, u) => s + u.moe_runs, 0),
          documents: rest.reduce((s, u) => s + u.documents, 0),
          logins: loginEventsAvailable ? rest.reduce((s, u) => s + u.logins, 0) : null,
        },
      });
    }
  );
}
