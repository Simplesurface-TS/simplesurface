/**
 * The Moe entry points' content scope (content-scope.ts):
 * - A request without `content: "draft"` reads nothing for content: no workspace, no admin check, no drafts, no
 *   Redis. The DB, the admin handle and Redis are spies that count every touch.
 * - A draft request is checked against the SERVER's workspace (the route's, or the named chat's, offer's or job's),
 *   never a `workspaceId` the body claims; one that can't be found is refused.
 * - Each entry point, as registered, runs in it: content-scope-routes.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { inContentScope, type WorkspaceOf } from "../content-scope.js";
import { currentScope } from "../../../moe-content/store.js";

/** A handle that counts every property read and call; any awaited chain resolves to `rows(path)`. */
function spy(rows: (path: string[]) => unknown[] = () => []) {
  const touches: string[] = [];
  const chain = (p: string[]): unknown =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") return (res: (v: unknown) => void) => res(rows(p));
        touches.push(String(prop));
        return chain([...p, String(prop)]);
      },
      apply: () => chain(p),
    });
  return { handle: chain([]), touches };
}

const BENCH_WS = "00000000-0000-4000-8000-0000000000b1";
const CLIENT_WS = "00000000-0000-4000-8000-0000000000b9";
const ADMIN = "00000000-0000-4000-8000-00000000aa01";

/** A fastify whose admin handle answers the draft path: the admin check, the workspace's name, the drafts. */
function fakeFastify(o: { workspaceName?: (id: string) => string } = {}) {
  let limitCalls = 0;
  const askedWorkspaces: string[] = [];
  const admin = spy((p) => {
    if (p.includes("limit")) {
      limitCalls++;
      if (limitCalls === 1) return [{ role: "admin", isAdmin: true }];
      return [{ name: o.workspaceName?.(askedWorkspaces.at(-1) ?? "") ?? "bench dock 1" }];
    }
    return [{ key: "prompt:agent.MOE_ROLE", value: "draft role" }];
  });
  const db = spy();
  const redis = spy();
  const fastify = {
    adminDb: admin.handle,
    db: db.handle,
    redis: redis.handle,
  } as unknown as FastifyInstance;
  return { fastify, touches: () => [...admin.touches, ...db.touches, ...redis.touches] };
}

const request = (o: {
  method?: string;
  body?: unknown;
  query?: Record<string, string>;
  user?: string | null;
}) =>
  ({
    method: o.method ?? "POST",
    body: o.body,
    query: o.query ?? {},
    params: {},
    authUser: o.user === null ? undefined : { id: o.user ?? ADMIN, activeOrgId: null },
    log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
  }) as unknown as FastifyRequest;

async function run(fastify: FastifyInstance, req: FastifyRequest, workspaceOf: WorkspaceOf) {
  let seen: ReturnType<typeof currentScope>;
  await inContentScope(fastify, workspaceOf, async () => {
    seen = currentScope();
  })(req, {} as never);
  return seen!;
}

describe("a request without content: zero content I/O", () => {
  const bodies: [string, Partial<Parameters<typeof request>[0]>][] = [
    ["a plain user's turn", { body: { prompt: "hi" } }],
    ["a bench request without content", { body: { threadId: BENCH_WS, bench: true } }],
    ["a body that claims a workspace", { body: { bench: true, workspaceId: BENCH_WS } }],
    ["the job poll, with ?bench=1 only", { method: "GET", query: { bench: "1" } }],
    ["no body at all", { body: undefined }],
  ];
  for (const [name, o] of bodies)
    it(name, async () => {
      const { fastify, touches } = fakeFastify();
      const workspaceOf = vi.fn(() => BENCH_WS);
      const scope = await run(fastify, request(o), workspaceOf);
      expect(scope.drafts).toBeNull();
      expect(scope.draftOf).toBeNull();
      expect(workspaceOf).not.toHaveBeenCalled();
      expect(touches()).toEqual([]);
    });
});

describe("a draft request", () => {
  it("in the server's bench workspace: the admin's drafts", async () => {
    const { fastify } = fakeFastify();
    const scope = await run(
      fastify,
      request({ body: { content: "draft", bench: true } }),
      () => BENCH_WS
    );
    expect(scope.draftOf).toBe(ADMIN);
    expect(scope.drafts?.get("prompt:agent.MOE_ROLE")).toBe("draft role");
  });

  it("the job poll's marker comes from the query", async () => {
    const { fastify } = fakeFastify();
    const scope = await run(
      fastify,
      request({ method: "GET", query: { bench: "1", content: "draft" } }),
      () => BENCH_WS
    );
    expect(scope.draftOf).toBe(ADMIN);
  });

  it("checks the server's workspace, never the one the body claims", async () => {
    const asked: string[] = [];
    const { fastify } = fakeFastify({
      workspaceName: () => (asked.at(-1) === BENCH_WS ? "bench dock 1" : "Client notes"),
    });
    // The body claims a bench workspace; the server finds the chat in a client's workspace.
    const workspaceOf = vi.fn(() => {
      asked.push(CLIENT_WS);
      return CLIENT_WS;
    });
    const scope = await run(
      fastify,
      request({ body: { content: "draft", bench: true, workspaceId: BENCH_WS } }),
      workspaceOf
    );
    expect(workspaceOf).toHaveBeenCalledOnce();
    expect(scope.drafts).toBeNull();
  });

  it("is refused when the server can't find its workspace", async () => {
    const { fastify } = fakeFastify({ workspaceName: () => "" });
    const scope = await run(
      fastify,
      request({ body: { content: "draft", bench: true } }),
      () => null
    );
    expect(scope.drafts).toBeNull();
  });

  it("without bench, or from no user: no drafts", async () => {
    for (const r of [
      request({ body: { content: "draft" } }),
      request({ body: { content: "draft", bench: true }, user: null }),
    ]) {
      const { fastify } = fakeFastify();
      expect((await run(fastify, r, () => BENCH_WS)).drafts).toBeNull();
    }
  });
});
