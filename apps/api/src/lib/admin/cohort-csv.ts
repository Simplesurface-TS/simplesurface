/**
 * The GTM cohort CSV (Admin → Users → Cohort CSV; GET /admin/users/cohort.csv in routes/admin/users.ts).
 *
 * One row per live account that joined in [from, to] (whole UTC days): whether Clerk has their email as verified,
 * where they came from, and their firsts — first Moe question (the Today page's `askedAQuestion` rule), first saved
 * edit and first export (users.first_edit_at / first_export_at, migration 0151, lib/user-firsts.ts).
 */
import { sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { firstQuestionAt } from "../../routes/admin/overview.js";

export const COHORT_COLUMNS = [
  "user_id",
  "email",
  "joined_at",
  "email_confirmed",
  "came_from",
  "first_question_at",
  "first_edit_at",
  "first_export_at",
] as const;

export type CohortRow = Record<(typeof COHORT_COLUMNS)[number], string | null>;

/** Accounts that joined between `from` and `to` (YYYY-MM-DD, both days included, UTC), oldest first. */
export async function fetchCohortRows(
  adminDb: Database,
  from: string,
  to: string
): Promise<CohortRow[]> {
  const res = await adminDb.execute(sql`
    WITH s AS (
      SELECT u.*, u.created_at::timestamptz AS joined
      FROM users u
      WHERE u.deleted_at IS NULL
        AND u.created_at::timestamptz >= (${from}::date::timestamp AT TIME ZONE 'UTC')
        AND u.created_at::timestamptz <  ((${to}::date + 1)::timestamp AT TIME ZONE 'UTC')
    )
    SELECT
      s.id::text                                                            AS user_id,
      s.email                                                               AS email,
      to_char(s.joined AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')      AS joined_at,
      CASE WHEN s.email_verified IS NULL THEN NULL
           WHEN s.email_verified THEN 'true' ELSE 'false' END               AS email_confirmed,
      COALESCE(s.came_from, 'direct')                                       AS came_from,
      to_char(${firstQuestionAt(sql`s.id`, sql`s.joined`)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                                                                            AS first_question_at,
      to_char(s.first_edit_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')   AS first_edit_at,
      to_char(s.first_export_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first_export_at
    FROM s
    ORDER BY s.joined ASC, s.id ASC
  `);
  if (Array.isArray(res)) return res as unknown as CohortRow[];
  return ((res as unknown as { rows?: CohortRow[] }).rows ?? []) as CohortRow[];
}

/**
 * One CSV cell: quoted when it holds a comma, quote or line break; a value a spreadsheet would run as a formula
 * (starting = + - @) gets a leading apostrophe. NULL is an empty cell.
 */
export function csvCell(value: string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCohortCsv(rows: readonly CohortRow[]): string {
  const lines = [COHORT_COLUMNS.join(",")];
  for (const row of rows) lines.push(COHORT_COLUMNS.map((c) => csvCell(row[c])).join(","));
  return lines.join("\r\n") + "\r\n";
}
