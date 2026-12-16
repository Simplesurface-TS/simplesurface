/**
 * Walk of 11 Nov (workspace afcd957a, run 7d49f088): the analyst selected the filed "Demand drivers" paragraph of "The
 * vacuum pump market in Europe" (five cited points, [9]–[13]) and asked "rewrite this more concisely". The record:
 *
 *   1. Moe's first edit kept every point and cited each [D9]–[D13]. The source check still cut 2 sentences and a
 *      phrase: the simpledoc's own citations are links ("[[9]](url)"), which docCitationsToD left as links, so no
 *      figure of the simpledoc counted as cited and none was masked as already checked.
 *   2. The correction round sent the edit again, citing "[[9]]"–"[[13]]". "[[13]]" became "[[D13]]", then the
 *      plain text "[[13]]" the walk saw; the figure sentences were cut again.
 *   3. So the edit was written twice (two versions, the line twice). Moe's answer quoted its own draft, not what
 *      landed.
 *
 * The paragraph, its addresses and Moe's two calls are the record's. The port applies the ops to a real Y.Doc the way
 * the write path does (routes/documents/simpledoc-sections.ts, whose own test covers it): [D n] back to [n], every
 * citation linked.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  applyBlockOps,
  applyMarkdownEdit,
  blockIdOf,
  deriveSnapshot,
  docToMarkdown,
  documentMap,
  emptyStateUpdate,
  ensureYIds,
  linkCitationNumbers,
  resolveDocCitations,
  type BlockOp,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import type { Filer } from "../file.js";
import { linkCitations } from "../../../moe-next/update/guards.js";

vi.mock("../file-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../file-store.js")>()),
  appendFiling: vi.fn(async () => {}),
}));
vi.mock("../update-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../update-store.js")>()),
  loadThread: vi.fn(async () => ({ id: "run-1", workspaceId: WS_ID })),
  loadThreadMessages: vi.fn(async () => []),
}));

const { editSimpledocTurn } = await import("../edit-simpledoc.js");

const DOC_ID = "11111111-1111-4111-8111-111111111111";
const WS_ID = "22222222-2222-4222-8222-222222222222";
/** Sources 1–8 stand in for the brief's other parts; 9–13 are the paragraph's, as the record has them. */
const URLS = new Map<number, string>([
  ...Array.from({ length: 8 }, (_, i) => [i + 1, `https://s${i + 1}.example.com/report`] as const),
  [9, "https://pava.eu/en/pava-semicon-report-q1-2024/"],
  [
    10,
    "https://www.morningstar.com/company-reports/1247283-atlas-copco-earnings-vacuum-pump-orders-lift-on-rising-semiconductor-demand-but-shares-expensive",
  ],
  [
    11,
    "https://www.airliquide.com/stories/industry/major-investment-europe-support-semiconductor-market-depth-look",
  ],
  [
    12,
    "https://www.edwardsvacuum.com/en-uk/news-and-events/edwards-officially-opens-new-flagship-stc-in-dublin",
  ],
  [13, "https://doi.org/10.1380/vss.67.176"],
]);

/** The paragraph as the filing wrote it (update/engine.ts linkCitations): every citation a link. */
const FILED = linkCitations(
  "Semiconductor is the key growth engine. The semiconductor market is expected to grow about 7% (estimate) a year " +
    "to US$1 trillion by 2030, driving fab capacity expansion in Europe [9]. Atlas Copco's vacuum order intake rose " +
    "10% organically in Q3 2024 on semiconductor demand [10]. European fab investment is materialising: Air Liquide " +
    "is investing more than €250 million in Dresden to supply a leading chipmaker [11], and Edwards opened a US$7.5 " +
    "million service centre in Dublin to support Irish semiconductor manufacturing [12]. Industrial demand " +
    "(chemicals, pharma, food) is steadier, with dry pumps displacing oil-sealed and water-ring pumps on " +
    "environmental grounds [13].",
  URLS
).markdown;

/** Moe's first call (pass "first"), word for word. */
const FIRST =
  "Semiconductor is the key growth engine: the chip market is expected to grow about 7% a year to US$1 trillion by " +
  "2030, expanding European fab capacity [D9]. Atlas Copco's vacuum orders rose 10% organically in Q3 2024 on " +
  "semiconductor demand [D10]. Fab investment is materialising — Air Liquide is investing over €250 million in " +
  "Dresden [D11] and Edwards opened a US$7.5 million service centre in Dublin [D12]. Industrial demand (chemicals, " +
  "pharma, food) is steadier, with dry pumps displacing oil-sealed and water-ring pumps on environmental grounds [D13].";

/** The correction round's call, word for word: the citations copied without their addresses. */
const AGAIN =
  "Semiconductor is the key growth engine: the chip market is expected to grow about 7% a year to US$1 trillion by " +
  "2030, driving European fab expansion [[9]]. Atlas Copco's vacuum orders rose 10% organically in Q3 2024 on " +
  "semiconductor demand [[10]]. Investment is materialising — Air Liquide is putting more than €250 million into " +
  "Dresden to supply a leading chipmaker [[11]], and Edwards opened a US$7.5 million service centre in Dublin " +
  "[[12]]. Industrial demand (chemicals, pharma, food) is steadier, with dry pumps displacing oil-sealed and " +
  "water-ring pumps on environmental grounds [[13]].";

function ydocOf(): Y.Doc {
  const md = [
    "# The vacuum pump market in Europe",
    "",
    "## 1 · Market size and outlook",
    "",
    `Europe's market was US$2.26 billion in 2025 ${linkCitations("[1]", URLS).markdown}.`,
    "",
    "## 2 · Competitive landscape",
    "",
    "Atlas Copco, Pfeiffer Vacuum, Busch Group and Edwards Vacuum lead.",
    "",
    "## 3 · Demand drivers",
    "",
    FILED,
    "",
    "## Sources",
    "",
    ...[...URLS].map(([n, u]) => `${n}. [Source ${n}](${u}) — ${u}`),
    "",
  ].join("\n");
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", md));
  ensureYIds(ydoc);
  return ydoc;
}

type B = { type: string; attrs?: Record<string, unknown>; content?: B[]; text?: string };
const plain = (b: B): string => (b.text ?? "") + (b.content ?? []).map(plain).join("");
const jsonOf = (ydoc: Y.Doc) => deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json as SimpleDocJSON;
const blockById = (json: SimpleDocJSON, id: string) =>
  ((json.content ?? []) as B[]).find((b) => blockIdOf(b as never) === id);

function turnOn(ydoc: Y.Doc) {
  const writes: { ops: BlockOp[] }[] = [];
  const port = {
    load: async (id: string) => {
      if (id !== DOC_ID) return { ok: false };
      const json = jsonOf(ydoc);
      const map = documentMap(json);
      return { ok: true, json, title: map.title, map, workspaceId: WS_ID };
    },
    applySections: async (_id: string, body: { ops: BlockOp[] }) => {
      writes.push(body);
      const known = new Set(documentMap(jsonOf(ydoc)).sources.map((s) => s.n));
      const ops = body.ops.map((op): BlockOp => {
        if (op.kind === "block_delete" || op.kind === "block_move") return op;
        return {
          ...op,
          markdown: linkCitationNumbers(resolveDocCitations(op.markdown, known), URLS),
        };
      });
      const r = applyBlockOps(ydoc, ops);
      if (!r.ok) return { ok: true, response: { results: [{ ok: false, reason: r.reason }] } };
      return {
        ok: true,
        response: {
          results: ops.map(() => ({ ok: true, sid: null, insertedSids: [] })),
          inverse: r.inverse,
          written: r.written,
          versionId: `v${writes.length}`,
          addedSourceNs: [],
        },
      };
    },
  };
  const filer = {
    ctxOf: () => ({ userId: "u", orgId: "o" }),
    portFor: () => port,
    queue: { run: async (_k: string, fn: () => Promise<string>) => fn() },
    now: () => new Date("2026-11-11T17:58:37Z"),
  } as unknown as Filer;
  const fastify = { db: {}, log: { warn: vi.fn(), info: vi.fn() } } as unknown as FastifyInstance;
  const emitted: unknown[] = [];
  const id = blockIdOf(
    ((jsonOf(ydoc).content ?? []) as B[]).find((b) =>
      plain(b).startsWith("Semiconductor")
    )! as never
  )!;
  const turn = editSimpledocTurn(fastify, filer, {} as FastifyRequest, {
    threadId: "run-1",
    message: "rewrite this more concisely",
    openDocumentId: DOC_ID,
    selection: { documentId: DOC_ID, blockIds: [id] },
    emit: (out) => emitted.push(out),
  });
  return { turn, writes, emitted, id, block: () => blockById(jsonOf(ydoc), id) };
}

/** The paragraph's citations as they stand in the simpledoc: each one's text and the address it links to. */
function citationsIn(block: B | undefined): { text: string; href: string | null }[] {
  return (block?.content ?? [])
    .filter((n) => /\[\d+\]/.test(n.text ?? ""))
    .map((n) => {
      const link = (n as { marks?: { type: string; attrs?: { href?: string } }[] }).marks?.find(
        (m) => m.type === "link"
      );
      return { text: n.text!, href: link?.attrs?.href ?? null };
    });
}
const ALL_FIVE = [9, 10, 11, 12, 13].map((n) => ({ text: `[${n}]`, href: URLS.get(n)! }));
const FIGURES = ["about 7%", "US$1 trillion", "10%", "€250 million", "US$7.5 million"];

describe("edit_simpledoc on a filed paragraph (walk of 11 Nov)", () => {
  it("Moe is shown the filed citations as [D n], and its first call keeps all five cited points", async () => {
    const ydoc = ydocOf();
    const { turn, writes, block, id } = turnOn(ydoc);
    const note = await turn.selectionText();
    expect(note).toContain("driving fab capacity expansion in Europe [D9].");
    expect(note).toContain("on environmental grounds [D13].");
    expect(note).not.toContain("](https://");

    const out = await turn.tool({ ops: [{ op: "replace", id, markdown: FIRST }] }, undefined);
    expect(out.text).toContain("Changed in the simpledoc");
    expect(out.text).not.toContain("left out");
    expect(writes).toHaveLength(1);
    const text = plain(block()!);
    for (const figure of FIGURES) expect(text).toContain(figure);
    // Every citation is a link to its source, as the filing wrote it; none is plain text.
    expect(citationsIn(block())).toEqual(ALL_FIVE);
    expect(text).not.toContain("[[");
    // Moe hears what landed, word for word, to quote it (never its own draft).
    expect(out.text).toContain("What the simpledoc now says there, word for word");
    expect(out.text).toContain(
      "Fab investment is materialising — Air Liquide is investing over €250 million in Dresden [D11]"
    );
  });

  it("the correction's call, citing '[[9]]'–'[[13]]', keeps every point and goes in as links, never plain text", async () => {
    const ydoc = ydocOf();
    const { turn, id, block } = turnOn(ydoc);
    await turn.selectionText();
    const out = await turn.tool({ ops: [{ op: "replace", id, markdown: AGAIN }] }, undefined);
    expect(out.text).toContain("Changed in the simpledoc");
    expect(out.text).not.toContain("left out");
    const text = plain(block()!);
    for (const figure of FIGURES) expect(text).toContain(figure);
    expect(text).not.toContain("[[");
    expect(citationsIn(block())).toEqual(ALL_FIVE);
  });

  it("a figure no source of the simpledoc backs is still left out, and the line says so", async () => {
    const ydoc = ydocOf();
    const { turn, id, block } = turnOn(ydoc);
    await turn.selectionText();
    const out = await turn.tool(
      {
        ops: [
          {
            op: "replace",
            id,
            markdown: `${FIRST} The European market will double to €4 billion by 2030 [D9].`,
          },
        ],
      },
      undefined
    );
    expect(out.text).toContain("I left out 1 sentence: its figure had no source.");
    const text = plain(block()!);
    expect(text).toContain("US$1 trillion");
    expect(text).not.toContain("€4 billion");
  });

  it("the same words sent again write nothing: one version, one line", async () => {
    const ydoc = ydocOf();
    const { turn, writes, emitted, id } = turnOn(ydoc);
    await turn.selectionText();
    const ops = [{ op: "replace", id, markdown: FIRST }];
    expect((await turn.tool({ ops }, undefined)).text).toContain("Changed in the simpledoc");
    const after = docToMarkdown(jsonOf(ydoc));
    const again = await turn.tool({ ops }, undefined);
    expect(again.text).toBe(
      "Nothing was changed: the simpledoc already says that, word for word. Don't call edit_simpledoc again for it."
    );
    expect(again).not.toHaveProperty("filingId");
    expect(writes).toHaveLength(1);
    expect(emitted).toHaveLength(1);
    expect(docToMarkdown(jsonOf(ydoc))).toBe(after);
  });
});
