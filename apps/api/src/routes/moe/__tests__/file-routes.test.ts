/**
 * Filing routes end to end on a real database (CI Postgres): a filing nobody asked for is refused; Add to report with
 * no report makes one and files the answer into it; forceMessageId forms; one filing at a time per thread; answer and
 * undo rewrite the stored filing; the billing gate says why nothing was filed. The model and the simple.doc bridge are fakes (a
 * Y.Doc behind the filing port); no paid call, no collaboration server.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { registerFileRoutes } from "../file.js";
import { ThreadQueue } from "../../../moe-next/filing/queue.js";
import { model, yReport } from "../../../moe-next/filing/__tests__/helpers.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe filing routes", () => {
  const orgId = "00000000-0000-0000-0000-0000000006c1";
  const userId = "00000000-0000-0000-0000-0000000006c2";
  const clerkOrgId = "clerk_6c1";
  const clerkUserId = "clerk_u_6c2";
  const wsId = "00000000-0000-0000-0000-0000000006c3";
  const runId = "00000000-0000-0000-0000-0000000006c4";
  const accountId = "00000000-0000-0000-0000-0000000006c6";
  const headers = { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };

  let harness: Harness;
  let priorEnforcementMode: string | null = null;
  const report = yReport("", wsId);
  // A report the user can open, but in another of their workspaces (the bridge says so on load).
  const foreign = yReport("", "00000000-0000-0000-0000-0000000006c9");
  let open = report;
  const queue = new ThreadQueue();
  // The planner files A1 as a new part; writers write one sentence.
  const call = model({
    planner: {
      changes: [
        {
          kind: "add_section",
          afterSid: null,
          title: "Market size",
          level: 2,
          label: "Add Market size",
          what: "the 2025 size",
          uses: ["A1"],
        },
      ],
      next: ["Who sells most?"],
    },
    writer: () => ({ markdown: "The global EV market reached $18.2B in 2025 [1].", conflicts: [] }),
  });

  const post = (url: string, payload: unknown) =>
    harness.fastify.inject({ method: "POST", url, headers, payload: payload as never });

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      routes: (fastify) =>
        registerFileRoutes(fastify, {
          call,
          docPort: () => open.port,
          skipApiKeyCheck: true,
          queue,
        }),
    });
    const m = harness.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 6C', true)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES (${userId}, 'u6c2@rls.test', 'U 6C2', ${clerkUserId})
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS 6C', ${userId}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${userId}, 'owner')
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO credit_accounts (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
            VALUES (${accountId}, 'user', ${userId}, 'trial', 10000, 10000) ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status)
            VALUES (${runId}, ${wsId}, ${userId}, 'EV', 'completed')`;
    await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
      (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "How big is the EV market in 2025?" }])}::jsonb, 1),
      (${runId}, 'assistant', ${JSON.stringify([
        { type: "text", text: "The global EV market reached $18.2B in 2025" },
        { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
        { type: "text", text: "." },
      ])}::jsonb, 2)`;
    await m`INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title)
            VALUES (${wsId}, ${runId}, 's1', 'https://www.iea.org/reports/global-ev-outlook-2025', 'IEA Outlook 2025')`;
    const [prior] = await m`SELECT enforcement_mode FROM billing_settings WHERE key = 'default'`;
    priorEnforcementMode = (prior?.enforcement_mode as string | undefined) ?? null;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    if (priorEnforcementMode === null) await m`DELETE FROM billing_settings WHERE key = 'default'`;
    else
      await m`UPDATE billing_settings SET enforcement_mode = ${priorEnforcementMode} WHERE key = 'default'`;
    await m`DELETE FROM metered_usage_events WHERE moe_run_id = ${runId}`;
    await m`DELETE FROM moe_sources WHERE session_id = ${runId}`;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("a chat with no report: the state says so, with nothing pending", async () => {
    const state = await harness.fastify.inject({
      method: "GET",
      url: `/moe/file/thread/${runId}`,
      headers,
    });
    expect(state.json()).toEqual({
      documentId: null,
      exploring: false,
      nudges: [],
      answerNext: null,
      answerReplies: null,
    });
  });

  it("only when asked: a filing with no Add to report and no /update is refused, with no model call", async () => {
    const before = call.calls.length;
    const res = await post("/moe/file", { threadId: runId, openDocumentId: null });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "not_asked" });
    expect(call.calls.length).toBe(before);
  });

  it("forceMessageId: anything but a uuid, seq:<n> or latest is a 400", async () => {
    const bad = await post("/moe/file", {
      threadId: runId,
      openDocumentId: null,
      forceMessageId: "newest",
    });
    expect(bad.statusCode).toBe(400);
  });

  it("a filing that names a report from another workspace is refused: nothing adopted, filed or called", async () => {
    open = foreign;
    const before = call.calls.length;
    try {
      const res = await post("/moe/file", {
        threadId: runId,
        openDocumentId: "00000000-0000-0000-0000-0000000006f9",
        forceMessageId: "latest",
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "other_workspace" });
      expect(call.calls.length).toBe(before);
      expect(foreign.md()).not.toContain("$18.2B");
      const state = await harness.fastify.inject({
        method: "GET",
        url: `/moe/file/thread/${runId}`,
        headers,
      });
      expect(state.json()).toMatchObject({ documentId: null });
      const stored = await harness.migratorClient!`
        SELECT 1 FROM moe_messages WHERE run_id = ${runId} AND tool_calls->0->>'name' = 'moe_file'`;
      expect(stored).toHaveLength(0);
    } finally {
      open = report;
    }
  });

  it("Add to report with no report makes one with a neutral title (never a chat sentence, never the raw question) and files the answer into it", async () => {
    const res = await post("/moe/file", {
      threadId: runId,
      openDocumentId: null,
      forceMessageId: "latest",
    });
    expect(res.statusCode).toBe(201);
    const filing = res.json();
    expect(filing).toMatchObject({
      createdReport: true,
      // R10 (18 Nov): the answer has no heading, so a neutral name; never its first sentence or the analyst's question.
      documentTitle: "Untitled simpledoc",
      undone: false,
    });
    // The title shows once: it is the document's name, not a heading in the body too.
    expect(report.md()).not.toContain("# The global EV market");
    expect(filing.entries).toEqual([
      expect.objectContaining({ kind: "new_part", where: "Market size" }),
    ]);
    expect(filing.next).toEqual(["Who sells most?"]);
    expect(report.md()).toContain("## Market size\n\nThe global EV market reached $18.2B");
    expect(report.marked(filing.id)).toBeGreaterThan(0);
    const state = await harness.fastify.inject({
      method: "GET",
      url: `/moe/file/thread/${runId}`,
      headers,
    });
    expect(state.json()).toMatchObject({ documentId: expect.any(String) });

    // Stored on the thread as its own assistant message (tool call moe_file); GET reads it back.
    const m = harness.migratorClient!;
    const rows = await m<{ tool_calls: { name: string }[] }[]>`
      SELECT tool_calls FROM moe_messages WHERE run_id = ${runId} AND tool_calls->0->>'name' = 'moe_file'`;
    expect(rows).toHaveLength(1);
    const got = await harness.fastify.inject({
      method: "GET",
      url: `/moe/file/${filing.id}`,
      headers,
    });
    expect(got.json()).toMatchObject({ id: filing.id, answerAt: expect.any(String) });

    // Undo removes exactly its blocks and rewrites the stored entry.
    const undo = await post(`/moe/file/${filing.id}/undo`, {});
    expect(undo.json()).toMatchObject({ id: filing.id, undone: true });
    expect(report.marked(filing.id)).toBe(0);
    expect(report.md()).not.toContain("$18.2B");
    const again = await post(`/moe/file/${filing.id}/undo`, {});
    expect(again.statusCode).toBe(409);
  });

  it("the aim routes are gone", async () => {
    expect((await post("/moe/file/aims", { threadId: runId })).statusCode).toBe(404);
    expect((await post("/moe/file/aim", { threadId: runId, aim: "x" })).statusCode).toBe(404);
  });

  it("one filing at a time per thread: two at once file the answer once", async () => {
    const m = harness.migratorClient!;
    await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
      (${runId}, 'assistant', ${JSON.stringify([{ type: "text", text: "BYD sold 4.3 million cars in 2025." }])}::jsonb, 100)`;
    const [a, b] = await Promise.all([
      post("/moe/file", { threadId: runId, openDocumentId: null, forceMessageId: "seq:100" }),
      post("/moe/file", { threadId: runId, openDocumentId: null, everything: true }),
    ]);
    expect(a.statusCode).toBe(201);
    // The second ran after the first: the forced answer was already filed.
    expect([200, 201]).toContain(b.statusCode);
    expect(queue.size).toBe(0);
  });

  it("a nudge answer on a filing with no nudge is refused", async () => {
    const m = harness.migratorClient!;
    const [row] = await m<{ id: string }[]>`
      SELECT tool_calls->0->'output'->>'id' AS id FROM moe_messages
      WHERE run_id = ${runId} AND tool_calls->0->>'name' = 'moe_file' LIMIT 1`;
    const res = await post(`/moe/file/${row!.id}/answer`, { kind: "nudge", choice: "declined" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "no_nudge" });
  });

  it("the billing gate: nothing is filed, and the filing says why in plain words", async () => {
    const m = harness.migratorClient!;
    await m`INSERT INTO billing_settings (key, enforcement_mode) VALUES ('default', 'enforce')
            ON CONFLICT (key) DO UPDATE SET enforcement_mode = 'enforce'`;
    await m`UPDATE credit_accounts SET balance_credits = 0 WHERE id = ${accountId}`;
    const before = call.calls.length;
    const res = await post("/moe/file", {
      threadId: runId,
      openDocumentId: null,
      forceMessageId: "latest",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      entries: [],
      notFiled: "Your balance is empty, so nothing was added.",
    });
    expect(call.calls.length).toBe(before);
  });
});
