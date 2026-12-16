/**
 * Sprint 8 — multi-turn rehydration end-to-end test.
 *
 * Turn 1: POST /moe/run with no sessionId. Orchestrator persists
 * a run row + a user message + an assistant message, then exits
 * cleanly. Captures the runId from `run:started`.
 *
 * Turn 2: POST /moe/run with the SAME sessionId. The orchestrator
 * should:
 *   (a) update moe_runs.last_message_at (continuation),
 *   (b) SELECT prior messages and prepend them to the Anthropic
 *       messages array, so the MockProvider sees turn 1 history,
 *   (c) persist the new user prompt + the new assistant message,
 *       both with sequence_num > turn 1's rows.
 *
 * The proof is the captured `messages` param on the second
 * MockProvider call: it must contain AT LEAST the turn-1 user
 * message + the turn-1 assistant reply + the new user message.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

// Sprint 12.5c: SKIP_DB_TESTS=1 opt-out for local devs whose .env
// points at a Postgres they aren't running. CI behaviour unchanged.
const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — multi-turn rehydration", () => {
  const orgId = "00000000-0000-0000-0000-0000000008e1";
  const userId = "00000000-0000-0000-0000-0000000008e2";
  const clerkOrgId = "clerk_8e1";
  const clerkUserId = "clerk_u_8e2";
  const wsId = "00000000-0000-0000-0000-0000000008e3";

  let harness: Harness;
  const turn = fakeTurn({
    urls: ["https://example.com/ev-2024", "https://example.com/ev-regions"],
  });

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn },
    });

    // Seed a real workspace + user + membership so the authz +
    // withRLS path succeeds. The harness's fixture uuids are used
    // verbatim by the x-test-user-id header flow.
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 8E', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u8e2@rls.test', 'U 8E2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 8E', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    // Billing lockdown (PR A): the run now lazily provisions + meters a credit
    // account, leaving credit_ledger rows that reference this user via
    // spent_by_user_id (RESTRICT). Clear them before hard-deleting the user
    // (prod never hard-deletes — it tombstones — so this is test-only hygiene).
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("hands turn 1 to the research engine as history on turn 2 with the same sessionId", async () => {
    const turn1 = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "What was EV market share in 2024?",
      })
    );
    const runStarted = turn1.find((e) => e.type === "run:started") as { runId: string } | undefined;
    expect(runStarted).toBeDefined();
    const runId = runStarted!.runId;
    // Turn 1 had no history.
    expect(turn.calls[0]!.history).toEqual([]);

    const turn2 = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "Break that down by region.",
        sessionId: runId,
      })
    );
    expect(turn2.some((e) => e.type === "run:completed")).toBe(true);

    // Turn 2 saw turn 1's question and answer, and not its own prompt twice.
    const history = turn.calls[1]!.history ?? [];
    expect(history.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(history[0]!.text).toContain("EV market share");
    expect(history[1]!.text).toContain("18% of new-car sales");
    expect(turn.calls[1]!.question).toContain("Break that down");
    // Turn 2 was handed turn 1's page, with the passage Moe read, so it can cite it again as s1.
    expect(turn.calls[1]!.earlierSources).toEqual([
      expect.objectContaining({
        url: "https://example.com/ev-2024",
        passages: ["Battery-electric vehicles reached 18% of new-car sales in 2024."],
      }),
    ]);

    const m = harness.migratorClient!;
    const [{ run_count }] = (await m`
      SELECT count(*)::int AS run_count FROM moe_runs WHERE workspace_id = ${wsId}
    `) as unknown as Array<{ run_count: number }>;
    expect(run_count).toBe(1);
    // One user row and one assistant row per turn.
    const [{ msg_count }] = (await m`
      SELECT count(*)::int AS msg_count FROM moe_messages WHERE run_id = ${runId}
    `) as unknown as Array<{ msg_count: number }>;
    expect(msg_count).toBe(4);
    // The second turn's source got a fresh id (s2), not a colliding s1.
    const sources = (await m`
      SELECT source_id FROM moe_sources WHERE session_id = ${runId} ORDER BY source_id
    `) as unknown as Array<{ source_id: string }>;
    expect(sources.map((r) => r.source_id)).toEqual(["s1", "s2"]);
    const [{ status }] = (await m`
      SELECT status FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{ status: string }>;
    expect(status).toBe("completed");
  });
});
