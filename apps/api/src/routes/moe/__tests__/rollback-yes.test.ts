/**
 * Roll back past a file offer, then the analyst types "yes": nothing starts. Through the real run route on a real
 * database, with a scripted turn that has Moe try to make the file. Before the roll back the card stays open and
 * nothing starts (a file starts only from its button); after it, the offer is closed and no file job exists.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — yes after a roll back past a file offer", () => {
  const orgId = "00000000-0000-0000-0000-0000000a1f01";
  const userId = "00000000-0000-0000-0000-0000000a1f02";
  const clerkOrgId = "clerk_a1f01";
  const clerkUserId = "clerk_u_a1f02";
  const wsId = "00000000-0000-0000-0000-0000000a1f03";
  const runId = "00000000-0000-0000-0000-0000000a1f04";
  const a1 = "00000000-0000-0000-0000-0000000a1f05";
  const offerId = "00000000-0000-0000-0000-0000000a1f06";

  let harness: Harness;
  const fileLines: string[] = [];
  const base = fakeTurn({ answer: "Here you go [S1.1]." });
  const turn = Object.assign(
    async (input: TurnInput) => {
      // Moe reads "yes" as the go for slides and tries to make them.
      if (input.makeFile) fileLines.push((await input.makeFile({ format: "pptx" })).text);
      return base(input);
    },
    { calls: base.calls, canvasResults: base.canvasResults }
  );

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn },
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org A1F', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'ua1f@rls.test', 'U A1F', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS A1F', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, status)
      VALUES (${runId}, ${wsId}, ${userId}, 'EV market', 'completed')`;
    const text = (t: string) => JSON.stringify([{ type: "text", text: t }]);
    await m`
      INSERT INTO moe_messages (id, run_id, role, segments, sequence_num) VALUES
        (gen_random_uuid(), ${runId}, 'user', ${text("How big is the EV market?")}::jsonb, 1),
        (${a1}, ${runId}, 'assistant', ${text("It grew 14% last year.")}::jsonb, 2),
        (gen_random_uuid(), ${runId}, 'user', ${text("Make slides of this")}::jsonb, 3),
        (gen_random_uuid(), ${runId}, 'assistant',
          ${JSON.stringify([
            { type: "text", text: "I can make this into 8 slides." },
            { type: "file_offer", offerId },
          ])}::jsonb, 4)`;
    await m`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status)
      VALUES (${offerId}, 'offer', ${wsId}, ${userId}, ${runId}, 'pptx', 'open')`;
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

  const say = (prompt: string) =>
    collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, { prompt, sessionId: runId })
    );
  const jobs = async () =>
    (
      (await harness.migratorClient!`
        SELECT count(*)::int AS n FROM file_jobs WHERE thread_id = ${runId} AND kind = 'job'`) as unknown as Array<{
        n: number;
      }>
    )[0]!.n;
  const offerStatus = async () =>
    (
      (await harness.migratorClient!`SELECT status FROM file_jobs WHERE id = ${offerId}`) as unknown as Array<{
        status: string;
      }>
    )[0]!.status;

  it("sees the open offer before the roll back, and starts nothing after it", async () => {
    // Before: a typed "yes" with the offer open starts nothing (a file starts only from its card's button). Since C4b
    // no word pattern answers for make_file: the tool answers for itself, and the open card stays open.
    const first = await say("yes");
    expect(first.at(-1)?.type).toBe("run:completed");
    expect(fileLines.at(-1)).toMatch(/^No offer: slides need their outline/);
    expect(await offerStatus()).toBe("open");
    expect(await jobs()).toBe(0);

    // Roll back to answer one: the offer's message leaves the chat.
    const back = await harness.fastify.inject({
      method: "POST",
      url: `/workspaces/${wsId}/moe/runs/${runId}/rewind`,
      headers: {
        "x-test-user-id": userId,
        "x-test-clerk-org-id": clerkOrgId,
        "content-type": "application/json",
      },
      payload: { afterMessageId: a1 },
    });
    expect(back.statusCode).toBe(200);
    expect(await offerStatus()).toBe("declined");

    // After: "yes" finds no open offer to act on, and no file is started.
    const second = await say("yes");
    expect(second.at(-1)?.type).toBe("run:completed");
    expect(fileLines.at(-1)).toMatch(/^No offer: slides need their outline/);
    expect(await offerStatus()).toBe("declined");
    expect(await jobs()).toBe(0);
  });
});
