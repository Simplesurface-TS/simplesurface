/**
 * The web's words about a simplesheet (copy:simplesheet.WEB): the marker in the file list and above the editor, Keep /
 * Undo on Moe's change under the answer, and the versions list where it names the file. The defaults are shared
 * (packages/shared/src/simplesheets.ts), so the web's fallback is the same constant served by
 * GET /documents/simplesheets/lines.
 */
import { SIMPLESHEET_LINES_DEFAULT, type SimplesheetLines } from "@simplesurface/shared";
import { defineTable } from "../moe-content/store.js";

export const simplesheetWebLines: () => SimplesheetLines = defineTable("copy:simplesheet.WEB", {
  ...SIMPLESHEET_LINES_DEFAULT,
});
