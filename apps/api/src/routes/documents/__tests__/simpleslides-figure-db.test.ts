/**
 * 3.5.13 against a real Postgres and the local file store: a figure on a slide changed by hand only by picking another
 * sourced figure. GET /documents/:id/simpleslides/figure-choices lists the slide's own sources' figures; PATCH op "figure"
 * swaps one, a code-only change saved as a version with code's line (the slide, the figure, its source), like every
 * other change to a deck; restoring the version before brings the old figure back.
 *
 *   - a figure from another slide's source, one the facts don't hold and a worked-out figure are refused with the
 *     Bench's line, and change nothing; a bad body is a 400, a stale version a 409.
 *
 * The workspace has one member (its owner), so no check-out is needed. DB-backed (CI db-tests job; skips without
 * DATABASE_URL).
 */
import "dotenv/config";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  readSimpleDeck,
  SLIDES_CHANGE_LINES_DEFAULT,
  type SimpleDeck,
  type SimpleSlidesFigureChoice,
} from "@simplesurface/shared";
import { getFile, putFile } from "../../../lib/file-store.js";
import simpleslidesRoutes from "../simpleslides.js";
import { kitBytes, kitPath, rebuildDeck } from "../../../simpleslides/deck.js";
import { batteryWritten, KIT } from "../../../simpleslides/__tests__/fixtures/deck-v2.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/** Slide 4 of the battery deck: pack and system costs, drawn from S4 and S5. */
const COSTS = "s_00000012";
const figsOn = (html: string) => [...html.matchAll(/data-fig="([^"]*)"/g)].map((m) => m[1]);

describe.runIf(RUN)("simpleslides: pick another sourced figure (3.5.13) — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-000000351301";
  const owner = "00000000-0000-0000-0000-000000351302";
  const wsId = "00000000-0000-0000-0000-000000351303";
  const deckId = "00000000-0000-0000-0000-000000351304";
  const MIME = "application/vnd.simplesurface.simpleslides+json";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;
  let made: SimpleDeck;
  const firstPath = `workspaces/${wsId}/1-deck.json`;

  const call = async (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) => {
    const res = await fastify.inject({
      method,
      url,
      headers: { "x-user": owner, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return {
      status: res.statusCode,
      body: (res.headers["content-type"]?.toString().includes("json")
        ? JSON.parse(res.body)
        : {}) as Record<string, unknown>,
    };
  };
  const docRow = async () =>
    (
      await migrator`SELECT storage_path, version FROM documents WHERE id = ${deckId}`
    )[0] as unknown as { storage_path: string; version: number };
  const versions = async () =>
    (await migrator`SELECT n, reason, note FROM file_versions WHERE document_id = ${deckId} ORDER BY n`) as unknown as {
      n: number;
      reason: string;
      note: string | null;
    }[];
  const storedDeck = async () =>
    readSimpleDeck(JSON.parse((await getFile((await docRow()).storage_path))!.toString("utf8")))!;
  const costs = (d: SimpleDeck) => d.slides.find((s) => s.id === COSTS)!;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-figure-"));
    process.env.LOCAL_FILE_STORE_DIR = dir;
    delete process.env.GCS_BUCKET_NAME;
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migrator) as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("redis", null);
    fastify.decorate("authenticate", async (request: FastifyRequest) => {
      (request as unknown as { authUser: unknown }).authUser = {
        id: String(request.headers["x-user"]),
        activeOrgId: orgId,
      };
    });
    await fastify.register(simpleslidesRoutes);

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_3513_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${owner}, 'owner@3513.test', 'Olu', 'clerk_3513_owner')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Solo', ${owner}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${owner}, 'owner')
      ON CONFLICT DO NOTHING`;

    made = rebuildDeck(batteryWritten({ pages: 4 }), KIT).deck;
    const bytes = Buffer.from(JSON.stringify(made));
    await putFile(firstPath, bytes, MIME);
    await putFile(kitPath(wsId, deckId, made.kit!.sha)!, kitBytes(KIT).bytes, "application/json");
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES (${deckId}, ${wsId}, 'Battery deck', 'simpleslides', ${MIME}, ${bytes.length}, 0, ${owner}, ${firstPath}, '00000000-0000-0000-0000-00000035131f', 1)
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!migrator) return;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${owner}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await runtime?.end();
    await migrator.end();
    await rm(dir, { recursive: true, force: true });
  });

  it("lists the slide's own sources' figures, the same kind first", async () => {
    const r = await call(
      "GET",
      `/documents/${deckId}/simpleslides/figure-choices?slide=${COSTS}&ref=S4:n2`
    );
    expect(r.status).toBe(200);
    const choices = r.body.choices as SimpleSlidesFigureChoice[];
    expect(r.body).toMatchObject({ slide: COSTS, ref: "S4:n2" });
    expect(choices.length).toBeGreaterThan(0);
    expect(choices.every((c) => /^S[45]:/.test(c.ref) && c.source)).toBe(true);
    expect(choices.map((c) => c.ref)).toContain("S5:n2");
    expect(choices[0]!.same).toBe(true);
    // A slide not in the deck, a bad query.
    expect(
      (
        await call(
          "GET",
          `/documents/${deckId}/simpleslides/figure-choices?slide=s_nothere&ref=S4:n2`
        )
      ).status
    ).toBe(404);
    expect(
      (await call("GET", `/documents/${deckId}/simpleslides/figure-choices?slide=${COSTS}`)).status
    ).toBe(400);
  });

  it("refuses a figure without the slide's source, a worked-out one, a bad body and a stale version; nothing changes", async () => {
    const before = await docRow();
    const swap = (body: Record<string, unknown>) =>
      call("PATCH", `/documents/${deckId}/simpleslides`, {
        op: "figure",
        slide: COSTS,
        from: "S4:n2",
        nth: 0,
        to: "S5:n2",
        version: 1,
        ...body,
      });
    const other = await swap({ to: "S2:n1" });
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({
      line: "figure_unsourced",
      message: SLIDES_CHANGE_LINES_DEFAULT.figure_unsourced,
    });
    expect((await swap({ to: "S4:n999" })).body).toMatchObject({ line: "figure_unsourced" });
    expect((await swap({ from: "cagr S4:n1 S4:n2" })).body).toMatchObject({
      line: "figure_worked",
    });
    expect((await swap({ nth: 5 })).body).toMatchObject({ line: "figure_gone" });
    expect((await swap({ nth: "first" })).status).toBe(400);
    expect((await swap({ version: undefined })).status).toBe(400);
    const stale = await swap({ version: 9 });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ line: "stale" });
    expect(await docRow()).toEqual(before);
    expect(await versions()).toEqual([]);
  });

  it("swaps the figure: a version with code's line; the slide shows the new figure and its source", async () => {
    const r = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "figure",
      slide: COSTS,
      from: "S4:n2",
      nth: 0,
      to: "S5:n2",
      version: 1,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ version: 2, slide: COSTS });
    expect(String(r.body.line)).toMatch(/^Slide 4: figure changed to USD 70 \(.+\)\.$/);
    const d = await storedDeck();
    expect(costs(d).env!.html).toContain("{S5:n2}");
    expect(figsOn(costs(d).html)).toEqual(["S4:n1", "S5:n2", "S5:n2", "S5:n1"]);
    expect(costs(d).by).toBe("hand");
    // Every other slide as it was.
    for (const s of made.slides.filter((x) => x.id !== COSTS))
      expect(d.slides.find((x) => x.id === s.id)!.env).toEqual(s.env);
    expect((await versions()).map((v) => [v.reason, v.note])).toEqual([
      ["save", null],
      ["edit", r.body.line],
    ]);
  });

  it("restoring the version before brings the old figure back", async () => {
    const r = await call("POST", `/documents/${deckId}/file/versions/1/restore`, { version: 2 });
    expect(r.status).toBe(200);
    const d = await storedDeck();
    expect(figsOn(costs(d).html)).toEqual(figsOn(costs(made).html));
    expect(costs(d).env).toEqual(costs(made).env);
  });
});
