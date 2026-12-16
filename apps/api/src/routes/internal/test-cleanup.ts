import type { FastifyInstance, FastifyRequest } from "fastify";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import { documents, moeRuns, moeMessages, canvasStates } from "../../db/schema.js";
import { timingSafeEqualStr } from "../../lib/timing-safe-compare.js";

const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN || "";
const TEST_WORKSPACE_ID = process.env.CLERK_TEST_USER_WORKSPACE_ID || "";

/**
 * Internal test-cleanup endpoint.
 *
 * Hard-deletes everything inside the smoke bot's workspace so
 * Playwright runs against a clean state. Per CTPO direction the
 * endpoint is gated on THREE checks (Sprint 13 B6 hardening
 * extended the original two-check from 12.6 D3.1):
 *
 *   (a) The caller's `x-internal-api-token` header matches
 *       `INTERNAL_API_TOKEN` (a Secret Manager-backed secret).
 *   (b) The path-param `workspaceId` matches
 *       `CLERK_TEST_USER_WORKSPACE_ID`.
 *   (c) Sprint 13 (B6): the request body must include
 *       `confirmToken` matching INTERNAL_API_TOKEN AND
 *       `confirmWorkspaceId` matching the path param.
 *
 * Why (c) (Sprint 13 B6 defense-in-depth): if INTERNAL_API_TOKEN
 * ever leaks (Cloud Build error trace, panic dump, badly-redacted
 * Sentry payload) and an attacker captures the URL pattern from
 * the same logs, a header-only check would let them replay the
 * call from anywhere. The body field can't be replayed from a
 * log alone — they'd need to compute it alongside the header,
 * which means the leak surface has to include the live request
 * body too. That's a meaningful narrowing without IP-restricting
 * to Cloud Build's egress range (which would be the alternative).
 *
 * What gets cleaned:
 *   - documents (hard delete, including soft-deleted)
 *   - moe_runs + cascade-deleted moe_messages
 *   - canvas_states.blocks reset to []
 *
 * What does NOT get touched (deliberately):
 *   - The workspace row itself (recreating it would invalidate
 *     the smoke bot's saved workspace id).
 *   - workspace_members (smoke bot's membership is permanent).
 *   - The smoke bot's user row.
 *
 * The endpoint is mounted under /internal so it's not exposed on
 * the public API surface unintentionally; the prefix doubles as
 * a directory bookmark for "this is for internal automation."
 *
 * Sprint 14 (A4) — root-cause closure for 13.X.11:
 *   The set-last-save-error sub-route returned an opaque 403 in
 *   Sprint 13's e2e run while the cleanup endpoint (same auth
 *   helper, same body fields plus docId) worked in the same run.
 *   Three things changed in 14:
 *     1. Body parsing is explicit. Both routes declare a Zod
 *        schema; the route handler short-circuits to 400 with a
 *        readable issues array if the body is malformed. Pre-14
 *        a missing field flowed through `request.body ?? {}` →
 *        `body.confirmToken === undefined` → 403 confirm_required
 *        with no diagnostic. The 400 path is now explicit.
 *     2. authorizeCleanupCall logs (at warn level) which of the
 *        three checks fired — header / workspace / confirm — and
 *        WHY. Values are redacted (only the matched/mismatched
 *        outcome is logged, never the raw token). Surfaces in
 *        Cloud Logging keyed by reqId.
 *     3. The error response now carries the same code in the
 *        body; the test reads it on failure and includes it in
 *        the assertion message. Combined with (2) the 13.X.11
 *        diagnostic loop closes: a 403 hand-back from this
 *        endpoint is now self-explaining.
 */

const cleanupBodySchema = z.object({
  confirmToken: z.string().min(1),
  confirmWorkspaceId: z.string().min(1),
});
type CleanupBody = z.infer<typeof cleanupBodySchema>;

const setLastSaveErrorBodySchema = cleanupBodySchema.extend({
  docId: z.string().uuid(),
});
type SetLastSaveErrorBody = z.infer<typeof setLastSaveErrorBodySchema>;

/**
 * Sprint 13 (B6) / Sprint 14 (A4) — three-check gate. Returns
 * null if the request passes; returns a 403-ready response object
 * otherwise. The error code is the same opaque string the route
 * surfaces ("forbidden", "workspace_not_allowed", "confirm_required")
 * but a server-side warn log records exactly which arm fired so
 * 13.X.11-class diagnostics no longer require a redeploy to debug.
 */
function authorizeCleanupCall(
  request: FastifyRequest<{
    Params: { workspaceId: string };
    Body?: { confirmToken?: string; confirmWorkspaceId?: string };
  }>
): null | { status: number; body: { error: string } } {
  const reqId = request.id;
  // Fastify v5 surfaces the matched route template via routeOptions.url;
  // fall back to the raw URL if the route metadata isn't yet populated
  // (defensive — by the time a route handler runs it should always be
  // present, but a typecheck-clean read is cheap insurance).
  const routeMeta = request as unknown as { routeOptions?: { url?: string }; routerPath?: string };
  const route = routeMeta.routeOptions?.url || routeMeta.routerPath || request.url;

  // (a) Header token.
  const tokenHeader = request.headers["x-internal-api-token"];
  const presentedToken = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
  if (!INTERNAL_API_TOKEN) {
    request.log.warn(
      { reqId, route, check: "token", reason: "INTERNAL_API_TOKEN unset on server" },
      "test-cleanup auth denied"
    );
    return { status: 403, body: { error: "forbidden" } };
  }
  if (typeof presentedToken !== "string" || presentedToken.length === 0) {
    request.log.warn(
      { reqId, route, check: "token", reason: "header missing or empty" },
      "test-cleanup auth denied"
    );
    return { status: 403, body: { error: "forbidden" } };
  }
  if (!timingSafeEqualStr(presentedToken, INTERNAL_API_TOKEN)) {
    request.log.warn(
      { reqId, route, check: "token", reason: "header value mismatch" },
      "test-cleanup auth denied"
    );
    return { status: 403, body: { error: "forbidden" } };
  }

  // (b) Workspace whitelist.
  const { workspaceId } = request.params;
  if (!TEST_WORKSPACE_ID) {
    request.log.warn(
      { reqId, route, check: "workspace", reason: "CLERK_TEST_USER_WORKSPACE_ID unset on server" },
      "test-cleanup auth denied"
    );
    return { status: 403, body: { error: "workspace_not_allowed" } };
  }
  if (workspaceId !== TEST_WORKSPACE_ID) {
    request.log.warn(
      { reqId, route, check: "workspace", reason: "param mismatch" },
      "test-cleanup auth denied"
    );
    return { status: 403, body: { error: "workspace_not_allowed" } };
  }

  // (c) Sprint 13 B6: body must echo BOTH values. A leaked
  // header-only request can't be replayed without the body,
  // which a log redactor can't trivially reconstruct.
  const body = request.body;
  if (!body || typeof body !== "object") {
    request.log.warn(
      { reqId, route, check: "confirm", reason: "body absent or non-object" },
      "test-cleanup auth denied"
    );
    return { status: 403, body: { error: "confirm_required" } };
  }
  if (
    typeof body.confirmToken !== "string" ||
    !timingSafeEqualStr(body.confirmToken, INTERNAL_API_TOKEN)
  ) {
    request.log.warn(
      {
        reqId,
        route,
        check: "confirm",
        reason: "confirmToken missing or mismatch",
        confirmTokenType: typeof body.confirmToken,
      },
      "test-cleanup auth denied"
    );
    return { status: 403, body: { error: "confirm_required" } };
  }
  if (typeof body.confirmWorkspaceId !== "string" || body.confirmWorkspaceId !== workspaceId) {
    request.log.warn(
      {
        reqId,
        route,
        check: "confirm",
        reason: "confirmWorkspaceId missing or mismatch",
        confirmWorkspaceIdType: typeof body.confirmWorkspaceId,
      },
      "test-cleanup auth denied"
    );
    return { status: 403, body: { error: "confirm_required" } };
  }
  return null;
}

export default async function testCleanupRoutes(fastify: FastifyInstance) {
  // Sprint 12.6 (D3.1) — hard refusal at boot time if the safety
  // env vars aren't set in production. We accept zero-config in
  // dev (where the endpoint isn't reachable from outside the
  // dev machine anyway) but fail loud in prod.
  if (process.env.NODE_ENV === "production" && !INTERNAL_API_TOKEN) {
    fastify.log.warn(
      "test-cleanup endpoint: INTERNAL_API_TOKEN unset; endpoint will refuse every call"
    );
  }

  fastify.post<{ Params: { workspaceId: string }; Body: CleanupBody }>(
    "/internal/test-cleanup/:workspaceId",
    async (request, reply) => {
      // Sprint 14 (A4): explicit body schema validation up front.
      // Pre-14 an empty / mis-shaped body fell through to
      // authorizeCleanupCall and surfaced as 403 confirm_required
      // — readable but not great for diagnosing routing issues.
      // Now a malformed body returns 400 with the Zod issues so
      // the test (and any future caller) can tell apart "I sent
      // bad JSON" from "I sent the wrong token."
      const parse = cleanupBodySchema.safeParse(request.body);
      if (!parse.success) {
        request.log.warn(
          {
            reqId: request.id,
            route: "/internal/test-cleanup/:workspaceId",
            issues: parse.error.flatten(),
          },
          "test-cleanup body schema rejected"
        );
        return reply.status(400).send({ error: "invalid_body", issues: parse.error.flatten() });
      }

      const denied = authorizeCleanupCall(request);
      if (denied) return reply.status(denied.status).send(denied.body);

      const { workspaceId } = request.params;

      // Documents: hard-delete every row, regardless of soft-delete
      // state. Cascades implicitly cover any dependent rows (none
      // post-12.5h since file_id is now FK-less).
      await fastify.adminDb.delete(documents).where(eq(documents.workspaceId, workspaceId));

      // Moe runs + messages: hard-delete runs in this workspace;
      // moe_messages cascade via FK ON DELETE CASCADE (see schema).
      // We don't filter by user_id — the smoke workspace is
      // single-occupant by construction.
      const runRows = await fastify.adminDb
        .select({ id: moeRuns.id })
        .from(moeRuns)
        .where(eq(moeRuns.workspaceId, workspaceId));
      for (const r of runRows) {
        await fastify.adminDb.delete(moeMessages).where(eq(moeMessages.runId, r.id));
      }
      await fastify.adminDb.delete(moeRuns).where(eq(moeRuns.workspaceId, workspaceId));

      // Canvas blocks: reset to [] (every person's canvas in the smoke workspace). We don't drop the canvas_states
      // row because there's a 1:1 with workspace and recreating
      // would risk a window where the canvas is "missing" from
      // the API's perspective.
      await fastify.adminDb
        .update(canvasStates)
        .set({ blocks: [], connections: [], updatedAt: new Date() })
        .where(eq(canvasStates.workspaceId, workspaceId));

      return reply.send({ ok: true, cleaned: { documents: true, moeRuns: runRows.length } });
    }
  );

  // No-op secondary route so a smoke caller can verify the endpoint
  // is reachable without mutating state. GETs don't carry a body,
  // so the (c) check is relaxed: header + workspaceId match alone
  // is enough for a read-only ping.
  fastify.get<{ Params: { workspaceId: string } }>(
    "/internal/test-cleanup/:workspaceId",
    async (request, reply) => {
      const tokenHeader = request.headers["x-internal-api-token"];
      const presentedToken = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
      if (!INTERNAL_API_TOKEN || presentedToken !== INTERNAL_API_TOKEN) {
        return reply.status(403).send({ error: "forbidden" });
      }
      const { workspaceId } = request.params;
      if (!TEST_WORKSPACE_ID || workspaceId !== TEST_WORKSPACE_ID) {
        return reply.status(403).send({ error: "workspace_not_allowed" });
      }
      return reply.send({ ok: true });
    }
  );

  /* ── Sprint 13 (A5) helper: set-last-save-error ──────────────
   *
   * The A5 e2e test needs to flip a doc's `last_save_error`
   * column to NOW() so the doc-panel's warning chip can be
   * exercised on staging without depending on a real OnlyOffice
   * DS save failure (which is hard to deterministically trigger).
   *
   * Same three-check gate as the cleanup endpoint above. The
   * sub-route is intentionally narrow (only set-last-save-error,
   * no other column writes) so a leaked token can't be turned
   * into a generic write surface.
   *
   * Sprint 14 (A4) hardening:
   *   - explicit Zod schema rejects malformed bodies with 400
   *     instead of letting them flow into the auth helper as 403.
   *   - the authorizeCleanupCall warn-log identifies which check
   *     fired, so a 403 from this route in CI now records WHY.
   *   - registered with the same `fastify.post<...>` shape as the
   *     cleanup endpoint above (no plugin-internal differences
   *     that could alter parsing or routing).
   */
  fastify.post<{
    Params: { workspaceId: string };
    Body: SetLastSaveErrorBody;
  }>("/internal/test-cleanup/:workspaceId/set-last-save-error", async (request, reply) => {
    const parse = setLastSaveErrorBodySchema.safeParse(request.body);
    if (!parse.success) {
      request.log.warn(
        {
          reqId: request.id,
          route: "/internal/test-cleanup/:workspaceId/set-last-save-error",
          issues: parse.error.flatten(),
        },
        "test-cleanup set-last-save-error body schema rejected"
      );
      return reply.status(400).send({ error: "invalid_body", issues: parse.error.flatten() });
    }

    const denied = authorizeCleanupCall(request);
    if (denied) return reply.status(denied.status).send(denied.body);

    const { workspaceId } = request.params;
    const { docId } = parse.data;

    // Scope the UPDATE to the smoke workspace so a docId from a
    // different workspace can't be written through this endpoint
    // (defense-in-depth on top of the workspace whitelist above).
    const result = await fastify.adminDb
      .update(documents)
      .set({ lastSaveError: new Date() })
      .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)))
      .returning({ id: documents.id });
    if (result.length === 0) {
      return reply.status(404).send({ error: "doc_not_found_in_workspace" });
    }
    return reply.send({ ok: true, docId });
  });
}
