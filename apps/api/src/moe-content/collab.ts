/**
 * Collaboration (K1): the switch and the lines, as content keys. Metadata and the lines' defaults are shared
 * (packages/shared/src/moe/quickwins/collab.ts), so the web's fallback is the same constant the API serves.
 *
 * - setting:collab.enabled: 0 (off) or 1 (on), for every workspace at once. Off is today's app, unchanged.
 * - copy:collab.LINES: every sentence on the collaboration screens, with the Bench's edits merged in.
 * - setting:collab.max_people / max_domains (K3): the People limits, checked on every add under a lock on the
 *   workspace row (lib/collab/people.ts). People count the owner and open invites; a public address is its own domain.
 * - setting:collab.lock_hours (K3 defines it, K7's check-out reads it): how long a check-out lasts.
 * - setting:collab.team_line_max (K6): the longest line the Team thread takes (routes/workspaces/team.ts).
 */
import { COLLAB_LINES_DEFAULT, type CollabLines } from "@simplesurface/shared";
import { defineNumber, defineTable } from "./store.js";

/** 1 when collaboration is on (setting:collab.enabled). */
export const collabEnabled = defineNumber("setting:collab.enabled", 0);

/** The collaboration lines (copy:collab.LINES): the defaults, with any published or drafted entry over them. */
export const collabLines: () => CollabLines = defineTable("copy:collab.LINES", {
  ...COLLAB_LINES_DEFAULT,
});

/** Most people in a workspace, owner and open invites included (setting:collab.max_people). */
export const collabMaxPeople = defineNumber("setting:collab.max_people", 5);

/** Most distinct email domains in a workspace (setting:collab.max_domains); see emailDomainKey. */
export const collabMaxDomains = defineNumber("setting:collab.max_domains", 2);

/** The longest line a Team thread takes, in characters (setting:collab.team_line_max, K6). */
export const collabTeamLineMax = defineNumber("setting:collab.team_line_max", 2000);

/** How long a check-out lasts, in hours (setting:collab.lock_hours); K7's check-out reads it (lib/collab/leases.ts). */
export const collabLockHours = defineNumber("setting:collab.lock_hours", 4);
