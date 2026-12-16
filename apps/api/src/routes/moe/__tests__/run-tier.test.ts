/**
 * The tier of a Moe turn (moe-next/models.ts TIERS), end to end through the route: resolved once per turn (the request's,
 * else the chat's, else MOE_TIER, else casual), stored on the run row, handed to the sizing step and the research turn,
 * and stamped on every cost row. Any signed-in user may pick it on a request. The turn is scripted;
 * no model or search call.
 */
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — the tier of a turn", () => {
  const orgId = "00000000-0000-0000-0000-0000000009a1";
  const adminId = "00000000-0000-0000-0000-0000000009a2";
  const memberId = "00000000-0000-0000-0000-0000000009a3";
  const benchWs = "00000000-0000-0000-0000-0000000009a4";
  const plainWs = "00000000-0000-0000-0000-0000000009a5";
  const memberWs = "00000000-0000-0000-0000-0000000009a6";

  const turn = fakeTurn();
  const sized: unknown[] = [];
  let admin: Harness;
  let member: Harness;

  const make = (userId: string, clerkUserId: string, workspaceId: string) =>
    createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId: "clerk_9a1", workspaceId },
      orchestrator: {
        runTurn: turn,
        planTurn: async (input) => {
          sized.push(input.tier);
          return { depth: "standard" as const, why: "", angles: [] };
        },
      },
    });

  beforeAll(async () => {
    admin = await make(adminId, "clerk_u_9a2", benchWs);
    member = await make(memberId, "clerk_u_9a3", memberWs);
    const m = admin.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, 'clerk_9a1', 'Org 9A', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id, is_admin) VALUES
      (${adminId}, 'u9a2@rls.test', 'U 9A2', 'clerk_u_9a2', true)
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${memberId}, 'u9a3@rls.test', 'U 9A3', 'clerk_u_9a3')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    for (const [id, name, owner] of [
      [benchWs, "bench 21:00", adminId],
      [plainWs, "Plain workspace", adminId],
      [memberWs, "bench by a member", memberId],
    ] as const) {
      await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${id}, ${name}, ${owner}, ${orgId})
        ON CONFLICT (id) DO NOTHING`;
      await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${id}, ${owner}, 'owner')
        ON CONFLICT DO NOTHING`;
    }
  });

  afterEach(() => {
    turn.calls.length = 0;
    sized.length = 0;
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    if (!admin) return;
    const m = admin.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id IN (${benchWs}, ${plainWs}, ${memberWs})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${benchWs}, ${plainWs}, ${memberWs})`;
    await m`DELETE FROM workspaces WHERE id IN (${benchWs}, ${plainWs}, ${memberWs})`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id IN (${adminId}, ${memberId})`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id IN (${adminId}, ${memberId})`;
    await m`DELETE FROM users WHERE id IN (${adminId}, ${memberId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await admin.close();
    await member.close();
  });

  const post = async (h: Harness, ws: string, body: Record<string, unknown>) => {
    const events = await collectSse(
      h.injectSseStream(`/workspaces/${ws}/moe/run`, {
        prompt: "How big is the pod market?",
        ...body,
      })
    );
    const started = events.find((e) => e.type === "run:started") as { runId: string } | undefined;
    return { events, runId: started?.runId };
  };
  const storedTier = async (runId: string) =>
    (
      (await admin.migratorClient!`SELECT tier FROM moe_runs WHERE id = ${runId}`) as unknown as {
        tier: string;
      }[]
    )[0]?.tier;

  it("runs a chat on casual by default, and stores it", async () => {
    const { runId } = await post(admin, benchWs, {});
    expect(runId).toBeTruthy();
    expect(await storedTier(runId!)).toBe("casual");
    expect(turn.calls[0]!.tier).toBe("casual");
    expect(sized).toEqual(["casual"]);
  });

  it("takes MOE_TIER for a new chat", async () => {
    vi.stubEnv("MOE_TIER", "serious");
    const { runId } = await post(admin, plainWs, {});
    expect(await storedTier(runId!)).toBe("serious");
    expect(turn.calls[0]!.tier).toBe("serious");
    expect(turn.calls[0]!.agent.model).toBe("gpt-6.1-sol");
  });

  it("lets an admin pick the tier on a bench workspace's turn; the chat keeps it, and a later request can change it", async () => {
    const first = await post(admin, benchWs, { tier: "serious" });
    expect(await storedTier(first.runId!)).toBe("serious");
    expect(turn.calls[0]).toMatchObject({ tier: "serious" });
    expect(turn.calls[0]!.agent.model).toBe("gpt-6.1-sol");
    expect(sized).toEqual(["serious"]);

    // The next turn names no tier: the chat's own stands (and MOE_TIER does not override it).
    vi.stubEnv("MOE_TIER", "casual");
    await post(admin, benchWs, { sessionId: first.runId });
    expect(turn.calls[1]!.tier).toBe("serious");
    expect(await storedTier(first.runId!)).toBe("serious");

    // A request that names one changes the chat's.
    await post(admin, benchWs, { sessionId: first.runId, tier: "casual" });
    expect(turn.calls[2]!.tier).toBe("casual");
    expect(turn.calls[2]!.agent.model).toBe("deepseek-v4-pro");
    expect(await storedTier(first.runId!)).toBe("casual");
  });

  it("lets any signed-in user pick the tier: a non-admin on a plain workspace, and an admin outside a bench one", async () => {
    const m = await post(member, memberWs, { tier: "serious" });
    expect(await storedTier(m.runId!)).toBe("serious");
    expect(turn.calls[0]!.tier).toBe("serious");
    const a = await post(admin, plainWs, { tier: "serious" });
    expect(await storedTier(a.runId!)).toBe("serious");
    expect(turn.calls[1]!.tier).toBe("serious");
  });

  it("rejects a value that is not a tier", async () => {
    await expect(post(admin, benchWs, { tier: "platinum" })).rejects.toThrow(/400/);
  });

  it("stamps the tier on every cost row of the turn", async () => {
    const { runId } = await post(admin, benchWs, { tier: "serious" });
    const rows = (await admin.migratorClient!`
      SELECT metadata FROM metered_usage_events WHERE moe_run_id = ${runId!}
    `) as unknown as { metadata: { tier?: string } | null }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.metadata?.tier === "serious")).toBe(true);
  });
});
