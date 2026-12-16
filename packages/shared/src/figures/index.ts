/**
 * The figure record and everything that reads, compares and looks up figures. Shared by the API and the web app;
 * pure. `moe-next/numbers.ts` in the API re-exports this module's reader, so its import sites do not change.
 */
export * from "./types.js";
export * from "./read.js";
export * from "./extract.js";
export * from "./context.js";
export * from "./compare.js";
export * from "./ratio.js";
// F2 (18 Nov): the Bench tables the reader reads (number styles, the one unit table), and the API's hook for them.
export * from "./bench-tables.js";
export * from "./styles.js";
export * from "./units.js";
