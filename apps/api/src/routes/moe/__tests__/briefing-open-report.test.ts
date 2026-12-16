/**
 * The briefing names the report Moe answers from (13 Oct, local): the chat had no report of its own yet, but a
 * simple.doc was open beside it, the one Add to report files into. The briefing said "REPORT None yet", so Moe told
 * the analyst there was no report. Now the open simple.doc is the report until the chat has one. The database reads
 * are faked (rows in order); the report is a real simple.doc behind a fake doc port.
 */
import { describe, expect, it, vi } from "vitest";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  applyMarkdownEdit,
  deriveSnapshot,
  documentMap,
  emptyStateUpdate,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";

const WS = "00000000-0000-4000-8000-00000000aa01";
const REPORT = "00000000-0000-4000-8000-0000000000a1";
const SHEET = "00000000-0000-4000-8000-0000000000a2";

/** The rows each read gives, in the order gatherBriefing makes them. */
let queued: unknown[][] = [];
const tx = {
  select: () => {
    const rows = queued.shift() ?? [];
    const chain: Record<string, unknown> = {};
    for (const m of ["from", "where", "orderBy", "limit"]) chain[m] = () => chain;
    chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(rows).then(ok);
    return chain;
  },
};
vi.mock("../../../db/with-rls.js", () => ({
  withRLS: (_db: unknown, _ctx: unknown, fn: (t: unknown) => unknown) => fn(tx),
}));
const loaded: string[] = [];
const REPORT_MD =
  "# AI in procurement\n\n## 1 · Market size\n\n$3.32B (2025) → $39.20B (2035), 28% CAGR.\n";
/** The report's body as the doc port loads it ("" once Undo took every filing out). */
let reportMd = REPORT_MD;
vi.mock("../update-doc-port.js", () => ({
  inProcessDocPort: () => ({
    load: async (id: string) => {
      loaded.push(id);
      const json = deriveSnapshot(applyMarkdownEdit(emptyStateUpdate(), "replace", reportMd))
        .json as SimpleDocJSON;
      return {
        ok: true,
        workspaceId: WS,
        title: "Untitled simple.doc 2",
        json,
        map: documentMap(json),
        analystEdited: [],
      };
    },
  }),
}));

import { gatherBriefing } from "../briefing.js";
import { briefingSummary, formatBriefing } from "../../../moe-next/briefing.js";

const fastify = { db: {} } as unknown as FastifyInstance;
const request = { authUser: { id: "u", activeOrgId: null } } as unknown as FastifyRequest;
const files = () => [
  { id: REPORT, title: "Untitled simple.doc 2", format: "simpledoc", createdAt: new Date() },
  { id: SHEET, title: "Spend.xlsx", format: "xlsx", createdAt: new Date() },
];
const facts = (activeDocumentId: string | null, docPanelOpen = true) => ({
  activeDocumentId,
  docPanelOpen,
  openTabs: [],
  canvasOpen: false,
  at: new Date().toISOString(),
});

async function briefingFor(f: ReturnType<typeof facts> | null) {
  queued = [files(), [], [], []];
  loaded.length = 0;
  return gatherBriefing(fastify, request, {
    workspaceId: WS,
    threadId: "00000000-0000-4000-8000-0000000000c1",
    messages: [],
    facts: f as never,
  });
}

describe("the briefing names the open report", () => {
  it("no report of the chat's own: the simple.doc open beside the chat is the report", async () => {
    const input = await briefingFor(facts(REPORT));
    expect(loaded).toEqual([REPORT]);
    expect(input.report?.documentId).toBe(REPORT);
    expect(input.reportIsOpenDoc).toBe(true);
    const text = formatBriefing(input);
    expect(text).toContain(
      `REPORT "AI in procurement" (the simpledoc open beside the chat; this chat has none of its own yet) · document://${REPORT}`
    );
    expect(text).toContain(`· the simpledoc · document://${REPORT}`);
    expect(text).toContain(`"Spend.xlsx" · XLSX`);
    expect(text).not.toContain("REPORT\nNone yet.");
  });

  it("not when the panel is closed, or the open file is not a simple.doc", async () => {
    expect((await briefingFor(facts(REPORT, false))).report).toBeNull();
    expect((await briefingFor(facts(SHEET))).report).toBeNull();
    expect((await briefingFor(null)).report).toBeNull();
    expect(loaded).toEqual([]);
  });
});

describe("an empty report counts as no report (wave 1.1, Joshua 15 Oct)", () => {
  it("a report Undo emptied: the briefing, the start line and the check read no report", async () => {
    reportMd = "";
    try {
      const input = await briefingFor(facts(REPORT));
      expect(loaded).toEqual([REPORT]);
      expect(input.report).toBeNull();
      expect(formatBriefing(input)).toContain("REPORT\nNone yet.");
      expect(briefingSummary(input)).toContain("No simpledoc yet.");
    } finally {
      reportMd = REPORT_MD;
    }
  });
});

/* ── 11 Nov: a chat that branched off into a second simpledoc ── */

const FIRST = "00000000-0000-4000-8000-0000000000b1";
const THREAD = "00000000-0000-4000-8000-0000000000c1";
let seq = 0;
const row = (toolCalls: unknown[]) => ({
  id: `00000000-0000-4000-8000-${String(900 + ++seq).padStart(12, "0")}`,
  runId: THREAD,
  role: "assistant",
  segments: [],
  toolCalls,
  sequenceNum: seq,
  createdAt: new Date(),
});
const filing = (id: string, documentId: string, over: Record<string, unknown> = {}) =>
  row([
    {
      tool_use_id: id,
      name: "moe_file",
      output: {
        id,
        threadId: THREAD,
        documentId,
        documentTitle: "old title",
        createdReport: false,
        versionId: null,
        entries: [{ kind: "new_part", where: "1 · Market size", sid: "s1" }],
        question: null,
        offPlan: null,
        next: [],
        notFiled: null,
        undone: false,
        costUsd: 0,
        createdAt: new Date().toISOString(),
        ...over,
      },
    },
  ]);

describe("a chat with a second simpledoc names the earlier one (11 Nov)", () => {
  it("REPORT is the newest; the earlier one is named by title; PLAN and taken-back read the newest only", async () => {
    seq = 0;
    const messages = [
      filing(`fil-${THREAD}-00000001`, FIRST, { createdReport: true, entries: [] }),
      filing(`fil-${THREAD}-00000002`, FIRST, {
        entries: [{ kind: "new_part", where: "2 · Old part" }],
      }),
      filing(`fil-${THREAD}-00000003`, FIRST, { undone: true }),
      filing(`fil-${THREAD}-00000004`, REPORT, { createdReport: true }),
      row([
        {
          tool_use_id: "moe_file_state:t",
          name: "moe_file_state",
          output: { documentId: REPORT, consumedThroughSeq: 4 },
        },
      ]),
    ];
    // Files, read, canvas, jobs, offers, then the earlier simpledocs by id (their names now).
    queued = [files(), [], [], [], [], [{ id: FIRST, title: "Atlas Copco revenue model" }]];
    loaded.length = 0;
    const input = await gatherBriefing(fastify, request, {
      workspaceId: WS,
      threadId: THREAD,
      messages: messages as never,
      facts: facts(FIRST) as never,
    });
    expect(input.report?.documentId).toBe(REPORT);
    expect(input.reportIsOpenDoc).toBeUndefined();
    expect(input.earlierReports).toEqual([
      { documentId: FIRST, title: "Atlas Copco revenue model" },
    ]);
    expect(input.lastAddedTo).toBe("1 · Market size");
    expect(input.takenBack).toBeUndefined();
    const text = formatBriefing(input);
    expect(text).toContain(`REPORT "AI in procurement" · document://${REPORT}`);
    expect(text).toContain(
      'Earlier simpledocs of this chat: "Atlas Copco revenue model". Filings no longer go there; to add to one, the analyst opens it and asks in a new chat beside it.'
    );
    expect(text).not.toContain("took 1 filing back");
    expect(text).not.toContain("2 · Old part");
  });

  it("at most three, newest first; a deleted one is left out", async () => {
    seq = 0;
    const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-0000000000d${n}`);
    const messages = [
      ...ids.map((id, i) => filing(`fil-${THREAD}-0000000${i}`, id, { createdReport: true })),
      filing(`fil-${THREAD}-00000009`, REPORT, { createdReport: true }),
      row([{ tool_use_id: "s", name: "moe_file_state", output: { documentId: REPORT } }]),
    ];
    // d3 was deleted: the read gives the other two.
    queued = [
      files(),
      [],
      [],
      [],
      [],
      [
        { id: ids[1], title: "Two" },
        { id: ids[3], title: "Four" },
      ],
    ];
    const input = await gatherBriefing(fastify, request, {
      workspaceId: WS,
      threadId: THREAD,
      messages: messages as never,
      facts: null,
    });
    expect(input.earlierReports).toEqual([
      { documentId: ids[3], title: "Four" },
      { documentId: ids[1], title: "Two" },
    ]);
  });
});
