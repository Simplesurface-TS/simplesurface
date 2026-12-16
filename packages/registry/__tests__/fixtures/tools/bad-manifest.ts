/**
 * Default export is missing the required `metadata` field. Loader
 * should reject this file when asked to parse it.
 */
export default {
  name: "bad-manifest",
  description: "Bad manifest fixture.",
  schema: { parse: () => ({}) },
  execute: async () => ({}),
};
