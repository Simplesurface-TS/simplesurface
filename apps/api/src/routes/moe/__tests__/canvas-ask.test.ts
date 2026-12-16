/**
 * C3 — an ask from the canvas, on a real database (CI Postgres): Moe reads every block the ask is about (not only the
 * first), each named by its board id and title; the board says which blocks the ask is about; a new block comes back
 * as a draft carrying who asked; and the question is saved in the chat with the blocks it was about and who asked.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CanvasBlock } from "@simplesurface/shared";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import { putFile } from "../../../lib/file-store.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — asked from the canvas", () => {
  const orgId = "00000000-0000-0000-0000-000000000c31";
  const userId = "00000000-0000-0000-0000-000000000c32";
  const clerkOrgId = "clerk_c31";
  const clerkUserId = "clerk_u_c32";
  const wsId = "00000000-0000-0000-0000-000000000c33";
  const blockA = "00000000-0000-4000-8000-000000000c3a";
  const blockB = "00000000-0000-4000-8000-000000000c3b";
  const blockC = "00000000-0000-4000-8000-000000000c3c";
  const blockImg = "00000000-0000-4000-8000-000000000c3d";
  /** A picture cut from a PDF, stored in this workspace's own folder (a tiny PNG header is enough). */
  const picPath = `workspaces/${wsId}/canvas-ask-test/chart.png`;
  const picBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);

  const note = (id: string, y: number, title: string, content: string): CanvasBlock => ({
    id,
    type: "note",
    x: 100,
    y,
    width: 320,
    height: 160,
    data: { type: "note", content, category: "insight", collapsed: false, title },
    tags: [],
    locked: false,
    createdAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-28T00:00:00.000Z",
  });

  const turn = fakeTurn({
    placements: [{ kind: "note", title: "Comparison", text: "Pricing leads; hiring lags." }],
  });
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn },
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org C3', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'uc32@rls.test', 'U C32', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS C3', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
    const blocks = [
      note(blockA, 10, "Pricing", "Prices rose 4% in Q3."),
      note(blockB, 300, "Risks", "Supply is tight."),
      note(blockC, 600, "Hiring", "Two roles open."),
      {
        ...note(blockImg, 900, "", ""),
        type: "image",
        data: { type: "image", gcsPath: picPath, widthPx: 1024, heightPx: 1024, alt: "image.png" },
      } as CanvasBlock,
    ];
    await putFile(picPath, picBytes, "image/png");
    await m`
      INSERT INTO canvas_states (workspace_id, user_id, blocks)
        VALUES (${wsId}, ${userId}, ${JSON.stringify(blocks)}::jsonb)
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET blocks = EXCLUDED.blocks`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM canvas_states WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("reads every selected block, answers beside them as a draft, and saves who asked about which blocks", async () => {
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "compare these",
        canvasSelection: [blockC, blockA],
        canvasAsk: { blockIds: [blockC, blockA] },
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    const runId = String(
      (events.find((e) => e.type === "run:started") as { runId?: unknown } | undefined)?.runId
    );

    // Every block asked about is read, in board order, named so Moe can tell them apart.
    const input = turn.calls.at(-1)!;
    expect((input.files ?? []).map((f) => f.name)).toEqual([
      'The canvas block B1 "Pricing"',
      'The canvas block B3 "Hiring"',
    ]);
    expect(input.canvasBoard!.text()).toContain(
      "The analyst asked this from the canvas, about B1, B3 (they selected them)."
    );

    // The answer lands beside the first block asked about, as a draft that records who asked.
    const spawned = events.find((e) => e.type === "canvas:block-spawned");
    expect(spawned).toMatchObject({ geometry: { nearBlockId: blockA, ask: { askedBy: userId } } });

    // The question is saved in the chat with the blocks it was about and who asked.
    const res = await harness.fastify.inject({
      method: "GET",
      url: `/workspaces/${wsId}/moe/runs/${runId}`,
      headers: { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId },
    });
    expect(res.statusCode).toBe(200);
    const question = (
      res.json() as { messages: { role: string; segments: Record<string, unknown>[] }[] }
    ).messages.find((m) => m.role === "user")!;
    expect(question.segments).toContainEqual({
      type: "canvas_ask",
      blocks: [
        { id: blockA, ref: "B1", title: "Pricing" },
        { id: blockC, ref: "B3", title: "Hiring" },
      ],
      askedBy: userId,
    });
    expect(question.segments).toContainEqual({ type: "text", text: "compare these" });
  });

  // Live, 17 Nov — "Ask Moe about 1 block" on an image block sent the block's text only ("[Image: image.png]
  // (1024×1024px)"), while the block's own Ask Moe button sent the picture. Now the server reads the picture of every
  // selected image block, so the image reader reads it whichever way the question came. (The fake turn stands in for
  // the model: no image reader is called here.)
  it("an image block asked about from the canvas box goes to Moe as an image", async () => {
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "what does this chart say?",
        canvasSelection: [blockImg],
        canvasAsk: { blockIds: [blockImg] },
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    const input = turn.calls.at(-1)!;
    expect(input.images).toHaveLength(1);
    expect(input.images![0]).toMatchObject({
      mediaType: "image/png",
      dataBase64: picBytes.toString("base64"),
      block: "the canvas block B4",
    });
    expect(input.images![0]!.url).toMatch(/^attachment:\/\//);
  });
});
