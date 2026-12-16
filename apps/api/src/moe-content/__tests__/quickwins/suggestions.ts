/** The suggestion chips' quick-win outputs (see harness.ts): the workspace and Home calls, and their context. */
import type { AreaHarness } from "./harness.js";
import { composeSuggestions } from "./suggestions-probe.js";

export const harness: AreaHarness = {
  area: "suggestions",
  compose: composeSuggestions,
  readAtSite: {
    "setting:suggestions.home_workspaces": {
      file: "moe-next/suggestions.ts",
      reads: ["homeWorkspaces()"],
    },
  },
};
