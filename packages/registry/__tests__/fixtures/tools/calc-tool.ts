import { z } from "zod";

export default {
  name: "calc-tool",
  description: "Fixture calculator; returns input.a + input.b.",
  schema: z.object({ a: z.number(), b: z.number() }),
  execute: async (input: { a: number; b: number }) => ({ sum: input.a + input.b }),
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
