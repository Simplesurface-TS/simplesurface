/**
 * Langfuse as the Moe bench's trace viewer (docs/observability.md).
 *
 * Langfuse is one OpenTelemetry backend among any: we send it plain OTLP/HTTP spans and nothing else (no SDK). Only the
 * Moe bench's turns go there (lib/telemetry/moe-spans.ts builds them from the turn record, for bench workspaces only);
 * the process-wide pipeline in telemetry.ts does not send to Langfuse, so no request of a real user's ever does.
 *
 * Env (all three, or Langfuse is off and nothing is sent):
 *   - LANGFUSE_HOST       — base URL (https://cloud.langfuse.com is the EU cloud; a self-host's own URL);
 *   - LANGFUSE_PUBLIC_KEY — pk-lf-... (the project's API key, public half);
 *   - LANGFUSE_SECRET_KEY — sk-lf-... (the secret half).
 *
 * Wire shape: OTLP/HTTP to `<host>/api/public/otel/v1/traces`, HTTP Basic auth (publicKey:secretKey), and
 * `x-langfuse-ingestion-version: 4`, without which Langfuse may show the data up to 10 minutes late
 * (https://langfuse.com/integrations/native/opentelemetry).
 */

import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";

export type LangfuseConfig = { host: string; publicKey: string; secretKey: string };
type Env = Record<string, string | undefined>;

let warnedPartial = false;

/** Langfuse's settings, or null when any of the three is missing (a partial set warns once). Read at call time. */
export function langfuseConfig(env: Env = process.env): LangfuseConfig | null {
  const host = env.LANGFUSE_HOST?.trim().replace(/\/+$/, "") ?? "";
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim() ?? "";
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim() ?? "";
  if (!host || !publicKey || !secretKey) {
    if ((host || publicKey || secretKey) && !warnedPartial) {
      warnedPartial = true;
      console.warn(
        "[langfuse] partial config — all of LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY must be set"
      );
    }
    return null;
  }
  return { host, publicKey, secretKey };
}

const basicAuth = (cfg: LangfuseConfig): string =>
  `Basic ${Buffer.from(`${cfg.publicKey}:${cfg.secretKey}`).toString("base64")}`;

/** Where and how spans are posted: the OTLP traces URL and its headers (auth and the ingestion version). */
export function langfuseOtlpOptions(cfg: LangfuseConfig): {
  url: string;
  headers: Record<string, string>;
} {
  return {
    url: `${cfg.host}/api/public/otel/v1/traces`,
    headers: { Authorization: basicAuth(cfg), "x-langfuse-ingestion-version": "4" },
  };
}

/** The OTLP exporter for Langfuse, or null when it is not configured. */
export function buildLangfuseExporter(env: Env = process.env): OTLPTraceExporter | null {
  const cfg = langfuseConfig(env);
  return cfg ? new OTLPTraceExporter(langfuseOtlpOptions(cfg)) : null;
}

/** How long the project lookup may take before the link is left out. */
const LOOKUP_TIMEOUT_MS = 2_000;
/** A failed lookup is tried again after this long (a success is kept for the life of the process). */
const RETRY_AFTER_MS = 5 * 60_000;

let cachedBase: { key: string; base: string } | null = null;
let failedAt: { key: string; at: number } | null = null;

/**
 * The start of a trace's web address in Langfuse (`<host>/project/<projectId>/traces/`; the trace id goes on the end),
 * or null when Langfuse is not configured or its project cannot be read. The project is the one the API keys belong
 * to (`GET <host>/api/public/projects`, Basic auth). Never carries a key.
 */
export async function langfuseTraceUrlBase(
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now
): Promise<string | null> {
  const cfg = langfuseConfig(env);
  if (!cfg) return null;
  const key = `${cfg.host}|${cfg.publicKey}`;
  if (cachedBase?.key === key) return cachedBase.base;
  if (failedAt?.key === key && now() - failedAt.at < RETRY_AFTER_MS) return null;
  try {
    const res = await fetchImpl(`${cfg.host}/api/public/projects`, {
      headers: { Authorization: basicAuth(cfg) },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const body = (await res.json()) as { data?: { id?: unknown }[] };
    const id = body.data?.[0]?.id;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("no project");
    const base = `${cfg.host}/project/${id}/traces/`;
    cachedBase = { key, base };
    failedAt = null;
    return base;
  } catch {
    failedAt = { key, at: now() };
    return null;
  }
}

/** Test-only: forgets the project lookup and the partial-config warning. */
export function _resetLangfuseForTests(): void {
  cachedBase = null;
  failedAt = null;
  warnedPartial = false;
}
