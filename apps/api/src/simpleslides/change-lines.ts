/**
 * The words the analyst reads when a simpleslides deck is changed after it was made: move, delete, duplicate, restore
 * (phase 0), words typed by hand and the editor's own words (phase 1); phase 2 adds Moe's change lines to the same
 * table. Bench copy: code fills the placeholders and writes no words of its own. The defaults are shared
 * (SLIDES_CHANGE_LINES_DEFAULT), so the web's fallback is the same constant the API serves. Who holds the check-out is
 * said in copy:collab.LINES (`holder`), as for every file.
 */
import { SLIDES_CHANGE_LINES_DEFAULT, type SimpleSlidesLines } from "@simplesurface/shared";
import { defineTable } from "../moe-content/store.js";

export const changeLines: () => SimpleSlidesLines = defineTable("copy:slides.CHANGE_LINES", {
  ...SLIDES_CHANGE_LINES_DEFAULT,
});
