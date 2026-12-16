// The long-PDF fixture of the Moe bench (EXPECTATIONS item 28): a 169-page annual report of an invented company, made
// by code with no model. Ordinary prose on every page, a contents page that lists "Segment note ... 124" (so a citation
// that lands there is plainly wrong), and four planted facts with distinct figures:
//
//   page  12   employees at year end        8,412
//   page  87   goodwill                      1,264 million
//   page 124   segment revenue               Industrial 4,210, Consumer 2,875, Services 1,390; total 8,475 million
//   page 160   auditor fees                  3.7 million (audit 2.9, other services 0.8)
//
// Deterministic: the same bytes every run (dates and producer fixed), so the committed copy can be checked against it.
//
// Run:  pnpm --filter @simplesurface/api exec tsx src/evals/bench/fixtures/make-long-report.ts
//       writes long-report-169.pdf beside this file.
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

export const LONG_REPORT_PAGES = 169;
export const LONG_REPORT_FILE = "long-report-169.pdf";

/** The facts planted in the report, by page: what a question about them must find, and cite at that page. */
export const PLANTED = {
  employees: { page: 12, figure: "8,412" },
  goodwill: { page: 87, figure: "1,264" },
  segments: { page: 124, figures: ["4,210", "2,875", "1,390", "8,475"] },
  auditorFees: { page: 160, figure: "3.7", audit: "2.9", other: "0.8" },
} as const;

const COMPANY = "Northfield Industrial Group";
const PAGE = { w: 595, h: 842 };
const MARGIN = 56;
const SIZE = 10;
const LEADING = 14;

/** A fixed pool of ordinary sentences; a page takes a stride of them. No figure here is a planted one. */
const SENTENCES = [
  "The Board reviewed the Group's strategy at each of its scheduled meetings during the year.",
  "Management continued to invest in the plants that supply the largest customers.",
  "Demand was steady in most regions, with the strongest orders coming from the second half.",
  "The Group maintains a prudent approach to funding and keeps committed facilities in place.",
  "Raw material costs eased gradually, which helped margins in the Industrial division.",
  "Our teams worked closely with customers to shorten delivery times without cutting quality.",
  "The Audit Committee met regularly with the external auditors and the head of internal audit.",
  "Safety remains the first measure of how well a site is run, ahead of output and cost.",
  "The Consumer division widened its range and refreshed packaging in several markets.",
  "Services grew its contracted base and renewed most of its long-standing agreements.",
  "Capital spending was directed to maintenance, energy savings and a small number of expansions.",
  "The Group reports in line with the accounting standards that apply to listed companies.",
  "Risks are reviewed twice a year and the most important are discussed with the full Board.",
  "Suppliers are assessed on delivery, quality and the way they treat their own people.",
  "A number of small acquisitions were considered, and one was completed after careful review.",
  "The pension schemes were valued during the year and the funding position was broadly stable.",
  "Foreign exchange movements had a modest effect on reported results for the year.",
  "The remuneration policy links a share of pay to long-term results and to safety performance.",
  "Customers value reliable supply, and the Group's service levels stayed high throughout.",
  "The sustainability programme set out clear goals for energy use, waste and water.",
  "Inventory levels were managed down in the autumn as lead times returned to normal.",
  "The tax charge reflects the mix of profits across the countries where the Group operates.",
  "Digital tools helped planners match production to orders with fewer last-minute changes.",
  "The Group's culture rests on straightforward dealing with colleagues, customers and suppliers.",
];

/** A page's body paragraphs: a stride of the pool, varied by page so no two pages repeat a paragraph. */
function proseFor(page: number): string[] {
  const n = SENTENCES.length;
  const paragraph = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => SENTENCES[(start + i * 5) % n]!).join(" ");
  // A small number that changes by page ("on 7 occasions"), never one of the planted figures.
  const k = 3 + (page % 9);
  return [
    paragraph(page * 3, 4),
    `During the year the committee responsible for this area met on ${k} occasions, and the Board received a written update after each meeting.`,
    paragraph(page * 7 + 2, 3),
    paragraph(page * 11 + 5, 4),
  ];
}

/** Where each contents entry sits. "Segment note" is on 124; the planted pages are named by their topics. */
const CONTENTS: [string, number][] = [
  ["Chair's statement", 3],
  ["Chief Executive's review", 5],
  ["Our people", 12],
  ["Strategy and business model", 18],
  ["Industrial division", 30],
  ["Consumer division", 44],
  ["Services division", 58],
  ["Financial review", 70],
  ["Notes: intangible assets and goodwill", 87],
  ["Corporate governance", 98],
  ["Directors' remuneration report", 110],
  ["Segment note", 124],
  ["Notes: financial instruments", 136],
  ["Independent auditor's report", 146],
  ["Notes: auditor's remuneration", 160],
  ["Five-year summary", 165],
  ["Shareholder information", 168],
];

/** The fixed page the planted facts sit on, with the paragraph that states them. */
function plantedFor(page: number): { heading: string; lines: string[] } | null {
  switch (page) {
    case PLANTED.employees.page:
      return {
        heading: "Our people",
        lines: [
          `At 31 December 2025 the Group employed ${PLANTED.employees.figure} people across its three divisions, including part-time colleagues counted as full-time equivalents.`,
          "Colleagues are the Group's most important asset, and retention improved again in the year.",
        ],
      };
    case PLANTED.goodwill.page:
      return {
        heading: "Note 14: Intangible assets and goodwill",
        lines: [
          `Goodwill at the year end was ${PLANTED.goodwill.figure} million. It is tested for impairment each year and no impairment was recognised.`,
          "The recoverable amounts were based on value in use, using cash flow forecasts approved by the Board.",
        ],
      };
    case PLANTED.segments.page:
      return {
        heading: "Note 22: Segment note",
        lines: [
          "The Group reports three operating segments. Segment revenue for the year was as follows:",
          `Industrial ${PLANTED.segments.figures[0]} million.`,
          `Consumer ${PLANTED.segments.figures[1]} million.`,
          `Services ${PLANTED.segments.figures[2]} million.`,
          `Total segment revenue ${PLANTED.segments.figures[3]} million.`,
        ],
      };
    case PLANTED.auditorFees.page:
      return {
        heading: "Note 31: Auditor's remuneration",
        lines: [
          `Fees paid to the Group's auditors totalled ${PLANTED.auditorFees.figure} million for the year, of which ${PLANTED.auditorFees.audit} million was for the audit and ${PLANTED.auditorFees.other} million for other services.`,
          "The Audit Committee reviews the non-audit fees to protect the auditors' independence.",
        ],
      };
    default:
      return null;
  }
}

/** The words of a line broken to fit the page width. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width) line = next;
    else {
      if (line) out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  return out;
}

/** The report as PDF bytes: 169 pages, the same every time. */
export async function makeLongReport(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${COMPANY} Annual Report 2025`);
  doc.setProducer("simplesurface bench fixture");
  doc.setCreator("simplesurface bench fixture");
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = PAGE.w - 2 * MARGIN;

  for (let n = 1; n <= LONG_REPORT_PAGES; n++) {
    const page = doc.addPage([PAGE.w, PAGE.h]);
    let y = PAGE.h - MARGIN;
    const put = (text: string, f: PDFFont, size: number, gap = LEADING) => {
      for (const line of wrap(text, f, size, width)) {
        page.drawText(line, { x: MARGIN, y, size, font: f, color: rgb(0.1, 0.1, 0.1) });
        y -= gap;
      }
    };

    if (n === 1) {
      y -= 200;
      put(COMPANY, bold, 28, 36);
      put("Annual Report 2025", font, 18, 28);
      y -= 24;
      put("Strategic report, governance, financial statements and notes.", font, SIZE);
    } else if (n === 2) {
      put("Contents", bold, 16, 26);
      for (const [title, at] of CONTENTS) put(`${title} ... ${at}`, font, 11, 20);
    } else {
      const planted = plantedFor(n);
      const entry = [...CONTENTS].reverse().find(([, at]) => at <= n);
      put(planted?.heading ?? entry?.[0] ?? "Report", bold, 13, 22);
      y -= 4;
      if (planted) for (const line of planted.lines) put(line, font, SIZE + 1, LEADING + 3);
      y -= 6;
      for (const paragraph of proseFor(n)) {
        put(paragraph, font, SIZE);
        y -= 6;
      }
      // The page number, small, at the foot.
      page.drawText(String(n), { x: PAGE.w / 2 - 6, y: 30, size: 9, font });
    }
  }
  return doc.save({ useObjectStreams: false });
}

// Run directly: write the file beside this one.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void makeLongReport().then((bytes) => {
    const target = fileURLToPath(new URL(`./${LONG_REPORT_FILE}`, import.meta.url));
    writeFileSync(target, bytes);
    console.log(`${LONG_REPORT_FILE}: ${LONG_REPORT_PAGES} pages, ${bytes.length} bytes`);
  });
}
