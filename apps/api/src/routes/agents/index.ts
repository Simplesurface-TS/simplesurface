/**
 * Agent CRUD routes (PR-A) — user-authored conversational personas.
 *
 *   GET    /api/agents        list the caller's agents
 *   POST   /api/agents        create
 *   GET    /api/agents/:id    read one
 *   PATCH  /api/agents/:id    partial update
 *   DELETE /api/agents/:id    soft delete
 *
 * Clerk-authed + RLS-scoped: the `agents` table is FORCE ROW LEVEL SECURITY
 * keyed on `app_current_user_id()` (migration 0057), so every read/write
 * runs inside `withRLS(...)`. Agents carry no secrets, so (unlike
 * connectors) responses redact nothing.
 *
 * # Validation
 *
 * `createAgentSchema` / `updateAgentSchema` (shared) validate structure.
 * `validateAgentShape` (helpers) enforces the semantic rules a flat Zod
 * schema can't: `model` ∈ MODEL_REGISTRY, and each `allowedTools` entry is a
 * known first-party capability id OR a `connector:<uuid>` the caller actually
 * owns. (`allowedSkills` is vestigial — the skills system was removed in
 * PR-DEL; the route normalizes the column to `[]` on every write.)
 */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  createAgentSchema,
  updateAgentSchema,
  isConnectorToolId,
  connectorIdFromToolId,
  toolIdFromConnectorId,
  AGENT_CAPABILITY_TOOLS,
  AGENT_CAPABILITY_TOOL_IDS,
  type AgentVersionSummary,
  type AgentReadinessReport,
  type AgentReadinessCheck,
  type AgentSkillAssessment,
} from "@simplesurface/shared";
import {
  agents,
  agentsHistory,
  agentEvalRuns,
  connectors,
  type AgentRow,
} from "../../db/schema.js";
import { randomUUID } from "node:crypto";
import type { Database } from "../../db/index.js";
import { withRLS } from "../../db/with-rls.js";
import { computeCostUsd } from "../../lib/cost-calculator.js";
import { recordAndSettleStandaloneUsage } from "../../lib/credits/metered-usage.js";
import { standaloneCreditGate } from "../../lib/credits/standalone-gate.js";
import { withMeteringRetry } from "../../lib/credits/metering-write-guard.js";
import { MODEL_REGISTRY } from "../../lib/model-registry.js";
import { isUserSelectableChatModel } from "../../providers/provider-for-model.js";
import { AnthropicProvider } from "../../providers/anthropic.js";
import { OpenAIProvider } from "../../providers/openai.js";
import { createFailoverClient } from "../../providers/failover-client.js";
import { envKeyResolver } from "../../providers/byok-resolver.js";
import type { ProviderContext } from "../../providers/types.js";
import { requireStudioEntitlement } from "../../lib/studio-unlock/entitlement.js";
import {
  agentConfigChanged,
  computeToolWarnings,
  serializeAgent,
  validateAgentShape,
} from "./helpers.js";
import {
  assembleStaticChecks,
  diffRegressions,
  readinessSummary,
  scoreReadiness,
} from "../../evals/agents/readiness.js";
import {
  EMIT_AGENT_DRAFT_TOOL,
  SIDEKICK_DRAFT_MODEL,
  buildSidekickSystemPrompt,
  sanitizeAgentDraft,
  type SidekickCatalog,
} from "./sidekick.js";

const sidekickRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(2000),
});

function rlsCtx(request: FastifyRequest): { userId: string; orgId: string | null } {
  return {
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
  };
}

const CHAT_MODEL_IDS: ReadonlySet<string> = new Set(
  Object.keys(MODEL_REGISTRY).filter(isUserSelectableChatModel)
);

export default async function agentsRoutes(
  fastify: FastifyInstance,
  /**
   * `studio`: register the routes that set up a NEW Studio capability (POST /api/agents, and the sidekick, a paid
   * call that drafted agents nobody can run). Off in the server (launch B-1, 22 Oct 2026): Studio is paused and its
   * unlock flags are off, so these 404 instead of running ungated. Reading, editing and deleting what a user already
   * has stay. Tests turn it on; the code goes in plan D-9.
   */
  opts: { studio?: boolean } = {}
) {
  fastify.addHook("onRequest", fastify.authenticate);

  const getDb = () => fastify.db;

  /**
   * Known skill ids — always empty since the skills system was removed
   * (PR-DEL). The `allowed_skills` columns survive on agents/agent_versions
   * (vestigial, reversible) but no skill catalog exists, so validation drops
   * any skill id (always normalizes to `[]`). Kept as a function so the call
   * sites below read unchanged.
   */
  const knownSkillIds = (): ReadonlySet<string> => new Set<string>();

  /**
   * The caller's own (live) connector ids among the referenced tools, so the
   * validator can reject an agent that references a connector the caller
   * doesn't own. Runs inside the agent's RLS tx (connectors RLS also gates
   * on owner), with an explicit owner filter as defense-in-depth.
   */
  async function ownedConnectorIds(
    db: Database,
    userId: string,
    toolIds: string[]
  ): Promise<ReadonlySet<string>> {
    const wanted = toolIds
      .filter(isConnectorToolId)
      .map((t) => connectorIdFromToolId(t))
      .filter((id): id is string => id != null);
    if (wanted.length === 0) return new Set<string>();
    const rows = await db
      .select({ id: connectors.id })
      .from(connectors)
      .where(
        and(
          eq(connectors.ownerUserId, userId),
          isNull(connectors.deletedAt),
          inArray(connectors.id, wanted)
        )
      );
    return new Set(rows.map((r) => r.id));
  }

  /* ─── GET /api/agents ─────────────────────────────────────────── */
  fastify.get("/api/agents", async (request, reply) => {
    const userId = request.authUser!.id;
    return withRLS(getDb(), rlsCtx(request), async (db) => {
      const rows = await db
        .select()
        .from(agents)
        .where(and(eq(agents.ownerUserId, userId), isNull(agents.deletedAt)))
        .orderBy(desc(agents.updatedAt));
      // Wrap in an arrow so Array.map's index arg isn't passed as
      // serializeAgent's `ownedConnectorIds`. The list omits per-agent
      // connector resolution (no toolWarnings) — that's the editor's job.
      return reply.send({ agents: rows.map((r) => serializeAgent(r)) });
    });
  });

  /* ─── POST /api/agents ────────────────────────────────────────── */
  // Studio-locked (Sprint 4 / item A): creating a NEW agent is the
  // capability Studio gates; editing/reading/deleting an existing one
  // stays open (a user unlocked pre-lock, or an admin, keeps using what
  // they already built). No-op while STUDIO_UNLOCK_ENFORCED is unset.
  if (opts.studio) {
    fastify.post(
      "/api/agents",
      { preHandler: requireStudioEntitlement(fastify) },
      async (request, reply) => {
        const parsed = createAgentSchema.safeParse(request.body);
        if (!parsed.success) {
          return reply
            .status(400)
            .send({ error: "invalid_request", detail: parsed.error.flatten() });
        }
        const d = parsed.data;
        const userId = request.authUser!.id;

        // Flush the response AFTER the RLS tx commits (#641 pattern): the
        // callback returns a sentinel instead of sending from inside the
        // transaction, so a client can't observe 201 before the row commits.
        const result = await withRLS(getDb(), rlsCtx(request), async (db) => {
          const ownedConnectorSet = await ownedConnectorIds(db, userId, d.allowedTools);
          const shapeError = validateAgentShape(
            { model: d.model, allowedTools: d.allowedTools },
            {
              chatModelIds: CHAT_MODEL_IDS,
              ownedConnectorIds: ownedConnectorSet,
            }
          );
          if (shapeError) {
            return {
              ok: false as const,
              status: 400,
              body: { error: "invalid_agent", message: shapeError.error },
            };
          }

          const [row] = await db
            .insert(agents)
            .values({
              ownerUserId: userId,
              name: d.name,
              description: d.description,
              instructions: d.instructions,
              model: d.model,
              // Skills removed in PR-DEL — the column is vestigial; always empty.
              allowedSkills: [],
              allowedTools: d.allowedTools,
              enabled: d.enabled,
              status: "published",
            })
            .returning();
          return { ok: true as const, row: row!, ownedConnectorSet };
        });
        if (!result.ok) return reply.status(result.status).send(result.body);
        return reply.status(201).send(serializeAgent(result.row, result.ownedConnectorSet));
      }
    );
  }

  /* ─── POST /api/agents/sidekick — draft an agent from a prompt ─── */
  // Studio Sidekick (Inc 7.2c): one forced-tool LLM call turns a plain-English
  // description into a CreateAgentInput-shaped draft the editor pre-fills. The
  // draft is transient — the analyst reviews it and saves through the normal
  // create path. sanitizeAgentDraft guarantees the
  // returned draft is always valid (unknown skills/tools dropped).
  //
  // Studio-gated (CTPO review of Sprint 4, 2026-07-08). Sidekick DRAFTS A NEW
  // AGENT and makes a metered provider inference call (repo-review C4 made it
  // the last unmetered call to be metered). It takes no `:id`, so — unlike
  // PATCH/DELETE on an agent you already own, which RLS scopes to pre-lock
  // builders — an unentitled user could invoke it directly and drive Studio's
  // drafting model with Studio locked. That is a clean bypass of the $24 gate
  // and of this file's own doctrine ("every route that lets a user set up a
  // NEW Studio capability runs requireStudioEntitlement"). No-op while
  // STUDIO_UNLOCK_ENFORCED is unset, exactly like the other three gates.
  if (opts.studio) {
    fastify.post(
      "/api/agents/sidekick",
      { preHandler: requireStudioEntitlement(fastify) },
      async (request, reply) => {
        const parsed = sidekickRequestSchema.safeParse(request.body);
        if (!parsed.success) {
          return reply
            .status(400)
            .send({ error: "invalid_request", detail: parsed.error.flatten() });
        }
        const { prompt } = parsed.data;
        const ctx = rlsCtx(request);

        // Catalog: capability tools + the caller's own connectors, so the drafting
        // model can only choose ids that actually exist. (Skills were removed in
        // PR-DEL — the skill catalog is always empty now.)
        const skillDefs: { name: string; description: string }[] = [];
        const connectorRows = await withRLS(getDb(), ctx, async (db) =>
          db
            .select({
              id: connectors.id,
              name: connectors.name,
              description: connectors.description,
            })
            .from(connectors)
            .where(and(eq(connectors.ownerUserId, ctx.userId), isNull(connectors.deletedAt)))
        );
        const catalog: SidekickCatalog = {
          skills: skillDefs.map((s) => ({ id: s.name, description: s.description })),
          capabilityTools: AGENT_CAPABILITY_TOOLS.map((t) => ({
            id: t.id,
            label: t.label,
            description: t.description,
          })),
          connectors: connectorRows.map((c) => ({
            toolId: toolIdFromConnectorId(c.id),
            name: c.name,
            description: c.description ?? "",
          })),
        };

        const logger = {
          info: (msg: string, meta?: Record<string, unknown>) => fastify.log.info(meta ?? {}, msg),
          warn: (msg: string, meta?: Record<string, unknown>) => fastify.log.warn(meta ?? {}, msg),
          error: (msg: string, meta?: Record<string, unknown>) =>
            fastify.log.error(meta ?? {}, msg),
        };
        const llmClient = createFailoverClient({
          primary: new AnthropicProvider(),
          fallback: new OpenAIProvider(),
          logger,
        });
        const providerContext: ProviderContext = {
          orgId: ctx.orgId ?? "",
          resolveApiKey: envKeyResolver,
          abortSignal: (request.raw as unknown as { signal?: AbortSignal }).signal,
          logger,
        };

        // The credit gate, up front like every paid path (launch A-N5, review B1).
        if (
          !(await standaloneCreditGate(
            fastify,
            reply,
            ctx.userId,
            ctx.orgId ?? null,
            1,
            request.authUser!.activeOrgRole ?? null
          ))
        )
          return;

        let toolInput: unknown;
        try {
          const resp = await llmClient.generate(
            {
              model: SIDEKICK_DRAFT_MODEL,
              system: buildSidekickSystemPrompt(catalog),
              messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
              tools: [EMIT_AGENT_DRAFT_TOOL],
              maxTokens: 2000,
              cacheSystemAndTools: false,
              toolChoice: { type: "force", toolName: "emit_agent_draft" },
            },
            providerContext
          );

          // Repo-review C4 — the draft call was the last unmetered inference
          // path: real Anthropic/OpenAI tokens that never reached the billing
          // spine. Record + settle a standalone event (a draft happens outside
          // any moe_run), attributed to the caller's billing account. Fail-soft:
          // a metering hiccup is logged loudly but must not eat a draft the
          // provider already billed us for — this try/catch is now a second
          // safety net behind #19's `withMeteringRetry` (which handles the DB
          // write's own retry+alert internally and never throws); it still
          // catches the synchronous pricing lookup below, which withMeteringRetry
          // doesn't cover.
          try {
            // On failover resp.model is the answering provider's model id; both
            // live models are registry ids, but guard with the configured draft
            // model so an unrecognized id can't throw the pricing lookup.
            const pricingModelId = resp.model in MODEL_REGISTRY ? resp.model : SIDEKICK_DRAFT_MODEL;
            const providerCostUsd = computeCostUsd(pricingModelId, {
              inputTokens: resp.usage.inputTokens,
              outputTokens: resp.usage.outputTokens,
              cachedInputTokens: resp.usage.cachedInputTokens,
              cacheCreationInputTokens: resp.usage.cacheCreationInputTokens ?? 0,
            });
            // Generated ONCE, outside the retried call — #19's retry reuses the
            // identical idempotency key on the second attempt (that's what
            // makes the retry safe: `recordAndSettleStandaloneUsage` can't
            // double-charge a repeated key). A fresh key per attempt would
            // defeat that guarantee.
            const idempotencyKey = `sidekick_draft:${randomUUID()}`;
            await withMeteringRetry(
              () =>
                withRLS(getDb(), ctx, (db) =>
                  recordAndSettleStandaloneUsage(
                    db,
                    {
                      idempotencyKey,
                      userId: ctx.userId,
                      orgId: ctx.orgId,
                      provider: resp.provider,
                      model: pricingModelId,
                      tool: "sidekick",
                      operation: "llm.sidekick_draft",
                      units: {
                        inputTokens: resp.usage.inputTokens,
                        outputTokens: resp.usage.outputTokens,
                      },
                      providerCostUsd,
                      action: "sidekick_draft",
                      description: "Studio Sidekick agent draft",
                    },
                    { ensureAccount: fastify.ensureUserBillingAccount }
                  )
                ),
              {
                site: "agents.sidekickDraft",
                operation: "llm.sidekick_draft",
                providerCostUsd,
                idempotencyKey,
              },
              fastify.log
            );
          } catch (err) {
            // Reaching here means the SYNCHRONOUS pricing lookup threw, not the
            // write (withMeteringRetry never throws) — a distinct failure class
            // from #19's unified write-failed event, so it keeps its own
            // message rather than muddying that alert's signal.
            fastify.log.error({ err }, "sidekick draft cost calculation failed");
          }

          const toolUse = resp.content.find(
            (b): b is { type: "tool_use"; id: string; name: string; input: unknown } =>
              b.type === "tool_use" && b.name === "emit_agent_draft"
          );
          if (!toolUse) {
            return reply.status(502).send({
              error: "draft_failed",
              message: "Sidekick didn't return a draft. Try rephrasing your description.",
            });
          }
          toolInput = toolUse.input;
        } catch (err) {
          fastify.log.warn(
            { err: err instanceof Error ? err.message : String(err) },
            "sidekick draft generate failed"
          );
          return reply.status(502).send({
            error: "draft_failed",
            message:
              "Sidekick couldn't draft an agent right now. Try again, or fill the form yourself.",
          });
        }

        const draft = sanitizeAgentDraft(toolInput, {
          knownSkillIds: knownSkillIds(),
          capabilityToolIds: new Set(AGENT_CAPABILITY_TOOL_IDS),
          ownedConnectorIds: new Set(connectorRows.map((c) => c.id)),
        });
        return reply.send({ draft });
      }
    );
  }

  /* ─── GET /api/agents/:id ─────────────────────────────────────── */
  fastify.get<{ Params: { id: string } }>("/api/agents/:id", async (request, reply) => {
    const userId = request.authUser!.id;
    return withRLS(getDb(), rlsCtx(request), async (db) => {
      const row = await loadOwned(db, userId, request.params.id);
      if (!row) return reply.status(404).send({ error: "agent_not_found" });
      // Resolve the agent's connector refs so the editor sees per-tool
      // warnings (Inc 7.2e) for any connector that no longer exists.
      const ownedConnectorSet = await ownedConnectorIds(
        db,
        userId,
        (row.allowedTools as string[] | null) ?? []
      );
      return reply.send(serializeAgent(row, ownedConnectorSet));
    });
  });

  /* ─── PATCH /api/agents/:id ───────────────────────────────────── */
  fastify.patch<{ Params: { id: string } }>("/api/agents/:id", async (request, reply) => {
    const parsed = updateAgentSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
    }
    const d = parsed.data;
    const userId = request.authUser!.id;

    // Flush the response AFTER the RLS tx commits (#641 pattern): interim error
    // paths reply + `return null`; the updated agent returns post-commit.
    const result = await withRLS(getDb(), rlsCtx(request), async (db) => {
      const row = await loadOwned(db, userId, request.params.id, { forUpdate: true });
      if (!row) {
        reply.status(404).send({ error: "agent_not_found" });
        return null;
      }

      // Merge: a provided key overrides; `undefined` keeps existing. A
      // present array replaces the whole list.
      const merged = {
        name: d.name ?? row.name,
        description: d.description ?? row.description,
        instructions: d.instructions ?? row.instructions,
        model: d.model ?? row.model,
        // Skills removed in PR-DEL — the column is vestigial; always empty.
        allowedSkills: [] as string[],
        allowedTools: d.allowedTools ?? (row.allowedTools as string[] | null) ?? [],
        enabled: d.enabled ?? row.enabled,
      };

      const ownedConnectorSet = await ownedConnectorIds(db, userId, merged.allowedTools);
      const shapeError = validateAgentShape(
        {
          model: merged.model,
          allowedTools: merged.allowedTools,
        },
        {
          chatModelIds: CHAT_MODEL_IDS,
          ownedConnectorIds: ownedConnectorSet,
        }
      );
      if (shapeError) {
        reply.status(400).send({ error: "invalid_agent", message: shapeError.error });
        return null;
      }

      // Apply via the shared updater: (re)publishes and, only when the versioned
      // config actually changed, snapshots the prior state into agents_history
      // + bumps version.
      const updated = await applyAgentUpdate(db, userId, row, merged);
      return { updated, ownedConnectorSet };
    });
    if (!result) return;
    return reply.send(serializeAgent(result.updated, result.ownedConnectorSet));
  });

  /* ─── DELETE /api/agents/:id (soft) ───────────────────────────── */
  fastify.delete<{ Params: { id: string } }>("/api/agents/:id", async (request, reply) => {
    const userId = request.authUser!.id;
    // Flush the response AFTER the RLS tx commits (same race class #641 fixed
    // for CREATE): a reply.send inside withRLS acked the delete pre-commit.
    const deleted = await withRLS(getDb(), rlsCtx(request), async (db) => {
      const result = await db
        .update(agents)
        .set({ deletedAt: new Date(), enabled: false, updatedAt: new Date() })
        .where(
          and(
            eq(agents.id, request.params.id),
            eq(agents.ownerUserId, userId),
            isNull(agents.deletedAt)
          )
        )
        .returning({ id: agents.id });
      return result.length > 0;
    });
    if (!deleted) return reply.status(404).send({ error: "agent_not_found" });
    return reply.status(204).send();
  });

  /* ─── GET /api/agents/:id/versions ────────────────────────────── */
  // Inc 7.2f — prior config versions for this agent, newest first. The live
  // version sits on the agent itself; this lists the superseded snapshots.
  fastify.get<{ Params: { id: string } }>("/api/agents/:id/versions", async (request, reply) => {
    const userId = request.authUser!.id;
    return withRLS(getDb(), rlsCtx(request), async (db) => {
      const row = await loadOwned(db, userId, request.params.id);
      if (!row) return reply.status(404).send({ error: "agent_not_found" });
      const rows = await db
        .select({
          version: agentsHistory.version,
          name: agentsHistory.name,
          description: agentsHistory.description,
          status: agentsHistory.status,
          createdAt: agentsHistory.createdAt,
        })
        .from(agentsHistory)
        .where(and(eq(agentsHistory.agentId, row.id), eq(agentsHistory.ownerUserId, userId)))
        .orderBy(desc(agentsHistory.version));
      const versions: AgentVersionSummary[] = rows.map((r) => ({
        version: r.version,
        name: r.name,
        description: r.description,
        status: r.status as AgentVersionSummary["status"],
        createdAt: r.createdAt.toISOString(),
      }));
      return reply.send({ versions });
    });
  });

  /* ─── POST /api/agents/:id/versions/:v/restore ────────────────── */
  // Inc 7.2f — re-publish a prior version's config as a NEW version. Never
  // destructive: the current state is snapshotted first (inside
  // applyAgentUpdate), and the restored config is re-validated (one referencing
  // a now-missing skill/connector is rejected with a clear message).
  fastify.post<{ Params: { id: string; v: string } }>(
    "/api/agents/:id/versions/:v/restore",
    async (request, reply) => {
      const userId = request.authUser!.id;
      const targetVersion = Number.parseInt(request.params.v, 10);
      // isSafeInteger (not isInteger) so a value past 2^53 can't slip through
      // with lost precision; the eq() against the int column would 404 anyway,
      // but reject obviously-bad input up front.
      if (!Number.isSafeInteger(targetVersion) || targetVersion < 1) {
        return reply.status(400).send({ error: "invalid_version" });
      }

      // Flush the response AFTER the RLS tx commits (#641 pattern).
      const result = await withRLS(getDb(), rlsCtx(request), async (db) => {
        const row = await loadOwned(db, userId, request.params.id, { forUpdate: true });
        if (!row) return { ok: false as const, status: 404, body: { error: "agent_not_found" } };

        const [snapshot] = await db
          .select()
          .from(agentsHistory)
          .where(
            and(
              eq(agentsHistory.agentId, row.id),
              eq(agentsHistory.ownerUserId, userId),
              eq(agentsHistory.version, targetVersion)
            )
          )
          .limit(1);
        if (!snapshot) {
          return { ok: false as const, status: 404, body: { error: "version_not_found" } };
        }

        const merged = {
          name: snapshot.name,
          description: snapshot.description,
          instructions: snapshot.instructions,
          model: snapshot.model,
          // Skills removed in PR-DEL — the column is vestigial; always empty.
          allowedSkills: [] as string[],
          allowedTools: (snapshot.allowedTools as string[] | null) ?? [],
          enabled: row.enabled, // restore config, not the operational on/off
        };

        // Re-validate the snapshot against the CURRENT registry + connectors —
        // a model it referenced may no longer exist. A stale connector is NOT
        // fatal (Inc 7.2e) — it restores with a warning, not a 400.
        const ownedConnectorSet = await ownedConnectorIds(db, userId, merged.allowedTools);
        const shapeError = validateAgentShape(
          {
            model: merged.model,
            allowedTools: merged.allowedTools,
          },
          {
            chatModelIds: CHAT_MODEL_IDS,
            ownedConnectorIds: ownedConnectorSet,
          }
        );
        if (shapeError) {
          return {
            ok: false as const,
            status: 400,
            body: {
              error: "invalid_version",
              message: `Can't restore this version — ${shapeError.error}. Edit the current agent instead.`,
            },
          };
        }

        const updated = await applyAgentUpdate(db, userId, row, merged);
        return { ok: true as const, updated, ownedConnectorSet };
      });
      if (!result.ok) return reply.status(result.status).send(result.body);
      return reply.send(serializeAgent(result.updated, result.ownedConnectorSet));
    }
  );

  /* ─── POST /api/agents/:id/readiness ──────────────────────────── */
  // Inc 7.2g — owner-run readiness check: static config checks + a cheap
  // LLM-assisted skill-reachability review (ONE forced-tool Haiku call,
  // fail-soft). Scored green/amber/red, persisted, and diffed against the
  // prior run for regressions. Does NOT execute the agent's skills.
  fastify.post<{ Params: { id: string } }>("/api/agents/:id/readiness", async (request, reply) => {
    const userId = request.authUser!.id;
    const ctx = rlsCtx(request);
    // Flush the response AFTER the RLS tx commits (#641 pattern): the
    // readiness report is persisted via INSERT, so a client re-reading
    // the eval-run history right after this response must see it.
    const result = await withRLS(getDb(), ctx, async (db) => {
      const row = await loadOwned(db, userId, request.params.id);
      if (!row) return { ok: false as const, status: 404, body: { error: "agent_not_found" } };

      const allowedSkills = (row.allowedSkills as string[] | null) ?? [];
      const allowedTools = (row.allowedTools as string[] | null) ?? [];

      // 1. Static checks (no LLM). validateAgentShape re-checks the stored
      //    config against the CURRENT model registry (a removed model surfaces
      //    as a failed check). A deleted connector is no longer a hard error
      //    (Inc 7.2e) — it comes through as a non-fatal `stale_connector`
      //    warning fed in as an amber check so readiness still surfaces it.
      const ownedConnectorSet = await ownedConnectorIds(db, userId, allowedTools);
      const shapeError = validateAgentShape(
        { model: row.model, allowedTools },
        {
          chatModelIds: CHAT_MODEL_IDS,
          ownedConnectorIds: ownedConnectorSet,
        }
      );
      const checks = assembleStaticChecks({
        status: row.status,
        instructions: row.instructions,
        allowedSkills,
        allowedTools,
        shapeError: shapeError?.error ?? null,
        toolWarnings: computeToolWarnings(allowedTools, ownedConnectorSet),
      });

      // 2. Skill-reachability review removed in PR-DEL alongside the skills
      //    system — agents no longer carry runnable skills, so readiness is now
      //    purely the static config + connector checks above. The empty
      //    skillAssessments keep the persisted report shape + scoring stable.
      const skillAssessments: AgentSkillAssessment[] = [];
      const costUsd = 0;

      const score = scoreReadiness(checks, skillAssessments);
      const summary = readinessSummary(score, skillAssessments);

      // 3. Regression diff vs the prior stored run.
      const [prior] = await db
        .select({ report: agentEvalRuns.report })
        .from(agentEvalRuns)
        .where(and(eq(agentEvalRuns.agentId, row.id), eq(agentEvalRuns.ownerUserId, userId)))
        .orderBy(desc(agentEvalRuns.ranAt))
        .limit(1);
      const priorReport = (prior?.report ?? null) as {
        checks: AgentReadinessCheck[];
        skillAssessments: AgentSkillAssessment[];
      } | null;
      const regressions = diffRegressions({ checks, skillAssessments }, priorReport);

      // 4. Persist + respond.
      const [saved] = await db
        .insert(agentEvalRuns)
        .values({
          agentId: row.id,
          ownerUserId: userId,
          score,
          report: { summary, checks, skillAssessments },
          costUsd: costUsd.toFixed(4),
        })
        .returning({ ranAt: agentEvalRuns.ranAt });

      const report: AgentReadinessReport = {
        score,
        summary,
        checks,
        skillAssessments,
        regressions,
        costUsd,
        ranAt: (saved?.ranAt ?? new Date()).toISOString(),
      };
      return { ok: true as const, report };
    });
    if (!result.ok) return reply.status(result.status).send(result.body);
    return reply.send(result.report);
  });
}

/**
 * Load a non-deleted agent owned by the caller (RLS already scopes).
 *
 * `forUpdate` takes a `SELECT … FOR UPDATE` row lock — used by the mutating
 * paths (PATCH / restore) so two concurrent edits of the SAME agent serialize:
 * the second waits for the first to commit, then reads the already-bumped
 * `version`, so both succeed instead of the loser hitting the
 * unique(agent_id, version) constraint on the history snapshot. Read paths
 * (GET) omit it.
 */
async function loadOwned(db: Database, userId: string, id: string, opts?: { forUpdate?: boolean }) {
  const q = db
    .select()
    .from(agents)
    .where(and(eq(agents.id, id), eq(agents.ownerUserId, userId), isNull(agents.deletedAt)))
    .limit(1);
  const rows = opts?.forUpdate ? await q.for("update") : await q;
  return rows[0] ?? null;
}

/**
 * Apply a config update to an agent and version it (Inc 7.2f). Only when the
 * VERSIONED config actually changed does it snapshot the prior state into agents_history and bump `version`. Shared by
 * PATCH and version-restore so both behave identically. Runs inside the
 * caller's RLS tx. `enabled` is updated but is NOT versioned (operational).
 */
async function applyAgentUpdate(
  db: Database,
  userId: string,
  existing: AgentRow,
  merged: {
    name: string;
    description: string;
    instructions: string;
    model: string;
    allowedSkills: string[];
    allowedTools: string[];
    enabled: boolean;
  }
): Promise<AgentRow> {
  const existingSkills = (existing.allowedSkills as string[] | null) ?? [];
  const existingTools = (existing.allowedTools as string[] | null) ?? [];
  const changed = agentConfigChanged(
    {
      name: existing.name,
      description: existing.description,
      instructions: existing.instructions,
      model: existing.model,
      allowedSkills: existingSkills,
      allowedTools: existingTools,
      status: existing.status,
    },
    {
      name: merged.name,
      description: merged.description,
      instructions: merged.instructions,
      model: merged.model,
      allowedSkills: merged.allowedSkills,
      allowedTools: merged.allowedTools,
      status: "published",
    }
  );

  if (changed) {
    // Snapshot the PRIOR state at its current version before superseding it.
    await db.insert(agentsHistory).values({
      agentId: existing.id,
      ownerUserId: userId,
      version: existing.version,
      name: existing.name,
      description: existing.description,
      instructions: existing.instructions,
      model: existing.model,
      allowedSkills: existingSkills,
      allowedTools: existingTools,
      status: existing.status,
    });
  }

  const [updated] = await db
    .update(agents)
    .set({
      name: merged.name,
      description: merged.description,
      instructions: merged.instructions,
      model: merged.model,
      allowedSkills: merged.allowedSkills,
      allowedTools: merged.allowedTools,
      enabled: merged.enabled,
      status: "published",
      version: changed ? existing.version + 1 : existing.version,
      updatedAt: new Date(),
    })
    .where(and(eq(agents.id, existing.id), eq(agents.ownerUserId, userId)))
    .returning();
  return updated;
}
