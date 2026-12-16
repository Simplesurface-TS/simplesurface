/**
 * The record of the staging re-walk after #1106 (thread 152cf6dd-1efe-40a1-a6ef-c3913536d5a6, 12 Nov 05:53–05:57
 * UTC), trimmed to what the tests read: the simpledoc 5926dab6 as Moe read it (its parts and the passages with their
 * links), the content Moe put in, and the filing writer's reply, all as stored. The report's own pages are those of
 * atlas-copco-record.ts (the same annual report, stored by the earlier thread).
 */

/** The simpledoc every filing of the thread went into. */
export const SIMPLEDOC = "5926dab6-030b-4a62-9ad1-07d994f70520";
export const SIMPLEDOC_URL = `document://${SIMPLEDOC}`;
export const REPORT_URL =
  "https://www.atlascopcogroup.com/content/dam/atlas-copco/group/documents/investors/financial-publications/english/20250320-annual-report-2024-incl-sustainability-report-and-corporate-governance-report-copy-of-the-official-ESEF-format.pdf";

/** The simpledoc before step 2, as Moe's read showed its parts (round 6ef4ad0c, seq 10): no number in any title. */
export const SIMPLEDOC_MD = [
  "## Compressor Technique: 2024 results",
  "",
  `Atlas Copco’s 2024 Annual Report reports the following results for Compressor Technique. [[1]](${REPORT_URL})`,
  "",
  "## Vacuum Technique: 2024 results and growth drivers",
  "",
  `Atlas Copco’s Vacuum Technique business supplies vacuum pumps, abatement systems and related services to semiconductor, industrial and scientific customers (2024 Annual Report, printed p. 24; PDF p. 26). [[1]](${REPORT_URL})`,
  "",
  "### Main end markets",
  "",
  `Semiconductor and flat-panel manufacturing are major applications. [[1]](${REPORT_URL})`,
  "",
  "### Growth drivers",
  "",
  `Stricter emissions standards support abatement demand. [[1]](${REPORT_URL})`,
  "",
  "### Near-term context",
  "",
  `Overall demand was essentially unchanged in 2024. [[1]](${REPORT_URL})`,
].join("\n");

/** Passage F1.1 of Moe's read of the simpledoc (round 6ef4ad0c, seq 10): what [S1.1] cited in step 2. */
export const SIMPLEDOC_F1_1 =
  `Section: Compressor Technique: 2024 results: Atlas Copco’s 2024 Annual Report reports the following results for Compressor Technique.[[1]](${REPORT_URL})\n` +
  "| Metric | 2024 result | Source |\n| --- | --- | --- |\n| Revenue | MSEK 78,259 | [1] |\n| Operating margin | 25.2% | [1] |\n" +
  `Organic revenue growth could not be verified from the evidence retrieved.[[1]](${REPORT_URL})`;

/** Step 2 (round 6ef4ad0c, seq 38): the content of Moe's put_in_report in the correction round, with its arguments. */
export const STEP2_ARGS = {
  part: "1",
  title: "Compressor Technique revenue, 2024–2029",
  which_simpledoc: "open",
  content:
    "### Compressor Technique revenue, 2024–2029\n\nThe forecast starts from reported 2024 Compressor Technique revenue of MSEK 78,259 [S1.1]. It applies your assumption of 6% annual growth, compounded annually. Forecasts are calculated from the unrounded baseline and displayed to one decimal place; they are not Atlas Copco guidance.\n\n| Year | Status | Revenue (MSEK) | Source / calculation |\n| --- | --- | ---: | --- |\n| 2024 | Reported | 78,259 | [S1.1] |\n| 2025 | Forecast | 82,954.5 | [C1] |\n| 2026 | Forecast | 87,931.8 | [C2] |\n| 2027 | Forecast | 93,207.7 | [C3] |\n| 2028 | Forecast | 98,800.2 | [C4] |\n| 2029 | Forecast | 104,728.2 | [C5] |\n\n**Formula:** Revenue = reported baseline × (1 + annual growth assumption)^(years after baseline).",
};

/** The analyst's step-2 message. */
export const STEP2_ASK =
  "Make a table of Compressor Technique revenue for 2024–2029, starting from the reported 2024 figure and growing 6% a year, and put it into the simpledoc.";

/** Step 4 (round 4a35af2c, seq 24): Moe's second put_in_report of the turn, after the first left a sentence out. */
export const STEP4_CONTENT_ARGS = {
  part: "2",
  content:
    "Vacuum Technique’s orders received rose 3% to MSEK 36,629 in 2024, from MSEK 35,723 in 2023. Organic order growth was 2%, with structural changes contributing +2% and currency effects −1% [S1.7].",
};

/** Step 4, filing 57a25593 (put_in_report "previous"): the filing writer's reply, as stored. */
export const STEP4_WRITER_MD =
  "Vacuum Technique’s orders received rose 3% to MSEK 36,629 in 2024, from MSEK 35,723 in 2023. Organic order growth was 2%, with structural changes contributing +2% and currency effects −1% (printed p. 23; PDF p. 25).[1]\n\nThe report describes overall demand as “essentially unchanged,” with different trends across the business:[1]\n\n- **Semiconductor and flat-panel equipment:** orders increased, driven by Asia and some growth in Europe; North America declined.[1]\n- **Service:** order intake increased in all regions, supported by semiconductor, scientific and general industrial customers.[1]\n- **Industrial and scientific vacuum equipment:** orders decreased, primarily in Asia, with declines also in North America; Europe was unchanged.[1]";

/** What the record left out of each (filing.start leftOut, the filing's own notes). */
export const LEFT_OUT_THEN = {
  step2: "It applies your assumption of 6% annual growth, compounded annually.",
  step4:
    "Vacuum Technique’s orders received rose 3% to MSEK 36,629 in 2024, from MSEK 35,723 in 2023.",
};
