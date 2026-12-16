/**
 * BYO-API connector CRUD + Test routes (Phase 2).
 *
 *   GET    /api/connectors            list the caller's connectors (redacted)
 *   POST   /api/connectors            create
 *   GET    /api/connectors/:id        read one (redacted)
 *   PATCH  /api/connectors/:id        partial update
 *   DELETE /api/connectors/:id        soft delete
 *   POST   /api/connectors/:id/test   run with sample inputs, return mapped output
 *
 * All routes are Clerk-authed and RLS-scoped (the `connectors` table has
 * FORCE ROW LEVEL SECURITY keyed on `app_current_user_id()` — migration
 * 0056), so every read/write runs inside `withRLS(...)`.
 *
 * # Secret hygiene
 *
 * The plaintext key the user types (`authSecret`) is AES-256-GCM
 * encrypted (`byok-crypto.ts`) into `auth_secret_ref` and NEVER stored
 * or returned in the clear. GET/list/Test responses carry only a
 * `hasSecret` boolean; the Test endpoint redacts any query-key secret
 * from the echoed URL.
 *
 * # External-data acknowledgment
 *
 * A connector sends the user's inputs to a third-party service, so
 * `sendsDataExternallyAck` must be true to save (validateConnectorShape).
 * The dispatcher double-checks it at run time.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  createConnectorSchema,
  testConnectorSchema,
  updateConnectorSchema,
  type ConnectorMethodType,
  type ConnectorAuthTypeValue,
  type ConnectorAuthConfig,
} from "@simplesurface/shared";
import { connectors } from "../../db/schema.js";
import type { Database } from "../../db/index.js";
import { withRLS } from "../../db/with-rls.js";
import { encryptKey } from "../../lib/byok-crypto.js";
import { executeConnector, type ConnectorExecuteError } from "../../lib/connectors/execute.js";
import { isEgressGuardError } from "../../lib/connectors/egress-guard.js";
import { connectorRowToDefinition } from "../../lib/connectors/from-row.js";
import { requireStudioEntitlement } from "../../lib/studio-unlock/entitlement.js";
import { serializeConnector, validateConnectorShape } from "./helpers.js";

function rlsCtx(request: FastifyRequest): { userId: string; orgId: string | null } {
  return {
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
  };
}

export default async function connectorsRoutes(
  fastify: FastifyInstance,
  /**
   * `studio`: register the routes that set up or run a Studio connector (POST and PATCH /api/connectors, and
   * POST /api/connectors/:id/test, the one route that calls a connector). Off in the server (launch B-1, 22 Oct 2026):
   * Studio is paused and its unlock flags are off, so these 404 instead of running ungated. Reading and deleting what
   * a user already has stay. Tests turn it on; the code goes in plan D-9.
   */
  opts: { studio?: boolean } = {}
) {
  fastify.addHook("onRequest", fastify.authenticate);

  const getDb = () => fastify.db;

  /* ─── GET /api/connectors ─────────────────────────────────────── */
  fastify.get("/api/connectors", async (request, reply) => {
    const userId = request.authUser!.id;
    return withRLS(getDb(), rlsCtx(request), async (db) => {
      const rows = await db
        .select()
        .from(connectors)
        .where(and(eq(connectors.ownerUserId, userId), isNull(connectors.deletedAt)))
        .orderBy(desc(connectors.updatedAt));
      return reply.send({ connectors: rows.map(serializeConnector) });
    });
  });

  /* ─── POST /api/connectors ────────────────────────────────────── */
  // Studio-locked (Sprint 4 / item A) — see the matching note on
  // POST /api/agents. No-op while STUDIO_UNLOCK_ENFORCED is unset.
  if (opts.studio) {
    fastify.post(
      "/api/connectors",
      { preHandler: requireStudioEntitlement(fastify) },
      async (request, reply) => {
        const parsed = createConnectorSchema.safeParse(request.body);
        if (!parsed.success) {
          return reply
            .status(400)
            .send({ error: "invalid_request", detail: parsed.error.flatten() });
        }
        const d = parsed.data;

        // For 'none' auth, the config + secret are meaningless — normalize.
        const authConfig: ConnectorAuthConfig | null = d.authType === "none" ? null : d.authConfig;
        let secretRef = null as ReturnType<typeof encryptKey> | null;
        if (d.authType !== "none" && d.authSecret) {
          try {
            secretRef = encryptKey(d.authSecret);
          } catch (err) {
            request.log.error({ err }, "connector_secret_encryption_unavailable");
            return reply.code(503).send({ error: "encryption_unavailable" });
          }
        }

        const shapeError = validateConnectorShape(
          {
            method: d.method,
            bodyTemplate: d.bodyTemplate,
            authType: d.authType,
            authConfig,
            sendsDataExternallyAck: d.sendsDataExternallyAck,
          },
          { secretPresent: secretRef != null }
        );
        if (shapeError) {
          return reply.status(400).send({ error: "invalid_connector", message: shapeError.error });
        }

        const userId = request.authUser!.id;
        const created = await withRLS(getDb(), rlsCtx(request), async (db) => {
          const [row] = await db
            .insert(connectors)
            .values({
              ownerUserId: userId,
              name: d.name,
              description: d.description,
              method: d.method,
              urlTemplate: d.urlTemplate,
              headersTemplate: d.headersTemplate,
              bodyTemplate: d.method === "GET" ? null : d.bodyTemplate,
              authType: d.authType,
              authConfig,
              authSecretRef: secretRef,
              inputSchema: d.inputSchema,
              outputMapping: d.outputMapping,
              sendsDataExternallyAck: d.sendsDataExternallyAck,
              enabled: d.enabled,
            })
            .returning();
          return serializeConnector(row);
        });
        return reply.status(201).send(created);
      }
    );
  }
  /* ─── GET /api/connectors/:id ─────────────────────────────────── */
  fastify.get<{ Params: { id: string } }>("/api/connectors/:id", async (request, reply) => {
    const userId = request.authUser!.id;
    return withRLS(getDb(), rlsCtx(request), async (db) => {
      const row = await loadOwned(db, userId, request.params.id);
      if (!row) return reply.status(404).send({ error: "connector_not_found" });
      return reply.send(serializeConnector(row));
    });
  });

  /* ─── PATCH /api/connectors/:id ───────────────────────────────── */
  if (opts.studio) {
    fastify.patch<{ Params: { id: string } }>("/api/connectors/:id", async (request, reply) => {
      const parsed = updateConnectorSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
      }
      const d = parsed.data;
      const userId = request.authUser!.id;

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // error paths reply + `return null`; the updated row returns out of withRLS
      // and is serialized post-commit.
      const saved = await withRLS(getDb(), rlsCtx(request), async (db) => {
        const row = await loadOwned(db, userId, request.params.id);
        if (!row) {
          reply.status(404).send({ error: "connector_not_found" });
          return null;
        }

        // Merge: a provided key overrides; `undefined` keeps existing.
        // Nullable fields (bodyTemplate / authConfig) use `!== undefined`
        // so an explicit `null` clears rather than being treated as absent.
        const merged = {
          name: d.name ?? row.name,
          description: d.description ?? row.description,
          method: (d.method ?? row.method) as ConnectorMethodType,
          urlTemplate: d.urlTemplate ?? row.urlTemplate,
          headersTemplate:
            d.headersTemplate ?? (row.headersTemplate as Record<string, string>) ?? {},
          bodyTemplate: d.bodyTemplate !== undefined ? d.bodyTemplate : (row.bodyTemplate ?? null),
          authType: (d.authType ?? row.authType) as ConnectorAuthTypeValue,
          authConfig:
            d.authConfig !== undefined
              ? d.authConfig
              : ((row.authConfig as ConnectorAuthConfig | null) ?? null),
          inputSchema: d.inputSchema ?? (row.inputSchema as unknown[]) ?? [],
          outputMapping: d.outputMapping ?? (row.outputMapping as Record<string, unknown>),
          sendsDataExternallyAck: d.sendsDataExternallyAck ?? row.sendsDataExternallyAck,
          enabled: d.enabled ?? row.enabled,
        };

        // Secret handling: omitted → keep; null → clear; string → re-encrypt.
        let secretRef = row.authSecretRef as ReturnType<typeof encryptKey> | null;
        if (d.authSecret !== undefined) {
          if (d.authSecret === null) {
            secretRef = null;
          } else {
            try {
              secretRef = encryptKey(d.authSecret);
            } catch (err) {
              request.log.error({ err }, "connector_secret_encryption_unavailable");
              reply.code(503).send({ error: "encryption_unavailable" });
              return null;
            }
          }
        }
        // Switching to 'none' clears secret + config.
        if (merged.authType === "none") {
          secretRef = null;
          merged.authConfig = null;
        }

        const shapeError = validateConnectorShape(
          {
            method: merged.method,
            bodyTemplate: merged.bodyTemplate,
            authType: merged.authType,
            authConfig: merged.authConfig,
            sendsDataExternallyAck: merged.sendsDataExternallyAck,
          },
          { secretPresent: secretRef != null }
        );
        if (shapeError) {
          reply.status(400).send({ error: "invalid_connector", message: shapeError.error });
          return null;
        }

        const [updated] = await db
          .update(connectors)
          .set({
            name: merged.name,
            description: merged.description,
            method: merged.method,
            urlTemplate: merged.urlTemplate,
            headersTemplate: merged.headersTemplate,
            bodyTemplate: merged.method === "GET" ? null : merged.bodyTemplate,
            authType: merged.authType,
            authConfig: merged.authConfig,
            authSecretRef: secretRef,
            inputSchema: merged.inputSchema,
            outputMapping: merged.outputMapping,
            sendsDataExternallyAck: merged.sendsDataExternallyAck,
            enabled: merged.enabled,
            updatedAt: new Date(),
          })
          .where(and(eq(connectors.id, row.id), eq(connectors.ownerUserId, userId)))
          .returning();
        return updated;
      });
      if (!saved) return;
      return reply.send(serializeConnector(saved));
    });
  }
  /* ─── DELETE /api/connectors/:id (soft) ───────────────────────── */
  fastify.delete<{ Params: { id: string } }>("/api/connectors/:id", async (request, reply) => {
    const userId = request.authUser!.id;
    // Flush the response AFTER the RLS tx commits (same race class #641 fixed
    // for CREATE): a reply.send inside withRLS told the client "done" before
    // the row was durably committed.
    const deleted = await withRLS(getDb(), rlsCtx(request), async (db) => {
      const result = await db
        .update(connectors)
        .set({ deletedAt: new Date(), enabled: false, updatedAt: new Date() })
        .where(
          and(
            eq(connectors.id, request.params.id),
            eq(connectors.ownerUserId, userId),
            isNull(connectors.deletedAt)
          )
        )
        .returning({ id: connectors.id });
      return result.length > 0;
    });
    if (!deleted) return reply.status(404).send({ error: "connector_not_found" });
    return reply.status(204).send();
  });

  /* ─── POST /api/connectors/:id/test ───────────────────────────── */
  if (opts.studio) {
    fastify.post<{ Params: { id: string } }>("/api/connectors/:id/test", async (request, reply) => {
      const parsed = testConnectorSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
      }
      const userId = request.authUser!.id;

      const row = await withRLS(getDb(), rlsCtx(request), (db) =>
        loadOwned(db, userId, request.params.id)
      );
      if (!row) return reply.status(404).send({ error: "connector_not_found" });

      const def = connectorRowToDefinition(row);
      try {
        const result = await executeConnector({
          connector: def,
          inputs: parsed.data.inputs,
        });
        return reply.send({
          ok: true,
          status: result.status,
          // Truncate for the preview pane — the full output only matters at run time.
          // `output` is the UNTRUSTED-WRAPPED text (what an LLM would receive);
          // `mappedText` is the CLEAN pre-wrap text for human display (the
          // direct-run composer card renders this — PR-B3).
          output: result.output.slice(0, 4000),
          mappedText: result.mappedText.slice(0, 4000),
          renderedUrl: result.renderedUrl,
        });
      } catch (err) {
        const code = isEgressGuardError(err)
          ? err.code
          : ((err as ConnectorExecuteError)?.code ?? "test_failed");
        return reply.send({
          ok: false,
          error: code,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }
}

/** Load a non-deleted connector owned by the caller (RLS already scopes). */
async function loadOwned(db: Database, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(connectors)
    .where(
      and(eq(connectors.id, id), eq(connectors.ownerUserId, userId), isNull(connectors.deletedAt))
    )
    .limit(1);
  return row ?? null;
}
