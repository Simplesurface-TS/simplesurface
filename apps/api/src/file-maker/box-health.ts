/**
 * Whether the Cloud Run file box answers, so Excel is offered and started only while it does (launch audit blocker 5).
 *
 * With FILE_BOX_URL set but no box behind it (not deployed yet, deleted, down), Moe would offer Excel and every job
 * would read its material and then fail. Instead the box's formats count as made on this server only while the last
 * check said the box answered: `GET /health` with the API's ID token (the box serves it without using up its one
 * request; only a POST does). The answer is cached and refreshed in the background, so no request ever waits on it:
 * a fresh "up" lasts OK_TTL_MS, a "down" DOWN_TTL_MS.
 *
 * Local docker and "no box" need no check (boxKind decides those as before).
 */
import { boxAuthHeaders, boxKind, type BoxKind } from "./box.js";

export const OK_TTL_MS = 120_000;
export const DOWN_TTL_MS = 30_000;
const PROBE_TIMEOUT_MS = 8_000;

type Health = { url: string; ok: boolean; at: number };
let health: Health | null = null;
let probing: Promise<boolean> | null = null;

const boxUrl = (env: NodeJS.ProcessEnv) => (env.FILE_BOX_URL ?? "").trim();

/** Records what a check found (tests set it directly). */
export function noteBoxHealth(url: string, ok: boolean, at: number = Date.now()): void {
  health = { url, ok, at };
}

/**
 * The file box as the bench record keeps it for one turn: kind, whether formats that need the box can run, and the
 * last health check (Cloud Run). Uses the same availability answer as makerFormats / make_file.
 */
export type BoxHealthFact = {
  kind: BoxKind;
  available: boolean;
  checkedAt: string | null;
  ok: boolean | null;
};

export function boxHealthFact(env: NodeJS.ProcessEnv = process.env): BoxHealthFact {
  const kind = boxKind(env);
  const available = boxAvailable(env);
  if (kind !== "cloud-run") {
    return { kind, available, checkedAt: null, ok: kind === "docker" ? true : false };
  }
  const url = boxUrl(env);
  const known = health && health.url === url ? health : null;
  return {
    kind,
    available,
    checkedAt: known ? new Date(known.at).toISOString() : null,
    ok: known ? known.ok : null,
  };
}

/**
 * One check: `GET <box>/health` with the API's ID token. True when it answers 2xx within the time limit.
 * Not `/healthz`: Cloud Run's front end reserves paths ending in "z" and answers them with its own 404, so a
 * `/healthz` probe never reaches the box and the box always reads as down (found 23 Oct 2026).
 */
export async function probeBox(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now
): Promise<boolean> {
  const url = boxUrl(env);
  let ok = false;
  try {
    const headers = await boxAuthHeaders(url, env, fetchImpl);
    const res = await fetchImpl(`${new URL(url).origin}/health`, {
      headers,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    ok = res.ok;
  } catch {
    ok = false;
  }
  noteBoxHealth(url, ok, now());
  return ok;
}

/**
 * Whether the box can take a file job now. Docker: yes. No box: no. Cloud Run: what the last check said (false until
 * one has said yes); a stale answer starts a background check and is used meanwhile.
 */
export function boxAvailable(
  env: NodeJS.ProcessEnv = process.env,
  opts: { fetchImpl?: typeof fetch; now?: () => number } = {}
): boolean {
  const kind = boxKind(env);
  if (kind === "none") return false;
  if (kind === "docker") return true;
  const url = boxUrl(env);
  const now = opts.now ?? Date.now;
  const known = health && health.url === url ? health : null;
  const fresh = known && now() - known.at < (known.ok ? OK_TTL_MS : DOWN_TTL_MS);
  if (!fresh && !probing) {
    probing = probeBox(env, opts.fetchImpl ?? fetch, now).finally(() => {
      probing = null;
    });
  }
  return !!known?.ok;
}

/** Starts the first check at boot, so the first Excel ask after a deploy finds an answer. No-op without a Cloud Run box. */
export function startBoxHealth(env: NodeJS.ProcessEnv = process.env): void {
  if (boxKind(env) === "cloud-run") boxAvailable(env);
}

/** Tests: forget every answer and any check in flight. */
export function resetBoxHealth(): void {
  health = null;
  probing = null;
}
