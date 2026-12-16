/**
 * The sheets engine's switch (simplesheets phase 0, study 17 Nov 2026), apart from its users so the file maker
 * (file-maker/sheets.ts) and Moe's reader (moe-next/readers/data.ts) read the same one without importing each other.
 */
import { defineNumber } from "../moe-content/store.js";

/**
 * 1 (the default): every workbook Moe delivers carries the engine's computed values, and Moe's reader computes the
 * values a workbook lacks. 0: workbooks are delivered and read as saved, as before phase 0 (the reader's note still
 * counts openpyxl's empty results as missing). Ties are written by code either way (the skill no longer asks the model
 * to write them).
 */
const engineValuesSetting = defineNumber("setting:sheets.engine_values", 1);
export const engineValuesOn = (): boolean => engineValuesSetting() === 1;

/**
 * Phase 1: "Build a working model" makes a simplesheet (the declared inputs, the Sources sheet with a live link per
 * input, the pre-delivery checks and the values review, Moe's sheet tools after). 0 (the default): today's .xlsx path,
 * phase 0 included, exactly as before. Read once when a chat's spreadsheet job starts.
 */
const simplesheetsSetting = defineNumber("setting:sheets.simplesheets", 0);
export const simplesheetsOn = (): boolean => simplesheetsSetting() === 1;

/**
 * 1 (the default): every workbook Moe delivers goes through the delivery pass (packages/sheets-engine polish.ts): the
 * header row styled, frozen and printed on each page, numbers in consistent formats, inputs blue and formulas black,
 * totals rows styled, columns fitted, fit to one page wide, the first sheet opening at A1. Figures and formulas never
 * change. 0: the file goes out as the script wrote it (and the engine stamped it).
 */
const polishSetting = defineNumber("setting:sheets.polish", 1);
export const polishOn = (): boolean => polishSetting() === 1;
