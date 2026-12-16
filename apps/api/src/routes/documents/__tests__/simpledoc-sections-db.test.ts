/**
 * Smart update routes against a real Postgres with RLS on — the parts the
 * stub suite (simpledoc-sections.test.ts) cannot prove: the version insert
 * + prune SQL, the `moe_section_hashes || $json` merge, and that
 * simple_doc_versions follows workspace membership like simple_docs.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Hocuspocus } from "@hocuspocus/server";
import {
  applyMarkdownEdit,
  deriveSnapshot,
  docToMarkdown,
  emptyStateUpdate,
} from "@simplesurface/simpledoc";
import type * as HocuspocusModule from "../../../lib/simpledoc/hocuspocus.js";

let currentHocuspocus: Hocuspocus | null = null;
vi.mock("../../../lib/simpledoc/hocuspocus.js", async (importOriginal) => {
  const actual = await importOriginal<typeof HocuspocusModule>();
  return { ...actual, getSimpledocHocuspocus: () => currentHocuspocus! };
});

import { createSimpledocHocuspocus } from "../../../lib/simpledoc/hocuspocus.js";
import simpledocSectionsRoutes, {
  MAX_VERSIONS_PER_DOC,
  applySimpleDocSections,
  createSimpleDocRow,
  loadSimpleDocForUpdate,
} from "../simpledoc-sections.js";
import { withRLS } from "../../../db/with-rls.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("smart update routes — against Postgres RLS", () => {
  const orgId = "00000000-0000-0000-0000-00000a5d0001";
  const ownerId = "00000000-0000-0000-0000-00000a5d0002";
  const outsiderId = "00000000-0000-0000-0000-00000a5d0003";
  const wsId = "00000000-0000-0000-0000-00000a5d0004";
  const docId = "00000000-0000-0000-0000-00000a5d0005";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let actingUser = ownerId;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    const db = drizzle(runtime);
    currentHocuspocus = createSimpledocHocuspocus({
      db,
      redis: null,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    } as unknown as FastifyInstance);

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_a5d0_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner@a5d0.test', 'A5d0 Owner', 'clerk_a5d0_owner'),
        (${outsiderId}, 'outsider@a5d0.test', 'A5d0 Outsider', 'clerk_a5d0_outsider')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${ownerId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by)
      VALUES (${docId}, ${wsId}, 'Doc', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 0, ${ownerId})
      ON CONFLICT (id) DO NOTHING`;
    const state = new Uint8Array(
      applyMarkdownEdit(
        emptyStateUpdate(),
        "replace",
        "# T\n\n## A\n\nBody [1].\n\n## Sources\n\n1. [S](https://s.com) — https://s.com\n"
      )
    );
    const snap = deriveSnapshot(state);
    await migrator`DELETE FROM simple_docs WHERE document_id = ${docId}`;
    await migrator`
      INSERT INTO simple_docs (document_id, yjs_state, content_json, content_text, word_count)
      VALUES (${docId}, ${Buffer.from(state)}, ${migrator.json(snap.json as never)}, ${snap.text}, ${snap.wordCount})`;

    fastify = Fastify({ logger: false });
    fastify.decorate("db", db as unknown as FastifyInstance["db"]);
    fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
      request.authUser = { id: actingUser, activeOrgId: orgId };
    });
    await fastify.register(simpledocSectionsRoutes);
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify?.close();
    await migrator`DELETE FROM simple_doc_versions WHERE document_id = ${docId}`;
    await migrator`DELETE FROM simple_docs WHERE document_id = ${docId}`;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id IN (${ownerId}, ${outsiderId})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  /** The version routes over HTTP; the map and a write in process (the functions Moe's tools call), answered alike. */
  const inject = async (method: "GET" | "POST", url: string, payload?: unknown) => {
    const ctx = { userId: actingUser, orgId };
    if (url === "map") {
      const out = await loadSimpleDocForUpdate(fastify, ctx, docId);
      return out.ok
        ? {
            statusCode: 200,
            json: () => ({ ...out.map, analystEdited: out.analystEdited }) as never,
          }
        : { statusCode: out.status, json: () => ({ error: out.error }) as never };
    }
    if (url === "sections") {
      const out = await applySimpleDocSections(fastify, ctx, docId, payload as never);
      return out.ok
        ? { statusCode: 200, json: () => out.response as never }
        : { statusCode: out.status, json: () => ({ error: out.error }) as never };
    }
    return fastify.inject({
      method,
      url: `/documents/${docId}/simpledoc/${url}`,
      payload: payload as never,
    });
  };

  it("writes a version, applies the ops, merges Moe's hashes", async () => {
    actingUser = ownerId;
    const map = (await inject("GET", "map")).json();
    const a = map.sections.find((s: { title: string }) => s.title === "A");
    const res = await inject("POST", "sections", {
      reason: "Moe update",
      moeUpdateId: "upd_db",
      ops: [{ kind: "replace_section", sid: a.sid, expectHash: a.hash, markdown: "New body [1]." }],
      sources: [{ localN: 1, title: "N", url: "https://n.com" }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().results[0].ok).toBe(true);
    const [row] =
      await migrator`SELECT moe_section_hashes FROM simple_docs WHERE document_id = ${docId}`;
    expect(Object.keys(row!.moe_section_hashes as object)).toEqual([a.sid]);
    const versions = (await inject("GET", "versions")).json();
    expect(versions[0]).toMatchObject({
      reason: "Before Moe update",
      moeUpdateId: "upd_db",
      createdBy: ownerId,
    });
  });

  it(`keeps only the newest ${MAX_VERSIONS_PER_DOC} versions`, async () => {
    actingUser = ownerId;
    for (let i = 0; i < MAX_VERSIONS_PER_DOC + 2; i++) {
      const res = await inject("POST", "sections", {
        reason: `w${i}`,
        ops: [{ kind: "insert_end", markdown: `Line ${i}.` }],
      });
      expect(res.statusCode).toBe(200);
    }
    const [{ n }] =
      (await migrator`SELECT count(*)::int AS n FROM simple_doc_versions WHERE document_id = ${docId}`) as unknown as [
        { n: number },
      ];
    expect(n).toBe(MAX_VERSIONS_PER_DOC);
    const versions = (await inject("GET", "versions")).json();
    expect(versions[0].reason).toBe(`Before w${MAX_VERSIONS_PER_DOC + 1}`);
  });

  it("restore works end to end", async () => {
    actingUser = ownerId;
    const versions = (await inject("GET", "versions")).json();
    const res = await inject("POST", `versions/${versions[versions.length - 1].id}/restore`);
    expect(res.statusCode).toBe(200);
    expect((await inject("GET", "versions")).json()[0].reason).toBe("Before restore");
  });

  it("createSimpleDocRow + loadSimpleDocForUpdate: a Moe-made doc records Moe's hashes", async () => {
    const state = new Uint8Array(
      applyMarkdownEdit(emptyStateUpdate(), "replace", "# Made by Moe\n\n## One\n\nText.\n")
    );
    const sids = (
      deriveSnapshot(state).json.content as { type: string; attrs?: { sid?: string } }[]
    )
      .filter((n) => n.type === "heading")
      .map((n) => n.attrs!.sid!);
    const db = drizzle(runtime) as unknown as Parameters<typeof withRLS>[0];
    const row = await withRLS(db, { userId: ownerId, orgId }, (tx) =>
      createSimpleDocRow(tx, {
        workspaceId: wsId,
        userId: ownerId,
        title: "Made by Moe",
        yjsState: state,
        moeSectionSids: sids,
      })
    );
    const loaded = await loadSimpleDocForUpdate(fastify, { userId: ownerId, orgId }, row.id);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.title).toBe("Made by Moe");
      expect(loaded.map.sections.map((s) => s.sid)).toEqual(sids);
      expect(loaded.analystEdited).toEqual([]);
    }
    await migrator`DELETE FROM documents WHERE id = ${row.id}`;
  });

  it("f-dc11: a new simpledoc's first version is blank and is refused; a later one restores Moe's filing", async () => {
    actingUser = ownerId;
    const ctx = { userId: ownerId, orgId };
    const newId = "00000000-0000-0000-0000-00000a5d0006";
    const blank = new Uint8Array(emptyStateUpdate());
    const snap = deriveSnapshot(blank);
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by)
      VALUES (${newId}, ${wsId}, 'New', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 1, ${ownerId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO simple_docs (document_id, yjs_state, content_json, content_text, word_count)
      VALUES (${newId}, ${Buffer.from(blank)}, ${migrator.json(snap.json as never)}, '', 0)`;
    const file = (reason: string, markdown: string) =>
      applySimpleDocSections(fastify, ctx, newId, {
        reason,
        ops: [{ kind: "insert_end", markdown }],
      } as never);
    const body = async () => {
      const out = await loadSimpleDocForUpdate(fastify, ctx, newId);
      if (!out.ok) throw new Error(out.error);
      return docToMarkdown(out.json);
    };
    const versions = async () =>
      (
        await fastify.inject({ method: "GET", url: `/documents/${newId}/simpledoc/versions` })
      ).json() as { id: string; reason: string; wordCount: number }[];
    const restore = (vid: string) =>
      fastify.inject({
        method: "POST",
        url: `/documents/${newId}/simpledoc/versions/${vid}/restore`,
      });

    // Moe files the news part into the blank simpledoc: the one version is the blank page before it, named so.
    const news = await file("Moe filed: Add the week's news", "## News\n\nRates held this week.");
    expect(news.ok).toBe(true);
    const [first] = await versions();
    expect(first).toMatchObject({ reason: "Before Moe filed: Add the week's news", wordCount: 0 });

    // Restoring it is refused, and nothing is written over the filed part.
    const refused = await restore(first!.id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "version_empty" });
    expect(await body()).toContain("Rates held this week.");
    expect(await versions()).toHaveLength(1);

    // After a second write, the version before it holds Moe's filing, and restoring it gives the filing back.
    const outlook = await file("Moe filed: Add the outlook", "## Outlook\n\nMore to come.");
    expect(outlook.ok).toBe(true);
    const [second] = await versions();
    const restored = await restore(second!.id);
    expect(restored.statusCode).toBe(200);
    const now = await body();
    expect(now).toContain("Rates held this week.");
    expect(now).not.toContain("More to come.");
    expect((await versions())[0]!.reason).toBe("Before restore");

    await migrator`DELETE FROM documents WHERE id = ${newId}`;
  });

  it("a non-member sees no versions and cannot write", async () => {
    actingUser = outsiderId;
    expect((await inject("GET", "versions")).statusCode).toBe(404);
    const res = await inject("POST", "sections", {
      reason: "x",
      ops: [{ kind: "insert_end", markdown: "x" }],
    });
    expect(res.statusCode).toBe(404);
    const rows = await runtime.begin(async (tx) => {
      await tx`SELECT set_config('app.current_user_id', ${outsiderId}, true)`;
      return tx`SELECT id FROM simple_doc_versions WHERE document_id = ${docId}`;
    });
    expect(rows).toHaveLength(0);
  });
});
