/**
 * Collaboration (K1, K3, K6): the switch, the lines and the People limits are read where GET /workspaces and GET /workspaces/collab-lines answer;
 * no Moe output reaches them, so both are listed at their site.
 */
import type { AreaHarness } from "./harness.js";

export const harness: AreaHarness = {
  area: "collab",
  compose: async () => ({}),
  readAtSite: {
    "setting:collab.enabled": { file: "routes/workspaces/index.ts", reads: ["collabEnabled()"] },
    "copy:collab.LINES": { file: "routes/workspaces/index.ts", reads: ["collabLines()"] },
    // K3: the People limits are read where an add is checked; the invite email's lines where it is sent.
    "setting:collab.max_people": {
      file: "routes/workspaces/people.ts",
      reads: ["collabMaxPeople()"],
    },
    "setting:collab.max_domains": {
      file: "routes/workspaces/people.ts",
      reads: ["collabMaxDomains()"],
    },
    // K6: the longest Team line, checked where a line is posted (and sent to the web with the thread).
    "setting:collab.team_line_max": {
      file: "routes/workspaces/team.ts",
      reads: ["collabTeamLineMax()"],
    },
    // K7: how long a check-out lasts, read when a lease is taken.
    "setting:collab.lock_hours": {
      file: "lib/collab/leases.ts",
      reads: ["collabLockHours()"],
    },
  },
};
