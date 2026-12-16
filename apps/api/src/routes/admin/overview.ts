/**
 * Admin "Today" endpoint: the numbers on /admin.
 *
 *   GET /admin/overview?days=N   one round-trip for the whole page
 *
 * Sources (the real ones; `skill_runs` has not been written since the skill system was retired):
 *   - `moe_runs`: chats, active people and failed chats. A chat counts in the window when its last message is in
 *     it (`last_message_at`), so a long chat started earlier still counts. It has no `org_id`: the organization is
 *     reached through `workspaces`.
 *   - `metered_usage_events`: money. `provider_cost_usd` is what we pay for AI; `customer_cost_usd` is what the
 *     customer is charged for it (already 0 on free and failed events). The organization is the event's own
 *     `org_id`, else its workspace's.
 *   - `payments` (status 'failed'), `file_jobs` (kind 'job', status 'failed') and the team spend line
 *     (lib/team-spend-alert.ts, recomputed here with `dryRun`) feed the "Needs you" strip.
 *   - "How it's used" (fetchUsage): `users` (sign-ups), `moe_messages` (first questions), `file_jobs` (files made) and
 *     `payments` (money added). Nobody is left out: our own and admin accounts count like everyone else's, as on the
 *     rest of this page.
 *
 * Window: `?days=N` (1..90, default 30), counted in whole UTC days ending today, so the totals and the daily line
 * cover the same days. The team spend line is always "today since 00:00 UTC" (that is what the alert itself checks).
 *
 * Gated by `requirePlatformAdmin`. Reads use `fastify.adminDb` (BYPASSRLS): a platform-wide rollup has no
 * per-request org scope.
 */

import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { checkTeamDailySpend } from "../../lib/team-spend-alert.js";
import { usdInrRate } from "./payments.js";
import type { Database } from "../../db/index.js";

const overviewQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
});

interface OverviewCounts {
  orgs: number;
  users: number;
  workspaces: number;
  activeUsers: number;
}

interface OverviewTotals {
  chats: number;
  aiCostUsd: number;
  chargedUsd: number;
}

interface DailyPoint {
  date: string; // YYYY-MM-DD UTC
  aiCostUsd: number;
}

interface TopOrgRow {
  orgId: string;
  name: string;
  isPersonal: boolean;
  chats: number;
  aiCostUsd: number;
  chargedUsd: number;
}

interface TopUserRow {
  userId: string;
  email: string;
  name: string;
  chats: number;
  aiCostUsd: number;
  chargedUsd: number;
}

interface NeedsYou {
  failedChats: { errored: number; stopped: number; latestRunId: string | null };
  failedPayments: { count: number };
  failedFileBuilds: { count: number; latestChatId: string | null };
  /** Feedback nobody has answered or closed yet, whenever it came. */
  newFeedback: { count: number };
  spendAlerts: { lineUsd: number; day: string; over: Array<{ userId: string; usd: number }> };
}

interface UsageDay {
  date: string; // YYYY-MM-DD UTC
  signups: number;
  filesMade: number;
  topUps: number;
}

interface Usage {
  /** New accounts created in the window. */
  signups: number;
  /** Of those, how many sent Moe at least one question of their own. */
  signupsAsked: number;
  /** Of those, how many saved a change of their own to a document / downloaded a file (users.first_*_at, 0150). */
  signupsEdited: number;
  signupsExported: number;
  /** Files finished in the window, and how many of each format ("docx" | "pptx" | "xlsx" | "pdf"), most first. */
  filesMade: number;
  filesByFormat: Array<{ format: string; count: number }>;
  /** Paid top-ups in the window and their dollar total (rupee ones at `usdInrRate`, as /admin/payments). */
  topUps: number;
  topUpsUsd: number;
  rupeeTopUps: number;
  usdInrRate: number;
  daily: UsageDay[];
}

/** 00:00 UTC on the first day of an N-day window that ends today. */
function windowStart(days: number): SQL {
  return sql`(((NOW() AT TIME ZONE 'UTC')::date - (${days}::int - 1))::timestamp AT TIME ZONE 'UTC')`;
}

/**
 * Platform counts. `users` filters `deleted_at IS NULL` (a tombstoned user is not a live user), like `orgs` and
 * GET /admin/users; proved in plan-label-coherence-db.test.ts. Active people = anyone with a chat message in the
 * window.
 */
export async function fetchOverviewCounts(
  adminDb: Database,
  days: number
): Promise<OverviewCounts> {
  const row = unwrapRows<{
    orgs: string;
    users: string;
    workspaces: string;
    active_users: string;
  }>(
    await adminDb.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM orgs WHERE deleted_at IS NULL)::bigint  AS orgs,
        (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL)::bigint AS users,
        (SELECT COUNT(*) FROM workspaces)::bigint                     AS workspaces,
        (
          SELECT COUNT(DISTINCT user_id)
          FROM moe_runs
          WHERE last_message_at >= ${windowStart(days)}
        )::bigint AS active_users
    `)
  )[0];
  return {
    orgs: Number(row?.orgs ?? 0),
    users: Number(row?.users ?? 0),
    workspaces: Number(row?.workspaces ?? 0),
    activeUsers: Number(row?.active_users ?? 0),
  };
}

/** Chats in the window, and what the AI cost us and what customers were charged for it. */
export async function fetchOverviewTotals(
  adminDb: Database,
  days: number
): Promise<OverviewTotals> {
  const row = unwrapRows<{ chats: string; ai_cost_usd: string; charged_usd: string }>(
    await adminDb.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM moe_runs WHERE last_message_at >= ${windowStart(days)})::bigint AS chats,
        COALESCE(SUM(m.provider_cost_usd), 0)::numeric AS ai_cost_usd,
        COALESCE(SUM(m.customer_cost_usd), 0)::numeric AS charged_usd
      FROM metered_usage_events m
      WHERE m.created_at >= ${windowStart(days)}
    `)
  )[0];
  return {
    chats: Number(row?.chats ?? 0),
    aiCostUsd: Number(row?.ai_cost_usd ?? 0),
    chargedUsd: Number(row?.charged_usd ?? 0),
  };
}

/** AI cost per UTC day, oldest first, one point for every day in the window (0 on a quiet day). */
export async function fetchDailyAiCost(adminDb: Database, days: number): Promise<DailyPoint[]> {
  const rows = unwrapRows<{ date: string; ai_cost_usd: string }>(
    await adminDb.execute(sql`
      WITH d AS (
        SELECT generate_series(
          (NOW() AT TIME ZONE 'UTC')::date - (${days}::int - 1),
          (NOW() AT TIME ZONE 'UTC')::date,
          interval '1 day'
        )::date AS day
      )
      SELECT
        to_char(d.day, 'YYYY-MM-DD')                   AS date,
        COALESCE(SUM(m.provider_cost_usd), 0)::numeric AS ai_cost_usd
      FROM d
      LEFT JOIN metered_usage_events m
        ON m.created_at >= (d.day::timestamp AT TIME ZONE 'UTC')
       AND m.created_at <  ((d.day + 1)::timestamp AT TIME ZONE 'UTC')
      GROUP BY d.day
      ORDER BY d.day ASC
    `)
  );
  return rows.map((r) => ({ date: r.date, aiCostUsd: Number(r.ai_cost_usd) }));
}

/**
 * Top 10 organizations by AI cost. Cost: the event's `org_id`, else its workspace's. Chats: `moe_runs` has no
 * `org_id`, so through `workspaces`. An organization with chats but no cost still shows.
 */
export async function fetchTopOrgs(adminDb: Database, days: number): Promise<TopOrgRow[]> {
  const rows = unwrapRows<{
    org_id: string;
    name: string;
    is_personal: boolean;
    chats: string;
    ai_cost_usd: string;
    charged_usd: string;
  }>(
    await adminDb.execute(sql`
      WITH cost AS (
        SELECT
          COALESCE(m.org_id, w.org_id)                   AS org_id,
          COALESCE(SUM(m.provider_cost_usd), 0)::numeric AS ai_cost_usd,
          COALESCE(SUM(m.customer_cost_usd), 0)::numeric AS charged_usd
        FROM metered_usage_events m
        LEFT JOIN workspaces w ON w.id = m.workspace_id
        WHERE m.created_at >= ${windowStart(days)}
        GROUP BY 1
      ),
      chats AS (
        SELECT w.org_id, COUNT(*)::bigint AS chats
        FROM moe_runs r
        JOIN workspaces w ON w.id = r.workspace_id
        WHERE r.last_message_at >= ${windowStart(days)}
        GROUP BY w.org_id
      )
      SELECT
        o.id                           AS org_id,
        o.name                         AS name,
        o.is_personal                  AS is_personal,
        COALESCE(c.chats, 0)           AS chats,
        COALESCE(cost.ai_cost_usd, 0)  AS ai_cost_usd,
        COALESCE(cost.charged_usd, 0)  AS charged_usd
      FROM orgs o
      LEFT JOIN cost    ON cost.org_id = o.id
      LEFT JOIN chats c ON c.org_id = o.id
      WHERE o.deleted_at IS NULL
        AND (cost.org_id IS NOT NULL OR c.org_id IS NOT NULL)
      ORDER BY ai_cost_usd DESC, chats DESC, o.name ASC
      LIMIT 10
    `)
  );
  return rows.map((r) => ({
    orgId: r.org_id,
    name: r.name,
    isPersonal: r.is_personal,
    chats: Number(r.chats),
    aiCostUsd: Number(r.ai_cost_usd),
    chargedUsd: Number(r.charged_usd),
  }));
}

/** Top 10 people by AI cost, with their chats in the window. A person with chats but no cost still shows. */
export async function fetchTopUsers(adminDb: Database, days: number): Promise<TopUserRow[]> {
  const rows = unwrapRows<{
    user_id: string;
    email: string;
    name: string;
    chats: string;
    ai_cost_usd: string;
    charged_usd: string;
  }>(
    await adminDb.execute(sql`
      WITH cost AS (
        SELECT
          m.user_id,
          COALESCE(SUM(m.provider_cost_usd), 0)::numeric AS ai_cost_usd,
          COALESCE(SUM(m.customer_cost_usd), 0)::numeric AS charged_usd
        FROM metered_usage_events m
        WHERE m.created_at >= ${windowStart(days)}
          AND m.user_id IS NOT NULL
        GROUP BY m.user_id
      ),
      chats AS (
        SELECT r.user_id, COUNT(*)::bigint AS chats
        FROM moe_runs r
        WHERE r.last_message_at >= ${windowStart(days)}
        GROUP BY r.user_id
      )
      SELECT
        u.id                           AS user_id,
        u.email                        AS email,
        u.name                         AS name,
        COALESCE(c.chats, 0)           AS chats,
        COALESCE(cost.ai_cost_usd, 0)  AS ai_cost_usd,
        COALESCE(cost.charged_usd, 0)  AS charged_usd
      FROM users u
      LEFT JOIN cost    ON cost.user_id = u.id
      LEFT JOIN chats c ON c.user_id = u.id
      WHERE cost.user_id IS NOT NULL OR c.user_id IS NOT NULL
      ORDER BY ai_cost_usd DESC, chats DESC, u.email ASC
      LIMIT 10
    `)
  );
  return rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    name: r.name,
    chats: Number(r.chats),
    aiCostUsd: Number(r.ai_cost_usd),
    chargedUsd: Number(r.charged_usd),
  }));
}

/**
 * What needs the founder: chats that ended in an error or were stopped, failed payments and failed file builds
 * in the window, feedback not yet answered, and team accounts over the daily spend line today.
 */
export async function fetchNeedsYou(adminDb: Database, days: number): Promise<NeedsYou> {
  const [chatRes, payRes, fileRes, feedbackRes, spend] = await Promise.all([
    adminDb.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE status = 'errored')::bigint AS errored,
        COUNT(*) FILTER (WHERE status = 'aborted')::bigint AS stopped,
        (array_agg(id ORDER BY last_message_at DESC))[1]   AS latest_run_id
      FROM moe_runs
      WHERE status IN ('errored', 'aborted')
        AND last_message_at >= ${windowStart(days)}
    `),
    adminDb.execute(sql`
      SELECT COUNT(*)::bigint AS count
      FROM payments
      WHERE status = 'failed'
        AND created_at >= ${windowStart(days)}
    `),
    adminDb.execute(sql`
      SELECT
        COUNT(*)::bigint                                   AS count,
        (array_agg(thread_id ORDER BY created_at DESC))[1] AS latest_chat_id
      FROM file_jobs
      WHERE kind = 'job'
        AND status = 'failed'
        AND created_at >= ${windowStart(days)}
    `),
    adminDb.execute(sql`SELECT COUNT(*)::bigint AS count FROM feedback WHERE status = 'new'`),
    checkTeamDailySpend(adminDb, { dryRun: true }),
  ]);
  const chats = unwrapRows<{ errored: string; stopped: string; latest_run_id: string | null }>(
    chatRes
  )[0];
  const pay = unwrapRows<{ count: string }>(payRes)[0];
  const files = unwrapRows<{ count: string; latest_chat_id: string | null }>(fileRes)[0];
  const newFeedback = unwrapRows<{ count: string }>(feedbackRes)[0];
  return {
    failedChats: {
      errored: Number(chats?.errored ?? 0),
      stopped: Number(chats?.stopped ?? 0),
      latestRunId: chats?.latest_run_id ?? null,
    },
    failedPayments: { count: Number(pay?.count ?? 0) },
    failedFileBuilds: {
      count: Number(files?.count ?? 0),
      latestChatId: files?.latest_chat_id ?? null,
    },
    newFeedback: { count: Number(newFeedback?.count ?? 0) },
    spendAlerts: spend,
  };
}

/**
 * True when person `userId` sent Moe a question of their own (role 'user', in a chat they own that is not a
 * template copy) at or after `since`. Copied chats keep their messages' original times, so `since` = sign-up time
 * leaves them out.
 */
export function askedAQuestion(userId: SQL, since: SQL): SQL {
  return sql`EXISTS (SELECT 1 ${ownQuestions(userId, since)})`;
}

/** When that first question was sent (the same rule as `askedAQuestion`), or NULL. For the cohort CSV. */
export function firstQuestionAt(userId: SQL, since: SQL): SQL {
  return sql`(SELECT MIN(mm.created_at) ${ownQuestions(userId, since)})`;
}

function ownQuestions(userId: SQL, since: SQL): SQL {
  return sql`
    FROM moe_runs r
    JOIN moe_messages mm ON mm.run_id = r.id
    WHERE r.user_id = ${userId}
      AND r.template_source_run_id IS NULL
      AND mm.role = 'user'
      AND mm.created_at >= ${since}`;
}

/**
 * How the product is used in the window, from our own tables:
 *   - Sign-ups: `users` created in the window. Every account counts, including any since deleted (a sign-up
 *     happened). `created_at` has no zone: it is written by now() in the session's zone, and `::timestamptz` reads
 *     it back in that same zone.
 *   - Edited / exported: of those, people with `users.first_edit_at` / `first_export_at` set (lib/user-firsts.ts).
 *   - Asked a first question: of those, people with a `moe_messages` row of role 'user' in a chat they own
 *     (`moe_runs.user_id`) written after they signed up. A chat copied into their workspace keeps its messages'
 *     original times (lib/workspace-template-clone.ts), and a marked template copy is skipped by
 *     `template_source_run_id`, so a copied question never counts as theirs. A question later taken back by a rewind
 *     still counts (it was asked).
 *   - Files made: `file_jobs` of kind 'job' that ended 'done', by `finished_at`, split by `format`.
 *   - Money added: `payments` top-ups (kind 'topup') that reached 'paid', by `updated_at` (when the webhook marked them
 *     paid), exactly as /admin/payments counts them. Dollars as paid; rupee top-ups at the same disclosed rate that
 *     page uses (`usdInrRate`).
 * Plus a per-day count of sign-ups, files made and top-ups, one point for every day in the window.
 */
export async function fetchUsage(adminDb: Database, days: number): Promise<Usage> {
  const start = windowStart(days);
  const [totalsRes, formatRes, dailyRes] = await Promise.all([
    adminDb.execute(sql`
      WITH s AS (
        SELECT u.id, u.created_at::timestamptz AS joined_at, u.first_edit_at, u.first_export_at
        FROM users u
        WHERE u.created_at::timestamptz >= ${start}
      ),
      p AS (
        SELECT
          COUNT(*)::bigint                                                        AS top_ups,
          COUNT(*) FILTER (WHERE currency = 'INR')::bigint                        AS rupee_top_ups,
          COALESCE(SUM(amount_minor) FILTER (WHERE currency = 'USD'), 0)::bigint  AS usd_minor,
          COALESCE(SUM(amount_minor) FILTER (WHERE currency = 'INR'), 0)::bigint  AS inr_minor
        FROM payments
        WHERE status = 'paid'
          AND kind = 'topup'
          AND updated_at >= ${start}
      )
      SELECT
        (SELECT COUNT(*) FROM s)::bigint AS signups,
        (
          SELECT COUNT(*)
          FROM s
          WHERE ${askedAQuestion(sql`s.id`, sql`s.joined_at`)}
        )::bigint AS signups_asked,
        (SELECT COUNT(*) FROM s WHERE s.first_edit_at IS NOT NULL)::bigint AS signups_edited,
        (SELECT COUNT(*) FROM s WHERE s.first_export_at IS NOT NULL)::bigint AS signups_exported,
        p.top_ups, p.rupee_top_ups, p.usd_minor, p.inr_minor
      FROM p
    `),
    adminDb.execute(sql`
      SELECT format, COUNT(*)::bigint AS count
      FROM file_jobs
      WHERE kind = 'job'
        AND status = 'done'
        AND finished_at >= ${start}
      GROUP BY format
      ORDER BY count DESC, format ASC
    `),
    adminDb.execute(sql`
      WITH d AS (
        SELECT
          day,
          (day::timestamp AT TIME ZONE 'UTC')       AS day_start,
          ((day + 1)::timestamp AT TIME ZONE 'UTC') AS day_end
        FROM (
          SELECT generate_series(
            (NOW() AT TIME ZONE 'UTC')::date - (${days}::int - 1),
            (NOW() AT TIME ZONE 'UTC')::date,
            interval '1 day'
          )::date AS day
        ) g
      )
      SELECT
        to_char(d.day, 'YYYY-MM-DD') AS date,
        (
          SELECT COUNT(*) FROM users u
          WHERE u.created_at::timestamptz >= d.day_start
            AND u.created_at::timestamptz <  d.day_end
        )::bigint AS signups,
        (
          SELECT COUNT(*) FROM file_jobs f
          WHERE f.kind = 'job' AND f.status = 'done'
            AND f.finished_at >= d.day_start AND f.finished_at < d.day_end
        )::bigint AS files_made,
        (
          SELECT COUNT(*) FROM payments pm
          WHERE pm.status = 'paid' AND pm.kind = 'topup'
            AND pm.updated_at >= d.day_start AND pm.updated_at < d.day_end
        )::bigint AS top_ups
      FROM d
      ORDER BY d.day ASC
    `),
  ]);
  const t = unwrapRows<{
    signups: string;
    signups_asked: string;
    signups_edited: string;
    signups_exported: string;
    top_ups: string;
    rupee_top_ups: string;
    usd_minor: string;
    inr_minor: string;
  }>(totalsRes)[0];
  const rate = usdInrRate();
  const usd = Number(t?.usd_minor ?? 0) / 100 + Number(t?.inr_minor ?? 0) / 100 / rate;
  const formats = unwrapRows<{ format: string; count: string }>(formatRes).map((r) => ({
    format: r.format,
    count: Number(r.count),
  }));
  return {
    signups: Number(t?.signups ?? 0),
    signupsAsked: Number(t?.signups_asked ?? 0),
    signupsEdited: Number(t?.signups_edited ?? 0),
    signupsExported: Number(t?.signups_exported ?? 0),
    filesMade: formats.reduce((n, f) => n + f.count, 0),
    filesByFormat: formats,
    topUps: Number(t?.top_ups ?? 0),
    topUpsUsd: Math.round(usd * 100) / 100,
    rupeeTopUps: Number(t?.rupee_top_ups ?? 0),
    usdInrRate: rate,
    daily: unwrapRows<{ date: string; signups: string; files_made: string; top_ups: string }>(
      dailyRes
    ).map((r) => ({
      date: r.date,
      signups: Number(r.signups),
      filesMade: Number(r.files_made),
      topUps: Number(r.top_ups),
    })),
  };
}

export default async function adminOverviewRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/overview",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.overview.view",
        getMetadata: (req) => ({ days: (req.query as { days?: unknown })?.days ?? null }),
      }),
    },
    async (request, reply) => {
      const parsed = overviewQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_query" });
      }
      const { days } = parsed.data;
      const db = fastify.adminDb;

      const [counts, totals, dailySeries, topOrgs, topUsers, needsYou, usage] = await Promise.all([
        fetchOverviewCounts(db, days),
        fetchOverviewTotals(db, days),
        fetchDailyAiCost(db, days),
        fetchTopOrgs(db, days),
        fetchTopUsers(db, days),
        fetchNeedsYou(db, days),
        fetchUsage(db, days),
      ]);

      return { days, counts, totals, dailySeries, topOrgs, topUsers, needsYou, usage };
    }
  );
}

/* ── helpers ───────────────────────────────────────────────── */

/**
 * postgres-js returns `Result<T>` (array-like); newer drizzle wraps it in `.rows`. Normalise to a plain `T[]`.
 * Kept local so each admin route file stays self-contained (the tenants.ts / users.ts convention).
 */
function unwrapRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}
