/** GET /moe/tiers: the payload the chat's tier switch reads. No database: the route is a view of the tier table. */
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MODELS, TIERS } from "../../../moe-next/models.js";
import { registerTiersRoute, type TierInfo } from "../tiers.js";

describe("GET /moe/tiers", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    // A stand-in for the signed-in check: it lets a request through only when it names a user.
    app.decorate("authenticate", async (request, reply) => {
      if (!request.headers["x-test-user-id"])
        return reply.status(401).send({ error: "unauthorized" });
    });
    await registerTiersRoute(app);
    await app.ready();
  });
  afterAll(() => app.close());

  it("needs a signed-in user", async () => {
    expect((await app.inject({ method: "GET", url: "/moe/tiers" })).statusCode).toBe(401);
  });

  it("lists both tiers with a label, models by display name, a cost and a speed", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/moe/tiers",
      headers: { "x-test-user-id": "u1" },
    });
    expect(res.statusCode).toBe(200);
    const { tiers } = res.json() as { tiers: TierInfo[] };
    expect(tiers.map((t) => t.id)).toEqual(["casual", "serious"]);
    expect(tiers.map((t) => t.label)).toEqual(["Everyday", "In-depth"]);

    const serious = tiers[1]!;
    const names = new Set(Object.values(MODELS).map((m) => m.label));
    for (const t of tiers) {
      expect(t.models.length).toBeGreaterThan(0);
      for (const m of t.models) {
        expect(m.role).toBeTruthy();
        for (const part of m.name.split(" · ")) expect(names.has(part)).toBe(true);
      }
      expect(t.cost).toBeTruthy();
      expect(t.speed).toMatch(/minutes/);
    }
    expect(serious.models.find((m) => m.role === "Quick lines")!.name).toBe(
      MODELS[TIERS.serious.models.voice].label
    );
    expect(serious.models.find((m) => m.role === "Checks")!.name).toBe(
      MODELS[TIERS.serious.models.check].label
    );
    expect(tiers[0]!.cost).toBe("Quick and economical, for most questions and simpledocs.");
    expect(serious.cost).toBe("Stronger models for deeper work; costs more each time.");
    expect(JSON.stringify(tiers)).not.toMatch(/\$/);
  });
});
