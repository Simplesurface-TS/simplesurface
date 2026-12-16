import { z } from "zod";

/**
 * Manifest name deliberately does not match the filename stem.
 * Loader should reject this file with a name-mismatch error.
 */
export default {
  name: "something-else",
  description: "Name mismatch fixture.",
  schema: z.object({}),
  execute: async () => ({}),
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
