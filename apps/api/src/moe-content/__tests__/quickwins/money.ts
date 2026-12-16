/**
 * Money (M1): the words around every amount are read where a line with an amount is written: a workflow's ended
 * line (the web's done line, file card and filing line read the same defaults from packages/shared until M2 serves
 * them with /user/credits). No Moe output reaches them, so the key is listed at its site.
 */
import type { AreaHarness } from "./harness.js";

export const harness: AreaHarness = {
  area: "money",
  compose: async () => ({}),
  readAtSite: {
    "copy:money.LINES": { file: "workflows/jobs.ts", reads: ["moneyLines()"] },
  },
};
