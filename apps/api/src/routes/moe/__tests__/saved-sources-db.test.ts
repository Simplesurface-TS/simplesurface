// f-sr6: the workspace's saved sources, as the turn reads them: the briefing lists them, the read tool reads one from
// the copy kept (by id or by the page's address), and the pages an answer cites join the workspace's sources with the
// page Moe read as their copy. Real Postgres (skipped without DATABASE_URL).
import "dotenv/config";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Database } from "../../../db/index.js";
import { gatherBriefing } from "../briefing.js";
import { keepCitedPages, listSavedSources, savedSourceReader } from "../saved-sources.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("the workspace's saved sources, for Moe", () => {
  const orgId = "00000000-0000-0000-0000-0000000f5a01";
  const userId = "00000000-0000-0000-0000-0000000f5a02";
  const wsId = "00000000-0000-0000-0000-0000000f5a03";
  const otherWs = "00000000-0000-0000-0000-0000000f5a04";
  const savedId = "00000000-0000-0000-0000-0000000f5a05";
  const unsavedId = "00000000-0000-0000-0000-0000000f5a06";
  const runId = "00000000-0000-0000-0000-0000000f5a07";
  const PAGE = "https://www.ibef.org/industry/pet-food";
  const who = { userId, orgId };

  let runtime: ReturnType<typeof postgres>;
  let migrator: ReturnType<typeof postgres>;
  let db: Database;

  beforeAll(async () => {
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, 'clerk_f5a01', 'Saved Org', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES (${userId}, 'f5a@saved.test', 'Saved', 'clerk_u_f5a02')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    for (const ws of [wsId, otherWs]) {
      await migrator`
        INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${ws}, 'Saved WS', ${userId}, ${orgId})
        ON CONFLICT (id) DO NOTHING`;
      await migrator`
        INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${userId}, 'owner')
        ON CONFLICT DO NOTHING`;
    }
  });

  beforeEach(async () => {
    await migrator`DELETE FROM workspace_sources WHERE workspace_id IN (${wsId}, ${otherWs})`;
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    // The same page twice: an older unsaved row, and the saved one with the copy the analyst kept.
    await migrator`
      INSERT INTO workspace_sources (id, workspace_id, type, reference, title, body_text, created_at)
      VALUES (${unsavedId}, ${wsId}, 'web_url', jsonb_build_object('url', ${PAGE}::text), 'Pet food (unsaved)',
              'a newer fetch of the live page', now())`;
    await migrator`
      INSERT INTO workspace_sources (id, workspace_id, type, reference, title, body_text, saved_at, created_at)
      VALUES (${savedId}, ${wsId}, 'web_url', jsonb_build_object('url', ${PAGE}::text), 'India pet food market',
              'INR 4,500 crore in FY24.', '2026-11-03T09:00:00Z', now() - interval '1 day')`;
    // Another workspace's saved source is never listed or read.
    await migrator`
      INSERT INTO workspace_sources (workspace_id, type, reference, title, body_text, saved_at)
      VALUES (${otherWs}, 'web_url', jsonb_build_object('url', ${"https://other.example/x"}::text), 'Not here',
              'other', now())`;
  });

  afterAll(async () => {
    if (!migrator) return;
    await migrator`DELETE FROM workspace_sources WHERE workspace_id IN (${wsId}, ${otherWs})`;
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${otherWs})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${wsId}, ${otherWs})`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await runtime.end();
    await migrator.end();
  });

  it("lists only this workspace's saved sources, with site and day saved", async () => {
    const list = await listSavedSources(db, who, wsId);
    expect(list).toEqual([
      { id: savedId, title: "India pet food market", site: "ibef.org", savedAt: expect.any(Date) },
    ]);
  });

  it("the turn's briefing carries them (a chat turn asks; the filing does not)", async () => {
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, model_id, status)
      VALUES (${runId}, ${wsId}, ${userId}, 'Saved chat', 'claude-sonnet-5', 'completed')`;
    const gather = (savedSources?: boolean) =>
      gatherBriefing(
        { db } as unknown as FastifyInstance,
        { authUser: { id: userId, activeOrgId: orgId } } as unknown as FastifyRequest,
        {
          workspaceId: wsId,
          threadId: runId,
          messages: [],
          facts: null,
          ...(savedSources ? { savedSources } : {}),
        }
      );
    expect((await gather(true)).savedSources?.map((s) => s.id)).toEqual([savedId]);
    expect((await gather()).savedSources).toBeUndefined();
  });

  it("reads the copy kept, by id or by the page's address, never another row for the same page", async () => {
    const read = savedSourceReader(db, who, wsId);
    const byId = await read({ id: savedId });
    expect(byId).toMatchObject({ id: savedId, url: PAGE, text: "INR 4,500 crore in FY24." });
    expect(await read({ url: PAGE })).toMatchObject({ id: savedId });
    expect(await read({ url: "https://other.example/x" })).toBeNull();
    expect(await read({ id: unsavedId })).toBeNull();
    expect(await read({ id: "not-a-uuid" })).toBeNull();
  });

  it("the pages an answer cites join the workspace's sources, with the page Moe read as their copy", async () => {
    const NEW = "https://new.example/report";
    const STUB = "https://stub.example/page";
    await migrator`
      INSERT INTO workspace_sources (workspace_id, type, reference, title)
      VALUES (${wsId}, 'web_url', jsonb_build_object('url', ${STUB}::text), 'Stub')`;
    await keepCitedPages(db, who, wsId, [
      {
        url: NEW,
        title: "New report",
        publishedAt: new Date("2026-10-01"),
        body: "What Moe read.",
      },
      { url: STUB, title: "Stub", publishedAt: null, body: "Moe read this page whole." },
      { url: PAGE, title: "Pet food", publishedAt: null, body: "Not over the saved copy." },
      { url: "https://snippet.example/x", title: "Seen in search", publishedAt: null, body: null },
    ]);
    const rows = await migrator`
      SELECT reference ->> 'url' AS url, body_text, body_text_fetched_at, saved_at, published_at
      FROM workspace_sources WHERE workspace_id = ${wsId} ORDER BY url`;
    const by = new Map(rows.map((r) => [r.url as string, r]));
    expect(by.get(NEW)).toMatchObject({
      body_text: "What Moe read.",
      saved_at: null,
      body_text_fetched_at: null,
    });
    expect(by.get(STUB)?.body_text).toBe("Moe read this page whole.");
    expect(by.get(STUB)?.body_text_fetched_at).not.toBeNull();
    expect(by.get("https://snippet.example/x")?.body_text).toBeNull();
    const saved = rows.filter((r) => r.url === PAGE);
    expect(saved).toHaveLength(2);
    expect(saved.find((r) => r.saved_at)?.body_text).toBe("INR 4,500 crore in FY24.");
    // Listed in the panel's Recent list (every row of the workspace); none of them saved by the citing.
    expect((await listSavedSources(db, who, wsId)).map((s) => s.id)).toEqual([savedId]);
  });
});
