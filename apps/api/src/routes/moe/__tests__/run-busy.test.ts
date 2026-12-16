/**
 * A-1 (22 Oct 2026): one turn at a time per chat. A question sent while the chat is still answering is refused with
 * 409 and a plain line; it never flips the run a second time, never stores the question, and never starts a second
 * turn (which used to get past the 3-run cap and could lose an answer already charged).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Persistence from "../persistence.js";

// Closing the run row is slowed down, so a run that told the chat it ended BEFORE its row was closed would refuse a
// message sent at that moment (the web sends a queued message as soon as it sees the end).
vi.mock("../persistence.js", async (importOriginal) => {
  const actual = await importOriginal<typeof Persistence>();
  return {
    ...actual,
    finalizeRun: vi.fn(async (...args: Parameters<typeof actual.finalizeRun>) => {
      await new Promise((r) => setTimeout(r, 400));
      return actual.finalizeRun(...args);
    }),
  };
});
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import type { runAgentTurn } from "../../../moe-next/run.js";
import { HostError } from "../../../moe-next/llm.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — a new question while the chat is still answering", () => {
  const orgId = "00000000-0000-0000-0000-0000000009c1";
  const userId = "00000000-0000-0000-0000-0000000009c2";
  const clerkOrgId = "clerk_9c1";
  const clerkUserId = "clerk_u_9c2";
  const wsId = "00000000-0000-0000-0000-0000000009c3";

  let harness: Harness;
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  const answer = fakeTurn();
  const calls: TurnInput[] = [];
  // The first turn answers only once released; every later one answers at once.
  const turn = async (input: TurnInput) => {
    calls.push(input);
    if (calls.length === 1) await released;
    return answer(input);
  };

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn as typeof runAgentTurn },
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 9C', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u9c2@rls.test', 'U 9C2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 9C', ${userId}, ${orgId})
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
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it(
    "refuses it with 409 and a plain line, then takes it once the answer is done",
    { timeout: 60_000 },
    async () => {
      const first = collectSse(
        harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
          prompt: "What was EV market share in 2024?",
        })
      );
      await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 20_000, interval: 20 });
      const m = harness.migratorClient!;
      const [run] = await m<{ id: string; status: string }[]>`
      SELECT id, status FROM moe_runs WHERE workspace_id = ${wsId}`;
      expect(run.status).toBe("running");
      const runId = run.id;

      // A plain follow-up (not a Retry) while the first turn runs.
      const followUp = { prompt: "And in 2025?", sessionId: runId };
      await expect(
        collectSse(harness.injectSseStream(`/workspaces/${wsId}/moe/run`, followUp))
      ).rejects.toThrow(/409[\s\S]*run_running[\s\S]*still answering in this chat/);
      // The chat's Resend sends a retry: the refused question was never stored, so it is still run_running.
      await expect(
        collectSse(
          harness.injectSseStream(`/workspaces/${wsId}/moe/run`, { ...followUp, retry: true })
        )
      ).rejects.toThrow(/409[\s\S]*run_running/);
      expect(calls).toHaveLength(1);

      release();
      const done = await first;
      expect(done.some((e) => e.type === "run:completed")).toBe(true);

      // The answer is in: the same follow-up now runs.
      const next = await collectSse(
        harness.injectSseStream(`/workspaces/${wsId}/moe/run`, followUp)
      );
      expect(next.some((e) => e.type === "run:completed")).toBe(true);
      expect(calls).toHaveLength(2);
      const rows = await m<{ role: string }[]>`
      SELECT role FROM moe_messages WHERE run_id = ${runId} ORDER BY sequence_num`;
      // The refused question was never stored.
      expect(rows.map((r) => r.role)).toEqual(["user", "assistant", "user", "assistant"]);
    }
  );
});

describe.runIf(RUN)(
  "Moe run — a message queued during the run is taken the moment the run ends",
  () => {
    const orgId = "00000000-0000-0000-0000-0000000009d1";
    const userId = "00000000-0000-0000-0000-0000000009d2";
    const clerkOrgId = "clerk_9d1";
    const clerkUserId = "clerk_u_9d2";
    const wsId = "00000000-0000-0000-0000-0000000009d3";

    let harness: Harness;
    const answer = fakeTurn();
    let failNext = false;
    const turn = async (input: TurnInput) => {
      if (failNext) {
        failNext = false;
        throw new HostError("together 402: credit limit reached", false);
      }
      return answer(input);
    };

    beforeAll(async () => {
      harness = await createHarness({
        useRealDb: true,
        fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
        orchestrator: { runTurn: turn as typeof runAgentTurn },
      });
      const m = harness.migratorClient!;
      await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 9D', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
      await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u9d2@rls.test', 'U 9D2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
      await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 9D', ${userId}, ${orgId})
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
      await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
      await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
      await m`DELETE FROM users WHERE id = ${userId}`;
      await m`DELETE FROM orgs WHERE id = ${orgId}`;
      await harness.close();
    });

    /** Runs one turn and, the moment its end frame arrives, sends the queued message. */
    const runThenSendQueued = async (sessionId?: string) => {
      let runId = sessionId;
      let queued: Promise<Array<{ type: string }>> | null = null;
      let end = "";
      for await (const e of harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "What was EV market share in 2024?",
        ...(sessionId ? { sessionId } : {}),
      })) {
        if (e.type === "run:started") runId = String(e.runId);
        if (!queued && (e.type === "run:completed" || e.type === "run:errored")) {
          end = e.type;
          queued = collectSse(
            harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
              prompt: "And in 2025?",
              sessionId: runId,
            })
          );
        }
      }
      return { runId: runId!, end, queued: await queued! };
    };

    it("after an answer", { timeout: 60_000 }, async () => {
      const { end, queued } = await runThenSendQueued();
      expect(end).toBe("run:completed");
      expect(queued.some((e) => e.type === "run:completed")).toBe(true);
    });

    it("after a failed turn", { timeout: 60_000 }, async () => {
      failNext = true;
      const { end, queued } = await runThenSendQueued();
      expect(end).toBe("run:errored");
      expect(queued.some((e) => e.type === "run:completed")).toBe(true);
    });
  }
);
