/**
 * The analyst's files as slide material (Phase 1 S3). On the bench's own 169-page fixture: the file Moe answered from is
 * stored with its whole text (the plan's stop condition: an empty body would mean the stored text cannot carry a deck),
 * a row naming it reads that stored text, and the offer's read of it adds no wait. Then the rules around it: the slide
 * names the file, a file's table is charted by code, an unread file is flagged, an unknown name is a reference to fix,
 * a file read in the turn offering the card resolves at Start, and a table cited only by the paragraph above it is
 * cited (answers, simpledoc parts and files alike).
 *
 * The models are scripted and the PDF is the generated fixture: no paid call, no database.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../../moe-next/llm.js";
import type * as Exa from "../../lib/search-providers/exa.js";

const result = (message: Msg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});
vi.mock("../../moe-next/llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) =>
    result({ role: "assistant", content: "Segment revenue is on page 124." }, o.model)
  ),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));
vi.mock("../../lib/search-providers/exa.js", async (orig) => ({
  ...(await orig<typeof Exa>()),
  exaRead: vi.fn(),
  exaSearch: vi.fn(),
}));

import { runAgentTurn } from "../../moe-next/run.js";
import { MOE } from "../../moe-next/agent.js";
import { readPdf } from "../../moe-next/readers/pdf.js";
import { PDF_STORED_CHARS } from "../../moe-next/readers/types.js";
import { mintEvidenceSources } from "../../routes/moe/harness-turn.js";
import { documentUrl } from "../../moe-next/evidence.js";
import { LONG_REPORT_FILE, makeLongReport } from "../../evals/bench/fixtures/make-long-report.js";
import type { SessionSourceRow, ThreadMessage } from "../../moe-next/update/material.js";
import { readFacts } from "../../slide-maker/facts.js";
import { layoutContext } from "../../slide-maker/checks.js";
import { chartFromTable, sourcedTable } from "../../slide-maker/table-chart.js";
import { createOffer, startJob, type FileServices } from "../../lib/file-jobs.js";
import {
  addMaterial,
  deckMaterial,
  fileRefs,
  readsMaterial,
  referenceLists,
  type DeckSources,
  type WorkspaceFile,
} from "../deck-material.js";
import { deckEditOf } from "../deck-edit.js";
import { makeFileTool } from "../make-file.js";
import {
  chatOf,
  DECK_CHAT,
  DECK_SOURCES,
  fakeServices,
  snapshotOf,
  THREAD,
  USER,
  WS,
} from "./helpers.js";

const DOC = "00000000-0000-4000-8000-0000000001a9";
const XLSX = "00000000-0000-4000-8000-0000000001b2";
const UNREAD = "00000000-0000-4000-8000-0000000001c3";

/** The workspace's files, newest first, as deckSourcesOn lists them. */
const FILES: WorkspaceFile[] = [
  { documentId: XLSX, name: "Pod sales by brand.xlsx" },
  { documentId: UNREAD, name: "Board pack.docx" },
  { documentId: DOC, name: LONG_REPORT_FILE },
];

/** A spreadsheet Moe read: its sheet as a pipe table (no citations: it is the source), and a footnote mark. */
const SHEET = [
  "Sheet 1: Pod sales by brand",
  "",
  "| Brand | Units 2025 (m) |",
  "| --- | --- |",
  "| Nespresso | 412 |",
  "| Private label | 236 |",
  "| Tchibo | 118 |",
  "",
  "Private label grew fastest, to 236 million units [3].",
].join("\n");

let body = "";
let status: string | undefined;
beforeAll(async () => {
  const reading = await readPdf({
    name: LONG_REPORT_FILE,
    mimeType: "application/pdf",
    bytes: await makeLongReport(),
  });
  if (!reading.ok) throw new Error(reading.reason);
  // The attached file as the bench sends it: a workspace document given with the question.
  const turn = await runAgentTurn({
    agent: MOE,
    question:
      "Make me 5 slides on the segment revenues in the attached report, straight from its tables.",
    depth: "quick",
    today: "2026-11-07",
    rewrite: false,
    files: [{ name: LONG_REPORT_FILE, documentId: DOC, reading }],
  });
  await turn.evidence.settled();
  const minted = mintEvidenceSources(
    turn.evidence,
    (raw) => ({ ...raw, source_id: "s-file" }) as never
  );
  expect(minted.minted.map((s) => s.url)).toContain(documentUrl(DOC));
  body = minted.bodies.get("s-file") ?? "";
  status = minted.readStatus.get("s-file");
});

/** The chat's sources once the files Moe read are stored: DECK_SOURCES, the PDF and the spreadsheet. */
const stored = (): SessionSourceRow[] => [
  ...DECK_SOURCES,
  {
    sourceId: "s-file",
    url: documentUrl(DOC),
    title: LONG_REPORT_FILE,
    bodyText: body,
    readStatus: status ?? "full",
  },
  {
    sourceId: "s-sheet",
    url: documentUrl(XLSX),
    title: "Pod sales by brand.xlsx",
    bodyText: SHEET,
    readStatus: "excerpt",
  },
];

const sources = (over: Partial<DeckSources> = {}): DeckSources => ({
  messages: DECK_CHAT,
  sessionSources: stored(),
  report: null,
  files: FILES,
  ...over,
});
const row = (files: string[], title = "Segment revenue") => ({ title, from: { files } });

describe("the stop condition: an attached PDF Moe answered from is stored whole", () => {
  it("long-report-169.pdf's stored body holds every page, the planted segment figures included", () => {
    expect(body.length).toBeGreaterThan(0);
    expect(body.length).toBeLessThanOrEqual(PDF_STORED_CHARS);
    expect(body).toMatch(/^Page 1:/);
    expect(body).toContain("Page 169:");
    expect(body).toContain("Industrial 4,210 million.");
    expect(body).toContain("Total segment revenue 8,475 million.");
    expect(status).toBe("full");
    console.log(`stored body: ${body.length} characters, read status ${status}`);
  });
});

describe("Phase 1 S3: a row naming a file reads the text stored when Moe read it", () => {
  it("reads its stored body as F1, the file's name its title and its publisher; no gate, the text whole", () => {
    const read = deckMaterial(sources(), [row([LONG_REPORT_FILE])], "Northfield");
    expect(read.unresolved).toEqual([]);
    expect(read.rows[0]).toMatchObject({
      fromLabel: `From: file “${LONG_REPORT_FILE}”`,
      sources: ["F1"],
      flag: null,
    });
    expect(read.facts.sources).toEqual([
      { id: "F1", title: LONG_REPORT_FILE, text: body, publisher: LONG_REPORT_FILE, primary: true },
    ]);
  });

  it("names a file as the briefing does, any case, with or without its extension; two names for one file are one source", () => {
    const read = deckMaterial(
      sources(),
      [row(["LONG-REPORT-169"]), row([LONG_REPORT_FILE, "long-report-169.PDF"], "Total")],
      "Northfield"
    );
    expect(read.rows.map((r) => r.sources)).toEqual([["F1"], ["F1"]]);
    expect(read.facts.sources.map((s) => s.id)).toEqual(["F1"]);
    expect(read.rows[0]!.fromLabel).toBe(`From: file “${LONG_REPORT_FILE}”`);
  });

  it("the slide's source line names the file; a mark in the file's own text is never a chat source", () => {
    const read = deckMaterial(sources(), [row(["Pod sales by brand.xlsx"])], "Pods");
    const facts = readFacts({ ...read.facts, citations: [{ n: 3, title: "Some web page" }] });
    const pl = [...facts.figures.values()].find(
      (f) => f.sourceId === "F1" && f.context.startsWith("Private label grew")
    )!;
    expect(pl.cites).toEqual([]);
    const line = layoutContext(facts, { section: "", page: 2, summary: false }).sourceFor([pl.key]);
    expect(line).toContain("Pod sales by brand.xlsx");
    expect(line).not.toContain("Some web page");
  });

  it("a file's table is charted by code (its publisher stands behind it), sourced to the file", () => {
    const read = deckMaterial(sources(), [row(["Pod sales by brand.xlsx"])], "Pods");
    const facts = readFacts(read.facts);
    expect(sourcedTable(facts, "F1.t1")).toBe(true);
    const chart = chartFromTable(facts, "F1.t1");
    expect(chart.ok).toBe(true);
    const keys = facts.items.find((i) => i.id === "F1.t1")!.refs;
    expect(
      layoutContext(facts, { section: "", page: 2, summary: false }).sourceFor(keys)
    ).toContain("Pod sales by brand.xlsx");
  });

  it("a file Moe has not read is flagged, on the outline card and the change card", () => {
    const read = deckMaterial(sources(), [row(["Board pack.docx"])], "Pods");
    expect(read.unresolved).toEqual([]);
    expect(read.rows[0]).toMatchObject({
      sources: [],
      flag: "Moe hasn't read file “Board pack.docx” yet: remove it, or ask Moe to read it.",
    });
    expect(read.facts.sources).toEqual([]);
    const add = addMaterial(
      sources(),
      [{ kind: "add", slide: 2, change: "The board's view", from: { files: ["Board pack.docx"] } }],
      "Pods"
    );
    expect(add.rows.get(0)!.flag).toBe(
      "Moe hasn't read file “Board pack.docx” yet: Moe reads it first."
    );
  });

  it("a name no file of the workspace has is a reference to fix: no card, and Moe is given the files", async () => {
    const read = deckMaterial(sources(), [row(["Q3 numbers.xlsx"])], "Pods");
    expect(read.unresolved).toEqual([{ of: "file", slide: 2, file: "Q3 numbers.xlsx" }]);
    const lists = referenceLists(sources());
    expect(lists.files).toEqual(FILES.map((f) => f.name));
    const tool = makeFileTool({
      offer: async () => ({
        message: "x",
        error: "bad_reference",
        fix: { of: "reference", problems: read.unresolved, ...lists },
      }),
    });
    const out = await tool({ format: "pptx", what: "slides", outline: [row(["Q3 numbers.xlsx"])] });
    expect(out.segment).toBeNull();
    expect(out.text).toContain(
      'slide 2 names the file "Q3 numbers.xlsx", which this workspace does not have'
    );
    expect(out.text).toContain(
      `The workspace's files: "Pod sales by brand.xlsx", "Board pack.docx", "${LONG_REPORT_FILE}".`
    );
  });

  it("a file read in the turn still offering the card: the row waits on it, unflagged; its price is not known yet", () => {
    const during = sources({ sessionSources: DECK_SOURCES, filesThisTurn: [DOC] });
    const read = deckMaterial(during, [row([LONG_REPORT_FILE])], "Northfield");
    expect(read.rows[0]).toMatchObject({ sources: [], flag: null, fileThisTurn: true });
    const add = addMaterial(
      during,
      [{ kind: "add", slide: 2, change: "Segments", from: { files: [LONG_REPORT_FILE] } }],
      "Northfield"
    );
    expect(add.rows.get(0)!.flag).toBeNull();
    expect(add.chars.has(0)).toBe(false);
    // Another file, not read this turn, is still flagged.
    expect(deckMaterial(during, [row(["Board pack.docx"])], "N").rows[0]!.flag).toContain(
      "Moe hasn't read"
    );
  });

  it("the offer's read of the 169-page file adds no measurable wait", () => {
    const outline = [
      row([LONG_REPORT_FILE]),
      row([LONG_REPORT_FILE], "Total"),
      row(["Pod sales by brand.xlsx"], "Brands"),
    ];
    deckMaterial(sources(), outline, "Northfield");
    const runs = 20;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) deckMaterial(sources(), outline, "Northfield");
    const ms = (performance.now() - t0) / runs;
    console.log(
      `deckMaterial with the 169-page file (${body.length} chars) named on 2 rows: ${ms.toFixed(2)} ms`
    );
    expect(ms).toBeLessThan(50);
  });
});

describe("Phase 1 S3: a change card names a file as a row does", () => {
  it("an add naming a file is read from the change's `from`, through the rows' reader", () => {
    const { edit } = deckEditOf({
      fileId: "00000000-0000-4000-8000-0000000000d1",
      changes: [
        {
          kind: "add",
          slide: 3,
          change: "segment revenue",
          headline: "Industrial is half of revenue",
          from: { files: [` ${LONG_REPORT_FILE} `, LONG_REPORT_FILE.toUpperCase(), 7] },
        },
        { kind: "change", slide: 2, change: "use the file", from: { files: ["Board pack.docx"] } },
      ],
    });
    expect(edit!.changes[0]!.from).toEqual({ files: [LONG_REPORT_FILE] });
    expect(readsMaterial(edit!.changes[1]!)).toBe(true);
    const add = addMaterial(sources(), edit!.changes, "Northfield");
    expect(add.rows.get(0)).toMatchObject({ sources: ["F1"], flag: null });
    expect(add.facts.sources[0]).toMatchObject({ id: "F1", publisher: LONG_REPORT_FILE });
    expect(add.chars.get(0)).toBe(body.length);
    expect(fileRefs([" a.pdf", "A.PDF", "", 3, "b  c.xlsx"])).toEqual(["a.pdf", "b c.xlsx"]);
  });

  it("pin (Phase 1 §2.10): an add naming a file and the answer still being written waits; once stored without it, it is flagged", () => {
    const add = {
      kind: "add" as const,
      slide: 3,
      change: "The brands",
      from: { files: ["Pod sales by brand.xlsx"], answerParts: [{ answer: 4, part: "Brands" }] },
    };
    const during = addMaterial(sources({ answerToCome: 4 }), [add], "Pods");
    expect(during.rows.get(0)).toMatchObject({
      fromLabel: "From: this answer’s “Brands” · file “Pod sales by brand.xlsx”",
      flag: null,
      sources: ["F1"],
    });
    expect(during.toCome).toBe(4);
    expect(during.chars.has(0)).toBe(false);
    const after = [
      ...DECK_CHAT,
      ...chatOf([
        { q: "And the brands?", a: [{ type: "text", text: "## Prices\n\nNo change." }] },
      ]).map((m) => ({ ...m, sequenceNum: m.sequenceNum + DECK_CHAT.length })),
    ];
    const read = addMaterial(sources({ messages: after }), [add], "Pods");
    expect(read.rows.get(0)!.flag).toBe(
      "Nothing to draw on yet for answer 4’s “Brands”: Moe writes it first."
    );
    expect(read.toCome).toBeNull();
  });
});

describe("Phase 1 S3: read, then offer, in one turn, on the real offer path", () => {
  const offerOn = (svc: FileServices, filesRead: string[]) =>
    makeFileTool({
      offer: (format, request, hints) =>
        createOffer(svc, {
          threadId: THREAD,
          workspaceId: WS,
          userId: USER,
          documentId: null,
          format,
          request,
          ...(hints ? { hints } : {}),
          answerToCome: true,
          filesRead,
        }) as never,
    })({ format: "pptx", what: "slides", outline: [row([LONG_REPORT_FILE])] });

  it("the card names the file unflagged while the turn runs, and Start reads it once the turn has stored it", async () => {
    let chat: DeckSources["sessionSources"] = DECK_SOURCES;
    const asked: (readonly string[] | undefined)[] = [];
    const { svc } = fakeServices({
      deckSources: async (q) => {
        asked.push(q.files);
        return { messages: DECK_CHAT, sessionSources: chat, report: null, files: FILES };
      },
    });
    const out = await offerOn(svc, [DOC]);
    expect(out.segment, out.text).not.toBeNull();
    const offer = (await svc.store.getOffer(out.segment!.offerId))!;
    expect(offer.detail.outline![0]).not.toHaveProperty("flag");
    expect(asked[0]).toEqual([LONG_REPORT_FILE]);
    // The turn ends: the file is stored as the chat's source. Start reads it.
    chat = stored();
    const job = await startJob(svc, offer.id, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(job).not.toHaveProperty("error");
    expect(asked.at(-1)).toEqual([LONG_REPORT_FILE]);
  });

  it("a turn that ended without storing the file it read: Start refuses the row, never makes it from nothing", async () => {
    const { svc } = fakeServices({
      deckSources: async () => ({
        messages: DECK_CHAT,
        sessionSources: DECK_SOURCES,
        report: null,
        files: FILES,
      }),
    });
    const out = await offerOn(svc, [DOC]);
    const job = await startJob(svc, out.segment!.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(job).toMatchObject({ status: 422, error: "outline_flagged" });
  });

  it("a file the turn did not read is flagged on the card", async () => {
    const { svc } = fakeServices({
      deckSources: async () => ({
        messages: DECK_CHAT,
        sessionSources: DECK_SOURCES,
        report: null,
        files: FILES,
      }),
    });
    const out = await offerOn(svc, []);
    const offer = (await svc.store.getOffer(out.segment!.offerId))!;
    expect(offer.detail.outline![0]!.flag).toBe(
      `Moe hasn't read file “${LONG_REPORT_FILE}” yet: remove it, or ask Moe to read it.`
    );
  });
});

describe("Phase 1 S3: a table cited only by the paragraph above it is cited, wherever it is written", () => {
  const TABLE =
    "| Brand | Share 2025 |\n| --- | --- |\n| Nespresso | 38% |\n| Private label | 21% |";

  it("in an answer: kept by the gate, its cells cite the paragraph's source, code charts it, the slide names it", () => {
    const chat: ThreadMessage[] = chatOf([
      {
        q: "Who sells pods?",
        a: [
          { type: "text", text: "## Brands\n\nNespresso leads the pod market" },
          { type: "cite", sourceIds: ["s1"] },
          { type: "text", text: `.\n\n${TABLE}` },
        ],
      },
    ]);
    const read = deckMaterial(
      sources({ messages: chat }),
      [{ title: "Nespresso leads", from: { answers: [1] } }],
      "Pods"
    );
    expect(read.facts.sources[0]!.text).toContain("| Private label | 21% |");
    const facts = readFacts(read.facts);
    const id = facts.items.find((i) => i.id.endsWith(".t1"))!.id;
    const cells = facts.items.find((i) => i.id === id)!.refs.map((r) => facts.figures.get(r)!);
    expect(cells.every((c) => c.cites.length === 1)).toBe(true);
    expect(sourcedTable(facts, id)).toBe(true);
    expect(chartFromTable(facts, id).ok).toBe(true);
    const line = layoutContext(facts, { section: "", page: 2, summary: false }).sourceFor(
      cells.map((c) => c.key)
    );
    expect(line).toContain("Euromonitor");
  });

  it("in a simpledoc part: the same", () => {
    const md = `# Coffee pods, Germany

For the category director.

## 1 · Brands

Nespresso leads the pod market [1].

${TABLE}

## Sources

1. [Euromonitor: coffee pods in Germany 2025](https://example.com/euromonitor)
`;
    const read = deckMaterial(
      sources({ report: snapshotOf(md) }),
      [{ title: "Brands", from: { parts: ["Brands"] } }],
      "Pods"
    );
    expect(read.facts.sources[0]!.text).toContain("| Nespresso | 38% |");
    const facts = readFacts(read.facts);
    expect(sourcedTable(facts, "R1.t1")).toBe(true);
    expect(chartFromTable(facts, "R1.t1").ok).toBe(true);
    const keys = facts.items.find((i) => i.id === "R1.t1")!.refs;
    expect(
      layoutContext(facts, { section: "", page: 2, summary: false }).sourceFor(keys)
    ).toContain("Euromonitor");
  });

  it("an uncited paragraph above an uncited table still leaves it unsourced: not charted, no source line", () => {
    const facts = readFacts({
      title: "Pods",
      sources: [{ id: "A1", title: "x", publisher: "", text: `Nespresso leads.\n\n${TABLE}` }],
      citations: [{ n: 1, title: "Euromonitor" }],
    });
    expect(sourcedTable(facts, "A1.t1")).toBe(false);
  });
});
