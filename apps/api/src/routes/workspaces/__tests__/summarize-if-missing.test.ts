/**
 * Sprint 27.2.4 — endpoint tests for
 *   POST /workspaces/:wsId/blocks/:blockId/summarize-if-missing
 *
 * Mirrors the moe-runs / skill-runs-cancel test harness style: real
 * Postgres + clerk-auth plugin so RLS + authz exercise end-to-end.
 * Skipped without DATABASE_URL.
 *
 * `summarizeBlock` is mocked at the module boundary via vi.mock so we
 * don't pay the live Anthropic-API cost (and so the discriminator
 * branches are deterministic).
 *
 * Coverage matrix:
 *   - 401: missing auth header
 *   - 404: caller is not a member of the workspace (look-alike for
 *     "no such block" — RLS-style isolation)
 *   - 200 + already_fresh: block has a current model+prompt+hash summary
 *   - 200 + computed: block has no summary, mocked summarizeBlock
 *     returns kind:"summary"; persisted to canvas_states
 *   - 200 + skipped/unsupported_block_type: image block
 *   - 202 + in_progress: a concurrent call seeded into the in-flight
 *     set returns 202 without invoking summarizeBlock
 *   - 404: canvas exists but block id unknown
 *   - 404: canvas does not exist for the workspace
 */

import "dotenv/config";
import { provisionAccount } from "../../../lib/credits/provisioning.js";
import type { Database } from "../../../db/index.js";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import {
  computeSourceHash,
  SUMMARIZE_MODEL_CURRENT,
  SUMMARIZE_PROMPT_VERSION_CURRENT,
  type BlockSummary,
  type CanvasBlock,
} from "@simplesurface/shared";

// Hoist the mock — vi.mock is hoisted to the top of the file by Vitest.
// We export from the mock so each test can drive the discriminator the
// route observes.
const summarizeBlockMock = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/summarize/index.js", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/summarize/index.js")>(
    "../../../lib/summarize/index.js"
  );
  return {
    ...actual,
    summarizeBlock: summarizeBlockMock,
  };
});

import summarizeIfMissingRoutes, {
  _addInFlightForTests,
  _resetInFlightForTests,
} from "../summarize-if-missing.js";
import {
  WORKSPACE_DAILY_BUDGET_USD,
  _seedDailySpend,
  _resetSummarizeState,
} from "../../../lib/summarize/trigger.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

async function startHarness(): Promise<{
  fastify: FastifyInstance;
  baseUrl: string;
  close: () => Promise<void>;
  runtimeClient: ReturnType<typeof postgres>;
  migratorClient: ReturnType<typeof postgres>;
}> {
  process.env.NODE_ENV =
    process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");

  const runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
  const migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const db = drizzle(runtimeClient);
  const adminDb = drizzle(migratorClient);

  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
  // The credit gate's decorators (plugins/db.ts): names for "ask your admin", and the lazy personal account.
  fastify.decorate("orgAdminNames", async () => []);
  fastify.decorate("ensureUserBillingAccount", async (uid: string) => {
    await provisionAccount(adminDb as unknown as Database, {
      ownerType: "user",
      ownerId: uid,
    }).catch(() => undefined);
  });
  await fastify.register(clerkAuthPlugin, {});
  await fastify.register(summarizeIfMissingRoutes);

  await fastify.listen({ port: 0, host: "127.0.0.1" });
  const addr = fastify.server.address() as AddressInfo;
  return {
    fastify,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    runtimeClient,
    migratorClient,
    async close() {
      await fastify.close();
      await runtimeClient.end();
      await migratorClient.end();
    },
  };
}

describe.runIf(RUN)(
  "POST /workspaces/:wsId/blocks/:blockId/summarize-if-missing (Sprint 27.2.4)",
  () => {
    // Distinct ID block (2724_) so we don't collide with neighbour suites.
    const orgId = "00000000-0000-0000-0000-000000272401";
    const userId = "00000000-0000-0000-0000-000000272402"; // member of wsId
    const outsiderUserId = "00000000-0000-0000-0000-000000272403"; // NOT a member of wsId
    const clerkOrgId = "clerk_2724_org";
    const clerkUserId = "clerk_2724_member";
    const clerkOutsiderId = "clerk_2724_outsider";
    const wsId = "00000000-0000-0000-0000-000000272404";
    const wsWithoutCanvasId = "00000000-0000-0000-0000-000000272405";
    const outsiderOrgId = "00000000-0000-0000-0000-000000272406";
    const accountId = "00000000-0000-0000-0000-000000272407";

    // Block ids used in fixtures.
    const eligibleBlockId = "blk-text-eligible";
    const freshSummaryBlockId = "blk-text-fresh-summary";
    const imageBlockId = "blk-image";
    const inFlightTestBlockId = "blk-text-in-flight";

    let harness: Awaited<ReturnType<typeof startHarness>>;

    beforeAll(async () => {
      harness = await startHarness();
      const m = harness.migratorClient;
      await m`
        INSERT INTO orgs (id, clerk_org_id, name) VALUES
          (${orgId}, ${clerkOrgId}, 'Org 2724'),
          (${outsiderOrgId}, 'clerk_2724_outsider_org', 'Org 2724 Outsider')
        ON CONFLICT (clerk_org_id) DO NOTHING`;
      await m`
        INSERT INTO users (id, email, name, clerk_user_id) VALUES
          (${userId}, 'u2724member@rls.test', 'Member 2724', ${clerkUserId}),
          (${outsiderUserId}, 'u2724outsider@rls.test', 'Outsider 2724', ${clerkOutsiderId})
        ON CONFLICT (clerk_user_id) DO NOTHING`;
      await m`
        INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
          (${wsId}, 'WS 2724', ${userId}, ${orgId}),
          (${wsWithoutCanvasId}, 'WS 2724 No-Canvas', ${userId}, ${orgId})
        ON CONFLICT (id) DO NOTHING`;
      await m`
        INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
          (${wsId}, ${userId}, 'owner'),
          (${wsWithoutCanvasId}, ${userId}, 'owner')
        ON CONFLICT DO NOTHING`;
      // Funded account so the metering test's event is billable and settles.
      await m`
        INSERT INTO credit_accounts
          (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
          VALUES (${accountId}, 'user', ${userId}, 'trial', 1000, 1000)
        ON CONFLICT (id) DO NOTHING`;
    });

    afterAll(async () => {
      if (!harness) return;
      const m = harness.migratorClient;
      await m`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
      await m`DELETE FROM metered_usage_events WHERE workspace_id = ${wsId}`;
      await m`DELETE FROM credit_accounts WHERE id = ${accountId}`;
      await m`DELETE FROM canvas_states WHERE workspace_id IN (${wsId}, ${wsWithoutCanvasId})`;
      await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${wsWithoutCanvasId})`;
      await m`DELETE FROM workspaces WHERE id IN (${wsId}, ${wsWithoutCanvasId})`;
      await m`DELETE FROM users WHERE id IN (${userId}, ${outsiderUserId})`;
      await m`DELETE FROM orgs WHERE id IN (${orgId}, ${outsiderOrgId})`;
      await harness.close();
    });

    afterEach(async () => {
      _resetInFlightForTests();
      summarizeBlockMock.mockReset();
      // Wipe canvas_states + metering rows between tests so fixtures don't leak.
      const m = harness.migratorClient;
      await m`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
      await m`DELETE FROM metered_usage_events WHERE workspace_id = ${wsId}`;
      await m`DELETE FROM canvas_states WHERE workspace_id IN (${wsId}, ${wsWithoutCanvasId})`;
    });

    /** Build a v3 text block fixture. */
    function textBlock(id: string, content: string, summary?: BlockSummary): CanvasBlock {
      return {
        id,
        schemaVersion: 3,
        type: "text",
        x: 0,
        y: 0,
        width: 360,
        height: 120,
        data: {
          type: "text",
          content,
          ...(summary ? { summary } : {}),
        },
        tags: [],
        locked: false,
        createdAt: "2026-05-05T00:00:00Z",
        updatedAt: "2026-05-05T00:00:00Z",
      };
    }

    function imageBlock(id: string): CanvasBlock {
      return {
        id,
        schemaVersion: 3,
        type: "image",
        x: 0,
        y: 0,
        width: 320,
        height: 240,
        data: {
          type: "image",
          gcsPath: "gs://bucket/path.png",
          widthPx: 320,
          heightPx: 240,
          alt: "Test image",
        },
        tags: [],
        locked: false,
        createdAt: "2026-05-05T00:00:00Z",
        updatedAt: "2026-05-05T00:00:00Z",
      };
    }

    /** Seed canvas_states for wsId with the given blocks. */
    async function seedCanvas(blocks: CanvasBlock[]): Promise<void> {
      const m = harness.migratorClient;
      await m`
        INSERT INTO canvas_states (workspace_id, user_id, blocks, connections, viewport, version, updated_by)
        VALUES (${wsId}, ${userId}, ${JSON.stringify(blocks)}::jsonb, '[]'::jsonb,
                '{"zoom":1,"panX":0,"panY":0}'::jsonb, 1, ${userId})
        ON CONFLICT (workspace_id, user_id) DO UPDATE SET blocks = EXCLUDED.blocks`;
    }

    function authHeaders(testUserId: string): Record<string, string> {
      return {
        "x-test-user-id": testUserId,
        "x-test-clerk-org-id": clerkOrgId,
      };
    }

    /* ── Tests ──────────────────────────────────────────────── */

    it("401 with no auth header", async () => {
      await seedCanvas([textBlock(eligibleBlockId, "x".repeat(3000))]);
      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/blocks/${eligibleBlockId}/summarize-if-missing`,
        { method: "POST" }
      );
      expect(resp.status).toBe(401);
      expect(summarizeBlockMock).not.toHaveBeenCalled();
    });

    it("404 when caller is NOT a member of the workspace (no info leak)", async () => {
      await seedCanvas([textBlock(eligibleBlockId, "x".repeat(3000))]);
      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/blocks/${eligibleBlockId}/summarize-if-missing`,
        { method: "POST", headers: authHeaders(outsiderUserId) }
      );
      // requireWorkspaceAccess sends 404 when role is null.
      expect(resp.status).toBe(404);
      expect(summarizeBlockMock).not.toHaveBeenCalled();
    });

    it("200 + already_fresh when the block carries a current-model summary", async () => {
      const content = "long content ".repeat(200);
      const fresh: BlockSummary = {
        text: "cached summary",
        model: SUMMARIZE_MODEL_CURRENT,
        promptVersion: SUMMARIZE_PROMPT_VERSION_CURRENT,
        sourceHash: computeSourceHash(content),
        computedAt: "2026-05-05T11:00:00Z",
      };
      await seedCanvas([textBlock(freshSummaryBlockId, content, fresh)]);

      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/blocks/${freshSummaryBlockId}/summarize-if-missing`,
        { method: "POST", headers: authHeaders(userId) }
      );
      expect(resp.status).toBe(200);
      const body = (await resp.json()) as { kind: string; summary: BlockSummary };
      expect(body.kind).toBe("already_fresh");
      expect(body.summary.text).toBe("cached summary");
      expect(summarizeBlockMock).not.toHaveBeenCalled();
    });

    it("200 + computed when the block has no summary; persists to canvas_states", async () => {
      const content = "x".repeat(3000);
      await seedCanvas([textBlock(eligibleBlockId, content)]);

      const newSummary: BlockSummary = {
        text: "freshly computed summary",
        model: SUMMARIZE_MODEL_CURRENT,
        promptVersion: SUMMARIZE_PROMPT_VERSION_CURRENT,
        sourceHash: computeSourceHash(content),
        computedAt: "2026-05-05T11:30:00Z",
      };
      const usage = {
        inputTokens: 900,
        outputTokens: 120,
        cachedInputTokens: 0,
        cacheCreationInputTokens: 0,
      };
      summarizeBlockMock.mockResolvedValueOnce({ kind: "summary", summary: newSummary, usage });

      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/blocks/${eligibleBlockId}/summarize-if-missing`,
        { method: "POST", headers: authHeaders(userId) }
      );
      expect(resp.status).toBe(200);
      const body = (await resp.json()) as { kind: string; summary: BlockSummary };
      expect(body.kind).toBe("computed");
      expect(body.summary.text).toBe("freshly computed summary");

      // Persisted to canvas_states.
      const m = harness.migratorClient;
      const [row] = await m<
        { blocks: CanvasBlock[] }[]
      >`SELECT blocks FROM canvas_states WHERE workspace_id = ${wsId}`;
      const persistedBlock = (row?.blocks ?? []).find((b) => b.id === eligibleBlockId);
      expect(persistedBlock?.data.type).toBe("text");
      if (persistedBlock?.data.type === "text") {
        expect(persistedBlock.data.summary?.text).toBe("freshly computed summary");
      }
      expect(summarizeBlockMock).toHaveBeenCalledOnce();
    });

    it("FIXES-AUDIT PR1: a computed summary is metered onto the billing spine", async () => {
      // Was a live billing leak (audit defect 4): this endpoint called the
      // paid Haiku summarizer with zero metering. Deleting the metering
      // block in the route must fail this test.
      const content = "y".repeat(3000);
      await seedCanvas([textBlock(eligibleBlockId, content)]);

      const newSummary: BlockSummary = {
        text: "billed summary",
        model: SUMMARIZE_MODEL_CURRENT,
        promptVersion: SUMMARIZE_PROMPT_VERSION_CURRENT,
        sourceHash: computeSourceHash(content),
        computedAt: "2026-05-05T12:00:00Z",
      };
      const usage = {
        inputTokens: 900,
        outputTokens: 120,
        cachedInputTokens: 0,
        cacheCreationInputTokens: 0,
      };
      summarizeBlockMock.mockResolvedValueOnce({ kind: "summary", summary: newSummary, usage });

      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/blocks/${eligibleBlockId}/summarize-if-missing`,
        { method: "POST", headers: authHeaders(userId) }
      );
      expect(resp.status).toBe(200);

      const m = harness.migratorClient;
      const events = await m<{ operation: string; model: string; provider: string }[]>`
        SELECT operation, model, provider FROM metered_usage_events
        WHERE workspace_id = ${wsId} AND operation = 'llm.block_summarize'`;
      expect(events).toHaveLength(1);
      expect(events[0]!.model).toBe(SUMMARIZE_MODEL_CURRENT);
      expect(events[0]!.provider).toBe("anthropic");

      const [ledgerRow] = await m<{ credits: number }[]>`
        SELECT credits FROM credit_ledger WHERE account_id = ${accountId}`;
      // The real regression guard is `ledgerRow` existing at all — that's
      // what proves the metering block wasn't deleted. Since 2026-09-04
      // (floor-and-carry, queue item 03) a lone small summarize call can
      // legitimately settle for ZERO credits (carried as the account's
      // remainder rather than force-rounded up), so `credits` is no
      // longer guaranteed strictly negative — only guaranteed non-
      // positive (a debit, never a grant).
      expect(ledgerRow).toBeDefined();
      expect(Number(ledgerRow!.credits)).toBeLessThanOrEqual(0);
    });

    it("FIXES-AUDIT-2026-07-10 §Round 2: an over-budget workspace is skipped — no LLM call, no metered event", async () => {
      // The route debited the same in-memory daily tripwire the canvas-PUT
      // sibling reads before spending, but never consulted it itself — a
      // workspace that blew its budget via one entry point could still
      // spend unboundedly through this one. Seed straight to the cap
      // rather than driving it up via real calls.
      const content = "budget ".repeat(500);
      await seedCanvas([textBlock(eligibleBlockId, content)]);
      _seedDailySpend(wsId, WORKSPACE_DAILY_BUDGET_USD);
      try {
        const resp = await fetch(
          `${harness.baseUrl}/workspaces/${wsId}/blocks/${eligibleBlockId}/summarize-if-missing`,
          { method: "POST", headers: authHeaders(userId) }
        );
        expect(resp.status).toBe(200);
        const body = (await resp.json()) as { kind: string; reason: string };
        expect(body.kind).toBe("skipped");
        expect(body.reason).toBe("budget_exceeded");
        expect(summarizeBlockMock).not.toHaveBeenCalled();

        const m = harness.migratorClient;
        const events = await m<{ operation: string }[]>`
          SELECT operation FROM metered_usage_events
          WHERE workspace_id = ${wsId} AND operation = 'llm.block_summarize'`;
        expect(events).toHaveLength(0);
      } finally {
        // Module-global state (the same tripwire production relies on) —
        // MUST reset regardless of pass/fail so later tests in this file
        // never see this workspace as still over budget.
        _resetSummarizeState();
      }
    });

    it("200 + skipped:unsupported_block_type for an image block", async () => {
      await seedCanvas([imageBlock(imageBlockId)]);
      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/blocks/${imageBlockId}/summarize-if-missing`,
        { method: "POST", headers: authHeaders(userId) }
      );
      expect(resp.status).toBe(200);
      const body = (await resp.json()) as { kind: string; reason: string };
      expect(body.kind).toBe("skipped");
      expect(body.reason).toBe("unsupported_block_type");
      expect(summarizeBlockMock).not.toHaveBeenCalled();
    });

    it("202 + in_progress when a concurrent call is already in flight", async () => {
      await seedCanvas([textBlock(inFlightTestBlockId, "x".repeat(3000))]);
      // Simulate a concurrent caller having already entered the
      // critical section by seeding the in-flight set directly.
      _addInFlightForTests(wsId, inFlightTestBlockId);

      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/blocks/${inFlightTestBlockId}/summarize-if-missing`,
        { method: "POST", headers: authHeaders(userId) }
      );
      expect(resp.status).toBe(202);
      const body = (await resp.json()) as { kind: string };
      expect(body.kind).toBe("in_progress");
      expect(summarizeBlockMock).not.toHaveBeenCalled();
    });

    it("404 when the block id does not exist in the canvas", async () => {
      await seedCanvas([textBlock(eligibleBlockId, "x".repeat(3000))]);
      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/blocks/blk-does-not-exist/summarize-if-missing`,
        { method: "POST", headers: authHeaders(userId) }
      );
      expect(resp.status).toBe(404);
      expect(summarizeBlockMock).not.toHaveBeenCalled();
    });

    it("404 when the canvas does not exist for the workspace", async () => {
      // wsWithoutCanvasId has no canvas_states row.
      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsWithoutCanvasId}/blocks/anything/summarize-if-missing`,
        { method: "POST", headers: authHeaders(userId) }
      );
      expect(resp.status).toBe(404);
      expect(summarizeBlockMock).not.toHaveBeenCalled();
    });

    // Launch A-N5, review B1: this paid path asks the credit gate up front. A company member with no shared balance
    // (and no personal account) is refused before any model call, and no personal balance is made for them.
    it("A-N5: a company member with no balance is refused up front; nothing is spent or provisioned", async () => {
      const m = harness.migratorClient;
      await seedCanvas([textBlock(eligibleBlockId, "y".repeat(3000))]);
      await m`UPDATE credit_accounts SET owner_id = ${outsiderUserId} WHERE id = ${accountId}`;
      try {
        summarizeBlockMock.mockClear();
        const resp = await fetch(
          `${harness.baseUrl}/workspaces/${wsId}/blocks/${eligibleBlockId}/summarize-if-missing`,
          { method: "POST", headers: authHeaders(userId) }
        );
        expect(resp.status).toBe(402);
        const body = (await resp.json()) as { error: string; scope: string };
        expect(body).toMatchObject({ error: "org_balance_not_set_up", scope: "org" });
        expect(summarizeBlockMock).not.toHaveBeenCalled();
        const accounts = await m`SELECT id FROM credit_accounts WHERE owner_id = ${userId}`;
        expect(accounts).toHaveLength(0);
      } finally {
        await m`UPDATE credit_accounts SET owner_id = ${userId} WHERE id = ${accountId}`;
      }
    });
  }
);
