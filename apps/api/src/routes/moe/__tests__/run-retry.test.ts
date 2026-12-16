/**
 * When a model host fails, the chat says so (not "try rephrasing"), the run row records why, and Retry re-runs the
 * stored question without storing a second copy of it.
 *
 * Seen on staging (13 Oct): with Together out of credit (402) and the Fireworks fallback answering 404, every turn
 * ended in the generic "try rephrasing" text, and each Resume stored the question again (three copies).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Persistence from "../persistence.js";

const finalized = vi.hoisted(() => [] as Array<{ status: string; stopReason: string | null }>);
vi.mock("../persistence.js", async (importOriginal) => {
  const actual = await importOriginal<typeof Persistence>();
  return {
    ...actual,
    finalizeRun: vi.fn(
      async (
        db: Parameters<typeof actual.finalizeRun>[0],
        ctx: Parameters<typeof actual.finalizeRun>[1],
        input: Parameters<typeof actual.finalizeRun>[2]
      ) => {
        finalized.push({ status: input.status, stopReason: input.stopReason });
        return actual.finalizeRun(db, ctx, input);
      }
    ),
  };
});

import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import { HostError } from "../../../moe-next/llm.js";
import type { runAgentTurn } from "../../../moe-next/run.js";

const hostsDown = () =>
  new HostError(
    "fireworks 404: Model not found; fallback: together 402: credit limit reached",
    false
  );

/** Fails like the outage on its first call, then answers. */
function failsOnceThenAnswers(): typeof runAgentTurn & { calls: TurnInput[] } {
  const answer = fakeTurn();
  const calls: TurnInput[] = [];
  const run = async (input: TurnInput) => {
    calls.push(input);
    if (calls.length === 1) throw hostsDown();
    return answer(input);
  };
  return Object.assign(run, { calls });
}

describe("Moe run — a model host failure", () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({
      orchestrator: { runTurn: fakeTurn({ error: hostsDown() }) },
    });
  });

  afterAll(async () => {
    await harness?.close();
  });

  it(
    "sends the model_unavailable reason and records it on the run",
    { timeout: 30_000 },
    async () => {
      finalized.length = 0;
      const events = await collectSse(
        harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
          prompt: "Size the EV market",
          sessionId: newSessionId(),
        })
      );
      const errored = events.find((e) => e.type === "run:errored") as
        | { error?: string }
        | undefined;
      expect(errored?.error).toBe("model_unavailable");
      const deadline = Date.now() + 10_000;
      while (finalized.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(finalized[0]).toEqual({ status: "errored", stopReason: "model_unavailable" });
    }
  );
});

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — Retry re-runs the stored question", () => {
  const orgId = "00000000-0000-0000-0000-0000000009a1";
  const userId = "00000000-0000-0000-0000-0000000009a2";
  const clerkOrgId = "clerk_9a1";
  const clerkUserId = "clerk_u_9a2";
  const wsId = "00000000-0000-0000-0000-0000000009a3";

  let harness: Harness;
  const turn = failsOnceThenAnswers();

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn },
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 9A', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u9a2@rls.test', 'U 9A2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 9A', ${userId}, ${orgId})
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
    "keeps one copy of the question however the turn is retried",
    { timeout: 60_000 },
    async () => {
      const prompt = "What was EV market share in 2024?";
      const first = await collectSse(
        harness.injectSseStream(`/workspaces/${wsId}/moe/run`, { prompt })
      );
      const runStarted = first.find((e) => e.type === "run:started") as
        | { runId: string }
        | undefined;
      const runId = runStarted!.runId;
      expect(first.some((e) => e.type === "run:errored")).toBe(true);

      const retry = await collectSse(
        harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
          prompt,
          sessionId: runId,
          retry: true,
        })
      );
      expect(retry.some((e) => e.type === "run:completed")).toBe(true);
      // The retried turn is the same question, not a follow-up to itself.
      expect(turn.calls[1]!.history ?? []).toEqual([]);

      const m = harness.migratorClient!;
      const rows = await m<{ role: string }[]>`
      SELECT role FROM moe_messages WHERE run_id = ${runId} ORDER BY sequence_num`;
      expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
    }
  );
});

describe.runIf(RUN)("Moe run — a second Retry while the first is running", () => {
  const orgId = "00000000-0000-0000-0000-0000000009b1";
  const userId = "00000000-0000-0000-0000-0000000009b2";
  const clerkOrgId = "clerk_9b1";
  const clerkUserId = "clerk_u_9b2";
  const wsId = "00000000-0000-0000-0000-0000000009b3";

  let harness: Harness;
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  const answer = fakeTurn();
  const calls: TurnInput[] = [];
  // Fails like the outage, then the first retry answers only once released.
  const turn = async (input: TurnInput) => {
    calls.push(input);
    if (calls.length === 1) throw hostsDown();
    await released;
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
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 9B', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u9b2@rls.test', 'U 9B2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 9B', ${userId}, ${orgId})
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

  it("refuses it in plain words and starts no second run", { timeout: 60_000 }, async () => {
    const prompt = "What was EV market share in 2024?";
    const first = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, { prompt })
    );
    const started = first.find((e) => e.type === "run:started") as { runId: string } | undefined;
    const runId = started!.runId;
    expect(first.some((e) => e.type === "run:errored")).toBe(true);

    const body = { prompt, sessionId: runId, retry: true };
    const retrying = collectSse(harness.injectSseStream(`/workspaces/${wsId}/moe/run`, body));
    await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 20_000, interval: 20 });

    await expect(
      collectSse(harness.injectSseStream(`/workspaces/${wsId}/moe/run`, body))
    ).rejects.toThrow(/409[\s\S]*retry_running[\s\S]*already trying this question again/);

    release();
    const done = await retrying;
    expect(done.some((e) => e.type === "run:completed")).toBe(true);
    expect(calls).toHaveLength(2);
    const m = harness.migratorClient!;
    const rows = await m<{ role: string }[]>`
      SELECT role FROM moe_messages WHERE run_id = ${runId} ORDER BY sequence_num`;
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
  });
});
