/**
 * The read tool's workspace side (workspace-read.ts): a file of this workspace by its document:// address, id or
 * exact name, read as an attached file is; anything else is not a workspace file (the web reader takes it), and a
 * file of another workspace reads as not found. Fakes for the rows and contents: no database.
 */
import { describe, expect, it } from "vitest";
import { SIMPLESLIDES_MIME } from "@simplesurface/shared";
import { framePage } from "../../../simpleslides/frame.js";
import { workspaceReader } from "../workspace-read.js";
import type { FileRow } from "../load-files.js";

const WS = "00000000-0000-4000-8000-00000000aa01";
const REPORT = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";

const rows: FileRow[] = [
  {
    id: REPORT,
    workspaceId: WS,
    title: "Untitled simple.doc 2",
    format: "simpledoc",
    mimeType: "application/x-simpledoc",
    storagePath: null,
  },
  {
    id: OTHER,
    workspaceId: "00000000-0000-4000-8000-00000000bb02",
    title: "Someone else's",
    format: "simpledoc",
    mimeType: "application/x-simpledoc",
    storagePath: null,
  },
];

/** The files a read call targeted (edit_file may change a DOCX Moe read this turn). */
const readIds: string[] = [];
const read = workspaceReader(
  {
    files: {
      findDocuments: async (ids) => rows.filter((r) => ids.includes(r.id)),
      simpleDocMarkdown: async () =>
        "## 1 · Market size\n\n$3.32B (2025) → $39.20B (2035), 28% CAGR.",
      readBytes: async () => null,
    },
    list: async () =>
      rows.filter((r) => r.workspaceId === WS).map((r) => ({ id: r.id, title: r.title })),
  },
  WS,
  undefined,
  (id) => void readIds.push(id)
);

describe("workspaceReader", () => {
  it("reads a file by its address, its id or its exact name", async () => {
    for (const ref of [
      `document://${REPORT}`,
      REPORT,
      "Untitled simple.doc 2",
      '"untitled simple.doc 2"',
    ]) {
      const got = await read(ref);
      expect(got?.documentId, ref).toBe(REPORT);
      expect(got?.reading.ok, ref).toBe(true);
      if (got?.reading.ok) expect(got.reading.passages.join(" ")).toContain("28% CAGR");
    }
  });

  it("a web link or a search id is not a workspace file", async () => {
    expect(await read("https://example.com/x")).toBeNull();
    expect(await read("S3")).toBeNull();
    expect(await read("No such file")).toBeNull();
  });

  it("another workspace's file, or an address with no file, reads as not found", async () => {
    for (const ref of [`document://${OTHER}`, "document://not-an-id"]) {
      const got = await read(ref);
      expect(got?.reading).toEqual({
        ok: false,
        reason: "Moe couldn't find this file in this workspace.",
      });
    }
  });

  it("names each workspace file a read targeted, and nothing else", async () => {
    readIds.length = 0;
    await read(`document://${OTHER}`);
    await read("https://example.com/x");
    expect(readIds).toEqual([]);
    await read(`document://${REPORT}`);
    expect(readIds).toEqual([REPORT]);
  });
});

/** Staging 21 Nov: two Moe-made decks named "Atlas Copco 2024 results update"; Moe said it couldn't find "the deck". */
describe("workspaceReader: decks, and two files of one name", () => {
  const OLDER = "00000000-0000-4000-8000-0000000000c1";
  const NEWER = "00000000-0000-4000-8000-0000000000c2";
  const deck = (words: string) =>
    new TextEncoder().encode(
      JSON.stringify({
        kind: "simpleslides",
        v: 1,
        theme: "classic",
        title: "Atlas Copco 2024 results update",
        css: ".ss-slide{}",
        slides: [
          {
            id: "s1",
            html: framePage({
              label: "Results",
              titleHtml: "2024 in figures",
              body: `<div class="ss-panel"><p>${words}</p></div>`,
              source: "",
              page: 1,
              total: 1,
            }),
            refs: [],
            charts: [],
          },
        ],
      })
    );
  const decks: (FileRow & { updatedAt: Date })[] = [
    {
      id: OLDER,
      workspaceId: WS,
      title: "Atlas Copco 2024 results update",
      format: "simpleslides",
      mimeType: SIMPLESLIDES_MIME,
      storagePath: "older.json",
      updatedAt: new Date("2026-11-20T10:00:00Z"),
    },
    {
      id: NEWER,
      workspaceId: WS,
      title: "Atlas Copco 2024 results update",
      format: "simpleslides",
      mimeType: SIMPLESLIDES_MIME,
      storagePath: "newer.json",
      updatedAt: new Date("2026-11-21T10:00:00Z"),
    },
  ];
  const bytes: Record<string, Uint8Array> = {
    "older.json": deck("Revenue was SEK 172.7bn."),
    "newer.json": deck("Revenue was SEK 176.8bn; operating cash flow SEK 34.0bn."),
  };
  const readDeck = workspaceReader(
    {
      files: {
        findDocuments: async (ids) => decks.filter((r) => ids.includes(r.id)),
        simpleDocMarkdown: async () => null,
        readBytes: async (p) => bytes[p] ?? null,
      },
      list: async () => decks.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updatedAt })),
    },
    WS
  );

  it("a name two files share reads the one changed most recently, and says so", async () => {
    for (const ref of [
      "Atlas Copco 2024 results update",
      "atlas copco 2024 RESULTS update",
      "  Atlas Copco 2024 results update  ",
      "“Atlas Copco 2024 results update”",
    ]) {
      const got = await readDeck(ref);
      expect(got?.documentId, ref).toBe(NEWER);
      expect(got?.kind, ref).toBe("simpleslides");
      expect(got?.reading.ok, ref).toBe(true);
      if (got?.reading.ok) expect(got.reading.passages.join(" ")).toContain("SEK 34.0bn");
      expect(got?.note, ref).toContain(`document://${NEWER}`);
      expect(got?.note, ref).toContain(`document://${OLDER}`);
    }
  });

  it("a document:// address that carries the file's name reads the file, never 'not found'", async () => {
    const got = await readDeck("document://Atlas Copco 2024 results update");
    expect(got?.documentId).toBe(NEWER);
    expect(got?.reading.ok).toBe(true);
  });

  it("a deck by its address reads it, with no note when its name is its own", async () => {
    const got = await readDeck(`document://${OLDER}`);
    expect(got?.documentId).toBe(OLDER);
    expect(got?.reading.ok).toBe(true);
    expect(got?.note).toBeUndefined();
  });
});
