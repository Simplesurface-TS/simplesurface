/**
 * Doc-sharing public reader routes — unit tests (PR B).
 *
 * `fastify.adminDb` and `@google-cloud/storage` are stubbed (same
 * pattern as routes/documents/__tests__/onlyoffice-save.test.ts) so
 * these run without Postgres or a real GCS bucket. RLS isolation,
 * hash-only resolution, and counter increments against a REAL
 * database are covered separately in
 * routes/documents/__tests__/shares.test.ts (CI's db-tests job).
 *
 * This file's job is the branches that test file deliberately avoids
 * (they touch GCS): XLSX -> no rendition, allow_original_download gating, and
 * that X-Robots-Tag is set on every response including errors.
 */

import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { documents, documentShares } from "../../../db/schema.js";

/* ── GCS mock ───────────────────────────────────────────────────── */

const gcsState = {
  existingPaths: new Set<string>(),
};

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
  class FakeBucket {
    file(path: string) {
      return new FakeFile(path);
    }
  }
  class Storage {
    bucket() {
      return new FakeBucket();
    }
  }
  return { Storage };
});

import publicSharesRoutes from "../shares.js";

/* ── adminDb stub ───────────────────────────────────────────────── */

interface ShareFixture {
  id: string;
  documentId: string;
  tokenHash: string;
  revokedAt: Date | null;
  /** Reader-polish brief §2.5 — separate from revokedAt, 410s instead of 404ing. */
  expiredAt: Date | null;
  lastViewedAt: Date | null;
  createdAt: Date;
  renditionPath: string | null;
  allowOriginalDownload: boolean;
}

interface DocFixture {
  title: string;
  format: string;
  mimeType: string;
  storagePath: string | null;
  sizeBytes: number;
  /** Set when the document is in the Bin. */
  deletedAt?: Date | null;
}

function makeStubAdminDb(fx: { share: ShareFixture | null; doc: DocFixture | null }) {
  const updateCalls: Array<{ table: unknown; set: Record<string, unknown> }> = [];
  const stub = {
    select() {
      return {
        from(table: unknown) {
          const rows =
            table === documentShares
              ? fx.share
                ? [fx.share]
                : []
              : table === documents
                ? fx.doc
                  ? [fx.doc]
                  : []
                : [];
          return {
            where() {
              return { limit: () => Promise.resolve(rows) };
            },
          };
        },
      };
    },
    update(table: unknown) {
      return {
        set(values: Record<string, unknown>) {
          updateCalls.push({ table, set: values });
          return { where: () => Promise.resolve() };
        },
      };
    },
    _updateCalls: updateCalls,
  };
  return stub;
}

async function buildHarness(fx: {
  share: ShareFixture | null;
  doc: DocFixture | null;
}): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  const stubDb = makeStubAdminDb(fx);
  fastify.decorate("adminDb", stubDb as unknown as FastifyInstance["adminDb"]);
  // PR D added POST .../copy, the one authenticated route in this
  // plugin (fastify.authenticate as a route-level onRequest, not the
  // plugin-wide hook every other route here omits) — registering the
  // plugin now requires the decoration to exist even though no test
  // in this file exercises that route. A real DB-backed harness for
  // .copy lives in routes/public/__tests__/copy.test.ts; this stub is
  // just what registration needs.
  fastify.decorate("authenticate", async () => {});
  await fastify.register(publicSharesRoutes);
  await fastify.ready();
  return fastify;
}

const LIVE_SHARE: ShareFixture = {
  id: "share-1",
  documentId: "doc-1",
  tokenHash: "irrelevant-in-these-tests", // token/hash matching isn't exercised here
  revokedAt: null,
  expiredAt: null,
  // The 30-day idle clock is applied at READ time, so these are no
  // longer decorative — a fixture without them is not a live share.
  lastViewedAt: null,
  createdAt: new Date(),
  renditionPath: null,
  allowOriginalDownload: true,
};

const XLSX_DOC: DocFixture = {
  title: "Board Deck.xlsx",
  format: "xlsx",
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  storagePath: "workspaces/ws/documents/doc-1/model.xlsx",
  sizeBytes: 4096,
};

beforeEach(() => {
  gcsState.existingPaths.clear();
});

afterEach(async () => {
  vi.clearAllMocks();
});

describe("GET /public/shares/:token — metadata", () => {
  it("returns share metadata for a live share", async () => {
    const app = await buildHarness({ share: LIVE_SHARE, doc: XLSX_DOC });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123" });
    expect(resp.statusCode).toBe(200);
    expect(JSON.parse(resp.body)).toMatchObject({ title: XLSX_DOC.title, format: "xlsx" });
    await app.close();
  });

  it("404s when a share is revoked, identically to a nonexistent token", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, revokedAt: new Date() },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123" });
    expect(resp.statusCode).toBe(404);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_not_found" });
    await app.close();
  });

  /* ── F1 (2026-09-02): the 30-day clock is applied at READ time ─────
   *
   * Previously `loadShareOrExpired` treated a share as expired only
   * when `expired_at` was already set — and `expired_at` is only ever
   * written by a Cloud Scheduler job annotated NOT YET APPLIED. A
   * healthy API therefore served stale links forever.
   */

  it("410s a share unviewed for over 30 days even though expired_at is still null", async () => {
    const app = await buildHarness({
      share: {
        ...LIVE_SHARE,
        expiredAt: null,
        lastViewedAt: null,
        createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
      },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123" });
    expect(resp.statusCode).toBe(410);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_expired" });
    await app.close();
  });

  it("keeps serving an old share that was viewed recently — the clock is last view, not creation", async () => {
    const app = await buildHarness({
      share: {
        ...LIVE_SHARE,
        expiredAt: null,
        createdAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
        lastViewedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123" });
    expect(resp.statusCode).toBe(200);
    await app.close();
  });

  it("does not expire a share sitting just inside the 30-day window", async () => {
    const app = await buildHarness({
      share: {
        ...LIVE_SHARE,
        expiredAt: null,
        lastViewedAt: new Date(Date.now() - 29 * 24 * 60 * 60 * 1000),
      },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123" });
    expect(resp.statusCode).toBe(200);
    await app.close();
  });

  it("still 404s a REVOKED share that is also past the idle window (revoked wins)", async () => {
    const app = await buildHarness({
      share: {
        ...LIVE_SHARE,
        revokedAt: new Date(),
        expiredAt: null,
        lastViewedAt: null,
        createdAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
      },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123" });
    expect(resp.statusCode).toBe(404);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_not_found" });
    await app.close();
  });

  it("410s when a share is expired — distinct from revoked/nonexistent (reader-polish §2.5)", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, expiredAt: new Date() },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123" });
    expect(resp.statusCode).toBe(410);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_expired" });
    await app.close();
  });
});

describe("GET /public/shares/:token/rendition", () => {
  it("404s for XLSX (no renditionPath) — never attempts a GCS read", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, renditionPath: null },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/rendition" });
    expect(resp.statusCode).toBe(404);
    expect(JSON.parse(resp.body)).toEqual({ error: "rendition_not_available" });
    await app.close();
  });

  it("410s when a share is expired, before ever checking renditionPath", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, expiredAt: new Date(), renditionPath: null },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/rendition" });
    expect(resp.statusCode).toBe(410);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_expired" });
    await app.close();
  });

  it("streams the PDF from GCS when a rendition exists", async () => {
    gcsState.existingPaths.add("renditions/ws/doc-1/v1.pdf");
    const app = await buildHarness({
      share: { ...LIVE_SHARE, renditionPath: "renditions/ws/doc-1/v1.pdf" },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/rendition" });
    expect(resp.statusCode).toBe(200);
    expect(resp.headers["content-type"]).toBe("application/pdf");
    await app.close();
  });

  it("404s when a share is revoked, identically to a nonexistent token", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, revokedAt: new Date(), renditionPath: "x.pdf" },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/rendition" });
    expect(resp.statusCode).toBe(404);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_not_found" });
    await app.close();
  });
});

describe("GET /public/shares/:token/download", () => {
  it("410s when a share is expired, before ever checking allowOriginalDownload", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, expiredAt: new Date(), allowOriginalDownload: true },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/download" });
    expect(resp.statusCode).toBe(410);
    expect(JSON.parse(resp.body)).toEqual({ error: "share_expired" });
    await app.close();
  });

  it("blocks the download when allow_original_download is false", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, allowOriginalDownload: false },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/download" });
    expect(resp.statusCode).toBe(403);
    expect(JSON.parse(resp.body)).toEqual({ error: "download_not_allowed" });
    await app.close();
  });

  it("streams the original bytes and sets Content-Disposition when allowed", async () => {
    gcsState.existingPaths.add(XLSX_DOC.storagePath!);
    const app = await buildHarness({
      share: { ...LIVE_SHARE, allowOriginalDownload: true },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/download" });
    expect(resp.statusCode).toBe(200);
    expect(resp.headers["content-type"]).toBe(XLSX_DOC.mimeType);
    expect(resp.headers["content-disposition"]).toContain(encodeURIComponent("Board Deck.xlsx"));
    await app.close();
  });
});

describe("a document in the Bin stops being served; restoring brings the link back", () => {
  const BINNED = new Date();
  const routes: Array<{ name: string; method: "GET" | "POST"; suffix: string; ok: number }> = [
    { name: "metadata", method: "GET", suffix: "", ok: 200 },
    { name: "rendition", method: "GET", suffix: "/rendition", ok: 200 },
    { name: "download", method: "GET", suffix: "/download", ok: 200 },
    { name: "onward", method: "POST", suffix: "/onward", ok: 204 },
    { name: "copy-click", method: "POST", suffix: "/copy-click", ok: 204 },
  ];

  for (const r of routes) {
    it(`${r.name}: 404 share_not_found while binned, works again once restored`, async () => {
      const doc: DocFixture = { ...XLSX_DOC, deletedAt: BINNED };
      const share = { ...LIVE_SHARE, renditionPath: "renditions/doc-1.pdf" };
      gcsState.existingPaths.add(share.renditionPath);
      gcsState.existingPaths.add(XLSX_DOC.storagePath!);
      const app = await buildHarness({ share, doc });
      const url = `/public/shares/tok123${r.suffix}`;

      const binned = await app.inject({ method: r.method, url });
      expect(binned.statusCode).toBe(404);
      expect(JSON.parse(binned.body)).toEqual({ error: "share_not_found" });

      doc.deletedAt = null; // restored from the Bin
      const restored = await app.inject({ method: r.method, url });
      expect(restored.statusCode).toBe(r.ok);
      await app.close();
    });
  }

  it("a hard-deleted (missing) document 404s every route too", async () => {
    const app = await buildHarness({ share: LIVE_SHARE, doc: null });
    for (const r of routes) {
      const resp = await app.inject({ method: r.method, url: `/public/shares/tok123${r.suffix}` });
      expect(resp.statusCode).toBe(404);
    }
    await app.close();
  });

  it("a binned document 404s (not 410) even when the share is also expired", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, expiredAt: new Date() },
      doc: { ...XLSX_DOC, deletedAt: BINNED },
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123" });
    expect(resp.statusCode).toBe(404);
    await app.close();
  });
});

describe("X-Robots-Tag — every response, success and error", () => {
  it("is set on a 200", async () => {
    gcsState.existingPaths.add(XLSX_DOC.storagePath!);
    const app = await buildHarness({
      share: { ...LIVE_SHARE, allowOriginalDownload: true },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/download" });
    expect(resp.headers["x-robots-tag"]).toBe("noindex, nofollow");
    await app.close();
  });

  it("is set on a 404 (unknown token)", async () => {
    const app = await buildHarness({ share: null, doc: null });
    const resp = await app.inject({ method: "GET", url: "/public/shares/whatever" });
    expect(resp.statusCode).toBe(404);
    expect(resp.headers["x-robots-tag"]).toBe("noindex, nofollow");
    await app.close();
  });

  it("is set on a 403 (download not allowed)", async () => {
    const app = await buildHarness({
      share: { ...LIVE_SHARE, allowOriginalDownload: false },
      doc: XLSX_DOC,
    });
    const resp = await app.inject({ method: "GET", url: "/public/shares/tok123/download" });
    expect(resp.statusCode).toBe(403);
    expect(resp.headers["x-robots-tag"]).toBe("noindex, nofollow");
    await app.close();
  });
});
