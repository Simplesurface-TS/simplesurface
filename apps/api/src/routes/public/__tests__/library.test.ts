// Library pilot (migration 0150) — DB-backed integration tests for the admin publish routes
// (routes/admin/library.ts) and the public Library routes (routes/public/library.ts). Real Postgres (skipped without
// DATABASE_URL — CI's db-tests job is where this runs).
//
// The fixture document is an XLSX (as copy.test.ts's): its copy duplicates a stored object, which is a no-op without
// GCS, so the test stays hermetic. A workbook item is the companion-workbook path of the pilot.
//
// Covers: publish / republish / unpublish are platform-admin only; publishing snapshots the admin's own document into
// an archived workspace (the source is untouched); a published item reads and copies, attributed to the item, once per
// reader; unpublished and earlier-edition items 404 everywhere; funnel events are written (view with its referrer
// class, copy, sign-up) and read back as the admin's funnel line; share links stay noindex.
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import publicLibraryRoutes from "../library.js";
import publicSharesRoutes from "../shares.js";
import adminLibraryRoutes from "../../admin/library.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

async function startHarness() {
  process.env.NODE_ENV =
    process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
  const runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
  const migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", drizzle(runtimeClient) as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", drizzle(migratorClient) as unknown as FastifyInstance["adminDb"]);
  await fastify.register(clerkAuthPlugin, {});
  await fastify.register(publicLibraryRoutes);
  await fastify.register(publicSharesRoutes);
  await fastify.register(adminLibraryRoutes);
  await fastify.listen({ port: 0, host: "127.0.0.1" });
  const addr = fastify.server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    migrator: migratorClient,
    async close() {
      await fastify.close();
      await runtimeClient.end();
      await migratorClient.end();
    },
  };
}

describe.runIf(RUN)("Library: publish, read, copy, funnel (migration 0150)", () => {
  const adminOrgId = "00000000-0000-0000-0000-000000150900";
  const readerOrgId = "00000000-0000-0000-0000-000000150901";
  const adminId = "00000000-0000-0000-0000-000000150910";
  const readerId = "00000000-0000-0000-0000-000000150911";
  const memberId = "00000000-0000-0000-0000-000000150912";
  const adminWsId = "00000000-0000-0000-0000-000000150920";
  const memberWsId = "00000000-0000-0000-0000-000000150921";
  const docId = "00000000-0000-0000-0000-000000150930";
  const memberDocId = "00000000-0000-0000-0000-000000150931";
  const slug = "uk-housing-test-0150";

  let h: Awaited<ReturnType<typeof startHarness>>;
  let publicationId = "";
  let itemId = "";
  let copy: { workspaceId: string; documentId: string } | null = null;

  const as = (userId: string, clerkOrg?: string) => ({
    "content-type": "application/json",
    "x-test-user-id": userId,
    ...(clerkOrg ? { "x-test-clerk-org-id": clerkOrg } : {}),
  });
  const admin = () => as(adminId, "clerk_org_0150_admin");
  const reader = () => as(readerId, "clerk_org_0150_reader");
  const post = (path: string, headers: Record<string, string>, body: unknown = {}) =>
    fetch(`${h.baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

  beforeAll(async () => {
    h = await startHarness();
    const m = h.migrator;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${adminOrgId}, 'clerk_org_0150_admin', 'Org 0150 Admin'),
        (${readerOrgId}, 'clerk_org_0150_reader', 'Org 0150 Reader')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id, role) VALUES
        (${adminId}, 'admin0150@rls.test', 'Admin 0150', 'clerk_admin_0150', 'admin'),
        (${readerId}, 'reader0150@rls.test', 'Reader 0150', 'clerk_reader_0150', 'member'),
        (${memberId}, 'member0150@rls.test', 'Member 0150', 'clerk_member_0150', 'member')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${adminWsId}, 'Housing 0150', ${adminId}, ${adminOrgId}),
        (${memberWsId}, 'Member WS 0150', ${memberId}, ${readerOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${adminWsId}, ${adminId}, 'owner'),
        (${memberWsId}, ${memberId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, file_id, storage_path, version)
      VALUES
        (${docId}, ${adminWsId}, 'Housing model.xlsx', 'xlsx',
         'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 2048,
         ${"00000000-0000-0000-0000-000000150940"}, ${`workspaces/${adminWsId}/documents/${docId}/model.xlsx`}, 3),
        (${memberDocId}, ${memberWsId}, 'Not yours.xlsx', 'xlsx',
         'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 2048,
         ${"00000000-0000-0000-0000-000000150941"}, ${`workspaces/${memberWsId}/documents/${memberDocId}/x.xlsx`}, 1)
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!h) return;
    const m = h.migrator;
    await m`DELETE FROM publications WHERE slug = ${slug}`;
    const made = await m`
      SELECT id FROM workspaces
       WHERE owner_id IN (${adminId}, ${readerId}) AND id NOT IN (${adminWsId}, ${memberWsId})`;
    for (const w of made) {
      await m`DELETE FROM documents WHERE workspace_id = ${w.id}`;
      await m`DELETE FROM workspace_members WHERE workspace_id = ${w.id}`;
      await m`DELETE FROM workspaces WHERE id = ${w.id}`;
    }
    await m`DELETE FROM documents WHERE id IN (${docId}, ${memberDocId})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${adminWsId}, ${memberWsId})`;
    await m`DELETE FROM workspaces WHERE id IN (${adminWsId}, ${memberWsId})`;
    await m`DELETE FROM admin_audit_log WHERE actor_user_id IN (${adminId}, ${memberId})`;
    await m`DELETE FROM users WHERE id IN (${adminId}, ${readerId}, ${memberId})`;
    await m`DELETE FROM orgs WHERE id IN (${adminOrgId}, ${readerOrgId})`;
    await h.close();
  });

  const publishBody = {
    slug,
    title: "UK housing: rents outran pay",
    finding: "Private rents rose faster than pay in every region since 2021.",
    summary: "A deck and its companion workbook.",
    topic: "Housing",
    featured: true,
    items: [{ documentId: docId, role: "workbook" }],
  };

  it("publishing is platform-admin only: signed out 401, a member 403", async () => {
    const anon = await post(
      "/admin/library/publications",
      { "content-type": "application/json" },
      publishBody
    );
    expect(anon.status).toBe(401);
    const member = await post("/admin/library/publications", as(memberId), publishBody);
    expect(member.status).toBe(403);
    const unpublishByMember = await post(
      "/admin/library/publications/00000000-0000-0000-0000-000000000000/unpublish",
      as(memberId)
    );
    expect(unpublishByMember.status).toBe(403);
    const none = await h.migrator`SELECT 1 FROM publications WHERE slug = ${slug}`;
    expect(none).toHaveLength(0);
  });

  it("an admin can't publish another person's document, or a document in the wrong role", async () => {
    const other = await post("/admin/library/publications", admin(), {
      ...publishBody,
      items: [{ documentId: memberDocId, role: "workbook" }],
    });
    expect(other.status).toBe(422);
    expect(await other.json()).toMatchObject({ error: "document_not_found" });
    const wrong = await post("/admin/library/publications", admin(), {
      ...publishBody,
      items: [{ documentId: docId, role: "deck" }],
    });
    expect(wrong.status).toBe(422);
    expect(await wrong.json()).toMatchObject({ error: "wrong_format" });
  });

  it("publishes a frozen snapshot into an archived workspace of the admin's; the source is untouched", async () => {
    const r = await post("/admin/library/publications", admin(), publishBody);
    expect(r.status, await r.clone().text()).toBe(201);
    publicationId = ((await r.json()) as { id: string }).id;

    const [item] = await h.migrator`
      SELECT id, role, edition, source_document_id, source_version, snapshot_workspace_id, snapshot_document_id
        FROM publication_items WHERE publication_id = ${publicationId}`;
    itemId = item!.id;
    expect(item).toMatchObject({
      role: "workbook",
      edition: 1,
      source_document_id: docId,
      source_version: 3,
    });
    expect(item!.snapshot_document_id).not.toBe(docId);
    const [ws] = await h.migrator`
      SELECT owner_id, status FROM workspaces WHERE id = ${item!.snapshot_workspace_id}`;
    expect(ws).toEqual({ owner_id: adminId, status: "archived" });
    const sourceDocs = await h.migrator`SELECT id FROM documents WHERE workspace_id = ${adminWsId}`;
    expect(sourceDocs.map((d) => d.id)).toEqual([docId]);

    const audit = await h.migrator`
      SELECT 1 FROM admin_audit_log WHERE actor_user_id = ${adminId} AND action = 'admin.library.publish'`;
    expect(audit.length).toBeGreaterThan(0);

    const again = await post("/admin/library/publications", admin(), publishBody);
    expect(again.status).toBe(409);
  });

  it("the published page reads anonymously, current items only, marked noindex as JSON", async () => {
    const r = await fetch(`${h.baseUrl}/public/library/${slug}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const body = (await r.json()) as {
      title: string;
      finding: string;
      items: { id: string; role: string }[];
    };
    expect(body.finding).toBe(publishBody.finding);
    expect(body.items).toEqual([expect.objectContaining({ id: itemId, role: "workbook" })]);
    // Internal ids never go out.
    expect(JSON.stringify(body)).not.toContain(docId);
    expect(JSON.stringify(body)).not.toContain(adminWsId);

    const list = (await (await fetch(`${h.baseUrl}/public/library`)).json()) as {
      publications: { slug: string }[];
    };
    expect(list.publications.map((p) => p.slug)).toContain(slug);
    const featured = (await (await fetch(`${h.baseUrl}/public/library/featured`)).json()) as {
      slug: string;
    };
    expect(featured.slug).toBe(slug);
  });

  it("writes funnel events, classifying a view's referrer", async () => {
    const view = await post(
      `/public/library/${slug}/events`,
      { "content-type": "application/json" },
      {
        type: "view",
        visitorId: "visitor-0150-a",
        referrer: "https://www.google.com/",
      }
    );
    expect(view.status).toBe(204);
    const ai = await post(
      `/public/library/${slug}/events`,
      { "content-type": "application/json" },
      {
        type: "view",
        visitorId: "visitor-0150-b",
        utmSource: "chatgpt.com",
      }
    );
    expect(ai.status).toBe(204);
    for (const type of ["slide_moved", "source_opened", "open_clicked"]) {
      const r = await post(
        `/public/library/${slug}/events`,
        { "content-type": "application/json" },
        {
          type,
          visitorId: "visitor-0150-a",
          itemId,
        }
      );
      expect(r.status).toBe(204);
    }
    const bad = await post(
      `/public/library/${slug}/events`,
      { "content-type": "application/json" },
      {
        type: "copy_created",
        visitorId: "visitor-0150-a",
      }
    );
    expect(bad.status).toBe(400);

    const rows = await h.migrator`
      SELECT type, referrer_class FROM publication_events
       WHERE publication_id = ${publicationId} AND type = 'view' ORDER BY referrer_class`;
    expect(rows).toEqual([
      { type: "view", referrer_class: "ai" },
      { type: "view", referrer_class: "search" },
    ]);
  });

  it("copy needs a session; a reader's copy is their own workspace, attributed to the item, made once", async () => {
    const anon = await post(`/public/library/${slug}/items/${itemId}/copy`, {
      "content-type": "application/json",
    });
    expect(anon.status).toBe(401);

    const r = await post(`/public/library/${slug}/items/${itemId}/copy`, reader(), {
      visitorId: "visitor-0150-a",
      viaSignup: true,
    });
    expect(r.status, await r.clone().text()).toBe(201);
    copy = (await r.json()) as { workspaceId: string; documentId: string };

    const [ws] = await h.migrator`
      SELECT owner_id, status, created_from_publication_item_id, created_from_share_id
        FROM workspaces WHERE id = ${copy.workspaceId}`;
    expect(ws).toEqual({
      owner_id: readerId,
      status: "active",
      created_from_publication_item_id: itemId,
      created_from_share_id: null,
    });
    const docs =
      await h.migrator`SELECT id, title FROM documents WHERE workspace_id = ${copy.workspaceId}`;
    expect(docs).toEqual([{ id: copy.documentId, title: "Housing model.xlsx" }]);

    const again = await post(`/public/library/${slug}/items/${itemId}/copy`, reader(), {});
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(copy);

    const mine = await fetch(`${h.baseUrl}/public/library/${slug}/items/${itemId}/my-copy`, {
      headers: reader(),
    });
    expect(await mine.json()).toEqual(copy);

    const events = await h.migrator`
      SELECT type, user_id, copy_workspace_id FROM publication_events
       WHERE publication_id = ${publicationId} AND type IN ('copy_created', 'signup_completed')
       ORDER BY type`;
    expect(events).toEqual([
      { type: "copy_created", user_id: readerId, copy_workspace_id: copy.workspaceId },
      { type: "signup_completed", user_id: readerId, copy_workspace_id: copy.workspaceId },
    ]);
  });

  it("the admin's funnel line counts each step once per person", async () => {
    const r = await fetch(`${h.baseUrl}/admin/library/publications`, { headers: admin() });
    expect(r.status).toBe(200);
    const body = (await r.json()) as {
      publications: { slug: string; funnel: Record<string, unknown>; items: unknown[] }[];
    };
    const line = body.publications.find((p) => p.slug === slug)!;
    expect(line.items).toHaveLength(1);
    expect(line.funnel).toEqual({
      views: 2,
      viewsBy: { search: 1, ai: 1, direct: 0, other: 0 },
      slideMoved: 1,
      sourceOpened: 1,
      openClicked: 1,
      copies: 1,
      signups: 1,
      editedWithin7Days: 0,
      exportedWithin7Days: 0,
      editedOrExportedWithin7Days: 0,
    });

    // A version saved in the copy within 7 days is its first meaningful edit.
    await h.migrator`
      INSERT INTO file_versions (document_id, workspace_id, n, storage_path, reason)
      VALUES (${copy!.documentId}, ${copy!.workspaceId}, 1, 'x', 'save')`;
    const after = (await (
      await fetch(`${h.baseUrl}/admin/library/publications`, { headers: admin() })
    ).json()) as { publications: { slug: string; funnel: { editedWithin7Days: number } }[] };
    expect(after.publications.find((p) => p.slug === slug)!.funnel.editedWithin7Days).toBe(1);
  });

  it("republish makes a new edition under the same slug; the earlier edition's item stops serving", async () => {
    const member = await post(
      `/admin/library/publications/${publicationId}/editions`,
      as(memberId),
      {}
    );
    expect(member.status).toBe(403);
    const r = await post(`/admin/library/publications/${publicationId}/editions`, admin(), {
      finding: "Rents outran pay in every region, 2021 to 2025.",
    });
    expect(r.status, await r.clone().text()).toBe(200);
    expect(await r.json()).toMatchObject({ slug, edition: 2 });

    const page = (await (await fetch(`${h.baseUrl}/public/library/${slug}`)).json()) as {
      edition: number;
      finding: string;
      items: { id: string }[];
    };
    expect(page.edition).toBe(2);
    expect(page.finding).toBe("Rents outran pay in every region, 2021 to 2025.");
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.id).not.toBe(itemId);

    const old = await post(`/public/library/${slug}/items/${itemId}/copy`, reader(), {});
    expect(old.status).toBe(404);
  });

  it("unpublish takes it off the public site: page, events and copies 404", async () => {
    const r = await post(`/admin/library/publications/${publicationId}/unpublish`, admin());
    expect(r.status).toBe(200);
    expect((await fetch(`${h.baseUrl}/public/library/${slug}`)).status).toBe(404);
    expect((await fetch(`${h.baseUrl}/public/library/featured`)).status).toBe(404);
    const list = (await (await fetch(`${h.baseUrl}/public/library`)).json()) as {
      publications: { slug: string }[];
    };
    expect(list.publications.map((p) => p.slug)).not.toContain(slug);
    const [current] = await h.migrator`
      SELECT id FROM publication_items WHERE publication_id = ${publicationId} AND edition = 2`;
    const copyAfter = await post(`/public/library/${slug}/items/${current!.id}/copy`, reader(), {});
    expect(copyAfter.status).toBe(404);
    const event = await post(
      `/public/library/${slug}/events`,
      { "content-type": "application/json" },
      {
        type: "view",
        visitorId: "visitor-0150-c",
      }
    );
    expect(event.status).toBe(404);
  });

  it("share links keep their noindex header alongside the Library", async () => {
    const r = await fetch(`${h.baseUrl}/public/shares/not-a-real-token-0150`);
    expect(r.status).toBe(404);
    expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});
