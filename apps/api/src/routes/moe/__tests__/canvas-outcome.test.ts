/**
 * What the page did with Moe's canvas action (POST /moe/canvas/outcome, H4) on a real database (CI Postgres): the word
 * reaches the turn that owns the chat, the first word is kept, and a word for someone else's run, for a turn that is
 * not the chat's any more, or a made-up outcome is refused.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import {
  createCanvasConfirm,
  deliverCanvasReport,
  registerCanvasOutcomeRoute,
} from "../canvas-outcome.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe("a word that comes after the turn's wait", () => {
  it("is still there for the late look before the ledger is saved", async () => {
    const at = { runId: "late-run", roundId: "late-round" };
    const turn = createCanvasConfirm(null, at);
    await expect(turn.wait("blk-late", 1)).resolves.toBeNull();
    await deliverCanvasReport(null, { ...at, confirm: "blk-late" }, { outcome: "applied" });
    await expect(turn.peek("blk-late")).resolves.toEqual({ outcome: "applied" });
  });
});

describe.runIf(RUN)("Moe canvas outcome route", () => {
  const orgId = "00000000-0000-0000-0000-0000000008c1";
  const userId = "00000000-0000-0000-0000-0000000008c2";
  const otherId = "00000000-0000-0000-0000-0000000008c3";
  const clerkOrgId = "clerk_8c1";
  const clerkUserId = "clerk_u_8c2";
  const wsId = "00000000-0000-0000-0000-0000000008c4";
  const runId = "00000000-0000-0000-0000-0000000008c5";
  const roundId = "00000000-0000-4000-8000-0000000008c6";
  const oldRound = "00000000-0000-4000-8000-0000000008c7";
  const headers = { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };
  const others = { "x-test-user-id": otherId, "x-test-clerk-org-id": clerkOrgId };

  let harness: Harness;
  const post = (payload: unknown, as: Record<string, string> = headers) =>
    harness.fastify.inject({
      method: "POST",
      url: "/moe/canvas/outcome",
      headers: as,
      payload: payload as never,
    });

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      routes: (fastify) => registerCanvasOutcomeRoute(fastify),
    });
    const m = harness.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 8C', true)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
              (${userId}, 'u8c2@rls.test', 'U 8C2', ${clerkUserId}),
              (${otherId}, 'u8c3@rls.test', 'U 8C3', 'clerk_u_8c3')
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS 8C', ${userId}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${wsId}, ${userId}, 'owner'), (${wsId}, ${otherId}, 'editor')
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status, round_id)
            VALUES (${runId}, ${wsId}, ${userId}, 'Canvas', 'running', ${roundId})`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM users WHERE id IN (${userId}, ${otherId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("tells the running turn what the page did, and keeps the first word", async () => {
    const turn = createCanvasConfirm(null, { runId, roundId });
    const waiting = turn.wait("blk-1", 10_000);
    const res = await post({
      runId,
      roundId,
      confirmId: "blk-1",
      outcome: "skipped",
      reason: "refused",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ stored: true });
    await expect(waiting).resolves.toEqual({ outcome: "skipped", reason: "refused" });

    const again = await post({ runId, roundId, confirmId: "blk-1", outcome: "applied" });
    expect(again.json()).toEqual({ stored: false, duplicate: true });
    await expect(turn.peek("blk-1")).resolves.toEqual({ outcome: "skipped", reason: "refused" });
  });

  it("refuses a word for a turn that no longer owns the chat, for someone else's run, or made up", async () => {
    expect(
      (await post({ runId, roundId: oldRound, confirmId: "blk-2", outcome: "applied" })).statusCode
    ).toBe(404);
    expect(
      (await post({ runId, roundId, confirmId: "blk-2", outcome: "applied" }, others)).statusCode
    ).toBe(404);
    expect((await post({ runId, roundId, confirmId: "blk-2", outcome: "done" })).statusCode).toBe(
      400
    );
    expect((await post({ runId, confirmId: "blk-2", outcome: "applied" })).statusCode).toBe(400);
    await expect(createCanvasConfirm(null, { runId, roundId }).peek("blk-2")).resolves.toBeNull();
  });
});
