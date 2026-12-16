/**
 * More of the workspace briefing (moe-next/briefing.ts formatBriefing): a workspace that fits each step-down level with
 * more of everything than the level keeps, a long name and a long file-job line, and the branches the first fixtures
 * (briefing-probe.ts) never take. Taken on the code before its words and numbers moved to the store.
 */
import { formatBriefing, type BriefingInput } from "../../../moe-next/briefing.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const nudges = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    kind: i % 2 ? "file" : "report",
    atAnswer: i + 1,
    outcome: "declined",
  })) as unknown as BriefingInput["thread"]["nudges"];

/** A workspace with `files` files, `titles` canvas blocks, `tabs` open tabs and `n` nudges; `parts` report parts. */
function workspace(o: {
  files: number;
  titles: number;
  tabs: number;
  n: number;
  parts: number;
  name?: (i: number) => string;
}): BriefingInput {
  return {
    files: Array.from({ length: o.files }, (_, i) => ({
      documentId: ID(200 + i),
      name: o.name ? o.name(i) : `F${i}.pdf`,
      format: i % 2 ? "pdf" : "xlsx",
      addedAt: new Date(Date.UTC(2026, 8, 1 + (i % 28))),
      readByMoe: i % 2 === 0,
    })),
    report: {
      documentId: ID(1),
      title: "Cold chain",
      aim: null,
      parts: Array.from({ length: o.parts }, (_, i) => ({
        sid: `s${i}`,
        where: `${i + 1} · Part ${i + 1}`,
        words: 50 + i,
        empty: false,
        cites: 2,
        tables: 1,
        edited: false,
        unseen: 0,
      })),
      words: 900,
      tables: o.parts,
      unseen: 0,
    },
    lastAddedTo: null,
    lastFiledAt: null,
    attention: {
      activeDocumentId: ID(200),
      docPanelOpen: true,
      openTabs: Array.from({ length: o.tabs }, (_, i) => ({
        documentId: ID(200 + i),
        lastActiveAt: "2026-10-19T08:00:00.000Z",
      })),
      previousOpenTabIds: null,
    },
    canvas: {
      open: true,
      blockCount: o.titles,
      titles: Array.from({ length: o.titles }, (_, i) => `B${i}`),
    },
    thread: { exploring: false, answers: 9, nudges: nudges(o.n), questionPending: null },
  };
}

const LONG_NAME = (i: number) =>
  `Supplier request for information responses from the northern region warehouses, part ${i}, final.docx`;

const edges: BriefingInput = {
  files: [
    {
      documentId: ID(2),
      name: LONG_NAME(1),
      format: "docx",
      addedAt: "not a date",
      readByMoe: false,
    },
  ],
  filesMade: [
    {
      id: "00000000-0000-4000-8000-0000000000f1",
      kind: "XLSX workbook",
      title: LONG_NAME(2),
      status: "done",
      line: `made; ${Array.from({ length: 80 }, (_, i) => `sheet ${i}`).join(", ")}.`,
    },
  ],
  report: {
    documentId: ID(1),
    title: "An empty plan",
    aim: null,
    parts: [],
    words: 12,
    tables: 0,
    unseen: 0,
  },
  lastAddedTo: null,
  lastFiledAt: "2026-10-20T10:00:00.000Z",
  attention: {
    activeDocumentId: ID(1),
    docPanelOpen: true,
    openTabs: [{ documentId: ID(2), lastActiveAt: "2026-10-20T11:00:00.000Z" }],
    previousOpenTabIds: [ID(2)],
  },
  canvas: { open: false, blockCount: 1, titles: [] },
  thread: { exploring: false, answers: 1, nudges: [], questionPending: null },
};

/** Every part has material; the report is open in a tab since the last filing; nothing is in the editor. */
const allFull: BriefingInput = {
  ...edges,
  filesMade: [],
  report: {
    ...edges.report!,
    parts: workspace({ files: 0, titles: 0, tabs: 0, n: 0, parts: 2 }).report!.parts,
  },
  attention: {
    activeDocumentId: null,
    docPanelOpen: false,
    openTabs: [{ documentId: ID(1), lastActiveAt: "2026-10-20T11:00:00.000Z" }],
    previousOpenTabIds: [],
  },
};

export function composeBriefingEdges(): Record<string, string> {
  return {
    "briefing-step0.txt": formatBriefing(
      workspace({ files: 24, titles: 10, tabs: 26, n: 8, parts: 3 })
    ),
    "briefing-step1.txt": formatBriefing(
      workspace({ files: 26, titles: 10, tabs: 7, n: 8, parts: 6, name: LONG_NAME })
    ),
    "briefing-step2.txt": formatBriefing(
      workspace({ files: 26, titles: 10, tabs: 7, n: 8, parts: 50, name: LONG_NAME })
    ),
    "briefing-edges.txt": formatBriefing(edges),
    "briefing-all-full.txt": formatBriefing(allFull),
    // The report is one of the workspace's files.
    "briefing-report-file.txt": formatBriefing({
      ...allFull,
      files: [
        {
          documentId: ID(1),
          name: "Cold chain",
          format: "simpledoc",
          addedAt: "2026-10-01",
          readByMoe: true,
        },
      ],
    }),
  };
}
