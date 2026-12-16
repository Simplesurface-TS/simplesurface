/**
 * POST /user/account/delete — self-serve account deletion (#23).
 *
 * No DB access in this route (deletion happens via the `user.deleted`
 * webhook → eraseUser, covered separately), so these tests just exercise
 * auth gating, the typed-confirmation guard, and the Clerk-delete call
 * (injected via `deleteClerkUser` — same DI seam as access-requests.ts's
 * `createInvitation`).
 */
import { describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import userAccountRoutes from "../index.js";

async function buildFastify(opts: {
  authUserId: string | null;
  deleteClerkUser?: (clerkUserId: string) => Promise<unknown>;
}): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  fastify.decorate("authenticate", async (request, reply) => {
    if (!opts.authUserId) {
      reply.status(401).send({ error: "unauthorized" });
      return;
    }
    request.authUser = {
      id: opts.authUserId,
      clerkUserId: `clerk_${opts.authUserId}`,
      email: `${opts.authUserId}@example.test`,
      displayName: `User ${opts.authUserId}`,
      activeOrgId: null,
      activeClerkOrgId: null,
    };
  });
  await fastify.register(userAccountRoutes, { deleteClerkUser: opts.deleteClerkUser });
  return fastify;
}

const USER = "22222222-2222-2222-2222-222222222222";

describe("POST /user/account/delete", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const fastify = await buildFastify({ authUserId: null });
    const response = await fastify.inject({
      method: "POST",
      url: "/user/account/delete",
      payload: { confirm: "DELETE" },
    });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 400 when the confirmation phrase is missing or wrong, and never calls Clerk", async () => {
    const deleteClerkUser = vi.fn(async () => undefined);
    const fastify = await buildFastify({ authUserId: USER, deleteClerkUser });

    const missing = await fastify.inject({ method: "POST", url: "/user/account/delete" });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: "confirmation_required" });

    const wrong = await fastify.inject({
      method: "POST",
      url: "/user/account/delete",
      payload: { confirm: "delete" },
    });
    expect(wrong.statusCode).toBe(400);

    expect(deleteClerkUser).not.toHaveBeenCalled();
    await fastify.close();
  });

  it("deletes the caller's own Clerk identity on a correct confirmation", async () => {
    const deleteClerkUser = vi.fn(async () => undefined);
    const fastify = await buildFastify({ authUserId: USER, deleteClerkUser });
    const response = await fastify.inject({
      method: "POST",
      url: "/user/account/delete",
      payload: { confirm: "DELETE" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true });
    expect(deleteClerkUser).toHaveBeenCalledTimes(1);
    expect(deleteClerkUser).toHaveBeenCalledWith(`clerk_${USER}`);
    await fastify.close();
  });

  it("returns 502 when the Clerk delete call fails, so the client knows erasure was NOT triggered", async () => {
    const deleteClerkUser = vi.fn(async () => {
      throw new Error("network down");
    });
    const fastify = await buildFastify({ authUserId: USER, deleteClerkUser });
    const response = await fastify.inject({
      method: "POST",
      url: "/user/account/delete",
      payload: { confirm: "DELETE" },
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ error: "delete_failed" });
    await fastify.close();
  });
});
