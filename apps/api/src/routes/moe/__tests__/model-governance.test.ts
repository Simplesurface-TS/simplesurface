/**
 * Model governance (A4, 28 Oct 2026; supersedes the 2026-08-13 ruling) — route-level regression test.
 *
 * Moe's research model has one owner, the Bench: the content key `model:research.<tier>`, else code's default
 * (moe-next/models.ts modelFor). Not the client (a `modelId` on the request is ignored), not an admin default
 * (`moe_models.is_default` is no longer read), not the chat (a continuation moves to the Bench's model on its next
 * turn, whatever model it started on, even one the registry no longer has).
 */
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import { modelFor, TIERS } from "../../../moe-next/models.js";
import { snapshotOf } from "../../../moe-content/cache.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)(
  "Model governance — the Bench is the only owner of Moe's research model",
  () => {
    const orgId = "00000000-0000-0000-0000-0000000008f1";
    const userId = "00000000-0000-0000-0000-0000000008f2";
    const clerkOrgId = "clerk_8f1";
    const clerkUserId = "clerk_u_8f2";
    const wsId = "00000000-0000-0000-0000-0000000008f3";
    const oldRunId = "00000000-0000-0000-0000-0000000008f4";
    // A second, user-visible model made the admin default for this suite: it must have no effect.
    const ADMIN_DEFAULT = "claude-haiku-4-5";
    // A Bench pick that is not code's default, so "the Bench wins" is a real difference.
    const BENCH_PICK = "kimi-k3";

    let harness: Harness;
    const turn = fakeTurn();
    const lastModel = () => turn.calls.at(-1)?.agent.model;

    beforeAll(async () => {
      harness = await createHarness({
        useRealDb: true,
        fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
        orchestrator: { runTurn: turn },
      });

      const m = harness.migratorClient!;
      await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 8F', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
      await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u8f2@rls.test', 'U 8F2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
      await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 8F', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
      await m`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
      await m`
      INSERT INTO moe_models (model_id, enabled, user_visible, is_default, sort_order)
      VALUES (${ADMIN_DEFAULT}, true, true, false, 1)
      ON CONFLICT (model_id) DO NOTHING`;
      // An admin default that would once have overridden the Bench.
      await m`UPDATE moe_models SET is_default = false WHERE is_default = true`;
      await m`UPDATE moe_models SET is_default = true WHERE model_id = ${ADMIN_DEFAULT}`;
      // A chat that started on a model the registry no longer has (the old per-chat pin).
      await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, model_id, status)
      VALUES (${oldRunId}, ${wsId}, ${userId}, 'old chat', 'a-model-that-is-gone', 'completed')
      ON CONFLICT (id) DO NOTHING`;
    });

    afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

    afterAll(async () => {
      if (!harness) return;
      const m = harness.migratorClient!;
      await m`UPDATE moe_models SET is_default = false WHERE model_id = ${ADMIN_DEFAULT}`;
      await m`UPDATE moe_models SET is_default = true WHERE model_id = 'claude-sonnet-4-6'`;
      await m`DELETE FROM moe_messages WHERE run_id IN (SELECT id FROM moe_runs WHERE workspace_id = ${wsId})`;
      await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
      await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
      await m`DELETE FROM workspaces WHERE id = ${wsId}`;
      await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
      await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
      await m`DELETE FROM users WHERE id = ${userId}`;
      await m`DELETE FROM orgs WHERE id = ${orgId}`;
      await harness.close();
    });

    const ask = async (body: Record<string, unknown>) => {
      const events = await collectSse(harness.injectSseStream(`/workspaces/${wsId}/moe/run`, body));
      return events.find((e) => e.type === "run:started") as { runId: string } | undefined;
    };

    it("runs a fresh chat on code's default: no admin default, no client modelId", async () => {
      const started = await ask({ prompt: "Steer me onto another model.", modelId: ADMIN_DEFAULT });
      expect(started).toBeTruthy();
      expect(lastModel()).toBe(TIERS.casual.models.research);
      expect(lastModel()).toBe(modelFor("casual", "research"));
      const rows = (await harness.migratorClient!`
      SELECT model_id FROM moe_runs WHERE id = ${started!.runId}
    `) as unknown as Array<{ model_id: string | null }>;
      // No longer a pin: a new chat stores none.
      expect(rows[0]!.model_id).toBeNull();
    });

    it("the Bench's pick wins over code's default", async () => {
      setSnapshot(snapshotOf(9, { "model:research.casual": { v: BENCH_PICK, base: null } }));
      expect(await ask({ prompt: "Which model am I on?" })).toBeTruthy();
      expect(lastModel()).toBe(BENCH_PICK);
    });

    it("a chat that started on another model moves to the Bench's model on its next turn", async () => {
      setSnapshot(snapshotOf(9, { "model:research.casual": { v: BENCH_PICK, base: null } }));
      const started = await ask({ prompt: "And now?", sessionId: oldRunId });
      expect(started?.runId).toBe(oldRunId);
      expect(lastModel()).toBe(BENCH_PICK);
    });
  }
);
