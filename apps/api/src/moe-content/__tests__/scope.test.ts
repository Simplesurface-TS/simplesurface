// contentScopeFor: a real user's request costs no DB read and no Redis command; drafts reach only a bench request
// from a platform admin. No DB: the DB and Redis are spies that count every touch.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { contentScopeFor } from "../scope.js";
import {
  EMPTY_SNAPSHOT,
  __unregisterForTests,
  defineText,
  setPinWait,
  setSnapshot,
  withContentScope,
} from "../store.js";
import { snapshotOf } from "../cache.js";

/** A spy that records every property read and call, and resolves any awaited chain to `rows()`. */
function spyDb(rows: (step: string[]) => unknown[]) {
  const touches: string[] = [];
  const chain = (path: string[]): unknown =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") {
          const out = rows(path);
          return (res: (v: unknown) => void) => res(out);
        }
        touches.push(String(prop));
        return chain([...path, String(prop)]);
      },
      apply() {
        return chain(path);
      },
    });
  return { db: chain([]), touches };
}

function spyRedis() {
  const calls: string[] = [];
  const redis = new Proxy(
    {},
    {
      get(_t, prop) {
        calls.push(String(prop));
        return () => Promise.resolve(null);
      },
    }
  );
  return { redis, calls };
}

function fakeFastify(o: { admin: boolean; workspaceName?: string; drafts?: [string, unknown][] }) {
  // The three reads the draft path can make, in order: the admin check, the workspace name, the drafts.
  const { db, touches } = spyDb((path) => {
    if (path.includes("limit")) {
      return touches.filter((t) => t === "limit").length === 1
        ? [{ role: o.admin ? "admin" : "member", isAdmin: o.admin }]
        : [{ name: o.workspaceName ?? "bench dock 1" }];
    }
    return (o.drafts ?? []).map(([key, value]) => ({ key, value }));
  });
  const { redis, calls } = spyRedis();
  const fastify = { adminDb: db, db, redis } as unknown as FastifyInstance;
  /** Whether the drafts table was read: a `from` with no `limit` after it. */
  const draftsRead = () =>
    touches.filter((t) => t === "from").length > touches.filter((t) => t === "limit").length;
  return { fastify, touches, redisCalls: calls, draftsRead };
}

const request = (userId: string | null) =>
  ({
    authUser: userId ? { id: userId } : undefined,
    log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
  }) as unknown as FastifyRequest;

const DRAFT = { content: "draft", bench: true } as const;
const WS = { workspaceId: "w1" };

afterEach(() => {
  setSnapshot(EMPTY_SNAPSHOT);
  setPinWait(() => null);
  __unregisterForTests("prompt:test.SCOPE");
  vi.unstubAllEnvs();
});

describe("a real user's request", () => {
  it("makes zero DB reads and zero Redis commands for content, through the getters", async () => {
    const get = defineText("prompt:test.SCOPE", "default");
    setSnapshot(snapshotOf(5, { "prompt:test.SCOPE": { v: "live", base: null } }));
    const { fastify, touches, redisCalls } = fakeFastify({ admin: true });
    for (const body of [undefined, null, {}, { bench: true }]) {
      const scope = await contentScopeFor(fastify, request("user-1"), body, WS);
      expect(scope.drafts).toBeNull();
      expect(scope.snap.version).toBe(5);
      // The request's reads, including after awaits and in a post-turn promise.
      const reads = await withContentScope(scope, async () => {
        const a = get();
        await new Promise((r) => setImmediate(r));
        return [a, get()];
      });
      expect(reads).toEqual(["live", "live"]);
    }
    expect(touches).toEqual([]);
    expect(redisCalls).toEqual([]);
  });

  it("returns the scope synchronously resolved when no reload is in flight", async () => {
    const { fastify } = fakeFastify({ admin: false });
    const p = contentScopeFor(fastify, request("u"), {});
    let settled = false;
    void p.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(true);
  });
});

describe("pinning waits for a reload in flight", () => {
  it("pins the reloaded version when it lands in time", async () => {
    const get = defineText("prompt:test.SCOPE", "default");
    setSnapshot(snapshotOf(1, { "prompt:test.SCOPE": { v: "v1", base: null } }));
    setPinWait(
      () =>
        new Promise<boolean>((r) =>
          setTimeout(() => {
            setSnapshot(snapshotOf(2, { "prompt:test.SCOPE": { v: "v2", base: null } }));
            r(true);
          }, 5)
        )
    );
    const { fastify } = fakeFastify({ admin: false });
    const scope = await contentScopeFor(fastify, request("u"), {});
    expect(scope.snap.version).toBe(2);
    expect(withContentScope(scope, get)).toBe("v2");
  });

  // Review of PR #915, finding 3: a slow reload used to serve the repo defaults, dropping every published value.
  it("serves the last good version, never the repo defaults, when the reload does not land in time", async () => {
    const get = defineText("prompt:test.SCOPE", "default");
    setSnapshot(snapshotOf(1, { "prompt:test.SCOPE": { v: "v1", base: null } }));
    setPinWait(() => Promise.resolve(false));
    const { fastify } = fakeFastify({ admin: false });
    const req = request("u");
    const scope = await contentScopeFor(fastify, req, {}, WS);
    expect(scope.snap.version).toBe(1);
    expect(scope.drafts).toBeNull();
    expect(withContentScope(scope, get)).toBe("v1");
    expect(req.log.warn).toHaveBeenCalledWith({}, "moe_content.pin_timeout_last_good");

    // A bench admin's drafts still go on top of it.
    const bench = fakeFastify({ admin: true, drafts: [["prompt:test.SCOPE", "draft"]] });
    const drafted = await contentScopeFor(bench.fastify, request("admin-1"), DRAFT, WS);
    expect(drafted.snap.version).toBe(1);
    expect(withContentScope(drafted, get)).toBe("draft");
  });
});

describe('content: "draft"', () => {
  it("reads the admin's drafts in a resolved bench workspace", async () => {
    const { fastify, draftsRead } = fakeFastify({
      admin: true,
      drafts: [["prompt:test.SCOPE", "draft"]],
    });
    const scope = await contentScopeFor(fastify, request("admin-1"), DRAFT, WS);
    expect(scope.draftOf).toBe("admin-1");
    expect([...scope.drafts!]).toEqual([["prompt:test.SCOPE", "draft"]]);
    expect(draftsRead()).toBe(true);
  });

  const refusals: Array<
    [string, Parameters<typeof fakeFastify>[0], object, object, string | null]
  > = [
    ["without bench", { admin: true }, { content: "draft" }, WS, "admin-1"],
    ["without a user", { admin: true }, DRAFT, WS, null],
    ["without a resolved workspace", { admin: true }, DRAFT, {}, "admin-1"],
    ["for a non-admin", { admin: false }, DRAFT, WS, "member-1"],
    [
      "outside a bench workspace",
      { admin: true, workspaceName: "Client notes" },
      DRAFT,
      WS,
      "admin-1",
    ],
    [
      "in an eval's live arm",
      { admin: true, workspaceName: "bench eval 1a2b3c4d live 0" },
      DRAFT,
      WS,
      "admin-1",
    ],
  ];
  const whys: Record<string, string> = {
    "without bench": "not_bench",
    "without a user": "no_user",
    "without a resolved workspace": "no_workspace",
    "for a non-admin": "not_admin",
    "outside a bench workspace": "not_bench_workspace",
    "in an eval's live arm": "live_arm",
  };
  for (const [name, fake, body, opts, user] of refusals)
    it(`is refused ${name}: published content, drafts never read`, async () => {
      const { fastify, draftsRead } = fakeFastify({ ...fake, drafts: [["k", "v"]] });
      const req = request(user);
      const scope = await contentScopeFor(fastify, req, body, opts);
      expect(scope.drafts).toBeNull();
      expect(draftsRead()).toBe(false);
      expect(req.log.warn).toHaveBeenCalledWith({ why: whys[name] }, "moe_content.draft_ignored");
    });

  it("the draft arm of an eval does get drafts", async () => {
    const { fastify } = fakeFastify({
      admin: true,
      workspaceName: "bench eval 1a2b3c4d draft 0",
      drafts: [["k", "v"]],
    });
    expect((await contentScopeFor(fastify, request("a"), DRAFT, WS)).drafts?.get("k")).toBe("v");
  });

  it("with the store off, reads nothing at all", async () => {
    vi.stubEnv("MOE_CONTENT_STORE", "0");
    const { fastify, touches } = fakeFastify({ admin: true, drafts: [["k", "v"]] });
    const scope = await contentScopeFor(fastify, request("admin-1"), DRAFT, WS);
    expect(scope.drafts).toBeNull();
    expect(touches).toEqual([]);
  });
});
