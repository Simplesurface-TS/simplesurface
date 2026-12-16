/**
 * K4 — personal canvases and shared blocks, over HTTP against a real Postgres with RLS on (the app role, no bypass).
 * DB-backed: skipped without DATABASE_URL; CI's db-tests job runs it.
 *
 * Workspace W: Ana (owner), Ben (Can edit), Vic (Can view). Solo workspace S: Ana alone.
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import type { CanvasBlock, SharedListResponse } from "@simplesurface/shared";
import canvasRoutes from "../index.js";
import canvasSharedRoutes from "../shared.js";
import { withRLS } from "../../../db/with-rls.js";
import type { Database } from "../../../db/index.js";
import { pgErrorCode } from "../../../db/pg-error.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const T = "2026-10-29T00:00:00.000Z";
const base = { tags: [], locked: false, createdAt: T, updatedAt: T };
const text = (id: string, content: string, x = 0): CanvasBlock => ({
  ...base,
  id,
  type: "text",
  x,
  y: 0,
  width: 300,
  height: 120,
  data: { type: "text", content },
});
const table = (id: string, value: string): CanvasBlock => ({
  ...base,
  id,
  type: "table",
  x: 400,
  y: 0,
  width: 360,
  height: 200,
  data: {
    type: "table",
    title: "Charging points",
    columns: [
      { id: "s", name: "State", type: "text" },
      { id: "n", name: "Points", type: "number" },
    ],
    rows: [{ id: "r1", cells: { s: "Karnataka", n: value } }],
  },
});
const chart = (id: string, tableId: string): CanvasBlock => ({
  ...base,
  id,
  type: "chart",
  x: 800,
  y: 0,
  width: 360,
  height: 240,
  data: {
    type: "chart",
    kind: "bar",
    series: [{ name: "Points", values: [{ x: "Karnataka", y: 5765 }] }],
    fromTable: { blockId: tableId },
  },
});

describe.runIf(RUN)("K4 shared canvas routes — against Postgres RLS", () => {
  const org = "00000000-0000-0000-0000-0000013210a1";
  const ana = "00000000-0000-0000-0000-0000013210b1";
  const ben = "00000000-0000-0000-0000-0000013210b2";
  const vic = "00000000-0000-0000-0000-0000013210b3";
  const ws = "00000000-0000-0000-0000-0000013210c1";
  const solo = "00000000-0000-0000-0000-0000013210c2";
  const TBL = "k4-table";
  const CHT = "k4-chart";
  const TXT = "k4-text";
  const BEN = "k4-ben-note";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let db: Database;
  let fastify: FastifyInstance;
  let acting = ana;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;
    const m = migrator;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${org}, 'clerk_org_k4', 'Org K4')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ana}, 'ana.k4@rls.test', 'Ana', 'clerk_k4_ana'),
        (${ben}, 'ben.k4@rls.test', 'Ben', 'clerk_k4_ben'),
        (${vic}, 'vic.k4@rls.test', 'Vic', 'clerk_k4_vic')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${ws}, 'W (K4)', ${ana}, ${org}),
        (${solo}, 'S (K4)', ${ana}, ${org})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${ws}, ${ana}, 'owner'), (${ws}, ${ben}, 'editor'), (${ws}, ${vic}, 'viewer'),
        (${solo}, ${ana}, 'owner')
      ON CONFLICT DO NOTHING`;

    fastify = Fastify({ logger: false });
    fastify.decorate("db", db as unknown as FastifyInstance["db"]);
    fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
      request.authUser = { id: acting, activeOrgId: org };
    });
    await fastify.register(canvasRoutes);
    await fastify.register(canvasSharedRoutes);
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify?.close();
    const m = migrator;
    await m`DELETE FROM canvas_shared_blocks WHERE workspace_id IN (${ws}, ${solo})`;
    await m`DELETE FROM canvas_states WHERE workspace_id IN (${ws}, ${solo})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${ws}, ${solo})`;
    await m`DELETE FROM workspaces WHERE id IN (${ws}, ${solo})`;
    await m`DELETE FROM users WHERE id IN (${ana}, ${ben}, ${vic})`;
    await m`DELETE FROM orgs WHERE id = ${org}`;
    await m.end();
    await runtime.end();
  });

  const as = async (
    user: string,
    method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: object
  ) => {
    acting = user;
    return payload === undefined
      ? fastify.inject({ method, url })
      : fastify.inject({ method, url, payload });
  };
  const save = (
    user: string,
    w: string,
    version: number,
    blocks: CanvasBlock[],
    connections = []
  ) =>
    as(user, "PUT", `/workspaces/${w}/canvas`, {
      blocks,
      connections,
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version,
    });
  const list = async (user: string) =>
    (await as(user, "GET", `/workspaces/${ws}/canvas/shared`)).json() as SharedListResponse;
  const canvasOf = async (user: string, w = ws) =>
    (await as(user, "GET", `/workspaces/${w}/canvas`)).json() as {
      blocks: CanvasBlock[];
      placements: { id: string; x: number; y: number; hidden?: boolean }[];
      version: number;
      userId: string;
    };

  it("a solo workspace's canvas GET/PUT behaves as before (version, 409), plus who I am", async () => {
    const empty = await as(ana, "GET", `/workspaces/${solo}/canvas`);
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({
      blocks: [],
      connections: [],
      version: 0,
      updatedAt: null,
    });
    expect((await save(ana, solo, 1, [text("s1", "<p>one</p>")])).statusCode).toBe(200);
    const got = await canvasOf(ana, solo);
    expect(got.version).toBe(1);
    expect(got.blocks.map((b) => b.id)).toEqual(["s1"]);
    expect(got.userId).toBe(ana);
    expect((await save(ana, solo, 1, [])).statusCode).toBe(409);
    expect((await save(ana, solo, 2, [text("s1", "<p>two</p>")])).statusCode).toBe(200);
    expect((await canvasOf(ana, solo)).version).toBe(2);
  });

  it("each person has their own canvas in a shared workspace", async () => {
    const connections = [
      { id: "e1", fromBlockId: CHT, toBlockId: TBL },
      { id: "e2", fromBlockId: TXT, toBlockId: TBL },
    ] as never;
    expect(
      (
        await save(
          ana,
          ws,
          1,
          [table(TBL, "5,765"), chart(CHT, TBL), text(TXT, "<p>mine</p>")],
          connections
        )
      ).statusCode
    ).toBe(200);
    expect((await canvasOf(ben)).blocks).toEqual([]);
    expect((await save(ben, ws, 1, [text(BEN, "<p>Ben's</p>")])).statusCode).toBe(200);
    expect((await canvasOf(ana)).blocks.map((b) => b.id).sort()).toEqual([CHT, TBL, TXT].sort());
  });

  it("share takes the connected set (a chart and its table); only links with both ends shared travel", async () => {
    const res = await as(ana, "POST", `/workspaces/${ws}/canvas/shared`, { blockIds: [CHT] });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { shared: string[] }).shared.sort()).toEqual([CHT, TBL].sort());
    const l = await list(ben);
    expect(l.blocks.map((b) => b.blockId).sort()).toEqual([CHT, TBL].sort());
    const c = l.blocks.find((b) => b.blockId === CHT)!;
    expect(c.authorName).toBe("Ana");
    expect(c.block.author).toBe(ana);
    expect(c.links.map((x) => x.id)).toEqual(["e1"]);
    expect(l.blocks.flatMap((b) => b.links).some((x) => x.id === "e2")).toBe(false);
    // Nothing landed on anyone's canvas.
    expect((await canvasOf(ben)).placements).toEqual([]);
  });

  it("someone else's block cannot be shared by you", async () => {
    expect(
      (await as(ben, "POST", `/workspaces/${ws}/canvas/shared`, { blockIds: [TBL] })).statusCode
    ).toBe(403);
  });

  it("pulling puts it on my canvas only; moving and hiding are mine; the author's canvas is unchanged", async () => {
    const before = await canvasOf(ana);
    const pull = await as(ben, "POST", `/workspaces/${ws}/canvas/shared/${TBL}/pull`, {
      x: 40,
      y: 80,
    });
    expect(pull.statusCode).toBe(200);
    expect((await canvasOf(ben)).placements).toMatchObject([
      { id: TBL, x: 40, y: 80, w: 360, h: 200 },
    ]);
    const moved = await as(ben, "PATCH", `/workspaces/${ws}/canvas/placements`, {
      placements: [{ id: TBL, x: 500, y: 90, hidden: true }],
    });
    expect(moved.statusCode).toBe(200);
    expect((await canvasOf(ben)).placements).toMatchObject([
      { id: TBL, x: 500, y: 90, hidden: true },
    ]);
    // Ben's canvas version did not move: his next save meets no 409.
    expect((await canvasOf(ben)).version).toBe(1);
    expect(await canvasOf(ana)).toEqual(before);
  });

  it("a non-author's edit of a shared block is refused, by the route and by the database", async () => {
    const res = await as(ben, "PUT", `/workspaces/${ws}/canvas/shared/${TBL}`, {
      block: table(TBL, "1"),
    });
    expect(res.statusCode).toBe(403);
    let thrown: unknown = null;
    try {
      await withRLS(db, { userId: ben, orgId: org }, (tx) =>
        tx.execute(sql`
          UPDATE canvas_shared_blocks SET block = jsonb_set(block, '{data,title}', '"hacked"')
          WHERE workspace_id = ${ws} AND block_id = ${TBL}`)
      );
    } catch (err) {
      thrown = err;
    }
    expect(pgErrorCode(thrown)).toBe("42501");
    const l = await list(ben);
    expect((l.blocks.find((b) => b.blockId === TBL)!.block.data as { title: string }).title).toBe(
      "Charging points"
    );
  });

  it("the author's edits reach the shared block (version + 1); a move alone does not", async () => {
    const v0 = (await list(ben)).blocks.find((b) => b.blockId === TBL)!.version;
    const moved = { ...table(TBL, "5,765"), x: 999 };
    await save(ana, ws, 2, [moved, chart(CHT, TBL), text(TXT, "<p>mine</p>")]);
    expect((await list(ben)).blocks.find((b) => b.blockId === TBL)!.version).toBe(v0);
    await save(ana, ws, 3, [table(TBL, "6,000"), chart(CHT, TBL), text(TXT, "<p>mine</p>")]);
    const after = (await list(ben)).blocks.find((b) => b.blockId === TBL)!;
    expect(after.version).toBe(v0 + 1);
    expect(
      (after.block.data as unknown as { rows: { cells: { n: string } }[] }).rows[0]!.cells.n
    ).toBe("6,000");
    // The explicit edit route, for the author.
    const res = await as(ana, "PUT", `/workspaces/${ws}/canvas/shared/${TBL}`, {
      block: table(TBL, "6,100"),
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { version: number }).version).toBe(v0 + 2);
  });

  it("a viewer can share a note and nothing else", async () => {
    expect(
      (await as(vic, "POST", `/workspaces/${ws}/canvas/shared`, { blockIds: [TBL] })).statusCode
    ).toBe(403);
    const note = await as(vic, "POST", `/workspaces/${ws}/canvas/shared/${TBL}/notes`, {
      text: "Is 2W charging mostly at home?",
    });
    expect(note.statusCode).toBe(201);
    const l = await list(ana);
    expect(l.notes).toHaveLength(1);
    expect(l.notes[0]!.block.noteOn).toBe(TBL);
    expect(l.notes[0]!.authorName).toBe("Vic");
    expect(l.blocks.some((b) => b.block.data.type === "note")).toBe(false);
    // At the database: a viewer's non-note share is refused.
    let thrown: unknown = null;
    try {
      await withRLS(db, { userId: vic, orgId: org }, (tx) =>
        tx.execute(sql`
          INSERT INTO canvas_shared_blocks (workspace_id, block_id, author_id, block)
          VALUES (${ws}, 'vic-text', ${vic}, ${JSON.stringify(text("vic-text", "x"))}::jsonb)`)
      );
    } catch (err) {
      thrown = err;
    }
    expect(pgErrorCode(thrown)).toBe("42501");
    // A viewer makes no copy; they can still remove their own note.
    expect(
      (await as(vic, "POST", `/workspaces/${ws}/canvas/shared/${TBL}/copy`, { x: 0, y: 0 }))
        .statusCode
    ).toBe(403);
    const noteId = l.notes[0]!.blockId;
    expect(
      (await as(vic, "DELETE", `/workspaces/${ws}/canvas/shared/${TBL}/notes/${noteId}`)).statusCode
    ).toBe(200);
    expect((await list(ana)).notes).toHaveLength(0);
  });

  it("make a copy: a plain block of mine with a new id and no mark of where it came from", async () => {
    const res = await as(ben, "POST", `/workspaces/${ws}/canvas/shared/${TBL}/copy`, {
      x: 10,
      y: 20,
    });
    expect(res.statusCode).toBe(201);
    const { block } = res.json() as { block: CanvasBlock };
    expect(block.id).not.toBe(TBL);
    expect(block.author).toBe(ben);
    expect(block.noteOn).toBeUndefined();
    expect(block.ask).toBeUndefined();
    expect({ x: block.x, y: block.y }).toEqual({ x: 10, y: 20 });
  });

  it("Clear (remove from my canvas) leaves others' canvases and the list alone", async () => {
    const anaBefore = await canvasOf(ana);
    const res = await as(ben, "POST", `/workspaces/${ws}/canvas/placements/remove`, { ids: [TBL] });
    expect(res.statusCode).toBe(200);
    expect((await canvasOf(ben)).placements).toEqual([]);
    expect(await canvasOf(ana)).toEqual(anaBefore);
    expect((await list(ben)).blocks.map((b) => b.blockId)).toContain(TBL);
  });

  it("the author deleting their own shared block from their canvas leaves it shared (back in the list)", async () => {
    await save(ana, ws, 4, [table(TBL, "6,100"), text(TXT, "<p>mine</p>")]);
    expect((await list(ben)).blocks.map((b) => b.blockId)).toContain(CHT);
    // Putting it back gives the author their own block, not a placement.
    const back = await as(ana, "POST", `/workspaces/${ws}/canvas/shared/${CHT}/pull`, {
      x: 1,
      y: 2,
    });
    expect(back.statusCode).toBe(200);
    expect((back.json() as { restore: CanvasBlock }).restore.id).toBe(CHT);
    expect((await canvasOf(ana)).placements).toEqual([]);
  });

  it("unshare by the owner leaves the author's own block; the author is told who took it", async () => {
    expect(
      (await as(ben, "POST", `/workspaces/${ws}/canvas/shared`, { blockIds: [BEN] })).statusCode
    ).toBe(201);
    await as(ana, "POST", `/workspaces/${ws}/canvas/shared/${BEN}/pull`, { x: 0, y: 0 });
    // Ben cannot unshare Ana's; Ana (owner) can unshare Ben's.
    expect((await as(ben, "DELETE", `/workspaces/${ws}/canvas/shared/${TBL}`)).statusCode).toBe(
      403
    );
    const res = await as(ana, "DELETE", `/workspaces/${ws}/canvas/shared/${BEN}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ byOwner: true });
    expect((await list(ana)).blocks.map((b) => b.blockId)).not.toContain(BEN);
    expect((await canvasOf(ben)).blocks.map((b) => b.id)).toEqual([BEN]);
    expect((await list(ben)).takenBack).toEqual([{ blockId: BEN, byName: "Ana" }]);
    // Shared again, it does not reappear on Ana's canvas: her old placement belongs to the first sharing.
    await as(ben, "POST", `/workspaces/${ws}/canvas/shared`, { blockIds: [BEN] });
    const again = (await list(ana)).blocks.find((b) => b.blockId === BEN)!;
    const old = (await canvasOf(ana)).placements.find((p) => p.id === BEN) as
      | { sharedAt: string }
      | undefined;
    expect(old?.sharedAt).not.toBe(again.sharedAt);
  });

  it("a non-member reads nothing", async () => {
    const outsider = "00000000-0000-0000-0000-0000013210b9";
    acting = outsider;
    const res = await fastify.inject({ method: "GET", url: `/workspaces/${ws}/canvas/shared` });
    expect(res.statusCode).toBe(404);
  });
});
