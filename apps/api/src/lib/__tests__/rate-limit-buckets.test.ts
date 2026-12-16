/**
 * Collaboration S2: reads have their own budget, socket upgrades theirs, and every refusal has one shape and one log
 * line. Runs the limiter exactly as server.ts registers it (registerRateLimits), on the in-memory store.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { isRateLimitExempt, type AllowListContext } from "../rate-limit-allow.js";
import {
  COLLAB_UPGRADE_ROUTES,
  GLOBAL_LIMIT,
  READ_LIMIT,
  READ_ROUTES,
  isRateLimitedError,
  rateLimitedBody,
  registerRateLimits,
} from "../rate-limit-buckets.js";

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

/** A small API with the real limiter: `x-user` signs a request in as that person. */
async function build(ctx: AllowListContext = { e2eTestUserId: null }) {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      for (const l of String(chunk).split("\n").filter(Boolean)) lines.push(JSON.parse(l));
      cb();
    },
  });
  const app = Fastify({ logger: { level: "warn", stream } });
  apps.push(app);
  app.addHook("onRequest", async (req) => {
    const id = req.headers["x-user"];
    if (typeof id === "string") (req as unknown as { authUser: { id: string } }).authUser = { id };
  });
  // As server.ts: a refusal sends its one body.
  app.setErrorHandler((err, _req, reply) => {
    if (isRateLimitedError(err)) return reply.status(err.statusCode).send(rateLimitedBody(err));
    return reply.status(500).send({ error: "internal_error" });
  });
  await registerRateLimits(app, {
    allowList: (req: FastifyRequest) => isRateLimitExempt(req, ctx),
  });
  app.get("/workspaces/:id/people", async () => ({ people: [] }));
  app.get("/workspaces/:workspaceId/canvas/shared", async () => ({ blocks: [] }));
  app.post("/workspaces/:workspaceId/canvas/shared", async () => ({ ok: true }));
  app.get("/collab/canvas/:workspaceId", async () => ({ ok: true }));
  app.post(
    "/workspaces/:id/moe/run",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async () => ({
      ok: true,
    })
  );
  await app.ready();
  return { app, lines };
}

const as = (user: string | null, extra: Record<string, string> = {}) =>
  user ? { "x-user": user, ...extra } : extra;

describe("rate-limit budgets", () => {
  it("states the limits", () => {
    expect(GLOBAL_LIMIT).toEqual({ max: 120, timeWindow: "1 minute" });
    expect(READ_LIMIT).toEqual({ max: 300, timeWindow: "1 minute" });
  });

  it("refuses the 121st write while a read on its own counter still answers", async () => {
    const { app } = await build();
    for (let i = 0; i < 120; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/workspaces/w1/canvas/shared",
        headers: as("u1"),
      });
      expect(r.statusCode).toBe(200);
    }
    const refused = await app.inject({
      method: "POST",
      url: "/workspaces/w1/canvas/shared",
      headers: as("u1"),
    });
    expect(refused.statusCode).toBe(429);
    const read = await app.inject({
      method: "GET",
      url: "/workspaces/w1/people",
      headers: as("u1"),
    });
    expect(read.statusCode).toBe(200);
    // Another person's budget is their own.
    const other = await app.inject({
      method: "POST",
      url: "/workspaces/w1/canvas/shared",
      headers: as("u2"),
    });
    expect(other.statusCode).toBe(200);
  });

  it("does not let reads spend the budget a save needs", async () => {
    const { app } = await build();
    for (let i = 0; i < 250; i++)
      await app.inject({ method: "GET", url: "/workspaces/w1/canvas/shared", headers: as("u1") });
    const save = await app.inject({
      method: "POST",
      url: "/workspaces/w1/canvas/shared",
      headers: as("u1"),
    });
    expect(save.statusCode).toBe(200);
  });

  it("refuses a read past 300 with the typed body, Retry-After and one log line", async () => {
    const { app, lines } = await build();
    for (let i = 0; i < 300; i++) {
      const r = await app.inject({
        method: "GET",
        url: "/workspaces/w1/people",
        headers: as("u1"),
      });
      expect(r.statusCode).toBe(200);
    }
    const r = await app.inject({ method: "GET", url: "/workspaces/w1/people", headers: as("u1") });
    expect(r.statusCode).toBe(429);
    const body = r.json();
    expect(body).toMatchObject({ error: "rate_limited", line: "busy", statusCode: 429 });
    expect(body.retryAfterSec).toBeGreaterThan(0);
    expect(body.retryAfterSec).toBeLessThanOrEqual(60);
    expect(body.message).toMatch(/^Rate limit exceeded, retry in \d+ (second|minute)/);
    expect(Number(r.headers["retry-after"])).toBe(body.retryAfterSec);
    // Each read route has its own counter: the Shared list still answers.
    const shared = await app.inject({
      method: "GET",
      url: "/workspaces/w1/canvas/shared",
      headers: as("u1"),
    });
    expect(shared.statusCode).toBe(200);

    const logged = lines.filter((l) => l.event === "rate_limited");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      event: "rate_limited",
      route: "GET /workspaces/:id/people",
      bucket: "read",
      keyKind: "user",
      userId: "u1",
      limit: 300,
      retryAfterSec: body.retryAfterSec,
      msg: "rate_limited",
    });
  });

  it("counts the socket upgrade by IP on its own counter, apart from everyone's global budget", async () => {
    const { app, lines } = await build();
    // The global budget of the address is spent (no sign-in: keyed by IP).
    for (let i = 0; i < 121; i++)
      await app.inject({ method: "POST", url: "/workspaces/w1/canvas/shared" });
    // Two people behind one address share the upgrade budget of 600.
    for (let i = 0; i < 600; i++) {
      const r = await app.inject({
        method: "GET",
        url: "/collab/canvas/w1",
        headers: as(i % 2 ? "a" : "b"),
      });
      expect(r.statusCode).toBe(200);
    }
    const r = await app.inject({ method: "GET", url: "/collab/canvas/w1", headers: as("c") });
    expect(r.statusCode).toBe(429);
    expect(lines.filter((l) => l.event === "rate_limited").at(-1)).toMatchObject({
      route: "GET /collab/canvas/:workspaceId",
      bucket: "collab_upgrade",
      keyKind: "ip",
      userId: null,
      limit: 600,
    });
  });

  it("keeps the e2e exemption where it is configured (staging), and nowhere else", async () => {
    const staging = await build({ e2eTestUserId: "e2e" });
    for (let i = 0; i < 130; i++) {
      const r = await staging.app.inject({
        method: "POST",
        url: "/workspaces/w1/canvas/shared",
        headers: as("e2e"),
      });
      expect(r.statusCode).toBe(200);
    }
    for (let i = 0; i < 310; i++) {
      const r = await staging.app.inject({
        method: "GET",
        url: "/workspaces/w1/people",
        headers: as("e2e"),
      });
      expect(r.statusCode).toBe(200);
    }
    const prod = await build({ e2eTestUserId: null });
    for (let i = 0; i < 120; i++)
      await prod.app.inject({
        method: "POST",
        url: "/workspaces/w1/canvas/shared",
        headers: as("e2e"),
      });
    const r = await prod.app.inject({
      method: "POST",
      url: "/workspaces/w1/canvas/shared",
      headers: as("e2e"),
    });
    expect(r.statusCode).toBe(429);
  });

  it("keeps the Moe send's own 20 a minute, refused with the same body and the plugin's words", async () => {
    const { app, lines } = await build();
    for (let i = 0; i < 20; i++)
      expect(
        (await app.inject({ method: "POST", url: "/workspaces/w1/moe/run", headers: as("u1") }))
          .statusCode
      ).toBe(200);
    const r = await app.inject({
      method: "POST",
      url: "/workspaces/w1/moe/run",
      headers: as("u1"),
    });
    expect(r.statusCode).toBe(429);
    expect(r.json()).toMatchObject({ error: "rate_limited", line: "busy", statusCode: 429 });
    expect(r.json().message).toMatch(/^Rate limit exceeded, retry in /);
    expect(lines.filter((l) => l.event === "rate_limited").at(-1)).toMatchObject({
      bucket: "route",
      limit: 20,
    });
  });

  it("names only routes that exist in the route files", () => {
    const routesDir = path.resolve(__dirname, "../../routes");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) {
          if (f !== "__tests__") walk(p);
        } else if (f.endsWith(".ts")) files.push(p);
      }
    };
    walk(routesDir);
    const source = files.map((f) => readFileSync(f, "utf8")).join("\n");
    for (const url of [...READ_ROUTES, ...COLLAB_UPGRADE_ROUTES])
      expect(source.includes(`"${url}"`), url).toBe(true);
  });
});
