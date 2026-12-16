/**
 * The record of the staging walk on 12 Nov after #1114, trimmed to what the tests read (moe_run_steps and
 * moe_messages, as stored):
 *   - thread a44793f8 (workspace 36110bf3, the Atlas Copco 2024 annual report): step 1 (round f928a914, filing
 *     f3031f88), step 2 (round e241579c, its first answer and the correction), step 3 (round f3706862, filing 92eba4ad);
 *   - thread b2d44779 (workspace 956318b6, UK heat pumps): B3 (round 8afbad05, filing d58183f5).
 */
import { REPORT_URL } from "./filing-walk-record.js";

export { REPORT_URL };

/** The uploaded copy of the annual report (documents fd488bfd, uploaded 13:40:14 between steps 2 and 3). */
export const UPLOAD_URL = "document://22222222-2222-4222-8222-222222222222";
export const UPLOAD_TITLE =
  "20250320-annual-report-2024-incl-sustainability-report-and-corporate-governance-report-copy-of-the-official-ESEF-format.pdf";

/** The simpledoc both threads' Atlas steps read and filed into (documents 5926dab6). */
export const ATLAS_DOC = "document://5926dab6-030b-4a62-9ad1-07d994f70520";

/** Step 1's ask (moe_messages seq 1). */
export const STEP1_ASK =
  "Make a table of Compressor Technique revenue for 2024–2029, starting from the reported 2024 figure and growing 6% a year, and put it into the simpledoc.";

/** Part 1 of the simpledoc as step 1 read it (round f928a914, seq 10, passage F1.2): a junk part left by an earlier walk. */
export const STEP1_DOC_MD = [
  "## Compressor Technique: 2024 results",
  "",
  `Atlas Copco’s 2024 Annual Report reports the following results for Compressor Technique. [[1]](${REPORT_URL})`,
  "",
  `The revenue forecast below applies your **6% annual growth assumption**, compounded from reported 2024 Compressor Technique revenue of MSEK 78,259. [[1]](${REPORT_URL})`,
  "",
  "## Vacuum Technique: 2024 results and growth drivers",
  "",
  `Organic order growth was 2%, with structural changes contributing +2% and currency effects −1%. [[1]](${REPORT_URL})`,
].join("\n");

/** Step 1's put_in_report content (round f928a914, seq 14), its marker for the simpledoc's passage as Moe wrote it. */
export const STEP1_CONTENT =
  "## Compressor Technique revenue: 2024–2029\n\nReported revenue starts at MSEK 78,259 in 2024 [S1.1]. Forecasts apply your assumption of 6% annual compound growth; they are not Atlas Copco guidance.\n\n| Year | Status | Revenue (MSEK) | Source |\n| --- | --- | ---: | --- |\n| 2024 | Reported | 78,259 | [S1.1] |\n| 2025 | Forecast | 82,954.5 | |\n| 2026 | Forecast | 87,931.8 | |\n| 2027 | Forecast | 93,207.7 | |\n| 2028 | Forecast | 98,800.2 | |\n| 2029 | Forecast | 104,728.2 | |\n\nMSEK means millions of Swedish kronor.";

/** The writer's user message in filing f3031f88 (seq 3): the line that sent the rate away. */
export const STEP1_ALREADY_THEN =
  'ALREADY IN THE REPORT (do not state these figures again: point to the part that has them, e.g. "as part 3 shows")\n- 6%: 1 · Compressor Technique: 2024 results';

/** The filed part (filing.parts, seq 5): the rate reworded away, a junk part pointed to by number. */
export const STEP1_FILED_THEN =
  "The forecasts below apply your annual compound growth assumption, as part 1 shows; they are not Atlas Copco guidance.";

/** Step 2's ask (moe_messages seq 5, 13:39:14 UTC). */
export const STEP2_ASK = "What does the annual report say about Vacuum Technique orders in 2024?";

/**
 * Passage F1.4 of step 2's read of the simpledoc (round e241579c, seq 10): what the first answer cited as "the
 * annual-report evidence recorded in your simpledoc". It cites the annual report.
 */
export const STEP2_F1_4 =
  `Section: Vacuum Technique: 2024 results and growth drivers: Atlas Copco’s Vacuum Technique business supplies vacuum pumps, abatement systems and related services to semiconductor, industrial and scientific customers (2024 Annual Report, printed p. 24; PDF p. 26).[[1]](${REPORT_URL})\n` +
  "| Metric | 2024 result | Annual report page | Source |\n| --- | --- | --- | --- |\n| Revenue (MSEK) | 40 441 | Printed p. 23; PDF p. 25 | [1] |\n| Operating margin (%) | 21.1% | Printed p. 23; PDF p. 25 | [1] |\n" +
  `Organic order growth was 2%, with structural changes contributing +2% and currency effects −1% (printed p. 23; PDF p. 25).[[1]](${REPORT_URL})`;

/** Step 2's first answer (round e241579c, seq 22): shown at 13:39:34 at 5¢, replaced at 13:40:13 at 10¢. */
export const STEP2_FIRST_ANSWER =
  "**Vacuum Technique’s organic order growth was 2% in 2024**, with structural changes contributing +2% and currency effects −1%, according to the annual-report evidence recorded in your simpledoc [F1.4].";

/** Step 2's correction (seq 36): the answer that replaced the first, read from the report itself. */
export const STEP2_CORRECTED =
  "**Vacuum Technique’s orders received rose 3% to MSEK 36,629 in 2024**, from MSEK 35,723 in 2023. Organic order growth was **2%**, with structural changes contributing +2% and currency effects −1% [S2.4].\n\nThese findings are now verified directly against the annual report, including the absolute order value missing from my earlier answer.";

/** Heat pumps, B3's ask (moe_messages seq 7) and its put_in_report content (round 8afbad05, seq 9), verbatim. */
export const B3_ASK = "now put a short summary of it in a new part called Key numbers";
export const B3_CONTENT =
  "## Key numbers\n\n- **2025 installations:** over 60,000 MCS-certified heat pumps, the most ever for a single year [S2.1]; DESNZ records 51,886 retrofit installations, up 7% on 2024 [S1.1].\n- **2024 installations:** 58,176 MCS-certified, a record at the time [S3.1]; 48,677 on the DESNZ retrofit measure [S1.1].\n- **2028 target:** at least 600,000 heat pump installations a year, set out in the Heat and Buildings Strategy 2021 [S4.1, S5.1].\n- **Gap:** 2025's 51,886 retrofit installs are 8.65% of the 600,000 target; the 60,000 MCS figure is 10% of it — roughly a tenth of the pace needed by 2028.";
/** What B3's filing left out (put_in_report line: "I left out 1 sentence: its figure had no source."). */
export const B3_LEFT_OUT_THEN =
  "**Gap:** 2025's 51,886 retrofit installs are 8.65% of the 600,000 target";

/**
 * The pages B3's markers cite, in the words B2's filed part gives them (filing.parts of 3f50d9f2): MCS, DESNZ, the
 * pv magazine count and the target.
 */
export const B3_SOURCES = [
  {
    url: "https://www.renewableenergymagazine.com/miscellaneous/uk-heat-pump-deployment-statistics-for-2025-20260312",
    text: "DESNZ's \"heat pump deployment\" statistics, which cover retrofit only, put 2025 at 51,886, a 7% increase on 2024's 48,677.",
  },
  {
    url: "https://mcscertified.com/uk-homes-installing-a-small-scale-renewable-every-90-seconds/",
    text: "MCS-certified installations passed over 60,000 in 2025, the most ever for a single year.",
  },
  {
    url: "https://www.pv-magazine.com/2025/04/23/record-quarter-for-uk-heat-pump-installations-as-subsidies-drive-growth/",
    text: "MCS recorded a total of 58,176 heat pump installations in 2024, a new annual record.",
  },
  {
    url: "https://link.springer.com/article/10.1007/s43979-024-00084-w",
    text: "The government's target is at least 600,000 heat pump installations a year by 2028.",
  },
  {
    url: "https://doi.org/10.15128/r2jd472w527",
    text: "The Heat and Buildings Strategy 2021 sets a target of 600,000 heat pump installations per year by 2028.",
  },
] as const;
