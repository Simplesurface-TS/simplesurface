/**
 * POST /workspaces/:workspaceId/documents/from-url — Sprint 3 (Work
 * Item A) tests.
 *
 * "Click a PDF link → server fetches it safely → stores it as a
 * workspace document → auto-opens in the existing PdfViewer." These
 * tests cover the server half: auth/role gating, the SSRF guard, the
 * content-type honesty check, the oversize guard, and the happy path
 * (mocked GCS + mocked https).
 *
 * Mocking strategy mirrors connectors/__tests__/execute.test.ts (DNS →
 * public IP, node:https → scripted response queue) plus
 * onlyoffice-save.test.ts (GCS → in-memory fake, stub `db` supporting
 * `withRLS`'s transaction/execute calls). The stub `db` differentiates
 * `workspaceMembers` (role lookup) from `documents` (position lookup +
 * insert) by table-object identity, since both flow through the same
 * generic `.select().from(table).where(...)` shape.
 */

import { EventEmitter } from "node:events";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

beforeAll(async () => {
  process.env.GCS_BUCKET_NAME = "test-bucket";
  // Pre-warm the route module's import in beforeAll (untimed) rather than
  // paying its cold-transform cost inside the first `it()` — on a loaded
  // machine, importing ../index.js (which transitively pulls in pdf-parse
  // / Document AI client / pdf-lib) can take 10-20+s, which raced vitest's
  // per-test timeout in a genuinely flaky way. beforeAll has no such
  // budget, so this makes every test's timing reflect actual test work.
  await import("../index.js");
});

/* ── DNS + https mocks (SSRF guard surface) ──────────────────────── */

const lookupMock = vi.fn(
  (
    _host: string,
    _opts: unknown,
    cb: (err: Error | null, addresses: Array<{ address: string; family: number }>) => void
  ) => cb(null, [{ address: "93.184.216.34", family: 4 }])
);
vi.mock("node:dns", () => ({
  default: { lookup: (h: string, o: unknown, c: never) => lookupMock(h, o, c as never) },
}));

interface Scenario {
  status: number;
  headers?: Record<string, string>;
  chunks?: Buffer[];
  body?: string;
}
let scenarios: Scenario[] = [];

vi.mock("node:https", () => ({
  default: {
    request: (
      _url: URL,
      _options: { method: string },
      cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void
    ) => {
      const req = new EventEmitter() as EventEmitter & {
        setTimeout: () => unknown;
        end: () => void;
        destroy: (e?: Error) => void;
      };
      req.setTimeout = () => req;
      req.destroy = () => {};
      req.end = () => {
        const scenario = scenarios.shift() ?? { status: 200, body: "%PDF-1.4" };
        queueMicrotask(() => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
          };
          res.statusCode = scenario.status;
          res.headers = scenario.headers ?? {};
          cb(res);
          queueMicrotask(() => {
            const chunks = scenario.chunks ?? (scenario.body ? [Buffer.from(scenario.body)] : []);
            for (const chunk of chunks) res.emit("data", chunk);
            res.emit("end");
          });
        });
      };
      return req;
    },
  },
}));

/* ── GCS mock ───────────────────────────────────────────────────── */

const gcsState = { uploads: [] as Array<{ path: string; mime: string; bytes: number }> };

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

/* ── Stub db supporting withRLS + per-table select/insert ────────── */

const WS = "00000000-0000-0000-0000-0000000000aa";
const USER = "00000000-0000-0000-0000-0000000000bb";

interface StubState {
  /** null = no membership row (workspace not found / no access). */
  role: "viewer" | "editor" | "owner" | null;
  existingDocPositions: number[];
  insertedValues: Record<string, unknown> | null;
}

function makeStubDb(state: StubState): unknown {
  const stub: Record<string, unknown> = {
    select(_cols?: unknown) {
      const chain: Record<string, unknown> = {};
      let fromTable: unknown = null;
      chain.from = (table: unknown) => {
        fromTable = table;
        return chain;
      };
      const resolveRows = () => {
        // Differentiate by column shape probed via _cols (role lookup passes
        // { role: workspaceMembers.role }; the documents position query
        // passes { position: documents.position }). Simpler + more robust
        // than importing the schema module to compare table identity.
        const wantsRole =
          _cols && typeof _cols === "object" && "role" in (_cols as Record<string, unknown>);
        if (wantsRole) {
          return state.role ? [{ role: state.role }] : [];
        }
        return state.existingDocPositions.map((p) => ({ position: p }));
      };
      chain.where = () => chain;
      chain.orderBy = () => chain;
      chain.limit = () => chain;
      (chain as { then: unknown }).then = <U>(cb: (r: unknown) => U) => {
        void fromTable;
        return Promise.resolve(cb(resolveRows()));
      };
      return chain;
    },
    insert() {
      const chain = {
        values(v: Record<string, unknown>) {
          state.insertedValues = v;
          return chain;
        },
        returning() {
          return Promise.resolve([
            {
              id: "new-doc-id",
              workspaceId: state.insertedValues?.workspaceId,
              title: state.insertedValues?.title,
              format: state.insertedValues?.format,
              mimeType: state.insertedValues?.mimeType,
              sizeBytes: state.insertedValues?.sizeBytes,
              storagePath: state.insertedValues?.storagePath,
              fileId: state.insertedValues?.fileId,
              uploadedBy: state.insertedValues?.uploadedBy,
              position: state.insertedValues?.position,
              version: state.insertedValues?.version,
              createdAt: new Date("2026-07-08T00:00:00.000Z"),
              updatedAt: new Date("2026-07-08T00:00:00.000Z"),
              deletedAt: null,
              lastSaveError: null,
            },
          ]);
        },
      };
      return chain;
    },
    execute() {
      return Promise.resolve([]);
    },
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(stub),
  };
  return stub;
}

async function buildHarness(state: StubState): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", makeStubDb(state) as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", makeStubDb(state) as unknown as FastifyInstance["adminDb"]);
  fastify.decorate("authenticate", async (request, reply) => {
    const userId = request.headers["x-test-user-id"];
    if (!userId || typeof userId !== "string") {
      return reply.status(401).send({ error: "auth_required" });
    }
    (request as unknown as { authUser: unknown }).authUser = { id: userId, activeOrgId: null };
  });
  fastify.decorate("costCap", {
    check: async () => ({ allowed: true, used: 0, cap: 1_000_000 }),
  } as unknown as FastifyInstance["costCap"]);
  fastify.decorate("extractionRateLimit", {
    check: async () => ({ allowed: true }),
    credit: async () => undefined,
  } as unknown as FastifyInstance["extractionRateLimit"]);

  const { default: documentRoutes } = await import("../index.js");
  await fastify.register(documentRoutes);
  return fastify;
}

function makeState(overrides: Partial<StubState> = {}): StubState {
  return {
    role: "editor",
    existingDocPositions: [],
    insertedValues: null,
    ...overrides,
  };
}

const AUTH = { "x-test-user-id": USER, "content-type": "application/json" };
const URL_PATH = `/workspaces/${WS}/documents/from-url`;

describe("POST /workspaces/:workspaceId/documents/from-url", () => {
  let fastify: FastifyInstance;

  beforeEach(() => {
    scenarios = [];
    lookupMock.mockClear();
    lookupMock.mockImplementation((_h, _o, cb) =>
      cb(null, [{ address: "93.184.216.34", family: 4 }])
    );
    gcsState.uploads = [];
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("401s without auth", async () => {
    fastify = await buildHarness(makeState());
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: { "content-type": "application/json" },
      payload: { url: "https://example.com/report.pdf" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("404s when the caller has no workspace membership", async () => {
    fastify = await buildHarness(makeState({ role: null }));
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: { url: "https://example.com/report.pdf" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("403s a viewer (editor-or-higher required)", async () => {
    fastify = await buildHarness(makeState({ role: "viewer" }));
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: { url: "https://example.com/report.pdf" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("400s an invalid body (missing url)", async () => {
    fastify = await buildHarness(makeState());
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_request");
  });

  it("400s ssrf_blocked for a non-https URL — never reaches the network", async () => {
    fastify = await buildHarness(makeState());
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: { url: "http://example.com/report.pdf" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("ssrf_blocked");
    expect(gcsState.uploads).toHaveLength(0);
  });

  it("400s ssrf_blocked for a URL resolving to a private/metadata address", async () => {
    fastify = await buildHarness(makeState());
    lookupMock.mockImplementation((_h, _o, cb) =>
      cb(null, [{ address: "169.254.169.254", family: 4 }])
    );
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: { url: "https://attacker.example/report.pdf" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("ssrf_blocked");
    expect(gcsState.uploads).toHaveLength(0);
  });

  it("400s not_a_pdf when the URL resolves to an HTML page", async () => {
    fastify = await buildHarness(makeState());
    scenarios = [{ status: 200, headers: { "content-type": "text/html" }, body: "<html/>" }];
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: { url: "https://example.com/report.pdf" },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error).toBe("not_a_pdf");
    expect(body.actualContentType).toBe("text/html");
    expect(gcsState.uploads).toHaveLength(0);
  });

  it("400s file_exceeds_upload_limit and aborts mid-stream (never buffers unbounded)", async () => {
    fastify = await buildHarness(makeState());
    // one 31MB chunk — the real 30MB cap would take a while to hit in a
    // unit test, so this test can't shrink MAX_FILE_SIZE (it's a module
    // constant); instead assert the underlying fetchUrlAsPdf abort path is
    // wired by checking a huge single response is rejected via the actual
    // 30MB module constant using a single oversize chunk.
    const oversizeChunk = Buffer.alloc(31 * 1024 * 1024, "a");
    scenarios = [
      { status: 200, headers: { "content-type": "application/pdf" }, chunks: [oversizeChunk] },
    ];
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: { url: "https://example.com/report.pdf" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("file_exceeds_upload_limit");
    expect(gcsState.uploads).toHaveLength(0);
  }, 20_000);

  it("429s pdf_fetch_rate_limit_exceeded when the workspace is over its hourly cap", async () => {
    fastify = await buildHarness(makeState());
    (
      fastify as unknown as { extractionRateLimit: FastifyInstance["extractionRateLimit"] }
    ).extractionRateLimit = {
      check: async () => ({ allowed: false, used: 30, cap: 30, retryAfterSec: 120 }),
      credit: async () => undefined,
    } as unknown as FastifyInstance["extractionRateLimit"];
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: { url: "https://example.com/report.pdf" },
    });
    expect(res.statusCode).toBe(429);
    expect(res.json().error).toBe("pdf_fetch_rate_limit_exceeded");
  });

  it("happy path: fetches, uploads to GCS, and creates a documents row", async () => {
    fastify = await buildHarness(makeState({ existingDocPositions: [0, 1] }));
    scenarios = [
      {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="Annual Report.pdf"',
        },
        body: "%PDF-1.4 the whole document",
      },
    ];
    const res = await fastify.inject({
      method: "POST",
      url: URL_PATH,
      headers: AUTH,
      payload: { url: "https://example.com/files/report.pdf" },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.format).toBe("pdf");
    expect(body.mimeType).toBe("application/pdf");
    expect(body.title).toBe("Annual Report.pdf");
    expect(body.position).toBe(2); // max(existing) + 1

    expect(gcsState.uploads).toHaveLength(1);
    expect(gcsState.uploads[0].mime).toBe("application/pdf");
    expect(gcsState.uploads[0].path).toContain(`workspaces/${WS}/`);
  });
});
