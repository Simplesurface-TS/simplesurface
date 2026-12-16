/**
 * K1 — collaboration's one honest wire: GET /workspaces carries features.collab from setting:collab.enabled, and
 * GET /workspaces/collab-lines serves copy:collab.LINES (the shared defaults with the Bench's edits over them).
 */
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COLLAB_LINES_DEFAULT } from "@simplesurface/shared";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";

vi.mock("../../../db/with-rls.js", () => ({
  withRLS: (_db: unknown, _ctx: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("../../../lib/authz.js", async (orig) => ({
  ...((await orig()) as object),
  listUserWorkspaces: vi.fn(async () => [
    { id: "w1", name: "One" },
    { id: "w2", name: "Two" },
  ]),
  requireWorkspaceAccess: vi.fn(async () => {
    throw new Error("the :id route answered");
  }),
}));

const { default: workspaceRoutes } = await import("../index.js");

async function app(): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
    request.authUser = { id: "user-1", activeOrgId: "org-1" };
  });
  fastify.decorate("db", {} as unknown as FastifyInstance["db"]);
  await fastify.register(workspaceRoutes);
  return fastify;
}

const live = (values: [string, unknown][]) =>
  setSnapshot({
    version: 1,
    values: new Map(values),
    hashes: new Map(values.map(([k]) => [k, "x"])),
  });

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

describe("GET /workspaces — features.collab", () => {
  it("is false on every workspace while the switch is off (the default)", async () => {
    const fastify = await app();
    const res = await fastify.inject({ method: "GET", url: "/workspaces" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { id: "w1", name: "One", features: { collab: false } },
      { id: "w2", name: "Two", features: { collab: false } },
    ]);
    await fastify.close();
  });

  it("is true on every workspace once the switch is published on", async () => {
    live([["setting:collab.enabled", 1]]);
    const fastify = await app();
    const body = (await fastify.inject({ method: "GET", url: "/workspaces" })).json() as {
      features: { collab: boolean };
    }[];
    expect(body.map((w) => w.features.collab)).toEqual([true, true]);
    await fastify.close();
  });
});

describe("GET /workspaces/collab-lines", () => {
  it("is its own route, not /workspaces/:id, and answers with the switch off", async () => {
    const fastify = await app();
    const res = await fastify.inject({ method: "GET", url: "/workspaces/collab-lines" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ lines: { ...COLLAB_LINES_DEFAULT } });
    await fastify.close();
  });

  it("merges a published edit over the defaults, entry by entry", async () => {
    live([["copy:collab.LINES", { preview: "Sample people only." }]]);
    const fastify = await app();
    const { lines } = (
      await fastify.inject({ method: "GET", url: "/workspaces/collab-lines" })
    ).json() as { lines: Record<string, string> };
    expect(lines.preview).toBe("Sample people only.");
    expect(lines.ws_pays).toBe(COLLAB_LINES_DEFAULT.ws_pays);
    await fastify.close();
  });
});
