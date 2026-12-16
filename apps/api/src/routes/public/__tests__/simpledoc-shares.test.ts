/**
 * A shared simpledoc on the public routes — unit tests with `fastify.adminDb` and `@google-cloud/storage` stubbed
 * (same pattern as ./shares.test.ts). The DB-backed cases (create/list/revoke through the owner routes, RLS, a
 * picture from another workspace) are in routes/documents/__tests__/shares.test.ts, CI's db-tests job.
 *
 * Covers: content read (live, no filing marks, no-store), revoked/expired/unknown token, the picture route serving
 * only pictures the shared document shows, and the .docx download.
 */
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { documents, documentShares, images, simpleDocs } from "../../../db/schema.js";

const gcsState = { existingPaths: new Set<string>() };

vi.mock("@google-cloud/storage", () => {
  class FakeFile {
    constructor(public path: string) {}
    async exists() {
      return [gcsState.existingPaths.has(this.path)];
    }
    createReadStream() {
      return Readable.from(Buffer.from(`bytes-for-${this.path}`));
    }
  }
  class Storage {
    bucket() {
      return { file: (p: string) => new FakeFile(p) };
    }
  }
  return { Storage };
});

import publicSharesRoutes from "../shares.js";

const IMG_IN_DOC = "11111111-2222-4333-8444-555555555555";
const IMG_ELSEWHERE = "99999999-2222-4333-8444-555555555555";

const DOC_JSON = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1, sid: "s1", moeFiling: "filing-abc" },
      content: [{ type: "text", text: "Market scan" }],
    },
    { type: "paragraph", content: [{ type: "text", text: "Demand grew [1]" }] },
    { type: "image", attrs: { src: `https://api.test/api/images/${IMG_IN_DOC}` } },
  ],
};

interface Fx {
  share: Record<string, unknown> | null;
  doc: Record<string, unknown> | null;
  simpleDoc: Record<string, unknown> | null;
  image: Record<string, unknown> | null;
}

function stubAdminDb(fx: Fx) {
  const rowsFor = (table: unknown) => {
    const one =
      table === documentShares
        ? fx.share
        : table === documents
          ? fx.doc
          : table === simpleDocs
            ? fx.simpleDoc
            : table === images
              ? fx.image
              : null;
    return one ? [one] : [];
  };
  const imageLookups: unknown[] = [];
  return {
    select() {
      return {
        from(table: unknown) {
          if (table === images) imageLookups.push(table);
          return { where: () => ({ limit: () => Promise.resolve(rowsFor(table)) }) };
        },
      };
    },
    update() {
      return { set: () => ({ where: () => Promise.resolve() }) };
    },
    imageLookups,
  };
}

async function harness(fx: Fx) {
  const fastify = Fastify({ logger: false });
  const db = stubAdminDb(fx);
  fastify.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);
  fastify.decorate("authenticate", async () => {});
  await fastify.register(publicSharesRoutes);
  await fastify.ready();
  return { app: fastify, db };
}

const LIVE = {
  id: "share-1",
  documentId: "doc-1",
  workspaceId: "ws-1",
  tokenHash: "x",
  revokedAt: null,
  expiredAt: null,
  lastViewedAt: null,
  createdAt: new Date(),
  renditionPath: null,
  allowOriginalDownload: true,
};
const SIMPLEDOC = {
  title: "Market scan",
  format: "simpledoc",
  mimeType: "application/vnd.simplesurface.simpledoc+json",
  storagePath: null,
  sizeBytes: 0,
};
const BODY = { contentJson: DOC_JSON };
const IMAGE_ROW = {
  gcsPath: `images/ws-1/${IMG_IN_DOC}.png`,
  mimeType: "image/png",
  sizeBytes: 12,
  widthPx: 10,
  heightPx: 10,
};

const fx = (over: Partial<Fx> = {}): Fx => ({
  share: LIVE,
  doc: SIMPLEDOC,
  simpleDoc: BODY,
  image: IMAGE_ROW,
  ...over,
});

beforeEach(() => gcsState.existingPaths.clear());
afterEach(() => vi.clearAllMocks());

describe("GET /public/shares/:token/simpledoc", () => {
  it("returns the title and the document as it is now, without filing marks, not cached", async () => {
    const { app } = await harness(fx());
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok/simpledoc" });
    expect(resp.statusCode).toBe(200);
    expect(resp.headers["cache-control"]).toBe("no-store");
    expect(resp.headers["x-robots-tag"]).toBe("noindex, nofollow");
    const body = JSON.parse(resp.body);
    expect(Object.keys(body).sort()).toEqual(["json", "title"]);
    expect(body.title).toBe("Market scan");
    expect(body.json.content[0].attrs).toEqual({ level: 1, sid: "s1" });
    expect(resp.body).not.toContain("filing-abc");
    expect(resp.body).not.toContain("ws-1");
    await app.close();
  });

  it("404s for an unknown token", async () => {
    const { app } = await harness(fx({ share: null }));
    const resp = await app.inject({ method: "GET", url: "/public/shares/wrong/simpledoc" });
    expect(resp.statusCode).toBe(404);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_not_found" });
    await app.close();
  });

  it("404s once revoked, identically to an unknown token", async () => {
    const { app } = await harness(fx({ share: { ...LIVE, revokedAt: new Date() } }));
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok/simpledoc" });
    expect(resp.statusCode).toBe(404);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_not_found" });
    await app.close();
  });

  it("410s once expired", async () => {
    const { app } = await harness(fx({ share: { ...LIVE, expiredAt: new Date() } }));
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok/simpledoc" });
    expect(resp.statusCode).toBe(410);
    await app.close();
  });

  it("404s for a share of a file that is not a simpledoc", async () => {
    const { app } = await harness(fx({ doc: { ...SIMPLEDOC, format: "docx" } }));
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok/simpledoc" });
    expect(resp.statusCode).toBe(404);
    await app.close();
  });
});

describe("GET /public/shares/:token/images/:imageId", () => {
  it("serves a picture the shared document shows, with a short private cache", async () => {
    gcsState.existingPaths.add(IMAGE_ROW.gcsPath);
    const { app } = await harness(fx());
    const resp = await app.inject({
      method: "GET",
      url: `/public/shares/tok/images/${IMG_IN_DOC}`,
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.headers["content-type"]).toBe("image/png");
    expect(resp.headers["cache-control"]).toBe("private, max-age=60");
    await app.close();
  });

  it("refuses a picture the shared document does not show (another document's), without looking it up", async () => {
    gcsState.existingPaths.add(IMAGE_ROW.gcsPath);
    const { app, db } = await harness(fx());
    const resp = await app.inject({
      method: "GET",
      url: `/public/shares/tok/images/${IMG_ELSEWHERE}`,
    });
    expect(resp.statusCode).toBe(404);
    expect(JSON.parse(resp.body)).toEqual({ error: "image_not_found" });
    expect(db.imageLookups).toHaveLength(0);
    await app.close();
  });

  it("refuses when the picture row is not in the shared document's workspace", async () => {
    const { app } = await harness(fx({ image: null }));
    const resp = await app.inject({
      method: "GET",
      url: `/public/shares/tok/images/${IMG_IN_DOC}`,
    });
    expect(resp.statusCode).toBe(404);
    await app.close();
  });

  it("refuses a malformed id, an unknown token and a revoked share", async () => {
    const a = await harness(fx());
    expect(
      (await a.app.inject({ method: "GET", url: "/public/shares/tok/images/not-a-uuid" }))
        .statusCode
    ).toBe(404);
    await a.app.close();
    const b = await harness(fx({ share: null }));
    expect(
      (await b.app.inject({ method: "GET", url: `/public/shares/x/images/${IMG_IN_DOC}` }))
        .statusCode
    ).toBe(404);
    await b.app.close();
    const c = await harness(fx({ share: { ...LIVE, revokedAt: new Date() } }));
    expect(
      (await c.app.inject({ method: "GET", url: `/public/shares/tok/images/${IMG_IN_DOC}` }))
        .statusCode
    ).toBe(404);
    await c.app.close();
  });
});

describe("GET /public/shares/:token/download — a simpledoc", () => {
  it("makes a Word file of the document now", async () => {
    const { app } = await harness(
      fx({
        simpleDoc: {
          contentJson: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
          },
        },
      })
    );
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok/download" });
    expect(resp.statusCode).toBe(200);
    expect(resp.headers["content-type"]).toContain("wordprocessingml");
    expect(resp.headers["content-disposition"]).toContain(".docx");
    expect(resp.rawPayload.subarray(0, 2).toString()).toBe("PK");
    await app.close();
  });

  it("is refused when the owner turned downloads off", async () => {
    const { app } = await harness(fx({ share: { ...LIVE, allowOriginalDownload: false } }));
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok/download" });
    expect(resp.statusCode).toBe(403);
    await app.close();
  });
});
