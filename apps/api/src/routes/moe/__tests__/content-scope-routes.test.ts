/**
 * Every Moe entry point, as registered, runs its handler in the request's content scope: each route is called with a
 * bench request flagged `content: "draft"` from a platform admin, and the handler sees that admin's draft. The
 * workspace the drafts are checked against is the one the server resolves (the route, or the chat / offer / job /
 * filing row under RLS), and the same call without the flag sees no drafts and makes no content read.
 *
 * No database and no model: fastify is a recording fake. Each handler is stopped early by an invalid body (or reads a
 * faked row); what it saw is read at its first reply or query.
 */
import { describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { registerOrchestratorRoute } from "../orchestrator.js";
import { registerFileRoutes } from "../file.js";
import { registerFilesRoutes } from "../files.js";
import { currentScope } from "../../../moe-content/store.js";

const ADMIN = "00000000-0000-4000-8000-00000000aa01";
const BENCH_WS = "00000000-0000-4000-8000-0000000000b1";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const OFFER = "00000000-0000-4000-8000-0000000000f1";
const KEY = "prompt:agent.MOE_ROLE";
const DRAFT = "a drafted role";

type Seen = { drafts: boolean; draftOf: string | null; value: unknown };

/** A function-proxy that accepts any property, call or await; `onAwait(path)` answers an awaited chain. */
function anything(onAwait: (path: string[]) => unknown = () => []): unknown {
  const chain = (path: string[]): unknown =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") return (res: (v: unknown) => void) => res(onAwait(path));
        return chain([...path, String(prop)]);
      },
      apply: (_t, _this, args) => {
        // A transaction runs its callback on the same handle (withRLS).
        if (path.at(-1) === "transaction" && typeof args[0] === "function")
          return (args[0] as (tx: unknown) => unknown)(chain([]));
        return chain(path);
      },
    });
  return chain([]);
}

function harness() {
  const routes = new Map<string, (req: unknown, reply: unknown) => Promise<unknown>>();
  const seen: Seen[] = [];
  const contentReads: string[] = [];
  const look = () => {
    const s = currentScope();
    if (s) seen.push({ drafts: !!s.drafts, draftOf: s.draftOf, value: s.drafts?.get(KEY) });
  };
  let limits = 0;
  // The admin handle answers the draft path: the admin check, the workspace's name, the drafts.
  const adminDb = anything((path) => {
    contentReads.push(path.join("."));
    if (path.includes("limit")) {
      limits++;
      return limits === 1 ? [{ role: "admin", isAdmin: true }] : [{ name: "bench dock 1" }];
    }
    return [{ key: KEY, value: DRAFT }];
  });
  // The request handle: a workspace lookup finds the bench workspace; anything else the handler reads is empty.
  const db = anything((path) => {
    look();
    return path.includes("select") ? [{ w: BENCH_WS }] : [];
  });
  const capture =
    (method: string) =>
    (url: string, ...rest: unknown[]) => {
      routes.set(
        `${method} ${url}`,
        rest.at(-1) as (req: unknown, reply: unknown) => Promise<unknown>
      );
    };
  const base = { db, adminDb, post: capture("POST"), get: capture("GET"), log: anything() };
  const fastify = new Proxy(base as Record<string, unknown>, {
    get: (t, prop) => (prop in t ? t[prop as string] : anything()),
  }) as unknown as FastifyInstance;
  const reply: unknown = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === "then") return undefined;
        return (..._args: unknown[]) => {
          look();
          return reply;
        };
      },
    }
  );
  return {
    fastify,
    routes,
    seen,
    contentReads,
    reset() {
      seen.length = 0;
      contentReads.length = 0;
      limits = 0;
    },
    reply,
  };
}

const request = (o: {
  method: string;
  body?: unknown;
  params?: Record<string, string>;
  query?: Record<string, string>;
}) => ({
  method: o.method,
  body: o.body,
  params: o.params ?? {},
  query: o.query ?? {},
  headers: {},
  authUser: { id: ADMIN, activeOrgId: null },
  log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
  server: {},
});

const FLAG = { content: "draft", bench: true };
/** Each entry point with a body its schema refuses (so the handler stops at its first reply). */
const CALLS: [
  route: string,
  call: (flag: Record<string, unknown>) => ReturnType<typeof request>,
][] = [
  [
    "POST /workspaces/:workspaceId/moe/run",
    (f) => request({ method: "POST", body: { ...f }, params: { workspaceId: BENCH_WS } }),
  ],
  ["POST /moe/file", (f) => request({ method: "POST", body: { ...f, threadId: RUN } })],
  [
    "POST /moe/file/:filingId/answer",
    (f) =>
      request({
        method: "POST",
        body: { ...f, kind: "unknown" },
        params: { filingId: `fil-${RUN}-0a0b0c0d` },
      }),
  ],
  [
    "POST /moe/files/offer",
    (f) => request({ method: "POST", body: { ...f, threadId: RUN, format: "pdf" } }),
  ],
  ["POST /moe/files/jobs", (f) => request({ method: "POST", body: { ...f, offerId: OFFER } })],
  [
    "GET /moe/files/jobs/:jobId",
    (f) =>
      request({
        method: "GET",
        params: { jobId: OFFER },
        query: f.content ? { bench: "1", content: "draft" } : { bench: "1" },
      }),
  ],
];

async function registered() {
  const h = harness();
  await registerOrchestratorRoute(h.fastify, { skipApiKeyCheck: true });
  await registerFileRoutes(h.fastify, {});
  await registerFilesRoutes(h.fastify, {});
  return h;
}

describe("each Moe entry point runs in the request's content scope", () => {
  it("registers all 8", async () => {
    const h = await registered();
    for (const [route] of CALLS) expect(h.routes.has(route), route).toBe(true);
  });

  for (const [route, call] of CALLS) {
    it(`${route}: a flagged bench request sees the admin's drafts`, async () => {
      const h = await registered();
      h.reset();
      await h.routes.get(route)!(call(FLAG), h.reply).catch(() => undefined);
      expect(h.seen.length, `${route}: the handler replied or read nothing`).toBeGreaterThan(0);
      expect(h.seen[0]).toEqual({ drafts: true, draftOf: ADMIN, value: DRAFT });
    });

    it(`${route}: without the flag, no drafts and no content read`, async () => {
      const h = await registered();
      h.reset();
      await h.routes.get(route)!(call({ bench: true }), h.reply).catch(() => undefined);
      expect(h.seen.length).toBeGreaterThan(0);
      expect(h.seen[0]).toEqual({ drafts: false, draftOf: null, value: undefined });
      expect(h.contentReads).toEqual([]);
    });
  }
});
