/**
 * Run-lifecycle hardening (PR-2) — no early return strands a run 'running'.
 *
 * `startOrContinueRun` flips a continued run → 'running' as a side effect, so a gate that returned after it would
 * leave the row 'running' forever (no stream ever opens to finalize it). The model-availability gate that used to sit
 * here (a chat locked to a since-disabled model, 400) is gone with the per-chat pin (A4, 28 Oct 2026): the model is the
 * Bench's on every turn. So the same continuation now runs, on the Bench's model, and its row ends 'completed'.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import { modelFor } from "../../../moe-next/models.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — status is never stranded by a validation return", () => {
  const orgId = "00000000-0000-0000-0000-0000000005a0";
  const userId = "00000000-0000-0000-0000-0000000005a1";
  const clerkOrgId = "clerk_5a0";
  const clerkId = "clerk_u_5a1";
  const wsId = "00000000-0000-0000-0000-0000000005a2";
  // A run that started on a model the harness's registry does not enable (only claude-sonnet-4-6 is): the
  // continuation that used to be refused and, before PR-2, stranded the row.
  const disabledModelRunId = "00000000-0000-0000-0000-0000000005a3";

  let harness: Harness;
  const turn = fakeTurn();

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId: clerkId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: {
        runTurn: turn,
      },
    });
    const m = harness.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 5a', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'u5a1@rls.test', 'Leak Test', ${clerkId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${wsId}, 'WS 5a', ${userId}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role)
      VALUES (${wsId}, ${userId}, 'owner') ON CONFLICT DO NOTHING`;
    // A prior, already-COMPLETED turn locked to the now-disabled model.
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status, model_id)
      VALUES (${disabledModelRunId}, ${wsId}, ${userId}, 'Prior turn', 'completed', 'claude-opus-4-1')
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_messages WHERE run_id = ${disabledModelRunId}`;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("continues the chat on the Bench's model and leaves the run 'completed' (not 'running')", async () => {
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "keep going",
        sessionId: disabledModelRunId,
      })
    );
    expect(events.find((e) => e.type === "run:started")).toMatchObject({
      runId: disabledModelRunId,
    });
    expect(turn.calls.at(-1)?.agent.model).toBe(modelFor("casual", "research"));

    const [row] = await harness.migratorClient!`
      SELECT status FROM moe_runs WHERE id = ${disabledModelRunId}`;
    expect(row?.status).toBe("completed");
  });
});
