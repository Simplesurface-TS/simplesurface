/**
 * Spend tile — GCP cost from the BigQuery billing export.
 *
 * Queries the Standard usage-cost export table
 * (`<dataset>.gcp_billing_export_v1_<billing-account>`) for net daily cost
 * by service over a window, plus a simple monthly run-rate projection.
 * "Net" = cost + credits (credits are stored as negative amounts), the
 * real number the founder pays.
 *
 * Auth: the API service account's ADC token (granted bigquery.jobUser +
 * bigquery.dataViewer). fetch + token are injectable for offline tests.
 *
 * Honest "not yet" handling: the export takes up to ~24h to first populate
 * (and the table doesn't exist until then). A missing table or zero rows
 * returns `{ available: false, reason }` so the tile shows "awaiting export
 * data" rather than a fake $0.00.
 */

import { GoogleAuth } from "google-auth-library";

const GCP_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const DEFAULT_TIMEOUT_MS = 12000;

let cachedAuth: GoogleAuth | null = null;
function gcpAuth(): GoogleAuth {
  cachedAuth ??= new GoogleAuth({ scopes: [GCP_SCOPE] });
  return cachedAuth;
}

export type GcpTokenFn = () => Promise<string | null | undefined>;
export type FetchImpl = typeof fetch;

export interface SpendDeps {
  fetchImpl?: FetchImpl;
  gcpToken?: GcpTokenFn;
}

export interface SpendConfig {
  project: string;
  dataset: string;
  table: string;
  days: number;
  timeoutMs?: number;
}

export interface ServiceCost {
  service: string;
  cost: number;
}
export interface SpendDay {
  date: string;
  cost: number;
}
export type SpendReport =
  | {
      available: true;
      currency: string;
      totalCost: number;
      projectedMonthlyCost: number | null;
      byService: ServiceCost[];
      dailySeries: SpendDay[];
    }
  | { available: false; reason: string };

// Identifier guard for env-supplied dataset/table names. The bearer scope on
// the API SA is bigquery.dataViewer + jobUser only — but we still don't want
// a hostile env var to break out of the backticks in the FROM clause.
const BQ_IDENT = /^[A-Za-z0-9_]+$/;

interface BqCell {
  v?: unknown;
}
interface BqRow {
  f?: BqCell[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Query the billing export. Returns a fully-aggregated report, or
 * `{ available: false }` when the export isn't populated yet / on error.
 */
export async function queryBillingSpend(
  config: SpendConfig,
  deps: SpendDeps = {}
): Promise<SpendReport> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const tokenFn = deps.gcpToken ?? (() => gcpAuth().getAccessToken());
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let token: string | null | undefined;
  try {
    token = await tokenFn();
  } catch {
    token = null;
  }
  if (!token) return { available: false, reason: "no_gcp_token" };

  if (!BQ_IDENT.test(config.dataset) || !BQ_IDENT.test(config.table)) {
    return { available: false, reason: "bad_bq_identifier" };
  }

  // `days` is a validated integer and dataset/table are identifier-checked
  // above — safe to interpolate. Net cost folds the negative `credits` in.
  const fqTable = `\`${config.project}.${config.dataset}.${config.table}\``;
  const query = `
    SELECT
      FORMAT_TIMESTAMP('%Y-%m-%d', usage_start_time) AS date,
      service.description AS service,
      SUM(cost + IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)) AS net_cost,
      ANY_VALUE(currency) AS currency
    FROM ${fqTable}
    WHERE usage_start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL ${config.days} DAY)
    GROUP BY date, service
  `;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let json: { rows?: BqRow[]; schema?: { fields?: { name?: string }[] }; jobComplete?: boolean };
  try {
    const res = await fetchImpl(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${config.project}/queries`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query, useLegacySql: false, timeoutMs }),
        signal: ctrl.signal,
      }
    );
    if (!res.ok) {
      // BQ error messages don't carry the bearer token, so surfacing the
      // message is safe — and lets us classify "table not found" (awaiting).
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      const msg = body?.error?.message ?? `http_${res.status}`;
      return {
        available: false,
        reason: /not found|was not found/i.test(msg) ? "awaiting_export" : msg,
      };
    }
    json = (await res.json()) as typeof json;
  } catch (e) {
    return { available: false, reason: e instanceof Error ? e.message : "query_error" };
  } finally {
    clearTimeout(timer);
  }

  // jobComplete:false means the synchronous query envelope timed out (results
  // would have to be fetched via jobs.getQueryResults). Distinct from an
  // empty / missing export — surface honestly rather than "awaiting export".
  if (json.jobComplete === false) return { available: false, reason: "query_timeout" };

  const rows = Array.isArray(json.rows) ? json.rows : [];
  if (rows.length === 0) return { available: false, reason: "awaiting_export" };

  // Columns are returned in SELECT order: date, service, net_cost, currency.
  const byDate = new Map<string, number>();
  const byService = new Map<string, number>();
  let total = 0;
  let currency = "USD";
  for (const row of rows) {
    const cells = row.f ?? [];
    const date = typeof cells[0]?.v === "string" ? cells[0].v : "";
    const service = typeof cells[1]?.v === "string" ? cells[1].v : "(unknown)";
    const cost = Number(cells[2]?.v ?? 0);
    if (typeof cells[3]?.v === "string" && cells[3].v) currency = cells[3].v;
    if (!Number.isFinite(cost)) continue;
    total += cost;
    byDate.set(date, (byDate.get(date) ?? 0) + cost);
    byService.set(service, (byService.get(service) ?? 0) + cost);
  }

  const dailySeries = [...byDate.entries()]
    .map(([date, cost]) => ({ date, cost: round2(cost) }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const serviceCosts = [...byService.entries()]
    .map(([service, cost]) => ({ service, cost: round2(cost) }))
    .sort((a, b) => b.cost - a.cost)
    .slice(0, 12);
  // Divide by distinct-dates-observed, not the window size: in the first few
  // days post-enablement the BQ export only contains 1–3 days of data, and
  // dividing 1 day's cost by a 7-day window understates by ~7×. We also hide
  // the projection entirely (`null` → UI omits it) until we have ≥3 days of
  // data — projecting a month from one day's spend is dishonest.
  const distinctDays = byDate.size;
  const projectedMonthlyCost = distinctDays >= 3 ? round2((total / distinctDays) * 30) : null;

  return {
    available: true,
    currency,
    totalCost: round2(total),
    projectedMonthlyCost,
    byService: serviceCosts,
    dailySeries,
  };
}
