/**
 * The workspace briefing (moe-next/briefing.ts formatBriefing, routes/moe/briefing.ts fileJobLine / openOfferLine) from
 * fixed workspaces: a small one, an empty one, and one big enough to step down every level and be cut. Taken on the code
 * before its words and numbers moved to the store.
 */
import {
  formatBriefing,
  type BriefingInput,
  type ReportFacts,
} from "../../../moe-next/briefing.js";
import { fileJobLine, openOfferLine } from "../../../routes/moe/briefing.js";
import { json } from "./harness.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const report = (parts: number): ReportFacts => ({
  documentId: ID(1),
  title: "India cold chain",
  aim: "Size the market and name who leads it",
  parts: Array.from({ length: parts }, (_, i) => ({
    sid: `s${i}`,
    where: `${i + 1} · Part ${i + 1}`,
    words: i % 3 === 0 ? 0 : 120 * i,
    empty: i % 3 === 0,
    cites: i % 2,
    tables: i % 4 === 1 ? 1 : 0,
    edited: i === 2,
    unseen: i === 1 ? 2 : 0,
  })),
  words: 4_000,
  tables: 2,
  unseen: 2,
});

const FORMATS = [
  "docx",
  "xlsx",
  "pptx",
  "pdf",
  "image",
  "simpledoc",
  "simpleslides",
  "other",
  "csv",
];

const small: BriefingInput = {
  files: FORMATS.map((format, i) => ({
    documentId: ID(10 + i),
    name: `File ${i} "quoted"\nname.${format}`,
    format,
    addedAt: new Date(Date.UTC(2026, 9, 1 + i)),
    readByMoe: i % 2 === 0,
  })),
  openOffers: [
    { id: ID(201), kind: "Slides", title: "Market deck", fileId: ID(12) },
    { id: ID(202), kind: "XLSX workbook", title: "Cold chain model" },
  ],
  filesMade: [
    {
      id: ID(301),
      fileId: ID(12),
      kind: "Slides",
      title: "Deck",
      status: "done",
      line: "made; 8 slides.",
    },
    {
      id: ID(302),
      kind: "XLSX workbook",
      title: "Model",
      status: "failed",
      line: "not made (stopped).",
    },
  ],
  report: report(4),
  reportIsOpenDoc: true,
  takenBack: 1,
  lastAddedTo: "2 · Part 2",
  lastFiledAt: "2026-10-20T10:00:00.000Z",
  attention: {
    activeDocumentId: ID(11),
    docPanelOpen: false,
    openTabs: [
      { documentId: ID(11), lastActiveAt: "2026-10-20T11:00:00.000Z" },
      { documentId: ID(1), lastActiveAt: "2026-10-20T09:00:00.000Z" },
      { documentId: ID(99), lastActiveAt: "2026-10-20T08:00:00.000Z" },
    ],
    previousOpenTabIds: [ID(11)],
  },
  canvas: { open: true, blockCount: 3, titles: ["Revenue", "Players", "Prices"] },
  thread: {
    exploring: true,
    answers: 3,
    answerList: [
      { n: 1, label: "Outline: Indian corporate law firms" },
      { n: 2, label: 'The market and its "growth", a heading longer than fifty characters' },
      { n: 3, label: "" },
    ],
    nudges: [
      { kind: "report", atAnswer: 2, outcome: "declined" },
      { kind: "file", atAnswer: 3, outcome: "pending" },
    ] as unknown as BriefingInput["thread"]["nudges"],
    questionPending: "Which year should the totals use?",
  },
};

const empty: BriefingInput = {
  files: [],
  report: null,
  takenBack: 2,
  lastAddedTo: null,
  lastFiledAt: null,
  attention: null,
  canvas: { open: false, blockCount: 0, titles: [] },
  thread: { exploring: false, answers: 0, nudges: [], questionPending: null },
};

const noReport: BriefingInput = {
  ...empty,
  takenBack: 0,
  attention: { activeDocumentId: null, docPanelOpen: true, openTabs: [], previousOpenTabIds: null },
  canvas: { open: false, blockCount: 1, titles: ["One"] },
  thread: {
    ...empty.thread,
    answers: 2,
    answerList: [
      { n: 1, label: "Market size" },
      { n: 2, label: "Who leads" },
    ],
  },
};

const big = (parts: number): BriefingInput => ({
  ...small,
  files: Array.from({ length: 30 }, (_, i) => ({
    documentId: ID(100 + i),
    name: `A long file name number ${i} with many words in it to fill the briefing.pdf`,
    format: FORMATS[i % FORMATS.length]!,
    addedAt: new Date(Date.UTC(2026, 8, 1 + i)),
    readByMoe: i % 3 === 0,
  })),
  report: report(parts),
  attention: {
    ...small.attention!,
    openTabs: Array.from({ length: 8 }, (_, i) => ({
      documentId: ID(100 + i),
      lastActiveAt: "2026-10-19T08:00:00.000Z",
    })),
  },
  canvas: {
    open: true,
    blockCount: 12,
    titles: Array.from({ length: 12 }, (_, i) => `Block ${i}`),
  },
  thread: {
    ...small.thread,
    nudges: Array.from({ length: 9 }, (_, i) => ({
      kind: "report",
      atAnswer: i + 1,
      outcome: "declined",
    })) as unknown as BriefingInput["thread"]["nudges"],
  },
});

export function composeBriefing(): Record<string, string> {
  const jobs = ["xlsx", "pptx", "docx", "pdf"].flatMap((format) =>
    (["running", "done", "failed", "stopped", "queued"] as const).map((status) =>
      fileJobLine({
        id: ID(400),
        format,
        status,
        detail: { title: `T ${format}`, units: "8 slides", endedNote: "It was stopped." },
      })
    )
  );
  return {
    "briefing-small.txt": formatBriefing(small),
    "briefing-empty.txt": formatBriefing(empty),
    // f-sr6: the saved sources, listed and cut to the level, and the line when none are saved.
    "briefing-saved.txt": [
      formatBriefing({
        ...empty,
        savedSources: Array.from({ length: 17 }, (_, i) => ({
          id: ID(700 + i),
          title: `Saved page ${i + 1}`,
          site: i % 2 ? "ibef.org" : "",
          savedAt: "2026-11-03T09:00:00.000Z",
        })),
      }),
      formatBriefing({ ...empty, savedSources: [] }),
    ].join("\n\n---\n\n"),
    "briefing-no-report.txt": formatBriefing(noReport),
    // 11 Nov: a chat that branched off into a new simpledoc names the earlier ones (at most 3, newest first), with its
    // simpledoc and when it has none now.
    "briefing-earlier.txt": [
      formatBriefing({
        ...small,
        reportIsOpenDoc: false,
        earlierReports: [4, 3, 2, 1].map((n) => ({
          documentId: ID(600 + n),
          title: `Earlier "simpledoc" ${n}`,
        })),
      }),
      formatBriefing({
        ...noReport,
        earlierReports: [{ documentId: ID(601), title: "Atlas Copco revenue model" }],
      }),
    ].join("\n\n---\n\n"),
    "briefing-level2.txt": formatBriefing(big(12)),
    "briefing-cut.txt": formatBriefing(big(120)),
    "briefing-jobs.txt": json({
      jobs,
      offers: ["xlsx", "pptx", "docx", "pdf"].map((format) =>
        openOfferLine({ id: ID(500), format, detail: { documentTitle: `Doc ${format}` } })
      ),
      untitled: openOfferLine({ id: ID(501), format: "pptx", detail: null }),
    }),
  };
}
