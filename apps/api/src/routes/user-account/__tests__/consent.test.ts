/**
 * Consent before first use (review M4). DB-backed: the real users table,
 * the real recordLegalConsent write, an injected Clerk lookup.
 */
import "dotenv/config";
import { afterAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import userConsentRoutes from "../consent.js";
import { CURRENT_LEGAL_VERSION, recordLegalConsent } from "../../../lib/legal-consent.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("GET/POST /user/account/consent (review M4)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
  const tag = randomUUID().slice(0, 8);
  const ids: string[] = [];

  async function makeUser(acceptedAt: Date | null = null, version = CURRENT_LEGAL_VERSION) {
    const id = randomUUID();
    ids.push(id);
    await migrator`INSERT INTO users (id, email, name, clerk_user_id, legal_accepted_at, legal_version)
      VALUES (${id}, ${`consent_${ids.length}_${tag}@test.local`}, 'Consent Test',
              ${`clerk_consent_${ids.length}_${tag}`}, ${acceptedAt},
              ${acceptedAt ? version : null})`;
    return { id, clerkUserId: `clerk_consent_${ids.length}_${tag}` };
  }

  async function build(
    who: { id: string; clerkUserId: string },
    lookup: (clerkUserId: string) => Promise<Date | null>
  ): Promise<FastifyInstance> {
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as Database);
    fastify.decorate("authenticate", async (request) => {
      request.authUser = {
        id: who.id,
        clerkUserId: who.clerkUserId,
        email: "x@test.local",
        displayName: null,
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    });
    await fastify.register(userConsentRoutes, { clerkLegalLookup: lookup });
    return fastify;
  }

  const stored = async (id: string) =>
    (
      await migrator<{ legal_accepted_at: string | null }[]>`
        SELECT legal_accepted_at FROM users WHERE id = ${id}`
    )[0]!.legal_accepted_at;

  afterAll(async () => {
    if (ids.length) await migrator`DELETE FROM users WHERE id IN ${migrator(ids)}`;
    await migrator.end();
    await runtime.end();
  });

  it("a stored record answers accepted without asking Clerk", async () => {
    const who = await makeUser(new Date("2026-10-21T09:00:00Z"));
    const lookup = vi.fn(async () => null);
    const f = await build(who, lookup);
    const r = await f.inject({ method: "GET", url: "/user/account/consent" });
    expect(r.json()).toMatchObject({ accepted: true, version: CURRENT_LEGAL_VERSION });
    expect(lookup).not.toHaveBeenCalled();
    await f.close();
  });

  it("nothing stored but Clerk has the tick: records it (retry of the Clerk read)", async () => {
    const who = await makeUser();
    const at = new Date("2026-10-21T10:00:00Z");
    const f = await build(who, async () => at);
    const r = await f.inject({ method: "GET", url: "/user/account/consent" });
    expect(r.json()).toMatchObject({ accepted: true, acceptedAt: at.toISOString() });
    expect(new Date((await stored(who.id))!).toISOString()).toBe(at.toISOString());
    await f.close();
  });

  it("nothing stored anywhere: accepted false, so the app shows the consent step; ticking records it", async () => {
    const who = await makeUser();
    const f = await build(who, async () => null);
    expect((await f.inject({ method: "GET", url: "/user/account/consent" })).json()).toMatchObject({
      accepted: false,
    });
    const post = await f.inject({ method: "POST", url: "/user/account/consent/accept" });
    expect(post.json()).toMatchObject({ accepted: true, version: CURRENT_LEGAL_VERSION });
    expect(await stored(who.id)).not.toBeNull();
    expect((await f.inject({ method: "GET", url: "/user/account/consent" })).json()).toMatchObject({
      accepted: true,
    });
    await f.close();
  });

  it("a Clerk outage fails open (degraded) and the next successful read records consent", async () => {
    const who = await makeUser();
    const at = new Date("2026-10-21T11:00:00Z");
    const lookup = vi
      .fn<(id: string) => Promise<Date | null>>()
      .mockRejectedValueOnce(new Error("clerk down"))
      .mockResolvedValueOnce(at);
    const f = await build(who, lookup);
    const first = (await f.inject({ method: "GET", url: "/user/account/consent" })).json();
    expect(first).toMatchObject({ accepted: true, degraded: true });
    expect(await stored(who.id)).toBeNull();
    const second = (await f.inject({ method: "GET", url: "/user/account/consent" })).json();
    expect(second).toMatchObject({ accepted: true, acceptedAt: at.toISOString() });
    expect(second.degraded).toBeUndefined();
    expect(await stored(who.id)).not.toBeNull();
    await f.close();
  });

  // LEG1: someone who agreed to an older edition is asked once, as an updated agreement.
  it("an older edition's record answers updated without asking Clerk; ticking replaces it, and the next GET is accepted", async () => {
    const old = new Date("2026-10-22T09:00:00Z");
    const who = await makeUser(old, "2026-10-22");
    const lookup = vi.fn(async () => old);
    const f = await build(who, lookup);
    expect((await f.inject({ method: "GET", url: "/user/account/consent" })).json()).toMatchObject({
      accepted: false,
      updated: true,
      version: "2026-10-22",
    });
    expect(lookup).not.toHaveBeenCalled();

    const post = (await f.inject({ method: "POST", url: "/user/account/consent/accept" })).json();
    expect(post).toMatchObject({ accepted: true, version: CURRENT_LEGAL_VERSION });
    expect(new Date(post.acceptedAt).getTime()).toBeGreaterThan(old.getTime());

    // The guard: having just agreed, the very next request never asks again.
    const after = (await f.inject({ method: "GET", url: "/user/account/consent" })).json();
    expect(after).toMatchObject({ accepted: true, version: CURRENT_LEGAL_VERSION });
    expect(after.updated).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
    await f.close();
  });

  it("a Clerk write never replaces an older edition's record (only the consent step does)", async () => {
    const old = new Date("2026-10-22T09:00:00Z");
    const who = await makeUser(old, "2026-10-22");
    await recordLegalConsent(
      drizzle(runtime) as unknown as Database,
      { userId: who.id },
      new Date()
    );
    const [row] = await migrator<{ legal_version: string | null }[]>`
      SELECT legal_version FROM users WHERE id = ${who.id}`;
    expect(row!.legal_version).toBe("2026-10-22");
  });
});
