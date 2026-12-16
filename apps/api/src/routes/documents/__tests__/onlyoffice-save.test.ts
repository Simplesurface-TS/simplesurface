/**
 * Sprint 17.x — /workspaces/:wsId/documents/:docId/onlyoffice-save
 * security hardening tests.
 *
 * Pre-17.x audit (CTPO read) flagged the route as critically
 * vulnerable: the JWT verification gate was `if (token) verify(...)`,
 * silently passing requests with no token at all. Combined with
 * the route's use of `adminDb` (RLS-bypassing service callback) and
 * an unrestricted `fetch(body.url)`, an unauthenticated POST could
 * overwrite any document in any workspace with attacker-controlled
 * bytes — and use our server as an SSRF relay.
 *
 * These tests pin down the post-17.x gates:
 *   1. Token required (no token → 401 jwt_required)
 *   2. Token must verify (bad sig / malformed → 403 jwt_invalid)
 *   3. body.url host must match the configured ONLYOFFICE_URL
 *      (anything else → 400 disallowed_download_host)
 *   4. body.url must be HTTPS in production
 *      (http → 400 insecure_download_url)
 *   5. Happy path still works (valid token + allowed host → 200 +
 *      GCS upload + document row updated)
 *   6. ONLYOFFICE_ENABLED=0 → 404 (existing behaviour, regression)
 *
 * The route is intentionally outside the Clerk authenticate hook
 * because OnlyOffice Document Server posts to it server-to-server.
 * The JWT (signed with the shared secret) is the entire access-
 * control story; these tests are the contract.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { zipSync } from "fflate";

import {
  findMasterThemeDefects,
  normalizePptxMasterThemes,
} from "../../../lib/onlyoffice/normalize-pptx.js";

const ALLOWED_HOST = "docs.example.com";
const ALLOWED_BASE = `https://${ALLOWED_HOST}`;
const JWT_SECRET = "test-secret-onlyoffice-save-17x";

beforeAll(() => {
  // Env must be set BEFORE the route module is imported because
  // `onlyoffice-config` captures ONLYOFFICE_ENABLED + ONLYOFFICE_URL
  // at module load. Tests dynamically import the route inside
  // beforeEach so each test sees a fresh capture.
  process.env.ONLYOFFICE_ENABLED = "1";
  process.env.ONLYOFFICE_URL = ALLOWED_BASE;
  process.env.ONLYOFFICE_JWT_SECRET = JWT_SECRET;
  process.env.GCS_BUCKET_NAME = "test-bucket";
  // NODE_ENV=test (not "production") so the HTTPS-in-prod guard
  // doesn't fire on the http:// allowlist-host test. We exercise
  // the prod path explicitly in its own test by flipping NODE_ENV
  // for that case only.
  process.env.NODE_ENV = "test";
});

/* ── Moe changing the file (decks S4b) ──────────────────────────── */

const moeState = vi.hoisted(() => ({ editing: false }));
vi.mock("../../../lib/deck-edit-hold.js", async (orig) => ({
  ...((await orig()) as object),
  moeEditOf: async () =>
    moeState.editing ? { fileId: "doc", slides: [2, 7], title: false } : null,
}));

/* ── GCS mock ───────────────────────────────────────────────────── */

const gcsState = {
  // `buffer` is captured (not just its length) because the pptx
  // normalisation tests assert on the STORED package structure, not
  // merely that a write of some size happened.
  uploads: [] as Array<{ path: string; mime: string; bytes: number; buffer: Buffer }>,
};

vi.mock("@google-cloud/storage", () => {
  class FakeFile {
    constructor(public path: string) {}
    async save(buffer: Buffer, opts: { metadata: { contentType: string } }) {
      gcsState.uploads.push({
        path: this.path,
        mime: opts.metadata.contentType,
        bytes: buffer.length,
        buffer,
      });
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

/* ── fetch mock ─────────────────────────────────────────────────── */
//
// The route handler calls `fetch(fileUrl)` to download the saved
// DOCX bytes from the OnlyOffice Document Server. Stub global fetch
// so tests don't make real network requests. The fake returns a
// small buffer that stands in for the document body — we assert
// the uploaded byte count matches, which is enough to confirm the
// download → upload chain wired up.

const FAKE_DOCX = Buffer.from("PK\x03\x04fake-docx-bytes-for-test");

/**
 * Body the stubbed Document Server returns. Defaults to the opaque
 * DOCX stand-in; the pptx normalisation tests swap in a real
 * PresentationML package shaped like DS's broken output.
 */
let fetchBody: Buffer = FAKE_DOCX;

beforeEach(() => {
  gcsState.uploads = [];
  fetchBody = FAKE_DOCX;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      // Allowed host: succeed. Anything else: throw — the route
      // shouldn't reach here for disallowed hosts because the
      // allowlist gate rejects them earlier with a 400.
      if (typeof url === "string" && url.startsWith(ALLOWED_BASE)) {
        return new Response(new Uint8Array(fetchBody), { status: 200 });
      }
      throw new Error(`unexpected_fetch_in_test: ${url}`);
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ── adminDb stub ───────────────────────────────────────────────── */

interface StubFixtures {
  /** The document row returned by the select(). null → 404 path. */
  docRow: {
    id: string;
    workspaceId: string;
    title: string;
    format: string;
    mimeType: string;
    sizeBytes: number;
    storagePath: string | null;
    fileId: string | null;
    version: number;
    /** The version Moe's last change left the file at (documents.replaced_version), or none. */
    replacedVersion?: number | null;
  } | null;
  /** Captures the last .update().set(...) values. */
  lastUpdate: Record<string, unknown> | null;
  /** K7 — the file's live check-out (`.limit(1)` reads), or none. */
  lease?: { holderId: string } | null;
  /** K7 — rows inserted (file_versions). */
  inserts?: Record<string, unknown>[];
}

function makeStubAdminDb(fx: StubFixtures): unknown {
  const stub = {
    select() {
      return {
        from() {
          return {
            // The document read awaits where(); K7's lease and version reads end in limit(1).
            where: () =>
              Object.assign(Promise.resolve(fx.docRow ? [fx.docRow] : []), {
                limit: () => Promise.resolve(fx.lease ? [fx.lease] : []),
              }),
          };
        },
      };
    },
    update() {
      const chain: {
        _set: Record<string, unknown> | null;
        set: (v: Record<string, unknown>) => unknown;
        where: () => Promise<unknown>;
      } = {
        _set: null,
        set(values: Record<string, unknown>) {
          chain._set = values;
          // The cohort's first_edit_at write (lib/user-firsts.ts) is not a document update.
          if (!("firstEditAt" in values)) fx.lastUpdate = values;
          return {
            where: () => Promise.resolve(),
          };
        },
        where: () => Promise.resolve(),
      };
      return chain;
    },
    insert() {
      return {
        values(v: Record<string, unknown>) {
          (fx.inserts ??= []).push(v);
          return { returning: () => Promise.resolve([{ n: fx.inserts?.length ?? 0 }]) };
        },
      };
    },
    // Not used by /onlyoffice-save but decorated for parity.
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(stub),
  };
  return stub;
}

/* ── JWT helper ─────────────────────────────────────────────────── */

async function makeValidToken(payload: Record<string, unknown> = {}): Promise<string> {
  const { signJwt } = await import("../../../lib/onlyoffice-config.js");
  return signJwt(payload, JWT_SECRET);
}

/* ── Harness ────────────────────────────────────────────────────── */

async function buildHarness(fx: StubFixtures): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", makeStubAdminDb(fx) as unknown as FastifyInstance["adminDb"]);
  // The route handler doesn't read fastify.db, but other helpers
  // in routes/documents do (legacy compat shims register on the same
  // plugin scope). Decorate it as a passthrough so the plugin
  // registration doesn't throw on missing decoration.
  fastify.decorate("db", makeStubAdminDb(fx) as unknown as FastifyInstance["db"]);
  // Decorate authenticate so the rest of the routes register cleanly.
  // The /onlyoffice-save route doesn't use it but its file does.
  fastify.decorate("authenticate", async () => {
    /* no-op for tests */
  });
  // costCap is decorated by createCostCap in server.ts and read by some
  // doc routes. Stub a permissive check so registration doesn't fail.
  fastify.decorate("costCap", {
    check: async () => ({ allowed: true, used: 0, cap: 1_000_000 }),
    record: async () => undefined,
  } as unknown as FastifyInstance["costCap"]);
  fastify.decorate("extractionRateLimit", {
    check: async () => ({ allowed: true }),
  } as unknown as FastifyInstance["extractionRateLimit"]);

  const { default: documentRoutes } = await import("../index.js");
  await fastify.register(documentRoutes);
  return fastify;
}

/* ── Tests ──────────────────────────────────────────────────────── */

const WS = "00000000-0000-0000-0000-0000000000aa";
const DOC = "00000000-0000-0000-0000-0000000000bb";

describe("POST /workspaces/:wsId/documents/:docId/onlyoffice-save — security gates", () => {
  let fx: StubFixtures;
  let fastify: FastifyInstance;

  beforeEach(async () => {
    fx = {
      docRow: {
        id: DOC,
        workspaceId: WS,
        title: "Report.docx",
        format: "docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: 1024,
        storagePath: "workspaces/aa/old.docx",
        fileId: "file-prior",
        version: 3,
      },
      lastUpdate: null,
    };
    fastify = await buildHarness(fx);
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("401 jwt_required when token is missing (the CTPO-flagged exploit path)", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: { status: 2, url: `${ALLOWED_BASE}/cache/file.docx` },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 1, message: "jwt_required" });
    // No GCS upload, no DB update — the bug we're closing.
    expect(gcsState.uploads).toHaveLength(0);
    expect(fx.lastUpdate).toBeNull();
  });

  it("403 jwt_invalid when token signature is bad", async () => {
    // Sign with a different secret — the route's verify will reject.
    const { signJwt } = await import("../../../lib/onlyoffice-config.js");
    const badToken = signJwt({ key: "x" }, "wrong-secret");

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: {
        token: badToken,
        status: 2,
        url: `${ALLOWED_BASE}/cache/file.docx`,
      },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 1, message: "jwt_invalid" });
    expect(gcsState.uploads).toHaveLength(0);
    expect(fx.lastUpdate).toBeNull();
  });

  it("403 jwt_invalid when token is malformed (not three segments)", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: {
        token: "not.a.valid.jwt.shape",
        status: 2,
        url: `${ALLOWED_BASE}/cache/file.docx`,
      },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 1, message: "jwt_invalid" });
  });

  it("400 disallowed_download_host when body.url points at a non-allowlisted host", async () => {
    const token = await makeValidToken({ key: "file-prior_v3" });

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: {
        token,
        status: 2,
        url: "https://attacker.example/payload.docx",
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 1, message: "disallowed_download_host" });
    // Critical: the SSRF fetch must NOT have happened.
    expect(gcsState.uploads).toHaveLength(0);
    expect(fx.lastUpdate).toBeNull();
  });

  it("400 malformed_download_url when body.url isn't a parseable URL", async () => {
    const token = await makeValidToken({ key: "file-prior_v3" });

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: {
        token,
        status: 2,
        url: "not a url at all",
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 1, message: "malformed_download_url" });
    expect(gcsState.uploads).toHaveLength(0);
  });

  it("400 insecure_download_url when scheme is http in production", async () => {
    // Flip to production for this test only — the route reads
    // NODE_ENV at request time.
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const token = await makeValidToken({ key: "file-prior_v3" });
      const res = await fastify.inject({
        method: "POST",
        url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
        headers: { "content-type": "application/json" },
        payload: {
          token,
          status: 2,
          // http (not https) at the allowed host — still blocked in prod.
          url: `http://${ALLOWED_HOST}/cache/file.docx`,
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 1, message: "insecure_download_url" });
      expect(gcsState.uploads).toHaveLength(0);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it("200 happy path: valid token + allowlisted host + status=2 → save proceeds", async () => {
    const token = await makeValidToken({ key: "file-prior_v3", status: 2 });

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: {
        token,
        status: 2,
        url: `${ALLOWED_BASE}/cache/files/file-prior/output.docx`,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ error: 0 });

    // GCS upload happened with our mocked DOCX bytes.
    expect(gcsState.uploads).toHaveLength(1);
    expect(gcsState.uploads[0]!.bytes).toBe(FAKE_DOCX.length);

    // Document row was bumped: sizeBytes set to fetched bytes,
    // version-increment SQL queued, lastSaveError cleared.
    expect(fx.lastUpdate).toMatchObject({
      sizeBytes: FAKE_DOCX.length,
      lastSaveError: null,
    });
  });

  it("K7: each save is its own stored copy, never the one before overwritten", async () => {
    const token = await makeValidToken({ key: "file-prior_v3", status: 2 });
    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: { token, status: 2, url: `${ALLOWED_BASE}/cache/files/file-prior/output.docx` },
    });
    expect(res.statusCode).toBe(200);
    expect(gcsState.uploads).toHaveLength(1);
    expect(gcsState.uploads[0]!.path).not.toBe("workspaces/aa/old.docx");
    expect(gcsState.uploads[0]!.path).toMatch(
      new RegExp(`^workspaces/${WS}/file-versions/${DOC}/\\d+-Report\\.docx$`)
    );
    expect(fx.lastUpdate).toMatchObject({ storagePath: gcsState.uploads[0]!.path });
  });

  it("K7: a save from someone who does not hold the check-out, while someone else does, is not kept", async () => {
    fx.lease = { holderId: "00000000-0000-0000-0000-00000000c0de" };
    const token = await makeValidToken({ key: "file-prior_v3", status: 2 });
    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: {
        token,
        status: 2,
        users: ["00000000-0000-0000-0000-00000000beef"],
        url: `${ALLOWED_BASE}/cache/files/file-prior/output.docx`,
      },
    });
    // Acknowledged so the Document Server does not retry it; nothing stored, nothing changed.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ error: 0 });
    expect(gcsState.uploads).toHaveLength(0);
    expect(fx.lastUpdate).toBeNull();
  });

  it("K7: the holder's save is kept", async () => {
    fx.lease = { holderId: "00000000-0000-0000-0000-00000000c0de" };
    const token = await makeValidToken({ key: "file-prior_v3", status: 2 });
    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: {
        token,
        status: 2,
        users: ["00000000-0000-0000-0000-00000000c0de"],
        url: `${ALLOWED_BASE}/cache/files/file-prior/output.docx`,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(gcsState.uploads).toHaveLength(1);
  });

  it("S4b: a save that lands while Moe changes the file is kept as a version of its own, the file left as it is", async () => {
    moeState.editing = true;
    try {
      const token = await makeValidToken({ key: "file-prior_v3", status: 6 });
      const res = await fastify.inject({
        method: "POST",
        url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
        headers: { "content-type": "application/json" },
        payload: { token, status: 6, url: `${ALLOWED_BASE}/cache/files/file-prior/output.docx` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ error: 0 });
      // Stored, never thrown away...
      expect(gcsState.uploads).toHaveLength(1);
      // ...as a version of its own, while the file stays as Moe's job will leave it.
      expect(fx.lastUpdate).toBeNull();
      const kept = (fx.inserts ?? []).map((r) => r.storagePath);
      expect(kept).toContain(gcsState.uploads[0]!.path);
    } finally {
      moeState.editing = false;
    }
  });

  /* ── Walk 5 Nov b, Check A: an editor's copy from before Moe's change ──
   *
   * The editor was open on the deck at version 3 (key file-prior_v3). Moe's change landed as version 5
   * (replaceDocument: storagePath = Moe's file, version + 1, replacedVersion = 5) and its job finished, so the hold
   * (moeEditOf) was gone. Four seconds later the Document Server closed the old session and sent its save (status 2):
   * the deck as it was before the change. That save became the file, and every reopen read it.
   */
  describe("a save from an editor opened before Moe's change landed", () => {
    beforeEach(() => {
      fx.docRow = {
        ...fx.docRow!,
        title: "Deck.pptx",
        format: "pptx",
        storagePath: "workspaces/aa/1793859665946-Deck.pptx",
        version: 5,
        replacedVersion: 5,
      } as NonNullable<StubFixtures["docRow"]>;
    });
    const save = async (key: string, status = 2) =>
      fastify.inject({
        method: "POST",
        url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
        headers: { "content-type": "application/json" },
        payload: {
          token: await makeValidToken({ key, status }),
          status,
          url: `${ALLOWED_BASE}/cache/files/file-prior/output.pptx`,
        },
      });

    it("is kept as a version of its own, and Moe's change stays the file", async () => {
      const res = await save("file-prior_v3");
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ error: 0 });
      // Stored, never thrown away: the analyst's copy is a version.
      expect(gcsState.uploads).toHaveLength(1);
      expect((fx.inserts ?? []).map((r) => r.storagePath)).toContain(gcsState.uploads[0]!.path);
      // The file is not moved: no storagePath, no version bump.
      expect(fx.lastUpdate).toBeNull();
    });

    it("a force-save (status 6) from that editor is kept aside the same way", async () => {
      const res = await save("file-prior_v4", 6);
      expect(res.statusCode).toBe(200);
      expect(gcsState.uploads).toHaveLength(1);
      expect(fx.lastUpdate).toBeNull();
    });

    it("an editor opened on Moe's change (key v5) saves over the file as before", async () => {
      const res = await save("file-prior_v5");
      expect(res.statusCode).toBe(200);
      expect(fx.lastUpdate).toMatchObject({ storagePath: gcsState.uploads[0]!.path });
    });

    it("and keeps saving after its own saves moved the version on (key v5, file at v8)", async () => {
      fx.docRow = { ...fx.docRow!, version: 8 };
      const res = await save("file-prior_v5");
      expect(res.statusCode).toBe(200);
      expect(fx.lastUpdate).toMatchObject({ storagePath: gcsState.uploads[0]!.path });
    });

    it("a file Moe never changed: an old session's save is the file, as before", async () => {
      fx.docRow = { ...fx.docRow!, version: 8, replacedVersion: null } as NonNullable<
        StubFixtures["docRow"]
      >;
      const res = await save("file-prior_v3");
      expect(res.statusCode).toBe(200);
      expect(fx.lastUpdate).toMatchObject({ storagePath: gcsState.uploads[0]!.path });
    });
  });

  /* ── simplesheets phase 1: a simplesheet is an xlsx row; an edit in the editor comes back as its next version ── */
  describe("a simplesheet edited in the editor", () => {
    const HOLDER = "00000000-0000-0000-0000-00000000c0de";
    beforeEach(() => {
      fx.docRow = {
        ...fx.docRow!,
        title: "Heat pump model.xlsx",
        format: "xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        storagePath: "workspaces/aa/file-versions/bb/1-model.xlsx",
        version: 4,
        // Moe's last change to it (edit_simplesheet) left it at version 4.
        replacedVersion: 4,
      } as NonNullable<StubFixtures["docRow"]>;
      fx.lease = { holderId: HOLDER };
    });
    const save = async (key: string, users: string[]) =>
      fastify.inject({
        method: "POST",
        url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
        headers: { "content-type": "application/json" },
        payload: {
          token: await makeValidToken({ key, status: 2 }),
          status: 2,
          users,
          url: `${ALLOWED_BASE}/cache/files/file-prior/output.xlsx`,
        },
      });

    it("the check-out holder's save becomes the file, as a new version of its own", async () => {
      const res = await save("file-prior_v4", [HOLDER]);
      expect(res.statusCode).toBe(200);
      expect(gcsState.uploads).toHaveLength(1);
      expect(gcsState.uploads[0]!.path).toMatch(/file-versions\/.+\.xlsx$/);
      expect(fx.lastUpdate).toMatchObject({ storagePath: gcsState.uploads[0]!.path });
      expect((fx.inserts ?? []).map((r) => r.reason)).toContain("save");
    });

    it("a save from someone else while the holder has it is not kept", async () => {
      const res = await save("file-prior_v4", ["00000000-0000-0000-0000-00000000beef"]);
      expect(res.statusCode).toBe(200);
      expect(gcsState.uploads).toHaveLength(0);
      expect(fx.lastUpdate).toBeNull();
    });

    it("a session opened before Moe's change is kept aside as a version; Moe's change stays the file", async () => {
      const res = await save("file-prior_v3", [HOLDER]);
      expect(res.statusCode).toBe(200);
      expect(gcsState.uploads).toHaveLength(1);
      expect(fx.lastUpdate).toBeNull();
      expect((fx.inserts ?? []).map((r) => r.storagePath)).toContain(gcsState.uploads[0]!.path);
    });
  });

  it("200 ack for non-save status (e.g. status=1 editing) without touching storage", async () => {
    const token = await makeValidToken({ key: "file-prior_v3", status: 1 });

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: { token, status: 1 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ error: 0 });
    expect(gcsState.uploads).toHaveLength(0);
    expect(fx.lastUpdate).toBeNull();
  });

  /* ── M-2: JWT scope binding (2026-09-02) ──────────────────────────
   *
   * Before this, `verifyOnlyOfficeJwt(token)` was called and its return
   * value DISCARDED. A valid signature proved only that the token came
   * from something holding the shared secret — never WHICH document it
   * was minted for. Since this route runs outside the Clerk hook and
   * writes through `adminDb` (no RLS), and since the editor config we
   * sign is handed to the BROWSER (so any signed-in user who can open
   * any document — including a read-only viewer — holds a valid token),
   * a token for document A overwrote document B with attacker bytes.
   */

  it("403 jwt_scope_mismatch: a token minted for ANOTHER document cannot save this one", async () => {
    // Correctly signed, correctly shaped — just minted for a different
    // file. This is the cross-tenant document-corruption path.
    const token = await makeValidToken({ key: "file-someone-elses_v9", status: 2 });

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: { token, status: 2, url: `${ALLOWED_BASE}/cache/file.docx` },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 1, message: "jwt_scope_mismatch" });
    // The point of the fix: nothing was written.
    expect(gcsState.uploads).toHaveLength(0);
    expect(fx.lastUpdate).toBeNull();
  });

  it("403 jwt_scope_mismatch: a REPLAYED editor-config token for another document is rejected", async () => {
    // `buildEditorConfig` signs the whole config object and the API
    // returns it to the browser, so this shape (key nested under
    // `document`) is the one a real user can actually lift and replay.
    const token = await makeValidToken({
      document: { key: "file-someone-elses_v9", title: "Theirs.docx" },
      editorConfig: { callbackUrl: "https://api.example/whatever" },
    });

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: { token, status: 2, url: `${ALLOWED_BASE}/cache/file.docx` },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 1, message: "jwt_scope_mismatch" });
    expect(gcsState.uploads).toHaveLength(0);
    expect(fx.lastUpdate).toBeNull();
  });

  it("403 jwt_scope_mismatch when the token carries no document key at all", async () => {
    const token = await makeValidToken({ status: 2 });

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: { token, status: 2, url: `${ALLOWED_BASE}/cache/file.docx` },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 1, message: "jwt_scope_mismatch" });
    expect(gcsState.uploads).toHaveLength(0);
  });

  it("200: the nested editor-config shape is accepted when it names THIS document", async () => {
    // Proves the nested shape is genuinely parsed, not just blanket
    // rejected — otherwise the test above would pass for the wrong
    // reason.
    const token = await makeValidToken({
      document: { key: "file-prior_v3", title: "Report.docx" },
    });

    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: { token, status: 2, url: `${ALLOWED_BASE}/cache/file.docx` },
    });

    expect(res.statusCode).toBe(200);
    expect(gcsState.uploads).toHaveLength(1);
  });

  it("404 when ONLYOFFICE_ENABLED=0 (existing behaviour, regression guard)", async () => {
    // The route reads the captured ONLYOFFICE_ENABLED constant from
    // onlyoffice-config (set at that module's load time). To exercise
    // the disabled branch we need a fresh module graph with the env
    // unset BEFORE import. vi.resetModules() drops the cache so the
    // re-import re-evaluates module-level code.
    const prevEnabled = process.env.ONLYOFFICE_ENABLED;
    process.env.ONLYOFFICE_ENABLED = "0";
    vi.resetModules();
    try {
      const disabledFastify = await buildHarness(fx);
      const res = await disabledFastify.inject({
        method: "POST",
        url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
        headers: { "content-type": "application/json" },
        payload: { status: 2, url: `${ALLOWED_BASE}/x.docx` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: 0, message: "onlyoffice_disabled" });
      await disabledFastify.close();
    } finally {
      process.env.ONLYOFFICE_ENABLED = prevEnabled;
      vi.resetModules();
    }
  });
});

/* ── PPTX master/theme normalisation ────────────────────────────── */
//
// The save callback is the one place Document Server bytes enter our
// storage, so it is where DS's broken notes-master theme relationship
// gets repaired (see lib/onlyoffice/normalize-pptx.ts). These tests
// pin the WIRING: the right formats are normalised, the stored bytes
// are the repaired ones, and a normaliser failure never costs the
// analyst their save.
//
// The normaliser's own behaviour is covered exhaustively in
// lib/onlyoffice/__tests__/normalize-pptx.test.ts.

describe("POST …/onlyoffice-save — pptx master/theme normalisation", () => {
  let fx: StubFixtures;
  let fastify: FastifyInstance;

  /** Minimal PresentationML package with DS 9.4's shared-theme defect. */
  function brokenPptx(): Buffer {
    const rels = (body: string) =>
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
    const themeRel = (target: string) =>
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="${target}"/>`;
    const enc = (text: string) => new TextEncoder().encode(text);

    return Buffer.from(
      zipSync({
        "[Content_Types].xml": enc(
          '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
            "</Types>"
        ),
        "ppt/presentation.xml": enc("<p:presentation/>"),
        "ppt/theme/theme1.xml": enc('<?xml version="1.0"?><a:theme name="Office Theme"/>'),
        "ppt/slideMasters/slideMaster1.xml": enc("<p:sldMaster/>"),
        "ppt/slideMasters/_rels/slideMaster1.xml.rels": enc(rels(themeRel("../theme/theme1.xml"))),
        "ppt/notesMasters/notesMaster1.xml": enc("<p:notesMaster/>"),
        // The defect: same theme part the slide master already owns.
        "ppt/notesMasters/_rels/notesMaster1.xml.rels": enc(rels(themeRel("../theme/theme1.xml"))),
      })
    );
  }

  beforeEach(async () => {
    fx = {
      docRow: {
        id: DOC,
        workspaceId: WS,
        title: "Deck.pptx",
        format: "pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        sizeBytes: 1024,
        storagePath: "workspaces/aa/deck.pptx",
        fileId: "file-prior",
        version: 3,
      },
      lastUpdate: null,
    };
    fastify = await buildHarness(fx);
  });

  afterEach(async () => {
    await fastify.close();
  });

  async function save(): Promise<void> {
    const token = await makeValidToken({ key: "file-prior_v3" });
    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${WS}/documents/${DOC}/onlyoffice-save`,
      headers: { "content-type": "application/json" },
      payload: { status: 2, url: `${ALLOWED_BASE}/deck.pptx`, token },
    });
    expect(res.statusCode).toBe(200);
  }

  it("stores a repaired package when DS hands us the shared-theme defect", async () => {
    fetchBody = brokenPptx();
    // Precondition: what DS gave us really is broken, or this test
    // would pass vacuously.
    expect(findMasterThemeDefects(fetchBody)).toHaveLength(1);

    await save();

    expect(gcsState.uploads).toHaveLength(1);
    const stored = gcsState.uploads[0].buffer;
    expect(findMasterThemeDefects(stored)).toEqual([]);
    // size_bytes must reflect the bytes actually written, not DS's.
    expect(fx.lastUpdate).toMatchObject({ sizeBytes: stored.length });
  });

  it("leaves an already-correct pptx byte-identical", async () => {
    const healthy = normalizePptxMasterThemes(brokenPptx()).bytes;
    fetchBody = healthy;

    await save();

    expect(gcsState.uploads[0].buffer.equals(healthy)).toBe(true);
  });

  it("does not touch non-pptx formats", async () => {
    fx.docRow!.title = "Report.docx";
    fx.docRow!.format = "docx";
    fx.docRow!.mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    fetchBody = FAKE_DOCX;

    await save();

    // DOCX has no notes master; the bytes must pass straight through
    // rather than being routed into a PresentationML repair.
    expect(gcsState.uploads[0].buffer.equals(FAKE_DOCX)).toBe(true);
  });

  it("still saves the original bytes when normalisation throws", async () => {
    // A .pptx-titled document whose body is not a readable ZIP: the
    // normaliser throws, and the analyst's edit must survive anyway.
    fetchBody = Buffer.from("not-a-zip-at-all");

    await save();

    expect(gcsState.uploads).toHaveLength(1);
    expect(gcsState.uploads[0].buffer.equals(fetchBody)).toBe(true);
    expect(fx.lastUpdate).toMatchObject({ lastSaveError: null });
  });
});
