/**
 * POST /user/attribution — where a sign-up came from. DB-backed: the real users table (migration 0145) written
 * through the runtime role, as the route does.
 */
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import userAttributionRoutes from "../attribution.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const AD = {
  utmSource: "google",
  utmMedium: "cpc",
  utmCampaign: "launch",
  utmContent: "ad-1",
  referrerHost: "www.google.com",
  landingPath: "/pricing",
};

describe.runIf(RUN)("POST /user/attribution", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
  const tag = randomUUID().slice(0, 8);
  const ids: string[] = [];

  /** A users row made `ageHours` ago (0 = just now, as on the request that follows a sign-up). */
  async function makeUser(ageHours = 0) {
    const id = randomUUID();
    ids.push(id);
    await migrator`INSERT INTO users (id, email, name, clerk_user_id, created_at)
      VALUES (${id}, ${`attr_${ids.length}_${tag}@test.local`}, 'Attribution Test',
              ${`clerk_attr_${ids.length}_${tag}`}, now() - make_interval(hours => ${ageHours}))`;
    return id;
  }

  async function build(userId: string): Promise<FastifyInstance> {
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as Database);
    fastify.decorate("authenticate", async (request) => {
      request.authUser = {
        id: userId,
        clerkUserId: `clerk_${userId}`,
        email: "x@test.local",
        displayName: null,
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    });
    await fastify.register(userAttributionRoutes);
    return fastify;
  }

  const stored = async (id: string) =>
    (
      await migrator<{ signup_attribution: unknown }[]>`
        SELECT signup_attribution FROM users WHERE id = ${id}`
    )[0]!.signup_attribution;

  const post = (f: FastifyInstance, payload: unknown) =>
    f.inject({ method: "POST", url: "/user/attribution", payload: payload as object });

  afterAll(async () => {
    if (ids.length) await migrator`DELETE FROM users WHERE id IN ${migrator(ids)}`;
    await migrator.end();
    await runtime.end();
  });

  it("a user who never sends anything has nothing stored", async () => {
    const id = await makeUser();
    expect(await stored(id)).toBeNull();
  });

  it("stores a new sign-up's record on their own row", async () => {
    const id = await makeUser();
    const other = await makeUser();
    const f = await build(id);
    const r = await post(f, AD);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ stored: true });
    expect(await stored(id)).toEqual(AD);
    expect(await stored(other)).toBeNull();
    await f.close();
  });

  it("stores it once: a second request never replaces the first", async () => {
    const id = await makeUser();
    const f = await build(id);
    expect((await post(f, AD)).json()).toEqual({ stored: true });
    const again = await post(f, { ...AD, utmSource: "someone-else", landingPath: "/docs" });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ stored: false });
    expect(await stored(id)).toEqual(AD);
    await f.close();
  });

  it("cleans what it is sent: known fields only, short strings, a bare host, a bare path", async () => {
    const id = await makeUser();
    const f = await build(id);
    const r = await post(f, {
      utmSource: `  ${"s".repeat(500)}  `,
      utmCampaign: "launch",
      referrerHost: "https://evil.example/path",
      landingPath: "/pricing?utm_source=x#top",
      isAdmin: true,
      email: "someone@example.com",
    });
    expect(r.json()).toEqual({ stored: true });
    expect(await stored(id)).toEqual({
      utmSource: "s".repeat(200),
      utmMedium: null,
      utmCampaign: "launch",
      utmContent: null,
      referrerHost: null,
      landingPath: "/pricing",
    });
    await f.close();
  });

  it("stores nothing for an account that is not new (someone signing back in)", async () => {
    const id = await makeUser(72);
    const f = await build(id);
    const r = await post(f, AD);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ stored: false });
    expect(await stored(id)).toBeNull();
    await f.close();
  });

  it("stores nothing when nothing usable is sent, and refuses a body that is not an object", async () => {
    const id = await makeUser();
    const f = await build(id);
    expect((await post(f, {})).json()).toEqual({ stored: false });
    expect((await post(f, { utmSource: "   ", other: "x" })).json()).toEqual({ stored: false });
    expect((await post(f, ["google"])).statusCode).toBe(400);
    expect(await stored(id)).toBeNull();
    await f.close();
  });

  it("stores nothing for a deleted account", async () => {
    const id = await makeUser();
    await migrator`UPDATE users SET deleted_at = now() WHERE id = ${id}`;
    const f = await build(id);
    expect((await post(f, AD)).json()).toEqual({ stored: false });
    expect(await stored(id)).toBeNull();
    await f.close();
  });
});
