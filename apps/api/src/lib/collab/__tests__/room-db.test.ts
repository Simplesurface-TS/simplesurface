/**
 * K8 — what a Moe turn reads of the room, against a real Postgres, as the runtime role (RLS on), exactly as the turn
 * reads it:
 *
 *   - the asker's canvas holds a colleague's shared block they pulled, at their own place for it, with its author;
 *   - the room names both people (first names, roles, who is asking; never an email) and who holds the simpledoc until when;
 *   - with collaboration off, or in a workspace of one, there is no room and the canvas reads as before.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Database } from "../../../db/index.js";
import { withRLS } from "../../../db/with-rls.js";
import { readCanvasBlocks } from "../../../routes/moe/canvas-placement.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";
import { snapshotOf } from "../../../moe-content/cache.js";
import { readRoom } from "../room.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const collab = (on: boolean) =>
  setSnapshot(snapshotOf(8, { "setting:collab.enabled": { v: on ? 1 : 0, base: "x" } }));

describe.runIf(RUN)("K8 the room — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-0000000c8a01";
  const priya = "00000000-0000-0000-0000-0000000c8a02"; // owner
  const rahul = "00000000-0000-0000-0000-0000000c8a03"; // Can edit, the asker
  const wsId = "00000000-0000-0000-0000-0000000c8a05";
  const docId = "00000000-0000-0000-0000-0000000c8a06";
  const soloWs = "00000000-0000-0000-0000-0000000c8a07";
  const SHARED_AT = "2026-10-30T09:00:00.000Z";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let db: Database;

  const note = (id: string, title: string, over: Record<string, unknown> = {}) => ({
    id,
    type: "note",
    x: 0,
    y: 0,
    width: 320,
    height: 160,
    data: { type: "note", content: `${title} body`, category: "insight", collapsed: false, title },
    tags: [],
    locked: false,
    createdAt: SHARED_AT,
    updatedAt: SHARED_AT,
    ...over,
  });

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_c8a_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${priya}, 'priya@c8a.test', 'Priya Rao', 'clerk_c8a_priya'),
        (${rahul}, 'rahul@c8a.test', 'Rahul Shah', 'clerk_c8a_rahul')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'Team', ${priya}, ${orgId}), (${soloWs}, 'Solo', ${rahul}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${priya}, 'owner'), (${wsId}, ${rahul}, 'editor'), (${soloWs}, ${rahul}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by) VALUES
        (${docId}, ${wsId}, 'Outlook', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 0, ${priya})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO item_leases (item_id, workspace_id, item_type, holder_id, acquired_at, expires_at)
      VALUES (${docId}, ${wsId}, 'simpledoc', ${priya}, now(), now() + interval '2 hours')
      ON CONFLICT (item_id) DO NOTHING`;
    await migrator`
      INSERT INTO canvas_shared_blocks (workspace_id, block_id, author_id, block, shared_at)
      VALUES (${wsId}, 'p-risks', ${priya},
              ${JSON.stringify(note("p-risks", "Q3 risks", { author: priya }))}::jsonb, ${SHARED_AT})
      ON CONFLICT DO NOTHING`;
    const placements = [{ id: "p-risks", x: 640, y: 80, w: 300, h: 150, sharedAt: SHARED_AT }];
    await migrator`
      INSERT INTO canvas_states (workspace_id, user_id, blocks, connections, version, updated_by, shared_placements)
      VALUES (${wsId}, ${rahul}, ${JSON.stringify([note("r-mine", "Mine", { author: rahul })])}::jsonb,
              '[]'::jsonb, 1, ${rahul}, ${JSON.stringify(placements)}::jsonb)
      ON CONFLICT DO NOTHING`;
  });

  afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

  afterAll(async () => {
    await migrator`DELETE FROM canvas_shared_blocks WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM canvas_states WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM item_leases WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM documents WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM users WHERE id IN (${priya}, ${rahul})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  const asRahul = { userId: rahul, orgId };

  it("the asker's canvas holds the colleague's block they pulled, at their place for it, with its author", async () => {
    collab(true);
    const blocks = (await readCanvasBlocks(db, asRahul, wsId))!;
    expect(blocks.map((b) => b.id)).toEqual(["r-mine", "p-risks"]);
    expect(blocks[1]).toMatchObject({ author: priya, x: 640, y: 80, width: 300, height: 150 });
  });

  it("the room: both people by first name and role, never an email, and who holds the simpledoc", async () => {
    collab(true);
    const room = await withRLS(db, asRahul, (tx) =>
      readRoom(tx, { workspaceId: wsId, userId: rahul, authors: [priya] })
    );
    expect(room).not.toBeNull();
    expect(room!.people).toEqual([
      { id: priya, name: "Priya", role: "owner", asking: false },
      { id: rahul, name: "Rahul", role: "edit", asking: true },
    ]);
    expect(room!.leases).toEqual([
      expect.objectContaining({
        documentId: docId,
        type: "simpledoc",
        title: "Outlook",
        holderId: priya,
        holder: "Priya",
      }),
    ]);
  });

  it("collaboration off: no room, and the canvas is the asker's own blocks", async () => {
    collab(false);
    expect(
      await withRLS(db, asRahul, (tx) => readRoom(tx, { workspaceId: wsId, userId: rahul }))
    ).toBeNull();
    expect((await readCanvasBlocks(db, asRahul, wsId))!.map((b) => b.id)).toEqual(["r-mine"]);
  });

  it("a workspace of one: no room", async () => {
    collab(true);
    expect(
      await withRLS(db, asRahul, (tx) => readRoom(tx, { workspaceId: soloWs, userId: rahul }))
    ).toBeNull();
  });
});
