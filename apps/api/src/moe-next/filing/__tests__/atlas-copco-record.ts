/**
 * The record of staging thread 8fbc4efa-3f89-4d0a-a973-be7433c75ded (12 Nov), trimmed to what the tests read: the
 * pages of Atlas Copco's 2024 annual report (session source s9, as Moe stored it) that hold the figures the filings cut,
 * the seq-15 answer as it was saved before its run summary, its calculations as the summary kept them, and the
 * analyst's messages. Offsets differ from the stored page (it is cut to these pages); the words are as stored.
 */
import type { Figure } from "@simplesurface/shared/figures";

/** Pages 3, 4, 16, 17, 21 and 25 of the report, as Moe stored them. */
export const S9_PAGES =
  "d operating profit   38 741   38 217   30 065   24 246   19 998\n– in\n\nPage 3:  % of revenues   21.9   22.1   21.3   21.9   20.0\nProfit before tax   37 800   36 442   30 044   23 410   18 825\n– in % of revenues   21.4   21.1   21.3   21.1   18.9\nProfit for the year   29 794   28 052   23 482   18 134   14 783\nBasic earnings per share, SEK   6.11   5.76   4.82   3.72 ²   3.04 ²\nDiluted earnings per share, SEK   6.10   5.75   4.81   3.71 ²   3.04 ²\n¹ Operating profit excluding amortization of intangibles related to acquisitions.\n² Adjusted for share split.\nOperating\nmargin:\n21.6% (21.5)\nOperating cash flow:\nMSEK 30 981\n(23 192)\nRevenues:\nMSEK 17" +
  "\n\n" +
  "trial compressors, gas and process compres\nsors and expanders, air and gas treatment equipment, air management\nsystems, and service through a global network.\nOrders received: MSEK 79 976\nRevenues: MSEK 78 259\nOperating margin: 25.2%\nVacuum\nTechnique\nPage 23\nThe Vacuum Technique business area provides vacuum products,\nexhaust management systems, valves and related products, and\nservice through a global network.\nOrders received: MSEK 36 629\nRevenues: MSEK 40 441\nOperating margin: 21.1%\nRevenues by region\nRevenues by region\nOrders received by customer category\nOrders received by customer category\nPower\nTechnique\nPage 29\nThe Power Technique business area provides portable air and power,\nindustrial and portable flow solutions through products such as mobile\ncompressors, generators, energy storage systems, dewatering and\nindustrial \n\nPage 4: pumps, along with a number of complementary products. It also\noffers specialty rental and provides service through a global network.\nOrders received: MSEK 27 866\nRevenues: MSEK 29 622\nOperating margin: 18.5%\nRevenues by region, Group\nAsia/Oceania, 36%   North\nAmerica, 27%\nAfrica/\nMiddle East, 5%\nEurope, 28%\nSouth\nAmerica, 4%\nShare of revenues, Group\nEquipment, 63%  Service, 37%\nOrders received by customer category, Group\nOther, 12%   General manu-\nfacturing, 21%\nConstruction, 10%\nService, 8%\nProcess industry, 23%\nElectronics, 16%\nAutomotive, 10%\nShare of revenues\nService, 43%   Equipment, 57%\nSh" +
  "\n\n" +
  "%   –2   –2   –1   –1   –1   –1   –1   –1\nOrganic *, %   +2   +5   +2   –6   –5   +5   –6   +2\nTotal, %   +1   +4   +3   –6   –6   +4   +3   +10\n2024, MSEK   79 976   78 259   36 62\n\nPage 16: 9   40 441   27 656   29 522   27 866   29 622\n* Volume, price and mix.\ndecreased 2% to MSEK 6 066 (6 183), including items affecting\ncomparability of MSEK –174 related to restructuring costs. The\noperating margin was 20.5% (21.7). The adjusted operating margin\nwas 21.1% (21.7), negatively affected by an unfavorable sales mix\nand dilution from acquisitions.\nThe operating profit for the Power Technique business area\nincreased 6% to a record MSEK 5 488 (5 191), corresponding to a\nmargin of 18.5% (19.3). The lower margin was primarily due to\nnegative effects from volume and dilution from acquisitions.\nCurrency had no material effect on the operating margin.\nNet costs for common Group items and eliminations were\nMSEK –1 645 (–2 378 ). The decrease was " +
  "\n\n" +
  "%   Return on capital employed, %   Investments in tangible fixed assets ¹\nMSEK   2024   2023   2024   2023   2024   2023   2024   2023   2024   2023\nCompressor Technique   78 259   75 552   19 716   18 488   25.2   24.5   85   85   1 760   1 091\nVacuum Technique   40 441   42 812   8 541   9 607   21.1   22.4   20   22   1 358   1 742\nIndustrial Technique   29 522   28 453   6 066   6 183   20.5   21.7   21   21   604   738\nPower Technique   29 622   26 899   5 488   5 191   18.5   19.3   18   22   2 940   2 089\nCommon Group functions/eliminations   –1 073   –1 052   –1 645   –2 378   102   143\nTotal Group   176 771   172 664   38 166   37 0" +
  "\n\n" +
  "ementing and following up\non strategies and objectives to achieve sustainable, profitable growth.\nKey figures, MSEK   2024   2023   Change, %\nOrders received   79 976   79 492   1%\nRevenues   78 259   75 552   4%\nEBITA*   20 302   19 073\n– as a percentage of revenues   25.9   25.2\nOperating profit   19 716   18 488   7%\nOperating margin, %   25.2   24.5\nReturn on capital employed, %   85   85\nInvestments   1 760   1 091\nAverage number of employ\n\nPage 21: ees   22 956   21 638\n* Operating profit excluding amortization of intangibles related to acquisitions.\nKey figures, MSEK   2024   2023   Change, %\nOrders received   36 629   35 723   3%\nRevenues   40 441   42 812   –6%\nEBITA*   9 316   10 327\n– as a percentage of revenues   23.0   24.1\nOperating profit   8 541   9 607   –11%\nOperating margin, %   21.1   22.4\nReturn on capital employed, %   20   22\nInvestments   1 358   1 742\nAverage number of employees   12 801   12 620\n* Operating profit excluding amortization of intangibles related to acquisitions.\nKey figures, MSEK   2024   2023   Change, %\nOrders received   27 656   29 497   –6%\nRevenues   29 522   28 453   4%\nEBITA*   6 574   6 730\n– as a percentage of revenues   22.3   23.7\nOperating profit   6 066   6 183   –2%\nOperating margin, %   20.5   21.7\nReturn on capital employed, %   21   21\nInvestments   604   738\nAverage number of employees   10 196   9 746\n* Operating profit excluding amortization of intangibles related to acquisitions.\nKey figures, MSEK   2024   2023   Change, %\nOrders received   27 866   26 940   3%\nRevenues   29 622   26 899   10%\nEBITA*   5 943   5 490\n– as a percentage of revenues   20.1   20.4\nOpe\n\nPage 21: rating profit   5 488   5 191   6%\nOperating margin, %   18.5   19.3\nReturn on capital employed, %   18   22\nInvestments   2 940   2 089\nAverage number of employees   7 338   6 242\n* Operat" +
  "\n\n" +
  "\n• Anhui NOY Technologies Co. Ltd., a Chinese\nhelium leak detector manufacturer.\n• ESA Service S.r.l, an Italian company designing\nand manufacturing leak detection and gas\nrecovery\n\nPage 25:  systems.\nFor more information see page 110 or at\nwww.atlascopcogroup.com.\nRevenues, profits and returns\nRevenues decreased 6% to MSEK 40 441 (42 812),\ncorresponding to a 6% organic decline. The oper\nating profit decreased 11% to MSEK 8 541 (9 607),\ncorresponding to a margin of 21.1% (22.4). Items\naffecting comparability amounted to MSEK –4,\nwhereof MSEK –226 related to restructuring\ncosts, and MSEK +222, related to a representa\ntions and warranties insur";

/** The analyst's messages, by sequence number. */
export const ASKED = {
  "1": "Using Atlas Copco's 2024 annual report, what was Compressor Technique's revenue in 2024, its organic growth, and its operating margin? Cite the pages.",
  "5": "Build me an Excel revenue model for Compressor Technique 2024–2029 with my 6% annual growth.",
  "8": "Put a short cited brief on Atlas Copco's vacuum pumps business (Vacuum Technique: 2024 revenue, operating margin, main end markets and growth drivers) into the simpledoc.",
  "11": 'In the simpledoc\'s Vacuum Technique section, rewrite the Growth drivers paragraph that starts "The report identifies investments" to be about half as long. Keep every cited point.',
  "14": "Make a table of Compressor Technique revenue for 2024–2029, starting from the reported 2024 figure and growing 6% a year, and put it into the simpledoc.",
  "17": "put a short summary of this in a new simpledoc",
  "20": "What were Atlas Copco Power Technique's 2024 revenue, organic growth and operating margin? Put a short cited brief in a new simpledoc.",
  "23": "Which simpledocs and files does this chat have, and what's in each?",
} as Record<string, string>;

/** Seq 15, Moe's answer, as saved when the filing read it: no run summary yet. */
export const SEQ15_SEGMENTS = [
  {
    text: "| Year | Status | Revenue (MSEK) | Source |\n| --- | --- | ---: | --- |\n| 2024 | Reported | 78,259 | [1] |\n| 2025 | Forecast | 82,954.5 |  |\n| 2026 | Forecast | 87,931.8 |  |\n| 2027 | Forecast | 93,207.7 |  |\n| 2028 | Forecast | 98,800.2 |  |\n| 2029 | Forecast | 104,728.2 |  |\n",
    type: "text",
  },
  {
    type: "cite",
    claim: "| 2024 | Reported | 78,259 |",
    label: "grounded",
    passages: [
      {
        excerpt:
          "Share of revenues Compressor Technique Page 20 Orders received: MSEK 79 976 Revenues: MSEK 78 259 Operating margin: 25.2% Service, 43% Equipment, 57% Asia/Oceania, 31% North America, 26% This is Atlas Copco Group The year in review Financials Other information ... | --- | --- | --- | --- | --- | --- | | Service, 13% | | | | | | ... | | | | | | | | Process industry, 28% | | | | |",
        sourceId: "s9",
      },
    ],
    sourceIds: ["s9"],
    toolUseId: "cite-6fce7082-340b-4f62-8dca-b170200cd060-1",
  },
  {
    text: "\n\nForecasts apply your **6% annual growth assumption**, compounded from reported revenue. Calculations use unrounded values; forecasts are displayed to one decimal place.\n\nThe table has **not been added to the simpledoc**.",
    type: "text",
  },
];

/** What seq 15's run summary kept of its calculations (saved after the filing). */
export const SEQ15_CALCS = [
  "82,954.5 MSEK",
  "87,931.8 MSEK",
  "93,207.7 MSEK",
  "98,800.2 MSEK",
  "104,728.2 MSEK",
];
export const SEQ15_CALC_RECORDS = [
  {
    at: 0,
    id: "t15.C1",
    end: 0,
    how: "calculate",
    raw: "82,954.5",
    unit: null,
    hints: {
      heading: "Compressor Technique revenue 2025",
    },
    scale: 1,
    shown: 82954.5,
    value: 82954.5,
    period: null,
    derived: {
      operands: ["S2@7305"],
      expression: "78259 * 1.06",
    },
    measure: {
      unit: null,
      scale: null,
      percent: false,
      currency: null,
    },
    sentence: "78259 * 1.06 = 82,954.5 MSEK",
    sourceId: "t15.C1",
    qualifier: null,
    tolerance: 0.05,
    qualifierText: null,
  },
  {
    at: 0,
    id: "t15.C2",
    end: 0,
    how: "calculate",
    raw: "87,931.8",
    unit: null,
    hints: {
      heading: "Compressor Technique revenue 2026",
    },
    scale: 1,
    shown: 87931.8,
    value: 87931.8,
    period: null,
    derived: {
      operands: ["S2@7305", "S2@24921"],
      expression: "78259 * 1.06^2",
    },
    measure: {
      unit: null,
      scale: null,
      percent: false,
      currency: null,
    },
    sentence: "78259 * 1.06^2 = 87,931.8 MSEK",
    sourceId: "t15.C2",
    qualifier: null,
    tolerance: 0.05,
    qualifierText: null,
  },
  {
    at: 0,
    id: "t15.C3",
    end: 0,
    how: "calculate",
    raw: "93,207.7",
    unit: null,
    hints: {
      heading: "Compressor Technique revenue 2027",
    },
    scale: 1,
    shown: 93207.7,
    value: 93207.7,
    period: null,
    derived: {
      operands: ["S2@7305", "S2@75034"],
      expression: "78259 * 1.06^3",
    },
    measure: {
      unit: null,
      scale: null,
      percent: false,
      currency: null,
    },
    sentence: "78259 * 1.06^3 = 93,207.7 MSEK",
    sourceId: "t15.C3",
    qualifier: null,
    tolerance: 0.05,
    qualifierText: null,
  },
  {
    at: 0,
    id: "t15.C4",
    end: 0,
    how: "calculate",
    raw: "98,800.2",
    unit: null,
    hints: {
      heading: "Compressor Technique revenue 2028",
    },
    scale: 1,
    shown: 98800.2,
    value: 98800.2,
    period: null,
    derived: {
      operands: ["S2@7305", "S2@5734"],
      expression: "78259 * 1.06^4",
    },
    measure: {
      unit: null,
      scale: null,
      percent: false,
      currency: null,
    },
    sentence: "78259 * 1.06^4 = 98,800.2 MSEK",
    sourceId: "t15.C4",
    qualifier: null,
    tolerance: 0.05,
    qualifierText: null,
  },
  {
    at: 0,
    id: "t15.C5",
    end: 0,
    how: "calculate",
    raw: "104,728.2",
    unit: null,
    hints: {
      heading: "Compressor Technique revenue 2029",
    },
    scale: 1,
    shown: 104728.2,
    value: 104728.2,
    period: null,
    derived: {
      operands: ["S2@7305", "S2@69409"],
      expression: "78259 * 1.06^5",
    },
    measure: {
      unit: null,
      scale: null,
      percent: false,
      currency: null,
    },
    sentence: "78259 * 1.06^5 = 104,728.2 MSEK",
    sourceId: "t15.C5",
    qualifier: null,
    tolerance: 0.05,
    qualifierText: null,
  },
] as unknown as Figure[];

/** The filing writer's reply for round d63a9b99 (its markdown), before the figure check. */
export const D63_WRITER_MD =
  "The revenue forecast below applies your **6% annual growth assumption**, compounded from reported 2024 Compressor Technique revenue of MSEK 78,259.[1] Calculations use unrounded values; forecasts are displayed to one decimal place. The forecasts are assumption-based, not figures reported by Atlas Copco.\n\n| Year | Status | Revenue (MSEK) | Basis |\n| --- | --- | ---: | --- |\n| 2024 | Reported | 78,259 | Annual report [1] |\n| 2025 | Forecast | 82,954.5 | Your growth assumption; reported baseline [1] |\n| 2026 | Forecast | 87,931.8 | Your growth assumption; reported baseline [1] |\n| 2027 | Forecast | 93,207.7 | Your growth assumption; reported baseline [1] |\n| 2028 | Forecast | 98,800.2 | Your growth assumption; reported baseline [1] |\n| 2029 | Forecast | 104,728.2 | Your growth assumption; reported baseline [1] |";

/** Round cc21a2f5: the content Moe put into a new simpledoc (put_in_report content). */
export const POWER_CONTENT =
  "## Power Technique: 2024 results\n\nAtlas Copco’s Power Technique business area recorded **2024 revenue of MSEK 29 622**, with **organic revenue growth of 2%**, according to the annual report’s business-area sales bridge (PDF p. 16). Organic growth is defined as volume, price and mix [S2.5, S2.6].\n\nIts **operating margin was 18.5%**, compared with 19.3% in 2023. The report attributes the lower margin primarily to negative volume effects and dilution from acquisitions (PDF p. 16) [S2.6].";

/** Round cd01b858: the Vacuum Technique brief Moe put into the simpledoc. */
export const VACUUM_CONTENT =
  "## Vacuum Technique: 2024 results and growth drivers\n\nAtlas Copco’s Vacuum Technique business supplies vacuum pumps, abatement systems and related services to semiconductor, industrial and scientific customers (2024 Annual Report, printed p. 24; PDF p. 26) [S2.12, S2.13].\n\n| Metric | 2024 result | Annual report page |\n| --- | --- | --- |\n| Revenue (MSEK) | 40 441 | Printed p. 23; PDF p. 25 [S2.10] |\n| Operating margin (%) | 21.1% | Printed p. 23; PDF p. 25 [S2.10] |\n| Organic revenue growth (%) | –6% | Printed p. 23; PDF p. 25 [S2.10] |\n\n**Main end markets.** Semiconductor and flat-panel manufacturing are major applications, alongside industrial and scientific vacuum uses including glass and optical coatings, life-science instruments, pharmaceuticals, lithium-ion batteries, and food processing and packaging (printed p. 24; PDF p. 26) [S2.12]. Electronics accounted for 63% of orders received by customer category, process industry 25%, general manufacturing 10% and other customers 2%; these are order shares, not revenue shares (printed p. 24; PDF p. 26) [S2.15].\n\n**Growth drivers.** The report identifies investments in semiconductor, battery, flat-panel display and solar manufacturing; industrial production; increasing vacuum requirements in new processes; demand for energy-efficient pumps; and customers’ equipment utilization as demand drivers (printed p. 24; PDF p. 26) [S2.13]. Stricter emissions standards support abatement demand, while digitally supported services address customers’ need for greater process uptime; the strategy also targets servicing more of the installed equipment base (printed p. 24; PDF p. 26) [S2.13, S2.14].\n\n**Near-term context.** Overall demand was essentially unchanged in 2024: semiconductor and flat-panel equipment orders increased and service orders grew, but industrial and scientific equipment orders decreased (printed p. 23; PDF p. 25) [S2.7].";
