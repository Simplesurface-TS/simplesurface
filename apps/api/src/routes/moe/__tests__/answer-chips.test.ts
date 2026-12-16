/**
 * The chips Moe writes with its answer, on a real database (CI Postgres): the turn saves them on the thread state
 * (file-store.ts saveAnswerChips) and GET /moe/file/thread/:threadId gives them back, one kind per answer, for the live
 * chat and a reload alike; a real run (scripted turn) saves them before run:completed. The removed calls are gone
 * (404), and the thread's chips are its workspace members' only.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import { registerFileRoutes } from "../file.js";
import { saveAnswerChips } from "../file-store.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("the chips under Moe's answer", () => {
  const orgId = "00000000-0000-0000-0000-0000000007c1";
  const userId = "00000000-0000-0000-0000-0000000007c2";
  const clerkOrgId = "clerk_7c1";
  const clerkUserId = "clerk_u_7c2";
  const wsId = "00000000-0000-0000-0000-0000000007c3";
  const runId = "00000000-0000-0000-0000-0000000007c4";
  const outsiderId = "00000000-0000-0000-0000-0000000007c5";
  const outsiderClerkId = "clerk_u_7c5";
  // The outsider's own org: a 403/404 then comes from the thread's workspace check, not from auth.
  const outsiderOrgId = "00000000-0000-0000-0000-0000000007c6";
  const outsiderClerkOrgId = "clerk_7c6";
  const headers = { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };
  const ctx = { userId, orgId };
  let harness: Harness;
  let answerId = "";

  const state = (h: Record<string, string> = headers) =>
    harness.fastify.inject({ method: "GET", url: `/moe/file/thread/${runId}`, headers: h });

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      routes: (fastify) => registerFileRoutes(fastify, { skipApiKeyCheck: true }),
    });
    const m = harness.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 7C', true)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
            VALUES (${outsiderOrgId}, ${outsiderClerkOrgId}, 'Org 7C6', true)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
            (${userId}, 'u7c2@rls.test', 'U 7C2', ${clerkUserId}),
            (${outsiderId}, 'u7c5@rls.test', 'U 7C5', ${outsiderClerkId})
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS 7C', ${userId}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${userId}, 'owner')
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status)
            VALUES (${runId}, ${wsId}, ${userId}, 'Capsules', 'completed')`;
    const rows = await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
      (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "Slides on capsules?" }])}::jsonb, 1),
      (${runId}, 'assistant', ${JSON.stringify([
        { type: "text", text: "Capsules sold 2.1bn units" },
        { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
        { type: "text", text: ". Does this storyline look right, and who's the reader?" },
      ])}::jsonb, 2) RETURNING id, role`;
    answerId = String(rows.find((r) => r.role === "assistant")!.id);
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM users WHERE id IN (${userId}, ${outsiderId})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${outsiderOrgId})`;
    await harness.close();
  });

  it("an answer that cites and asks keeps the replies Moe wrote: shown live and on reload", async () => {
    await saveAnswerChips(harness.fastify.db, ctx, runId, answerId, {
      kind: "reply_with",
      items: ["Looks right, go ahead", "Our clients"],
    });
    const res = await state();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      answerReplies: { messageId: answerId, replies: ["Looks right, go ahead", "Our clients"] },
      answerNext: null,
    });
  });

  it("next questions replace the replies: never both for one answer", async () => {
    await saveAnswerChips(harness.fastify.db, ctx, runId, answerId, {
      kind: "next_questions",
      items: ["Which retailers sell the most?", "What do capsules cost?", "Who makes them?"],
    });
    expect((await state()).json()).toMatchObject({
      answerNext: {
        messageId: answerId,
        next: ["Which retailers sell the most?", "What do capsules cost?", "Who makes them?"],
      },
      answerReplies: null,
    });
  });

  it("the make step is kept with the next questions, and read back the same", async () => {
    const make = { kind: "deck" as const, text: "Make a 6-slide deck on the capsule market" };
    await saveAnswerChips(harness.fastify.db, ctx, runId, answerId, {
      kind: "next_questions",
      items: ["Which retailers sell the most?"],
      make,
    });
    expect((await state()).json()).toMatchObject({
      answerNext: { messageId: answerId, next: ["Which retailers sell the most?"], make },
      answerReplies: null,
    });
  });

  it("no chips (missing or malformed block) clears both", async () => {
    await saveAnswerChips(harness.fastify.db, ctx, runId, answerId, null);
    expect((await state()).json()).toMatchObject({ answerNext: null, answerReplies: null });
  });

  it("someone outside the workspace reads nothing", async () => {
    const res = await state({
      "x-test-user-id": outsiderId,
      "x-test-clerk-org-id": outsiderClerkOrgId,
    });
    expect([403, 404]).toContain(res.statusCode);
  });

  it("the separate replies and next-questions calls are gone", async () => {
    for (const url of ["/moe/file/replies", "/moe/file/next-questions"]) {
      const res = await harness.fastify.inject({
        method: "POST",
        url,
        headers,
        payload: { threadId: runId, messageId: answerId, shown: [] },
      });
      expect(res.statusCode, url).toBe(404);
    }
  });
});

describe.runIf(RUN)("a Moe turn saves the chips it wrote, before run:completed", () => {
  const orgId = "00000000-0000-0000-0000-0000000007d1";
  const userId = "00000000-0000-0000-0000-0000000007d2";
  const clerkOrgId = "clerk_7d1";
  const clerkUserId = "clerk_u_7d2";
  const wsId = "00000000-0000-0000-0000-0000000007d3";
  const headers = { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };
  const ASKS =
    "BEVs reached 18% of new-car sales in 2024 [S1.1]. Who's the reader: us or our clients?";
  const turn = fakeTurn({
    answer: [ASKS, "", "```chips", '{"reply_with":["Us","Our clients"]}', "```"].join("\n"),
  });
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn },
      routes: (fastify) => registerFileRoutes(fastify, { skipApiKeyCheck: true }),
    });
    const m = harness.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 7D', true)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES (${userId}, 'u7d2@rls.test', 'U 7D2', ${clerkUserId})
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS 7D', ${userId}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${userId}, 'owner')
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

  it("the block leaves the answer, and the thread holds its replies for that answer when the run completes", async () => {
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, { prompt: "EV share in 2024?" })
    );
    const done = events.find((e) => e.type === "run:completed") as unknown as {
      runId: string;
      assistantMessageId: string;
    };
    expect(done.assistantMessageId).toBeTruthy();
    const text = events
      .filter((e) => e.type === "text")
      .map((e) => String(e.content))
      .join("");
    expect(text).not.toContain("chips");
    expect(text).not.toContain("reply_with");
    const res = await harness.fastify.inject({
      method: "GET",
      url: `/moe/file/thread/${done.runId}`,
      headers,
    });
    expect(res.json()).toMatchObject({
      answerReplies: { messageId: done.assistantMessageId, replies: ["Us", "Our clients"] },
      answerNext: null,
    });
  });
});
