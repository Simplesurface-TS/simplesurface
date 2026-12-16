import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import paymentsPublicRoutes from "../public.js";

const savedPro = process.env.RAZORPAY_PLAN_ID_PRO;

afterEach(() => {
  if (savedPro === undefined) delete process.env.RAZORPAY_PLAN_ID_PRO;
  else process.env.RAZORPAY_PLAN_ID_PRO = savedPro;
});

describe("GET /payments/tiers — monthly plans retired (launch blocker 1)", () => {
  it("publishes no tiers and says the plans are retired, even if an old plan env is still bound", async () => {
    // A Cloud Run service can keep a removed env var until it is
    // explicitly unset; the route must not resurrect a tier from it.
    process.env.RAZORPAY_PLAN_ID_PRO = "plan_pro_usd";

    const fastify = Fastify({ logger: false });
    await fastify.register(paymentsPublicRoutes);

    const response = await fastify.inject({ method: "GET", url: "/payments/tiers" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toContain("max-age=60");
    expect(response.json()).toEqual({ tiers: [], retired: true });

    await fastify.close();
  });
});
