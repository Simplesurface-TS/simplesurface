/**
 * Sprint 37A — image-routes integration tests.
 *
 * Mocks @google-cloud/storage so the route is exercised end-to-end
 * without a real bucket. Stubs the Drizzle DB at the
 * fastify.db decoration boundary; the only DB shapes the routes hit
 * are:
 *   - `tx.execute(sql\`SELECT set_config(...)\`)` (withRLS)
 *   - `tx.select(... ).from(workspaceMembers / images).where(...).limit(...)`
 *   - `tx.insert(images).values(...).returning()`
 *
 * The stub discriminates select shape on the columns asked for so
 * we can return workspace-membership rows OR image rows from the
 * same chainable.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from "fastify";
import { Readable } from "node:stream";

// 1×1 transparent PNG. Smallest legal PNG; gives us a real magic
// signature + a real IHDR with width=1, height=1.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

// Track GCS interactions to assert the route uploaded.
const gcsState = {
  uploads: [] as Array<{ path: string; mime: string; bytes: number }>,
  downloads: [] as string[],
  // Toggle the "exists" behaviour of GET-side .exists() so the
  // 404-from-storage branch can be tested.
  fileExists: true,
};

vi.mock("@google-cloud/storage", () => {
  class FakeFile {
    constructor(public path: string) {}
    async save(buffer: Buffer, opts: { metadata: { contentType: string } }) {
      gcsState.uploads.push({
        path: this.path,
        mime: opts.metadata.contentType,
        bytes: buffer.length,
      });
    }
    async exists() {
      return [gcsState.fileExists];
    }
    createReadStream() {
      gcsState.downloads.push(this.path);
      // Return a Readable that yields the test PNG bytes once.
      // fastify .send(stream) handles backpressure.
      return Readable.from([TINY_PNG]);
    }
  }
  class FakeBucket {
    constructor(public name: string) {}
    file(path: string) {
      return new FakeFile(path);
    }
  }
  class Storage {
    bucket(name: string) {
      return new FakeBucket(name);
    }
  }
  return { Storage };
});

beforeAll(() => {
  process.env.GCS_BUCKET_NAME = "test-bucket";
  process.env.NODE_ENV = "test";
});

afterEach(() => {
  gcsState.uploads = [];
  gcsState.downloads = [];
  gcsState.fileExists = true;
});

/* ── DB stub ───────────────────────────────────────────────────── */

interface StubFixtures {
  /** Authorised user (member of authorisedWorkspaceId, role: owner). */
  authorisedUserId: string;
  authorisedWorkspaceId: string;
  /** Image row to return on GET. Set by tests as needed. */
  storedImage: {
    id: string;
    workspaceId: string;
    gcsPath: string;
    mimeType: string;
    sizeBytes: number;
    widthPx: number;
    heightPx: number;
  } | null;
  /** Last row inserted via the upload path; tests assert it. */
  lastInserted: Record<string, unknown> | null;
}

function makeStubDb(fx: StubFixtures): unknown {
  function makeChainable<T>(rows: T[]) {
    const chain: Record<string, unknown> = {};
    chain.from = () => chain;
    chain.where = () => chain;
    chain.limit = () => chain;
    chain.orderBy = () => chain;
    chain.then = <U>(cb: (r: T[]) => U) => Promise.resolve(cb(rows));
    return chain;
  }

  const stubDb = {
    select(shape?: Record<string, unknown>) {
      // requireWorkspaceAccess selects { role } from workspaceMembers.
      const keys = shape ? Object.keys(shape) : [];
      if (keys.length === 1 && keys[0] === "role") {
        // We don't decode drizzle's eq() chunks here — instead, the
        // active "user" is stamped on the request via header and the
        // route reads it from authUser. The stub returns "owner" for
        // EVERY workspace-member lookup here; cross-user denial is
        // exercised by withholding the x-test-user-id header (which
        // produces a 401 from the auth plugin BEFORE this query
        // runs).
        return makeChainable([{ role: "owner" }]);
      }
      // No-shape select: images table read in GET handler.
      if (fx.storedImage) {
        return makeChainable([fx.storedImage]);
      }
      return makeChainable<unknown>([]);
    },
    insert() {
      const chain = {
        _values: null as Record<string, unknown> | null,
        values(v: Record<string, unknown>) {
          chain._values = v;
          return chain;
        },
        returning() {
          fx.lastInserted = chain._values;
          // Mirror the returning() shape Drizzle exposes — a single
          // row with the column values from the insert.
          return Promise.resolve([{ ...(chain._values ?? {}) }]);
        },
        then(cb: (r: unknown[]) => unknown) {
          return chain.returning().then(cb);
        },
      };
      return chain;
    },
    execute() {
      // withRLS's set_config calls land here. No rows expected.
      return Promise.resolve([]);
    },
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(stubDb),
  };
  return stubDb;
}

/* ── Test harness ──────────────────────────────────────────────── */

async function buildHarness(fx: StubFixtures): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", makeStubDb(fx) as unknown as FastifyInstance["db"]);
  // Sprint 37A — the routes file imports fastify.authenticate, which
  // is normally provided by the Clerk plugin. We register the same
  // dev-mode bypass: any `x-test-user-id` populates request.authUser.
  // This keeps the test harness independent of the Clerk plugin
  // (which would pull a real DB on the lazy-upsert path).
  // Cast: Fastify v5 changed decorateRequest to require GetterSetter
  // for non-primitives. Tests just need the property addressable;
  // null is fine at runtime.
  (fastify as unknown as { decorateRequest: (k: string, v: unknown) => void }).decorateRequest(
    "authUser",
    null
  );
  fastify.decorate("authenticate", async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = request.headers["x-test-user-id"];
    if (!userId || typeof userId !== "string") {
      return reply.status(401).send({ error: "test_auth_required" });
    }
    (request as unknown as { authUser: unknown }).authUser = {
      id: userId,
      activeOrgId: "org-test",
    };
  });

  const { default: imageRoutes } = await import("../index.js");
  await fastify.register(imageRoutes);
  return fastify;
}

/* ── Multipart helper ──────────────────────────────────────────── */

function buildMultipartBody(filename: string, mime: string, bytes: Buffer) {
  const boundary = "----test-boundary";
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${mime}\r\n\r\n`
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([head, bytes, tail]);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/* ── Tests ─────────────────────────────────────────────────────── */

describe("POST /workspaces/:workspaceId/images/upload", () => {
  let fx: StubFixtures;
  let fastify: FastifyInstance;

  beforeEach(async () => {
    fx = {
      authorisedUserId: "user-1",
      authorisedWorkspaceId: "ws-1",
      storedImage: null,
      lastInserted: null,
    };
    fastify = await buildHarness(fx);
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("uploads PNG, stores in GCS, inserts row, returns 201 with metadata", async () => {
    const { body, contentType } = buildMultipartBody("photo.png", "image/png", TINY_PNG);

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${fx.authorisedWorkspaceId}/images/upload`,
      headers: {
        "x-test-user-id": fx.authorisedUserId,
        "content-type": contentType,
      },
      payload: body,
    });

    expect(res.statusCode).toBe(201);
    const json = res.json();
    expect(json).toMatchObject({
      mimeType: "image/png",
      sizeBytes: TINY_PNG.length,
      widthPx: 1,
      heightPx: 1,
    });
    expect(typeof json.imageId).toBe("string");
    expect(json.gcsPath).toMatch(/^images\/ws-1\/.+\.png$/);

    // GCS upload happened with the right contentType + bytes.
    expect(gcsState.uploads).toHaveLength(1);
    expect(gcsState.uploads[0]!.mime).toBe("image/png");
    expect(gcsState.uploads[0]!.bytes).toBe(TINY_PNG.length);

    // DB row carries the same metadata we returned to the client.
    expect(fx.lastInserted).toMatchObject({
      workspaceId: "ws-1",
      mimeType: "image/png",
      widthPx: 1,
      heightPx: 1,
    });
  });

  it("rejects 401 when no x-test-user-id header is present (auth gate)", async () => {
    const { body, contentType } = buildMultipartBody("photo.png", "image/png", TINY_PNG);

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${fx.authorisedWorkspaceId}/images/upload`,
      headers: { "content-type": contentType },
      payload: body,
    });

    expect(res.statusCode).toBe(401);
    expect(gcsState.uploads).toHaveLength(0);
    expect(fx.lastInserted).toBeNull();
  });

  it("rejects 400 when MIME type isn't in the PNG/JPEG/WebP set", async () => {
    const { body, contentType } = buildMultipartBody(
      "logo.gif",
      "image/gif",
      Buffer.from("GIF87a")
    );

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${fx.authorisedWorkspaceId}/images/upload`,
      headers: {
        "x-test-user-id": fx.authorisedUserId,
        "content-type": contentType,
      },
      payload: body,
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/image_type_not_allowed/);
    expect(gcsState.uploads).toHaveLength(0);
  });

  it("rejects 400 when payload exceeds the 10MB limit", async () => {
    // Build an 11MB buffer to push past @fastify/multipart's
    // limits.fileSize. The exact PNG-validity doesn't matter — the
    // multipart layer rejects before MIME validation.
    const oversize = Buffer.alloc(11 * 1024 * 1024, 0xff);
    const { body, contentType } = buildMultipartBody("big.png", "image/png", oversize);

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${fx.authorisedWorkspaceId}/images/upload`,
      headers: {
        "x-test-user-id": fx.authorisedUserId,
        "content-type": contentType,
      },
      payload: body,
    });

    // @fastify/multipart surfaces oversize as 413 by default. Either
    // 400 (our explicit guard) or 413 (multipart layer) is correct;
    // both prove the upload didn't land.
    expect([400, 413]).toContain(res.statusCode);
    expect(gcsState.uploads).toHaveLength(0);
  });
});

describe("GET /api/images/:imageId", () => {
  let fx: StubFixtures;
  let fastify: FastifyInstance;

  beforeEach(async () => {
    fx = {
      authorisedUserId: "user-1",
      authorisedWorkspaceId: "ws-1",
      storedImage: {
        id: "00000000-0000-4000-8000-000000000001",
        workspaceId: "ws-1",
        gcsPath: "images/ws-1/00000000-0000-4000-8000-000000000001.png",
        mimeType: "image/png",
        sizeBytes: TINY_PNG.length,
        widthPx: 1,
        heightPx: 1,
      },
      lastInserted: null,
    };
    fastify = await buildHarness(fx);
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("streams bytes with Content-Type + immutable Cache-Control on 200", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/api/images/${fx.storedImage!.id}`,
      headers: { "x-test-user-id": fx.authorisedUserId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("public, max-age=86400, immutable");
    // Body equals the test PNG (FakeFile.createReadStream yields it).
    expect(Buffer.compare(res.rawPayload, TINY_PNG)).toBe(0);
    expect(gcsState.downloads).toHaveLength(1);
  });

  it("returns 401 when the auth header is absent", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/api/images/${fx.storedImage!.id}`,
    });
    expect(res.statusCode).toBe(401);
    expect(gcsState.downloads).toHaveLength(0);
  });

  it("returns 400 on a malformed image id", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/api/images/not-a-uuid`,
      headers: { "x-test-user-id": fx.authorisedUserId },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_image_id");
    expect(gcsState.downloads).toHaveLength(0);
  });

  it("returns 404 when the image row doesn't exist", async () => {
    fx.storedImage = null;
    const res = await fastify.inject({
      method: "GET",
      url: `/api/images/00000000-0000-4000-8000-000000000099`,
      headers: { "x-test-user-id": fx.authorisedUserId },
    });
    expect(res.statusCode).toBe(404);
    expect(gcsState.downloads).toHaveLength(0);
  });

  it("returns 404 when the GCS object is missing (storage drift)", async () => {
    gcsState.fileExists = false;
    const res = await fastify.inject({
      method: "GET",
      url: `/api/images/${fx.storedImage!.id}`,
      headers: { "x-test-user-id": fx.authorisedUserId },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("image_not_found_in_storage");
  });
});
