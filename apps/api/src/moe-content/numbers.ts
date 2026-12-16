/**
 * F2 (18 Nov): the shared number reader's Bench tables. The defaults are shared (packages/shared/src/figures/styles.ts,
 * units.ts), so the web and the API start from the same values; here they become content keys, and their getters are
 * handed to the shared reader, which calls them on every read (so a request's drafts and its pinned version apply).
 *
 * - rule:numbers.STYLES: how each number style writes its numbers (cue words, group and decimal marks, scale words).
 * - rule:units: the one unit table (every unit a figure is written with, its spellings and kind).
 *
 * Imported by server.ts on boot (and by all-sites.ts for the tests): without it the reader keeps the defaults.
 */
import {
  NUMBER_STYLES_DEFAULT,
  NUMBER_STYLES_KEY,
  UNITS_DEFAULT,
  UNITS_KEY,
  useBenchTable,
  type NumberStyles,
  type UnitTable,
} from "@simplesurface/shared/figures";
import { defineJson } from "./store.js";

/** How each number style writes its numbers (rule:numbers.STYLES). */
const numberStylesKey: () => NumberStyles = defineJson(NUMBER_STYLES_KEY, NUMBER_STYLES_DEFAULT);
/** The one unit table (rule:units). */
const unitsKey: () => UnitTable = defineJson(UNITS_KEY, UNITS_DEFAULT);

useBenchTable(NUMBER_STYLES_KEY, numberStylesKey);
useBenchTable(UNITS_KEY, unitsKey);
