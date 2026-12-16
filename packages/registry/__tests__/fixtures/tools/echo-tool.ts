import { z } from "zod";

export default {
  name: "echo-tool",
  description: "Fixture echo tool; returns its input verbatim.",
  schema: z.object({ msg: z.string() }),
  execute: async (input: { msg: string }) => ({ echoed: input.msg }),
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
