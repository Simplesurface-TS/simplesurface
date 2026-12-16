/**
 * Point Moe at a passage: the analyst selects words in the open simpledoc and sends "rewrite this more concisely".
 * The selection rides on the message as a quote whose place names the simpledoc and its blocks (the "Ask Moe" shape);
 * the turn shows Moe those blocks with their codes and the part they sit in, and edit_simpledoc writes exactly the
 * selected block, with no look first. Unit level: the doc port and the filing store are fakes.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  applyMarkdownEdit,
  blockIdOf,
  deriveSnapshot,
  emptyStateUpdate,
  ensureYIds,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { moeQuotesSchema } from "@simplesurface/shared";
import type { Filer } from "../file.js";

vi.mock("../file-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../file-store.js")>()),
  appendFiling: vi.fn(async () => {}),
}));
vi.mock("../update-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../update-store.js")>()),
  loadThread: vi.fn(async () => ({
    id: "run-1",
    workspaceId: "22222222-2222-4222-8222-222222222222",
  })),
  loadThreadMessages: vi.fn(async () => []),
}));

const { editSimpledocTurn, simpledocSelection } = await import("../edit-simpledoc.js");
const { questionWithQuotes } = await import("../harness-turn.js");

const DOC_ID = "11111111-1111-4111-8111-111111111111";
const WS_ID = "22222222-2222-4222-8222-222222222222";

function docOf(): SimpleDocJSON {
  const md = [
    "# EV Report",
    "",
    "Opening line.",
    "",
    "## Market size",
    "",
    "The market reached $16.1B in 2024.",
    "",
    "Growth was steady through the year, and it was steady in every region that we looked at.",
    "",
    "## Pricing",
    "",
    "Prices fell.",
    "",
  ].join("\n");
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", md));
  ensureYIds(ydoc);
  return deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json;
}

type B = { type: string; attrs?: Record<string, unknown>; content?: B[]; text?: string };
const plain = (b: B): string => (b.text ?? "") + (b.content ?? []).map(plain).join("");
const idOf = (json: SimpleDocJSON, start: string) =>
  blockIdOf(((json.content ?? []) as B[]).find((b) => plain(b).startsWith(start))!)!;

function turnWith(
  json: SimpleDocJSON,
  selection: { documentId: string; blockIds: string[] } | null
) {
  const applied: {
    ops: { kind: string; id?: string; markdown?: string; expectHash?: string }[];
  }[] = [];
  const port = {
    load: async (id: string) =>
      id === DOC_ID
        ? { ok: true, json, title: "EV Report", map: { title: "EV Report" }, workspaceId: WS_ID }
        : { ok: false },
    applySections: async (_id: string, body: (typeof applied)[number]) => {
      applied.push(body);
      return {
        ok: true,
        response: {
          results: body.ops.map(() => ({ ok: true })),
          inverse: [],
          versionId: "v1",
          addedSourceNs: [],
          written: body.ops.map((o) => (o.id ? [o.id] : [])),
        },
      };
    },
  };
  const filer = {
    ctxOf: () => ({ userId: "u", orgId: "o" }),
    portFor: () => port,
    queue: { run: async (_k: string, fn: () => Promise<string>) => fn() },
    now: () => new Date("2026-11-11T10:00:00Z"),
  } as unknown as Filer;
  const fastify = {
    db: {},
    log: { warn: vi.fn(), info: vi.fn() },
  } as unknown as FastifyInstance;
  const emitted: unknown[] = [];
  const turn = editSimpledocTurn(fastify, filer, {} as FastifyRequest, {
    threadId: "run-1",
    message: "Rewrite this more concisely",
    openDocumentId: DOC_ID,
    selection,
    emit: (out) => emitted.push(out),
  });
  return { turn, applied, emitted };
}

describe("Point Moe at a passage", () => {
  it("the request takes the selection as a simpledoc passage: words cut, blocks capped", () => {
    const place = {
      documentId: DOC_ID,
      kind: "simpledoc",
      name: "EV Report",
      paragraphs: [],
      blockIds: ["bidpara001"],
    };
    const [q] = moeQuotesSchema.parse([{ text: "x".repeat(5000), place }]);
    expect(q!.text).toHaveLength(2000);
    expect(q!.text.endsWith("…")).toBe(true);
    expect(q!.place).toEqual(place);
    const many = { ...place, blockIds: Array.from({ length: 51 }, (_, i) => `b${i}`) };
    expect(moeQuotesSchema.safeParse([{ text: "Growth", place: many }]).success).toBe(false);
    expect(
      moeQuotesSchema.safeParse([{ text: "Growth", place: { ...place, documentId: "nope" } }])
        .success
    ).toBe(false);
  });

  it("'rewrite this more concisely' on a selection: Moe is shown the block and its part, and edits exactly it", async () => {
    const json = docOf();
    const growth = idOf(json, "Growth was steady");
    const quote = {
      text: "Growth was steady through the year",
      place: {
        documentId: DOC_ID,
        kind: "simpledoc" as const,
        name: "EV Report",
        paragraphs: [],
        blockIds: [growth],
      },
    };
    const selection = simpledocSelection([quote]);
    expect(selection).toEqual({ documentId: DOC_ID, blockIds: [growth] });
    const { turn, applied, emitted } = turnWith(json, selection);

    // The question as Moe reads it: the passage, then the selection's blocks with their codes and where they sit.
    const note = await turn.selectionText();
    const question = [questionWithQuotes("Rewrite this more concisely", [quote]), note].join(
      "\n\n"
    );
    expect(question).toContain("Growth was steady through the year");
    expect(question).toContain("Their message: Rewrite this more concisely");
    expect(question).toContain('The analyst selected text in the simpledoc "EV Report"');
    expect(question).toContain("The selection is in “Market size”.");
    expect(question).toContain(`[p·${growth}] Growth was steady`);
    expect(question).not.toContain("Prices fell");

    // Moe answers with the code it was shown (no look first): the edit lands on that block only.
    const code = /\[p·([a-z0-9]+)\] Growth/.exec(note)![1]!;
    const out = await turn.tool(
      { ops: [{ op: "replace", id: `[p·${code}]`, markdown: "Growth was steady everywhere." }] },
      undefined
    );
    expect(out.text).toContain('Changed in the simpledoc "EV Report"');
    expect(applied).toHaveLength(1);
    expect(applied[0]!.ops).toEqual([
      expect.objectContaining({
        kind: "block_replace",
        id: growth,
        markdown: "Growth was steady everywhere.",
        expectHash: expect.any(String),
      }),
    ]);
    expect(emitted).toHaveLength(1);
  });

  it("without the selection, a block Moe was not shown is refused: it must look first", async () => {
    const json = docOf();
    const growth = idOf(json, "Growth was steady");
    const { turn, applied } = turnWith(json, null);
    expect(await turn.selectionText()).toBe("");
    const out = await turn.tool(
      { ops: [{ op: "replace", id: growth, markdown: "Growth held." }] },
      undefined
    );
    expect(out.text).toContain("was not shown to you this turn");
    expect(applied).toHaveLength(0);
  });

  it("a selection across parts names each part", async () => {
    const json = docOf();
    const { turn } = turnWith(json, {
      documentId: DOC_ID,
      blockIds: [idOf(json, "Growth was steady"), idOf(json, "Prices fell")],
    });
    expect(await turn.selectionText()).toContain(
      "The selection is in “Market size” and “Pricing”."
    );
  });
});
