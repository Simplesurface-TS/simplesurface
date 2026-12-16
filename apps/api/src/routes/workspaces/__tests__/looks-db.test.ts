/**
 * Looks S7 routes against Postgres (DB-backed; skips without DATABASE_URL, runs in CI's db-tests job): a member makes a
 * look from a template uploaded to the workspace, lists it and deletes it; a viewer can list but not make or delete; a
 * member of another workspace, or anyone outside it, can neither read, use nor delete it, nor make one from another
 * workspace's file.
 */
import "dotenv/config";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import workspaceLooksRoutes from "../looks.js";
import { putFile } from "../../../lib/file-store.js";
import { paintedTemplate } from "../../../template-reader/__tests__/fixtures/synthetic-template.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("workspace looks routes", () => {
  const orgId = "00000000-0000-0000-0149-000000000001";
  const clerkOrgId = "clerk_looks_0149";
  const ownerId = "00000000-0000-0000-0149-000000000002";
  const viewerId = "00000000-0000-0000-0149-000000000003";
  const otherId = "00000000-0000-0000-0149-000000000004";
  const wsA = "00000000-0000-0000-0149-00000000000a";
  const wsB = "00000000-0000-0000-0149-00000000000b";
  const docA = "00000000-0000-0000-0149-0000000000d1";
  const docB = "00000000-0000-0000-0149-0000000000d2";
  const docText = "00000000-0000-0000-0149-0000000000d3";
  /** The same file as docA's uploaded again: a new document, the same name and bytes (rewalk 2, 27 Nov). */
  const docA2 = "00000000-0000-0000-0149-0000000000d4";
  /** Another file of workspace A with the same name as docA's, other bytes. */
  const docA3 = "00000000-0000-0000-0149-0000000000d5";
  const as = (userId: string) => ({ "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId });

  let fastify: FastifyInstance;
  let runtime: ReturnType<typeof postgres>;
  let migrator: ReturnType<typeof postgres>;

  beforeAll(async () => {
    process.env.ENABLE_TEST_AUTH = "1";
    process.env.LOCAL_FILE_STORE_DIR = mkdtempSync(path.join(tmpdir(), "s7-looks-"));
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.K_SERVICE;
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migrator) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(workspaceLooksRoutes);
    await fastify.ready();

    const m = migrator;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Looks Org 0149')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'looks-owner-0149@rls.test', 'Looks Owner', 'clerk_looks_owner_0149'),
        (${viewerId}, 'looks-viewer-0149@rls.test', 'Looks Viewer', 'clerk_looks_viewer_0149'),
        (${otherId}, 'looks-other-0149@rls.test', 'Looks Other', 'clerk_looks_other_0149')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsA}, 'Looks A', ${ownerId}, ${orgId}), (${wsB}, 'Looks B', ${otherId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsA}, ${ownerId}, 'owner'), (${wsA}, ${viewerId}, 'viewer'), (${wsB}, ${otherId}, 'owner')
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`;
    const bytes = Buffer.from(paintedTemplate());
    await putFile("looks-0149/a.pptx", bytes, "application/octet-stream");
    await putFile("looks-0149/b.pptx", bytes, "application/octet-stream");
    await putFile("looks-0149/a-again.pptx", bytes, "application/octet-stream");
    const otherBytes = Buffer.from(paintedTemplate("#9FD3F0"));
    await putFile("looks-0149/a-other.pptx", otherBytes, "application/octet-stream");
    const pptx = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    await m`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path) VALUES
        (${docA}, ${wsA}, 'Acme_Brand.pptx', 'pptx', ${pptx}, ${bytes.length}, 'looks-0149/a.pptx'),
        (${docB}, ${wsB}, 'Other.pptx', 'pptx', ${pptx}, ${bytes.length}, 'looks-0149/b.pptx'),
        (${docText}, ${wsA}, 'notes.pdf', 'pdf', 'application/pdf', 10, 'looks-0149/a.pptx'),
        (${docA2}, ${wsA}, 'Acme_Brand.pptx', 'pptx', ${pptx}, ${bytes.length}, 'looks-0149/a-again.pptx'),
        (${docA3}, ${wsA}, 'Acme_Brand.pptx', 'pptx', ${pptx}, ${otherBytes.length}, 'looks-0149/a-other.pptx')
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    const m = migrator;
    await m`DELETE FROM workspace_looks WHERE workspace_id IN (${wsA}, ${wsB})`;
    await m`DELETE FROM documents WHERE workspace_id IN (${wsA}, ${wsB})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsA}, ${wsB})`;
    await m`DELETE FROM workspaces WHERE id IN (${wsA}, ${wsB})`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${viewerId}, ${otherId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await runtime?.end();
    await migrator?.end();
  });

  const make = (ws: string, documentId: string, user: string) =>
    fastify.inject({
      method: "POST",
      url: `/workspaces/${ws}/looks/from-template`,
      headers: as(user),
      payload: { documentId },
    });

  let lookId = "";

  it("an owner makes a look from the workspace's template: its summary and checks", async () => {
    const res = await make(wsA, docA, ownerId);
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      look: { id: string; name: string; swatches: string[]; tags: string[] };
      checks: { fonts: { from: string; to: string }[]; contrastFixes: unknown[] };
    };
    expect(body.look.id).toMatch(/^ws-/);
    expect(body.look.name).toBe("Acme Brand");
    expect(body.look.tags).toContain("your-template");
    expect(body.checks.fonts[0]).toMatchObject({ from: "Verdana" });
    lookId = body.look.id;
  });

  it("members list it; a viewer may not make or delete one", async () => {
    const list = await fastify.inject({ url: `/workspaces/${wsA}/looks`, headers: as(viewerId) });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { looks: { id: string }[] }).looks.map((l) => l.id)).toContain(lookId);
    expect((await make(wsA, docA, viewerId)).statusCode).toBe(403);
    const del = await fastify.inject({
      method: "DELETE",
      url: `/workspaces/${wsA}/looks/${lookId}`,
      headers: as(viewerId),
    });
    expect(del.statusCode).toBe(403);
  });

  it("another workspace's member can neither read, delete, nor use its files", async () => {
    const list = await fastify.inject({ url: `/workspaces/${wsA}/looks`, headers: as(otherId) });
    expect(list.statusCode).toBe(404);
    const del = await fastify.inject({
      method: "DELETE",
      url: `/workspaces/${wsB}/looks/${lookId}`,
      headers: as(otherId),
    });
    expect(del.statusCode).toBe(404);
    // A file of workspace B named from workspace A: not found there.
    expect((await make(wsA, docB, ownerId)).statusCode).toBe(404);
    // Workspace B lists none of A's looks.
    const theirs = await fastify.inject({ url: `/workspaces/${wsB}/looks`, headers: as(otherId) });
    expect((theirs.json() as { looks: unknown[] }).looks).toEqual([]);
  });

  it("refuses a file that is not a .pptx or .potx", async () => {
    const res = await make(wsA, docText, ownerId);
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe("not_a_template");
  });

  it("the owner deletes it", async () => {
    const del = await fastify.inject({
      method: "DELETE",
      url: `/workspaces/${wsA}/looks/${lookId}`,
      headers: as(ownerId),
    });
    expect(del.statusCode).toBe(204);
    const list = await fastify.inject({ url: `/workspaces/${wsA}/looks`, headers: as(ownerId) });
    expect((list.json() as { looks: unknown[] }).looks).toEqual([]);
  });

  // 27 Nov rewalk: reading the same template again added a second look of the same name each time.
  it("the same template read again updates its look in place; another file of the same name is told apart", async () => {
    type Made = { look: { id: string; name: string }; updated: boolean };
    const first = await make(wsA, docA, ownerId);
    expect(first.statusCode).toBe(201);
    const a = first.json() as Made;
    expect(a.updated).toBe(false);
    const again = await make(wsA, docA, ownerId);
    expect(again.statusCode).toBe(201);
    const b = again.json() as Made;
    expect(b.updated).toBe(true);
    expect(b.look).toMatchObject({ id: a.look.id, name: "Acme Brand" });
    const listed = async () =>
      (
        (
          await fastify.inject({ url: `/workspaces/${wsA}/looks`, headers: as(ownerId) })
        ).json() as {
          looks: { id: string; name: string }[];
        }
      ).looks;
    expect(await listed()).toEqual([
      expect.objectContaining({ id: a.look.id, name: "Acme Brand" }),
    ]);
    // The same file uploaded again (a new document, the same bytes): its look is updated in place, not copied as "(2)".
    const uploadedAgain = (await make(wsA, docA2, ownerId)).json() as Made;
    expect(uploadedAgain).toMatchObject({
      updated: true,
      look: { id: a.look.id, name: "Acme Brand" },
    });
    expect(await listed()).toHaveLength(1);
    // Another file whose name gives the same look name: a look of its own, named apart.
    const other = (await make(wsA, docA3, ownerId)).json() as Made;
    expect(other.updated).toBe(false);
    expect(other.look.id).not.toBe(a.look.id);
    expect(other.look.name).toBe("Acme Brand (2)");
    expect((await listed()).map((l) => l.name).sort()).toEqual(["Acme Brand", "Acme Brand (2)"]);
    // Read again, each keeps its own name and id.
    const otherAgain = (await make(wsA, docA3, ownerId)).json() as Made;
    expect(otherAgain).toMatchObject({
      updated: true,
      look: { id: other.look.id, name: "Acme Brand (2)" },
    });
    expect(await listed()).toHaveLength(2);
  });
});
