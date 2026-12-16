import { z } from "zod";

export default {
  name: "snake_case_tool",
  description:
    "Snake-case tool fixture — proves the validator accepts snake_case alongside kebab-case.",
  schema: z.object({ msg: z.string() }),
  execute: async (input: { msg: string }) => ({ echoed: input.msg }),
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
