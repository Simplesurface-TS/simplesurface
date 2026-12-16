/**
 * W21 — POST /workspaces used to send Zod's flatten() object as `error`. apiFetch then logged
 * "non-string error field" on every bench load. The code is a string; the tree is `details`.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import workspaceRoutes from "../index.js";

describe("POST /workspaces — a body that fails the schema", () => {
  it("returns error as a string and the schema tree in details", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
      request.authUser = { id: "user-1", activeOrgId: "org-1" };
    });
    fastify.decorate("db", {} as unknown as FastifyInstance["db"]);
    await fastify.register(workspaceRoutes);
    const res = await fastify.inject({
      method: "POST",
      url: "/workspaces",
      payload: { name: "" },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: unknown; details: { fieldErrors?: unknown } };
    expect(typeof body.error).toBe("string");
    expect(body.error).toBe("invalid_request");
    expect(body.details?.fieldErrors).toBeTruthy();
    await fastify.close();
  });
});
