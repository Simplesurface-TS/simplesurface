// Sharing a simpleslides deck by link — DB-backed (real Postgres; skipped without DATABASE_URL, runs in CI's db-tests
// job). Files go to a temporary local file store (no GCS here); there is no slide renderer, so the deck's picture and
// PDF answer 503 while the link is live.
//
//   - only the workspace owner creates a link: an editor and a viewer are refused (today's rule for every format);
//   - the public read is the deck's title, stylesheet and pages' HTML, in order, and nothing else of the deck;
//   - token A reads deck A only, token B deck B; a simpledoc's token reads no deck;
//   - the preview read counts no view;
//   - copy: one new workspace with one simpleslides deck, its plan carried and its kit cut down to what the pages cite
//     (no chat, no uncited source, no upload), Moe's pending marks left out; a deck with no stored kit still copies;
//   - expired: 410 on the pages, preview and PDF, 404 on the picture; a deck in the Bin: 404 everywhere;
//   - revoked: page, pages, preview, picture, PDF and copy all 404, like an unknown token, even once the picture is
//     cached (a faked renderer draws it through the route).
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { SIMPLESLIDES_MIME, readSimpleDeck } from "@simplesurface/shared";
// The slide renderer, faked when a test turns it on (the cover cache through the route); off, it is absent as in CI.
const renderer = vi.hoisted(() => ({ on: false }));
vi.mock("../../../lib/slide-render.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../lib/slide-render.js")>();
  return {
    ...real,
    slideRenderAvailable: () => renderer.on || real.slideRenderAvailable(),
    renderSlides: async (...args: Parameters<typeof real.renderSlides>) =>
      renderer.on ? [{ n: 1, png: Buffer.from("fake-cover-png") }] : real.renderSlides(...args),
  };
});

import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import { getFile, putFile } from "../../../lib/file-store.js";
import { kitPath } from "../../../simpleslides/deck.js";
import documentSharesRoutes from "../shares.js";
import publicSharesRoutes from "../../public/shares.js";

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
  await fastify.register(documentSharesRoutes);
  await fastify.register(publicSharesRoutes);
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

/** A small v2 deck: a cover, one page (with a pending change of Moe's and a figure typed by hand), its plan and kit. */
function deckFixture(name: string, kitSha: string) {
  return {
    kind: "simpleslides",
    v: 2,
    theme: "classic",
    title: name,
    css: ".ss-title{font-size:40px}",
    slides: [
      {
        id: "s_cover001",
        html: `<h1 class="ss-title">${name} cover</h1>`,
        refs: [],
        charts: [],
        cover: { sentence: null, date: "2026-11-23" },
      },
      {
        id: "s_page0001",
        html: `<h1 class="ss-title">${name} page two</h1><main class="ss-body"><p>Demand grew 40%</p></main>`,
        refs: ["S1:n1"],
        charts: [],
        env: { title: `${name} page two`, html: "<p>Demand grew {S1:n1}</p>" },
        row: { title: `${name} page two`, settled: `${name} page two`, sources: ["S1"] },
        mark: { filingId: "filing-private-123", line: "Moe changed this", beforeVersion: 1 },
        typed: ["40%"],
        by: "hand",
      },
    ],
    plan: {
      v: 2,
      rows: {
        s_page0001: {
          job: "Show demand",
          claim: "Demand grew {S1:n1}",
          refs: ["S1:n1"],
          example: "example-kpi-band",
          exhibit: "One figure",
        },
      },
    },
    kit: { sha: kitSha },
  };
}

/** What the sharer's kit holds beyond what the deck prints: none of it may reach a stranger's copy. */
const PRIVATE = {
  question: "Should Quillon buy the Ardent portfolio before the vote?",
  answer: "Confidential storyline: Ardent is undervalued against our model.",
  uncited: "Unrelated finding never on a slide: electrolysers reached 4.9 GW.",
  upload: "Internal memo, not for circulation: the side letter cleared 412 MW.",
};

function kitFixture(name: string) {
  const bytes = Buffer.from(
    JSON.stringify({
      v: 1,
      input: {
        title: name,
        question: PRIVATE.question,
        answer: PRIVATE.answer,
        sources: [
          { id: "S1", title: "IEA outlook", url: "https://iea.org", text: "Demand grew 40%." },
          { id: "S2", title: "H2 outlook", url: "https://example.org/h2", text: PRIVATE.uncited },
          { id: "F1", title: "ardent-memo.docx", text: PRIVATE.upload, primary: true },
        ],
      },
      look: null,
      reader: null,
    })
  );
  return { bytes, sha: createHash("sha256").update(bytes).digest("hex") };
}

describe.runIf(RUN)("sharing a simpleslides deck by link", () => {
  const orgId = "00000000-0000-0000-0000-000000012500";
  const claimantOrgId = "00000000-0000-0000-0000-000000012501";
  const ownerId = "00000000-0000-0000-0000-000000012510";
  const editorId = "00000000-0000-0000-0000-000000012511";
  const viewerId = "00000000-0000-0000-0000-000000012512";
  const claimantId = "00000000-0000-0000-0000-000000012513";
  const wsId = "00000000-0000-0000-0000-000000012520";
  const deckA = "00000000-0000-0000-0000-000000012530";
  const deckB = "00000000-0000-0000-0000-000000012531";
  const simpleDocId = "00000000-0000-0000-0000-000000012532";
  // A deck whose kit is not stored (as a deck made before kits, or one whose kit is gone).
  const deckC = "00000000-0000-0000-0000-000000012533";
  const deckPathA = `workspaces/${wsId}/file-versions/${deckA}/1-a.json`;
  const deckPathB = `workspaces/${wsId}/file-versions/${deckB}/1-b-work.json`;
  const deckPathC = `workspaces/${wsId}/file-versions/${deckC}/1-c.json`;

  let harness: Awaited<ReturnType<typeof startHarness>>;
  let storeDir: string;
  let shareA: { id: string; token: string };
  let tokenB: string;
  let docToken: string;
  const copiedWorkspaceIds: string[] = [];
  const kitA = kitFixture("Deck A");
  const kitB = kitFixture("Deck B");

  beforeAll(async () => {
    storeDir = await mkdtemp(path.join(os.tmpdir(), "ss-deck-share-"));
    process.env.LOCAL_FILE_STORE_DIR = storeDir;
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.SLIDE_RENDER_URL;
    harness = await startHarness();
    const m = harness.migrator;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0125', 'Org 0125'),
        (${claimantOrgId}, 'clerk_org_0125_claimant', 'Org 0125 Claimant')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner0125@rls.test', 'Owner 0125', 'clerk_owner_0125'),
        (${editorId}, 'editor0125@rls.test', 'Editor 0125', 'clerk_editor_0125'),
        (${viewerId}, 'viewer0125@rls.test', 'Viewer 0125', 'clerk_viewer_0125'),
        (${claimantId}, 'claimant0125@rls.test', 'Claimant 0125', 'clerk_claimant_0125')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS 0125', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${ownerId}, 'owner'),
        (${wsId}, ${editorId}, 'editor'),
        (${wsId}, ${viewerId}, 'viewer')
      ON CONFLICT DO NOTHING`;
    const a = Buffer.from(JSON.stringify(deckFixture("Deck A", kitA.sha)));
    const b = Buffer.from(JSON.stringify(deckFixture("Deck B", kitB.sha)));
    const c = Buffer.from(JSON.stringify(deckFixture("Deck C", "c".repeat(64))));
    await putFile(deckPathA, a, SIMPLESLIDES_MIME);
    await putFile(deckPathB, b, SIMPLESLIDES_MIME);
    await putFile(deckPathC, c, SIMPLESLIDES_MIME);
    await putFile(kitPath(wsId, deckA, kitA.sha)!, kitA.bytes, "application/json");
    await putFile(kitPath(wsId, deckB, kitB.sha)!, kitB.bytes, "application/json");
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, version) VALUES
        (${deckA}, ${wsId}, 'Deck A', 'simpleslides', ${SIMPLESLIDES_MIME}, ${a.length}, ${deckPathA}, 1),
        (${deckB}, ${wsId}, 'Deck B', 'simpleslides', ${SIMPLESLIDES_MIME}, ${b.length}, ${deckPathB}, 1),
        (${deckC}, ${wsId}, 'Deck C', 'simpleslides', ${SIMPLESLIDES_MIME}, ${c.length}, ${deckPathC}, 1),
        (${simpleDocId}, ${wsId}, 'Notes', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, null, 1)
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO simple_docs (document_id, yjs_state, content_json)
      VALUES (${simpleDocId}, '\\x00'::bytea, ${JSON.stringify({ type: "doc", content: [] })}::jsonb)
      ON CONFLICT (document_id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migrator;
    for (const copied of copiedWorkspaceIds) {
      await m`DELETE FROM documents WHERE workspace_id = ${copied}`;
      await m`DELETE FROM workspace_members WHERE workspace_id = ${copied}`;
      await m`DELETE FROM workspaces WHERE id = ${copied}`;
    }
    await m`DELETE FROM document_shares WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM simple_docs WHERE document_id = ${simpleDocId}`;
    await m`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${editorId}, ${viewerId}, ${claimantId})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${claimantOrgId})`;
    await harness.close();
    await rm(storeDir, { recursive: true, force: true });
  });

  const as = (userId: string, clerkOrg: string, json = false) => ({
    "x-test-user-id": userId,
    "x-test-clerk-org-id": clerkOrg,
    ...(json ? { "Content-Type": "application/json" } : {}),
  });

  const create = (docId: string, userId = ownerId) =>
    fetch(`${harness.baseUrl}/documents/${docId}/share`, {
      method: "POST",
      headers: as(userId, "clerk_org_0125", true),
      body: JSON.stringify({}),
    });

  it("the owner creates a link to a deck — no rendition", async () => {
    const resp = await create(deckA);
    expect(resp.status, await resp.clone().text()).toBe(201);
    const body = (await resp.json()) as { id: string; token: string; renditionAvailable: boolean };
    expect(body.renditionAvailable).toBe(false);
    shareA = { id: body.id, token: body.token };
    tokenB = ((await (await create(deckB)).json()) as { token: string }).token;
    docToken = ((await (await create(simpleDocId)).json()) as { token: string }).token;
    expect(tokenB).toBeTruthy();
    expect(docToken).toBeTruthy();
  });

  it("an editor and a viewer cannot create one (owner only, as for every format)", async () => {
    expect((await create(deckA, editorId)).status).toBe(403);
    expect((await create(deckA, viewerId)).status).toBe(403);
  });

  it("the public read is the deck's title, stylesheet and pages, in order, and nothing else", async () => {
    const meta = await fetch(`${harness.baseUrl}/public/shares/${shareA.token}`);
    expect(((await meta.json()) as { format: string }).format).toBe("simpleslides");
    const resp = await fetch(`${harness.baseUrl}/public/shares/${shareA.token}/simpleslides`);
    expect(resp.status).toBe(200);
    expect(resp.headers.get("cache-control")).toBe("no-store");
    expect(resp.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const body = (await resp.json()) as Record<string, unknown> & {
      slides: Record<string, unknown>[];
    };
    expect(Object.keys(body).sort()).toEqual(["css", "slides", "title"]);
    expect(body.title).toBe("Deck A");
    expect(body.slides.map((s) => s.id)).toEqual(["s_cover001", "s_page0001"]);
    for (const s of body.slides) expect(Object.keys(s).sort()).toEqual(["html", "id"]);
    const raw = JSON.stringify(body);
    for (const hidden of [
      "filing-private-123",
      "env",
      "plan",
      "kit",
      kitA.sha,
      "Demand grew {S1:n1}",
    ])
      expect(raw).not.toContain(hidden);
  });

  it("token A reads deck A only, token B deck B only; a simpledoc's token reads no deck", async () => {
    const a = await (
      await fetch(`${harness.baseUrl}/public/shares/${shareA.token}/simpleslides`)
    ).json();
    const b = await (await fetch(`${harness.baseUrl}/public/shares/${tokenB}/simpleslides`)).json();
    expect(JSON.stringify(a)).toContain("Deck A cover");
    expect(JSON.stringify(a)).not.toContain("Deck B");
    expect(JSON.stringify(b)).toContain("Deck B cover");
    expect(JSON.stringify(b)).not.toContain("Deck A");
    for (const p of ["/simpleslides", "/cover.png", "/pdf"]) {
      const resp = await fetch(`${harness.baseUrl}/public/shares/${docToken}${p}`);
      expect(resp.status, p).toBe(404);
    }
  });

  it("the preview read gives title and format and counts no view", async () => {
    const m = harness.migrator;
    const [before] =
      await m`SELECT view_count, last_viewed_at FROM document_shares WHERE id = ${shareA.id}`;
    const resp = await fetch(`${harness.baseUrl}/public/shares/${shareA.token}/preview`);
    expect(resp.status).toBe(200);
    expect(await resp.json()).toEqual({ title: "Deck A", format: "simpleslides" });
    const [after] =
      await m`SELECT view_count, last_viewed_at FROM document_shares WHERE id = ${shareA.id}`;
    expect(after!.view_count).toBe(before!.view_count);
    expect(String(after!.last_viewed_at)).toBe(String(before!.last_viewed_at));
  });

  it("the stored deck file is never served: /download is a 404 for a live deck link", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${shareA.token}/download`);
    expect(resp.status).toBe(404);
    expect(await resp.text()).not.toContain("filing-private-123");
  });

  it("with no renderer, the picture and the PDF say so (503), never a broken file", async () => {
    expect((await fetch(`${harness.baseUrl}/public/shares/${shareA.token}/cover.png`)).status).toBe(
      503
    );
    expect((await fetch(`${harness.baseUrl}/public/shares/${shareA.token}/pdf`)).status).toBe(503);
  });

  it("copy: one new workspace with one deck, its plan and kit carried, Moe's pending marks left out", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${shareA.token}/copy`, {
      method: "POST",
      headers: as(claimantId, "clerk_org_0125_claimant"),
    });
    expect(resp.status, await resp.clone().text()).toBe(201);
    const body = (await resp.json()) as { workspaceId: string; documentId: string };
    copiedWorkspaceIds.push(body.workspaceId);
    const m = harness.migrator;
    const docs = await m`
      SELECT id, format, storage_path, size_bytes FROM documents WHERE workspace_id = ${body.workspaceId}`;
    expect(docs).toHaveLength(1);
    expect(docs[0]!.format).toBe("simpleslides");
    const at = docs[0]!.storage_path as string;
    expect(at.startsWith(`workspaces/${body.workspaceId}/`)).toBe(true);
    expect(at.endsWith("-work.json")).toBe(false);
    const bytes = await getFile(at);
    expect(bytes?.length).toBe(docs[0]!.size_bytes);
    const copy = readSimpleDeck(JSON.parse(bytes!.toString("utf8")));
    expect(copy?.v).toBe(2);
    expect(copy?.plan).toBeTruthy();
    expect(copy?.slides[1]?.mark).toBeUndefined();
    expect(copy?.slides[1]?.typed).toEqual(["40%"]);
    expect(copy?.slides[1]?.env).toBeTruthy();
    // Its own kit, cut down to what the pages cite, where the editor and Moe read it (by the copy's workspace and id).
    const sha = copy?.kit?.sha;
    expect(sha).toBeTruthy();
    expect(sha).not.toBe(kitA.sha);
    const kit = await getFile(kitPath(body.workspaceId, body.documentId, sha!)!);
    expect(createHash("sha256").update(kit!).digest("hex")).toBe(sha);
    const kitJson = kit!.toString("utf8");
    // The cited web fact goes with it; the chat, the uncited source and the upload do not.
    expect(kitJson).toContain("Demand grew 40%.");
    expect(kitJson).toContain("https://iea.org");
    for (const secret of [...Object.values(PRIVATE), "ardent-memo.docx", "H2 outlook"]) {
      expect(kitJson, secret).not.toContain(secret);
      expect(bytes!.toString("utf8"), secret).not.toContain(secret);
    }
    // The sharer's kit is not stored under the copy.
    expect(await getFile(kitPath(body.workspaceId, body.documentId, kitA.sha)!)).toBeNull();
    // The sharer's deck is untouched.
    const orig = readSimpleDeck(JSON.parse((await getFile(deckPathA))!.toString("utf8")));
    expect(orig?.slides[1]?.mark?.filingId).toBe("filing-private-123");
  });

  const newShare = async (docId: string) =>
    (await (await create(docId)).json()) as { id: string; token: string };
  const get = (token: string, p: string) => fetch(`${harness.baseUrl}/public/shares/${token}${p}`);
  const copyOf = (token: string) =>
    fetch(`${harness.baseUrl}/public/shares/${token}/copy`, {
      method: "POST",
      headers: as(claimantId, "clerk_org_0125_claimant"),
    });

  it("a deck whose kit is not stored copies as a readable deck with no kit, never a failed copy", async () => {
    const { token } = await newShare(deckC);
    const resp = await copyOf(token);
    expect(resp.status, await resp.clone().text()).toBe(201);
    const body = (await resp.json()) as { workspaceId: string; documentId: string };
    copiedWorkspaceIds.push(body.workspaceId);
    const [doc] = await harness.migrator`
      SELECT storage_path FROM documents WHERE id = ${body.documentId}`;
    const copy = readSimpleDeck(
      JSON.parse((await getFile(doc!.storage_path as string))!.toString("utf8"))
    );
    expect(copy?.slides.map((s) => s.html)).toEqual([
      `<h1 class="ss-title">Deck C cover</h1>`,
      expect.stringContaining("Deck C page two"),
    ]);
    expect(copy?.kit).toBeUndefined();
    expect(copy?.slides[1]?.mark).toBeUndefined();
  });

  it("click a figure (3.5.14): the link's cards show a web page's passage and never the sharer's own words", async () => {
    const deckD = "00000000-0000-0000-0000-000000012534";
    const kitD = kitFixture("Deck D");
    const d = deckFixture("Deck D", kitD.sha);
    d.slides[1]!.html =
      `<h1 class="ss-title">Deck D page two</h1><main class="ss-body"><p>Demand grew ` +
      `<span class="fig" data-fig="S1:n1" data-src="S1">40%</span>; the portfolio cleared ` +
      `<span class="fig" data-fig="F1:n1" data-src="F1">412</span> MW.</p></main>`;
    const bytes = Buffer.from(JSON.stringify(d));
    const at = `workspaces/${wsId}/file-versions/${deckD}/1-d.json`;
    await putFile(at, bytes, SIMPLESLIDES_MIME);
    await putFile(kitPath(wsId, deckD, kitD.sha)!, kitD.bytes, "application/json");
    await harness.migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, version) VALUES
        (${deckD}, ${wsId}, 'Deck D', 'simpleslides', ${SIMPLESLIDES_MIME}, ${bytes.length}, ${at}, 1)
      ON CONFLICT (id) DO NOTHING`;
    const { id, token } = await newShare(deckD);
    const resp = await get(token, "/simpleslides/figures");
    expect(resp.status).toBe(200);
    expect(resp.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const { figures } = (await resp.json()) as {
      figures: Record<string, { value: string; passage: string; withheld?: true }>;
    };
    expect(Object.keys(figures).sort()).toEqual(["F1:n1", "S1:n1"]);
    expect(figures["S1:n1"]).toMatchObject({ value: "40%", passage: "Demand grew 40%" });
    expect(figures["F1:n1"]).toMatchObject({ value: "412", passage: "", withheld: true });
    const raw = JSON.stringify(figures);
    for (const secret of ["Internal memo", "side letter", PRIVATE.question, PRIVATE.uncited])
      expect(raw).not.toContain(secret);
    // Where the page draws its figures: no renderer here, so null (the reader shows no spots); a page not shown is not found.
    const boxes = await get(token, "/simpleslides/boxes?slide=s_page0001");
    expect(boxes.status).toBe(200);
    expect(await boxes.json()).toEqual({ slide: "s_page0001", boxes: null });
    expect((await get(token, "/simpleslides/boxes?slide=s_nothere1")).status).toBe(404);
    expect((await get(token, "/simpleslides/boxes")).status).toBe(400);
    // Expired, then revoked: the cards go with the link.
    await harness.migrator`UPDATE document_shares SET expired_at = now() WHERE id = ${id}`;
    expect((await get(token, "/simpleslides/figures")).status).toBe(410);
    expect((await get(token, "/simpleslides/boxes?slide=s_page0001")).status).toBe(410);
    await harness.migrator`UPDATE document_shares SET revoked_at = now() WHERE id = ${id}`;
    expect((await get(token, "/simpleslides/figures")).status).toBe(404);
    expect((await get("not-a-token", "/simpleslides/figures")).status).toBe(404);
  });

  it("an expired link: pages, preview and PDF say so (410); the picture is a 404", async () => {
    const { id, token } = await newShare(deckB);
    await harness.migrator`UPDATE document_shares SET expired_at = now() WHERE id = ${id}`;
    for (const p of ["/simpleslides", "/preview", "/pdf"]) {
      const resp = await get(token, p);
      expect(resp.status, p).toBe(410);
      expect(((await resp.json()) as { error: string }).error).toBe("share_expired");
    }
    expect((await get(token, "/cover.png")).status).toBe(404);
  });

  it("a deck in the Bin: every route answers 404 and nothing is copied; restored, the link works again", async () => {
    const { token } = await newShare(deckB);
    await harness.migrator`UPDATE documents SET deleted_at = now() WHERE id = ${deckB}`;
    try {
      for (const p of ["", "/simpleslides", "/preview", "/cover.png", "/pdf", "/download"]) {
        const resp = await get(token, p);
        expect(resp.status, p).toBe(404);
        expect(((await resp.json()) as { error: string }).error).toBe("share_not_found");
      }
      expect((await copyOf(token)).status).toBe(404);
    } finally {
      await harness.migrator`UPDATE documents SET deleted_at = NULL WHERE id = ${deckB}`;
    }
    expect((await get(token, "/simpleslides")).status).toBe(200);
  });

  it("revoked after its picture is cached: the picture route answers 404 at once", async () => {
    const { id, token } = await newShare(deckB);
    renderer.on = true;
    try {
      const first = await get(token, "/cover.png");
      expect(first.status).toBe(200);
      expect(first.headers.get("content-type")).toBe("image/png");
      expect(first.headers.get("cache-control")).toBe("public, max-age=60");
      expect(Buffer.from(await first.arrayBuffer()).toString()).toBe("fake-cover-png");
      const del = await fetch(`${harness.baseUrl}/documents/${deckB}/shares/${id}`, {
        method: "DELETE",
        headers: as(ownerId, "clerk_org_0125"),
      });
      expect(del.status).toBe(204);
      const after = await get(token, "/cover.png");
      expect(after.status).toBe(404);
      expect(((await after.json()) as { error: string }).error).toBe("share_not_found");
    } finally {
      renderer.on = false;
    }
  });

  it("revoked: page, pages, preview, picture, PDF and copy 404 like an unknown token", async () => {
    const del = await fetch(`${harness.baseUrl}/documents/${deckA}/shares/${shareA.id}`, {
      method: "DELETE",
      headers: as(ownerId, "clerk_org_0125"),
    });
    expect(del.status).toBe(204);
    for (const p of ["", "/simpleslides", "/preview", "/cover.png", "/pdf", "/download"]) {
      for (const t of [shareA.token, "not-a-token"]) {
        const resp = await fetch(`${harness.baseUrl}/public/shares/${t}${p}`);
        expect(resp.status, `${t}${p}`).toBe(404);
        expect(((await resp.json()) as { error: string }).error).toBe("share_not_found");
      }
    }
    const copy = await fetch(`${harness.baseUrl}/public/shares/${shareA.token}/copy`, {
      method: "POST",
      headers: as(claimantId, "clerk_org_0125_claimant"),
    });
    expect(copy.status).toBe(404);
    // Deck B's link is untouched.
    expect((await fetch(`${harness.baseUrl}/public/shares/${tokenB}/simpleslides`)).status).toBe(
      200
    );
  });
});
