import type { FastifyRequest } from "fastify";

/**
 * CORS headers for a HIJACKED Server-Sent-Events response.
 *
 * `reply.hijack()` + `reply.raw.writeHead(...)` write straight to the
 * socket and bypass Fastify's reply lifecycle — including the
 * `@fastify/cors` hook that normally injects
 * `Access-Control-Allow-Origin`. So a hijacked `text/event-stream`
 * response ships WITHOUT any CORS header unless the route sets it by
 * hand. A cross-origin browser then blocks the response and the
 * client's `fetch()` rejects with a bare `TypeError: Failed to fetch`
 * — even though the server streamed (and persisted) a clean 200. The
 * run looks "succeeded" in the DB / History but the UI shows
 * "Failed to fetch", which is exactly how the Expert-run SSE silently
 * broke: `run-executor.ts` copy-drifted from the orchestrator /
 * skill-runs streams and omitted these headers.
 *
 * Every hijacked SSE route MUST spread this into its `writeHead` so the
 * pattern can't be forgotten again:
 *
 *   reply.raw.writeHead(200, {
 *     "Content-Type": "text/event-stream",
 *     "Cache-Control": "no-cache",
 *     Connection: "keep-alive",
 *     ...sseCorsHeaders(request),
 *   });
 *   reply.hijack();
 *
 * The allowed origins come from `CORS_ORIGIN` (comma-separated, same
 * env the global CORS plugin reads). We echo the request's `Origin`
 * when it's on the allowlist, else fall back to the first configured
 * origin — identical resolution to the global plugin so a hijacked
 * stream behaves like every other route.
 */
export function sseCorsHeaders(request: FastifyRequest): Record<string, string> {
  const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:3000")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  const reqOrigin = (request.headers?.origin as string | undefined) || "";
  const sseOrigin = allowedOrigins.includes(reqOrigin) ? reqOrigin : allowedOrigins[0];
  return {
    "Access-Control-Allow-Origin": sseOrigin,
    "Access-Control-Allow-Credentials": "true",
  };
}
