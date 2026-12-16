/**
 * A chart of a table, and a source on a figure (C4), through the chat shell: Moe names the table, the shell reads its
 * cells and draws the chart with the table's sources beside it; a row's `cites` becomes a citation next to the cell,
 * keeping the cell's words.
 */
import { describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

vi.mock("../../../db/moe-spawn-artifacts.js", () => ({
  insertSpawnArtifact: vi.fn(async () => {}),
  listSpawnArtifactsByRun: vi.fn(async () => []),
}));

import type { CanvasBlock } from "@simplesurface/shared";
import { createCanvasTools, type MintSource } from "../canvas-placement.js";
import type { CanvasPlacement } from "../../../moe-next/canvas.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };

function context(sent: Record<string, unknown>[]): ToolExecutionContext {
  return {
    logger: silent,
    userId: "user-1",
    workspaceId: "ws-1",
    sessionId: "run-1",
    requestId: "req-1",
    state: {},
    services: {
      send: (e: Record<string, unknown>) => sent.push(e),
      getAssistantSequenceNum: () => 4,
    },
  } as ToolExecutionContext;
}

const SRC_A = "11111111-1111-4111-8111-111111111111";
const SRC_B = "22222222-2222-4222-8222-222222222222";
const pages = {
  S1: {
    url: "https://www.zepto.com/annual-report",
    title: "Zepto annual report",
    site: "zepto.com",
  },
  S2: { url: "https://eternal.com/q4", title: "Eternal Q4 letter", site: "eternal.com" },
};
const cite = (sourceId: string, host: string, rank: number) => ({
  sourceId,
  sourceUrl: `https://${host}/page`,
  sourceTitle: `${host} page`,
  rank,
});

const savedTable = {
  id: "t1",
  type: "table",
  x: 100,
  y: 100,
  width: 640,
  height: 280,
  data: {
    type: "table",
    title: "Quick commerce GOV",
    columns: [
      { id: "co", name: "Company", type: "text" },
      { id: "gov", name: "GOV (USD bn)", type: "currency" },
    ],
    rows: [
      {
        id: "r1",
        cells: { co: "Zepto", gov: "3.5" },
        citations: { gov: cite(SRC_A, "zepto.com", 1) },
      },
      {
        id: "r2",
        cells: { co: "Blinkit", gov: "4.1" },
        citations: { gov: cite(SRC_B, "eternal.com", 2) },
      },
    ],
  },
  tags: [],
  locked: false,
  createdAt: "2026-10-28T00:00:00.000Z",
  updatedAt: "2026-10-28T00:00:00.000Z",
} as unknown as CanvasBlock;
const savedNote = {
  ...savedTable,
  id: "n1",
  type: "note",
  y: 600,
  data: { type: "note", content: "A note", category: "todo", collapsed: false },
} as unknown as CanvasBlock;

function tools(sent: Record<string, unknown>[], mint?: MintSource) {
  return createCanvasTools(context(sent), {
    mint,
    board: {
      blocks: [savedTable, savedNote],
      reread: async () => [savedTable, savedNote],
      selected: [],
      message: "put this table on the canvas and chart it",
      lastAnswer: "",
      connected: () => true,
    },
  });
}
const chartOf = (content: Record<string, unknown> = { from: "B1" }): CanvasPlacement => ({
  kind: "chart",
  content,
  sources: {},
  near: content.from as string,
});

describe("a chart of a table (C4)", () => {
  it("draws a chart from a saved table, beside it, with the table's sources", async () => {
    const sent: Record<string, unknown>[] = [];
    const res = await tools(sent).place(chartOf());
    expect(res).toMatchObject({ ok: true, ref: "B3" });
    expect(sent[0]).toMatchObject({
      type: "canvas:block-spawned",
      blockType: "chart",
      title: "Quick commerce GOV",
      content: {
        kind: "bar",
        series: [
          {
            name: "GOV (USD bn)",
            values: [
              { x: "Zepto", y: 3.5e9 },
              { x: "Blinkit", y: 4.1e9 },
            ],
          },
        ],
        yAxisLabel: "USD",
        sourceCitation: "Sources: zepto.com, eternal.com",
        fromTable: { blockId: "t1" },
      },
      geometry: { nearBlockId: "t1" },
      sessionId: "run-1",
      sourceMessageSequenceNum: 4,
    });
    const content = (sent[0] as { content: { sources: { sourceId: string }[] } }).content;
    expect(content.sources.map((s) => s.sourceId)).toEqual([SRC_A, SRC_B]);
  });

  it("remembers the columns Moe chose, so Regenerate draws the same chart again", async () => {
    const sent: Record<string, unknown>[] = [];
    await tools(sent).place(chartOf({ from: "B1", x: "co", y: ["gov"], chart: "pie" }));
    expect(sent[0]).toMatchObject({
      content: { kind: "pie", fromTable: { blockId: "t1", x: "co", y: ["gov"] } },
    });
  });

  it("charts a table Moe placed in the same answer, before the save has landed", async () => {
    const sent: Record<string, unknown>[] = [];
    const { place } = tools(sent);
    const made = await place({
      kind: "table",
      title: "Fresh",
      content: {
        columns: [
          { id: "q", name: "Quarter" },
          { id: "v", name: "Orders" },
        ],
        rows: [
          { cells: { q: "Q1 FY24", v: "5" } },
          { cells: { q: "Q2 FY24", v: "7" } },
          { cells: { q: "Q3 FY24", v: "9" } },
        ],
      },
      sources: {},
    });
    expect(made).toMatchObject({ ok: true, ref: "B3" });
    const res = await place(chartOf({ from: "B3" }));
    expect(res).toMatchObject({ ok: true, ref: "B4" });
    // A run of quarters is time: a line. The table cites nothing, so the chart has no source line.
    expect(sent[1]).toMatchObject({
      blockType: "chart",
      title: "Fresh",
      content: { kind: "line", fromTable: { blockId: sent[0]!.blockId } },
    });
    expect(
      (sent[1] as { content: Record<string, unknown> }).content.sourceCitation
    ).toBeUndefined();
  });

  it("refuses a chart of something that is not a table, is not there, or names a column that is not", async () => {
    const sent: Record<string, unknown>[] = [];
    const { place } = tools(sent);
    expect(await place(chartOf({ from: "B2" }))).toEqual({
      ok: false,
      message:
        "B2 is a note, not a table. A chart is drawn from a table block: use a table's id from THE CANVAS.",
    });
    expect(await place(chartOf({ from: "B9" }))).toEqual({
      ok: false,
      message: "B9 is not a block in THE CANVAS. Use an id from that list.",
    });
    const named = await place(chartOf({ from: "B1", y: ["nope"] }));
    expect((named as { message: string }).message).toContain('"nope" is not a column of the table');
    expect(sent).toHaveLength(0);
  });

  it("does not count a refused chart against the answer's blocks", async () => {
    const sent: Record<string, unknown>[] = [];
    const placer = createCanvasTools(context(sent), {
      maxBlocks: 1,
      board: {
        blocks: [savedTable],
        reread: async () => [savedTable],
        selected: [],
        message: "",
        lastAnswer: "",
        connected: () => true,
      },
    });
    expect((await placer.place(chartOf({ from: "B9" }))).ok).toBe(false);
    expect((await placer.place(chartOf({ from: "B1" }))).ok).toBe(true);
  });
});

describe("a source on a figure (C4)", () => {
  it("makes a figure's source into a citation beside the cell, keeping the cell's words", async () => {
    const sent: Record<string, unknown>[] = [];
    const minted: string[] = [];
    const { place } = tools(sent, async (url) => {
      minted.push(url);
      return { ok: true, id: minted.length === 1 ? SRC_A : SRC_B };
    });
    const res = await place({
      kind: "table",
      content: {
        columns: [
          { id: "co", name: "Company" },
          { id: "gov", name: "GOV", type: "currency" },
        ],
        rows: [
          { cells: { co: "Zepto", gov: "3.5" }, cites: { gov: "S1.1" } },
          { cells: { co: "Zepto stores", gov: "900" }, cites: { gov: "S1.2" } },
          { cells: { co: "Blinkit", gov: "4.1" }, cites: { gov: "S2.1" } },
          { cells: { co: "None", gov: "1" } },
        ],
      },
      sources: {
        "S1.1": { ...pages.S1, excerpt: "Zepto GOV reached $3.5 billion." },
        "S1.2": { ...pages.S1, excerpt: "Zepto operates 900 dark stores." },
        "S2.1": { ...pages.S2, excerpt: "Blinkit GOV was $4.1 billion." },
      },
    });
    expect(res).toMatchObject({ ok: true });
    // One mint per page, however many of its passages are cited.
    expect(minted).toEqual([pages.S1.url, pages.S2.url]);
    type Row = {
      cells: Record<string, string>;
      citations?: Record<string, Record<string, unknown>>;
      cites?: unknown;
    };
    const rows = (sent[0] as { content: { rows: Row[] } }).content.rows;
    expect(rows.map((r) => r.cells.gov)).toEqual(["3.5", "900", "4.1", "1"]);
    expect(rows[0]!.citations!.gov).toEqual({
      sourceId: SRC_A,
      sourceUrl: pages.S1.url,
      sourceTitle: "Zepto annual report",
      rank: 1,
      excerpt: "Zepto GOV reached $3.5 billion.",
    });
    // Two passages of one page: the same pill number, two different quotes.
    expect(rows[1]!.citations!.gov).toMatchObject({
      rank: 1,
      excerpt: "Zepto operates 900 dark stores.",
    });
    expect(rows[2]!.citations!.gov).toMatchObject({ rank: 2, sourceId: SRC_B });
    expect(rows[3]!.citations).toBeUndefined();
    expect(rows.every((r) => r.cites === undefined)).toBe(true);
  });
});
