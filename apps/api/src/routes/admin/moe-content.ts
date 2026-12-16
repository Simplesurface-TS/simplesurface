/**
 * Admin "Moe content store": edit → test → evaluate → publish → roll back (design §6).
 *
 *   GET    /admin/moe/bench/content/keys                — every key: default, live, draft, slots, drift
 *   PUT    /admin/moe/bench/content/drafts/:key         — save a draft (422 and nothing stored on size/secret)
 *   DELETE /admin/moe/bench/content/drafts/:key         — discard one draft
 *   DELETE /admin/moe/bench/content/drafts              — discard all of the caller's drafts
 *   POST   /admin/moe/bench/content/tests               — re-run the caller's drafts' contract tests
 *   POST   /admin/moe/bench/content/evals               — plan an eval of the drafts
 *   GET    /admin/moe/bench/content/evals/:id           — its counts per arm and every reply
 *   POST   /admin/moe/bench/content/evals/:id/turns     — grade one replayed turn
 *   POST   /admin/moe/bench/content/evals/:id/stop      — stop it
 *   POST   /admin/moe/bench/content/workflow-evals      — a workflow's draft against live on a few cases (feat/workflows)
 *   POST   /admin/moe/bench/content/publish             — publish (409 version_moved / store_off, 422 tests_failed)
 *   GET    /admin/moe/bench/content/versions            — newest first (?before=&limit=)
 *   GET    /admin/moe/bench/content/versions/diff?a=&b= — keys that differ, defaults filled in
 *   POST   /admin/moe/bench/content/versions/:v/rollback — a new version copying v's overrides
 *   GET    /admin/moe/bench/content/switches            — each one-click switch (image drawing) and its live state
 *   POST   /admin/moe/bench/content/switches            — flip one: a new version changing only its key (409 as publish)
 *
 * Every route is `requirePlatformAdmin` (an adminAudit row per attempt) and uses adminDb: the tables are admin-only
 * (migration 0126). Registered on every service: each environment's bench publishes to its own environment.
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  EvalTurnBodySchema,
  PublishBodySchema,
  RollbackBodySchema,
  SaveDraftBodySchema,
  StartEvalBodySchema,
} from "@simplesurface/shared";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { WORKFLOW_ID_RE } from "@simplesurface/shared";
import { draftScope } from "../../moe-content/scope.js";
import { evalWorkflowDraft } from "../../workflows/evals.js";
import { recordUsageEvent } from "../../lib/credits/metered-usage.js";
import "../../workflows/boot.js";
import {
  diffVersions,
  discardDraft,
  listKeys,
  listSwitches,
  listVersions,
  publish,
  retest,
  rollback,
  saveDraft,
  setSwitch,
  SWITCHES,
  type SwitchId,
} from "../../moe-content/service.js";
import {
  evalView,
  gradeEvalTurn,
  startEval,
  stopEval,
  type GradeWait,
} from "../../moe-content/evals.js";

const P = "/admin/moe/bench/content";

export type MoeContentRouteOptions = { gradeWait?: GradeWait };

const versionsQuery = z.object({
  before: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const diffQuery = z.object({
  a: z.coerce.number().int().min(0),
  b: z.coerce.number().int().min(0),
});
const idParam = z.object({ id: z.string().uuid() });
const WorkflowEvalBody = z.object({
  workflowId: z.string().regex(WORKFLOW_ID_RE),
  cases: z.array(z.unknown()).min(1).max(5),
  tier: z.enum(["casual", "serious"]).default("casual"),
  capUsd: z.number().min(0.05).max(20),
});
const versionParam = z.object({ v: z.coerce.number().int().min(0) });
const SwitchBody = z
  .object({
    id: z.enum(Object.keys(SWITCHES) as [SwitchId, ...SwitchId[]]),
    on: z.boolean(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export default async function adminMoeContentRoutes(
  fastify: FastifyInstance,
  options: MoeContentRouteOptions = {}
) {
  fastify.addHook("onRequest", fastify.authenticate);
  const guard = (verb: string) =>
    requirePlatformAdmin(fastify, { action: `admin.moe_content.${verb}` });
  const db = () => fastify.adminDb;
  const me = (request: { authUser?: { id: string } }) => request.authUser!.id;
  const keyParam = (params: unknown) => decodeURIComponent((params as { key: string }).key);

  fastify.get(`${P}/keys`, { preHandler: guard("keys") }, async (request) =>
    listKeys(db(), me(request))
  );

  fastify.put(
    `${P}/drafts/:key`,
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_content.draft_save",
        getMetadata: (req) => ({ key: (req.params as { key?: string }).key ?? null }),
      }),
    },
    async (request, reply) => {
      const parsed = SaveDraftBodySchema.safeParse(request.body);
      if (!parsed.success)
        return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
      const out = await saveDraft(db(), me(request), keyParam(request.params), parsed.data);
      if (!out.ok)
        return reply
          .status(out.status)
          .send({ error: out.error, ...(out.tests ? { tests: out.tests } : {}) });
      return out.row;
    }
  );

  fastify.delete(`${P}/drafts/:key`, { preHandler: guard("draft_discard") }, async (request) => ({
    discarded: await discardDraft(db(), me(request), keyParam(request.params)),
  }));

  fastify.delete(`${P}/drafts`, { preHandler: guard("drafts_discard_all") }, async (request) => ({
    discarded: await discardDraft(db(), me(request)),
  }));

  fastify.post(`${P}/tests`, { preHandler: guard("tests") }, async (request) =>
    retest(db(), me(request))
  );

  fastify.post(`${P}/evals`, { preHandler: guard("eval_start") }, async (request, reply) => {
    const parsed = StartEvalBodySchema.safeParse(request.body);
    if (!parsed.success)
      return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
    const out = await startEval(db(), me(request), parsed.data);
    if (!out.ok) return reply.status(out.status).send({ error: out.error });
    return { id: out.id, plan: out.plan };
  });

  // feat/workflows: the caller's draft of a workflow (and every draft it reads) against live, on a few cases.
  fastify.post(
    `${P}/workflow-evals`,
    { preHandler: guard("workflow_eval") },
    async (request, reply) => {
      const parsed = WorkflowEvalBody.safeParse(request.body);
      if (!parsed.success)
        return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
      const report = await evalWorkflowDraft({
        ...parsed.data,
        draft: await draftScope(db(), me(request)),
      });
      request.log.info(
        {
          workflowId: parsed.data.workflowId,
          draftUsd: report.cost.draftUsd,
          liveUsd: report.cost.liveUsd,
        },
        "moe_content.workflow_eval"
      );
      // What the eval spent is a usage row (ours, never the admin's to pay), so it shows with the rest of our spend.
      const spentUsd = report.cost.draftUsd + report.cost.liveUsd;
      if (spentUsd > 0)
        await recordUsageEvent(db(), {
          idempotencyKey: `workflow-eval:${randomUUID()}`,
          userId: me(request),
          provider: "workflow",
          tool: "workflow",
          operation: `workflow_eval.${parsed.data.workflowId}`,
          units: { cases: parsed.data.cases.length },
          providerCostUsd: spentUsd,
          billable: false,
          freeReason: "internal",
          metadata: {
            workflowId: parsed.data.workflowId,
            tier: parsed.data.tier,
            draftUsd: report.cost.draftUsd,
            liveUsd: report.cost.liveUsd,
          },
        }).catch((err) => request.log.error({ err }, "moe_content.workflow_eval_usage"));
      return report;
    }
  );

  fastify.get(`${P}/evals/:id`, { preHandler: guard("eval_read") }, async (request, reply) => {
    const p = idParam.safeParse(request.params);
    if (!p.success) return reply.status(400).send({ error: "invalid_request" });
    const view = await evalView(db(), me(request), p.data.id);
    if (!view) return reply.status(404).send({ error: "eval_not_found" });
    return view;
  });

  fastify.post(
    `${P}/evals/:id/turns`,
    { preHandler: guard("eval_turn") },
    async (request, reply) => {
      const p = idParam.safeParse(request.params);
      const b = EvalTurnBodySchema.safeParse(request.body);
      if (!p.success || !b.success) return reply.status(400).send({ error: "invalid_request" });
      const out = await gradeEvalTurn(db(), me(request), p.data.id, b.data, options.gradeWait);
      if (!out.ok) return reply.status(out.status).send({ error: out.error });
      return {
        spentUsd: out.spentUsd,
        stop: out.stop,
        draftApplied: out.draftApplied,
        contentVersion: out.contentVersion,
      };
    }
  );

  fastify.post(
    `${P}/evals/:id/stop`,
    { preHandler: guard("eval_stop") },
    async (request, reply) => {
      const p = idParam.safeParse(request.params);
      if (!p.success) return reply.status(400).send({ error: "invalid_request" });
      if (!(await stopEval(db(), me(request), p.data.id)))
        return reply.status(404).send({ error: "eval_not_running" });
      return { stopped: true };
    }
  );

  fastify.post(
    `${P}/publish`,
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_content.publish",
        getMetadata: (req) => {
          const b = (req.body ?? {}) as Record<string, unknown>;
          return { expectedVersion: b.expectedVersion ?? null, keys: b.keys ?? null };
        },
      }),
    },
    async (request, reply) => {
      const parsed = PublishBodySchema.safeParse(request.body);
      if (!parsed.success)
        return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
      const out = await publish(db(), fastify.redis ?? null, me(request), parsed.data);
      if (!out.ok) return reply.status(out.status).send(out.body);
      return { version: out.version };
    }
  );

  fastify.get(`${P}/versions`, { preHandler: guard("versions") }, async (request, reply) => {
    const q = versionsQuery.safeParse(request.query);
    if (!q.success) return reply.status(400).send({ error: "invalid_query" });
    return listVersions(db(), q.data);
  });

  fastify.get(
    `${P}/versions/diff`,
    { preHandler: guard("versions_diff") },
    async (request, reply) => {
      const q = diffQuery.safeParse(request.query);
      if (!q.success) return reply.status(400).send({ error: "invalid_query" });
      const out = await diffVersions(db(), q.data.a, q.data.b);
      if (!out) return reply.status(404).send({ error: "no_such_version" });
      return out;
    }
  );

  fastify.get(`${P}/switches`, { preHandler: guard("switches") }, async () => listSwitches(db()));

  // A one-click switch (A4): publishes straight to live, no draft and no tests (Joshua's decision); audited with the
  // switch and the value it was set to.
  fastify.post(
    `${P}/switches`,
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_content.switch",
        getMetadata: (req) => {
          const b = (req.body ?? {}) as Record<string, unknown>;
          return { id: b.id ?? null, on: b.on ?? null, expectedVersion: b.expectedVersion ?? null };
        },
      }),
    },
    async (request, reply) => {
      const parsed = SwitchBody.safeParse(request.body);
      if (!parsed.success)
        return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
      const out = await setSwitch(db(), fastify.redis ?? null, me(request), parsed.data);
      if (!out.ok) return reply.status(out.status).send(out.body);
      return { version: out.version };
    }
  );

  fastify.post(
    `${P}/versions/:v/rollback`,
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_content.rollback",
        getMetadata: (req) => ({ to: (req.params as { v?: string }).v ?? null }),
      }),
    },
    async (request, reply) => {
      const p = versionParam.safeParse(request.params);
      const b = RollbackBodySchema.safeParse(request.body);
      if (!p.success || !b.success) return reply.status(400).send({ error: "invalid_request" });
      const out = await rollback(db(), fastify.redis ?? null, me(request), p.data.v, b.data);
      if (!out.ok) return reply.status(out.status).send(out.body);
      return { version: out.version, defaultDrift: out.defaultDrift ?? [] };
    }
  );
}
