/**
 * The shared write path (in-process: loadSimpleDocForUpdate, applySimpleDocSections — section ops for filings, block
 * ops for edit_simpledoc) and the version routes (versions, restore).
 *
 * A real Hocuspocus server (so load → transact → store is the production chain)
 * over a stub database that answers by SELECT shape. What this cannot
 * prove: RLS and the SQL itself (prune, jsonb merge) — those need Postgres
 * (CI db-tests job); here the stub records the calls instead.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Hocuspocus } from "@hocuspocus/server";
import type * as HocuspocusModule from "../../../lib/simpledoc/hocuspocus.js";
import {
  applyMarkdownEdit,
  deriveSnapshot,
  docToMarkdown,
  documentMap,
  emptyStateUpdate,
  blockHashes,
  blockIdOf,
  type DocMap,
  type InverseOp,
} from "@simplesurface/simpledoc";

let currentHocuspocus: Hocuspocus | null = null;
vi.mock("../../../lib/simpledoc/hocuspocus.js", async (importOriginal) => {
  const actual = await importOriginal<typeof HocuspocusModule>();
  return { ...actual, getSimpledocHocuspocus: () => currentHocuspocus! };
});

import { createSimpledocHocuspocus } from "../../../lib/simpledoc/hocuspocus.js";
import simpledocSectionsRoutes, {
  analystEditedSids,
  applySimpleDocSections,
  loadSimpleDocForUpdate,
} from "../simpledoc-sections.js";
import { undoFilingOnYDoc } from "../../../moe-next/filing/undo.js";

const USER_ID = "00000000-0000-0000-0000-00000d1ec701";
const ORG_ID = "00000000-0000-0000-0000-00000d1ec702";
const WS_ID = "00000000-0000-0000-0000-00000d1ec703";
const DOC_ID = "00000000-0000-0000-0000-00000d1ec704";

const SEED = [
  "# Report",
  "",
  "Intro.",
  "",
  "## Market",
  "",
  "Market was $10B [1].",
  "",
  "## Players",
  "",
  "Some players.",
  "",
  "## Sources",
  "",
  "1. [One](https://one.com) — https://one.com",
  "",
].join("\n");

interface VersionRow {
  id: string;
  yjsState: Uint8Array;
  contentJson: unknown;
  wordCount: number;
  reason: string;
  createdBy: string;
  createdAt: Date;
  moeUpdateId: string | null;
  moeSectionHashes: Record<string, string>;
}

interface Harness {
  fastify: FastifyInstance;
  hocuspocus: Hocuspocus;
  events: string[];
  row: {
    yjsState: Uint8Array;
    contentJson: unknown;
    version: number;
    wordCount: number;
    moeSectionHashes: Record<string, string>;
  };
  versions: VersionRow[];
  role: "owner" | "editor" | "viewer" | null;
}

function makeHarness(): Harness {
  const seed = new Uint8Array(applyMarkdownEdit(emptyStateUpdate(), "replace", SEED));
  const snap = deriveSnapshot(seed);
  let nextId = 1;
  const h: Harness = {
    fastify: null as unknown as FastifyInstance,
    hocuspocus: null as unknown as Hocuspocus,
    events: [],
    row: {
      yjsState: seed,
      contentJson: snap.json,
      version: 1,
      wordCount: snap.wordCount,
      moeSectionHashes: {},
    },
    versions: [],
    role: "owner",
  };

  function thenable<T>(rows: () => T[], onAwait?: () => void) {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      returning: () => chain,
      then: <U>(cb: (r: T[]) => U) => {
        onAwait?.();
        return Promise.resolve(cb(rows()));
      },
    };
    return chain;
  }

  const db = {
    select(shape?: Record<string, unknown>) {
      if (shape && "format" in shape)
        return thenable(() => [{ workspaceId: WS_ID, format: "simpledoc" }]);
      if (shape && "role" in shape) return thenable(() => (h.role ? [{ role: h.role }] : []));
      if (shape && "yjsState" in shape) {
        return thenable(
          () => [{ yjsState: h.row.yjsState }],
          () => h.events.push("fetch")
        );
      }
      if (shape && "version" in shape) return thenable(() => [{ ...h.row }]);
      if (shape && "reason" in shape) {
        return thenable(() => [...h.versions].sort((a, b) => +b.createdAt - +a.createdAt));
      }
      if (shape && "moeSectionHashes" in shape) {
        // Restore's version lookup (the stub cannot read the where: newest-but-one = the target in tests).
        return thenable(() => h.versions.filter((v) => v.id === targetVersion));
      }
      return thenable(() => h.versions.map((v) => ({ id: v.id })));
    },
    insert() {
      return {
        values(v: Omit<VersionRow, "id" | "createdAt">) {
          const row: VersionRow = {
            ...v,
            id: `00000000-0000-0000-0000-${String(nextId++).padStart(12, "0")}`,
            createdAt: new Date(Date.now() + nextId),
          };
          return thenable(
            () => [{ id: row.id }],
            () => {
              if (!h.versions.includes(row)) {
                h.versions.push(row);
                h.events.push(`version:${v.reason}`);
              }
            }
          );
        },
      };
    },
    delete() {
      return {
        where: () =>
          thenable(
            () => [],
            () => h.events.push("delete-version")
          ),
      };
    },
    update() {
      return {
        set(payload: Record<string, unknown>) {
          if ("yjsState" in payload) {
            return thenable(
              () => [{ documentId: DOC_ID }],
              () => {
                const state = new Uint8Array(payload.yjsState as Uint8Array);
                h.row = {
                  ...h.row,
                  yjsState: state,
                  contentJson: deriveSnapshot(state).json,
                  version: h.row.version + 1,
                };
                h.events.push("store");
              }
            );
          }
          return thenable(
            () => [],
            () => {
              const v = payload.moeSectionHashes;
              if (v && typeof v === "object" && !("queryChunks" in (v as object))) {
                h.row.moeSectionHashes = v as Record<string, string>;
              } else {
                // `moe_section_hashes || $json` — the stub applies the merge itself.
                const chunks = (v as { queryChunks: unknown[] }).queryChunks;
                const json = chunks.find((c) => typeof c === "string" && c.startsWith("{")) as
                  | string
                  | undefined;
                const param = chunks
                  .map((c) => (c as { value?: unknown }).value)
                  .find((x) => typeof x === "string" && x.startsWith("{")) as string | undefined;
                h.row.moeSectionHashes = {
                  ...h.row.moeSectionHashes,
                  ...JSON.parse(json ?? param ?? "{}"),
                };
              }
              h.events.push("update-hashes");
            }
          );
        },
      };
    },
    execute: async () => [],
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };

  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as unknown as FastifyInstance["db"]);
  fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
    request.authUser = { id: USER_ID, activeOrgId: ORG_ID };
  });
  h.hocuspocus = createSimpledocHocuspocus({
    db,
    redis: null,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  } as unknown as FastifyInstance);
  h.fastify = fastify;
  return h;
}

let targetVersion = "";

describe("smart update routes", () => {
  let h: Harness;

  beforeEach(async () => {
    h = makeHarness();
    currentHocuspocus = h.hocuspocus;
    await h.fastify.register(simpledocSectionsRoutes);
    await h.fastify.ready();
  });

  afterEach(async () => {
    await h.fastify.close();
    currentHocuspocus = null;
  });

  const ctx = { userId: USER_ID, orgId: ORG_ID };
  const getMap = async (): Promise<DocMap & { analystEdited: string[] }> => {
    const out = await loadSimpleDocForUpdate(h.fastify, ctx, DOC_ID);
    if (!out.ok) throw new Error(out.error);
    return { ...out.map, analystEdited: out.analystEdited };
  };
  /** A write ("sections", in process, answered like a route) or a version route. */
  const post = async (url: string, payload?: unknown) => {
    if (url !== "sections")
      return h.fastify.inject({
        method: "POST",
        url: `/documents/${DOC_ID}/simpledoc/${url}`,
        payload: payload as never,
      });
    const out = await applySimpleDocSections(h.fastify, ctx, DOC_ID, payload as never);
    return out.ok
      ? { statusCode: 200, json: () => out.response as never }
      : { statusCode: out.status, json: () => ({ error: out.error }) as never };
  };
  const md = () => docToMarkdown(deriveSnapshot(h.row.yjsState).json);

  it("the map gives the outline, with sids", async () => {
    const map = await getMap();
    expect(map.title).toBe("Report");
    expect(map.sections.map((s) => [s.number, s.title])).toEqual([
      ["", "Report"],
      ["1", "Market"],
      ["2", "Players"],
    ]);
    expect(map.sources).toEqual([{ n: 1, title: "One", url: "https://one.com" }]);
    expect(map.analystEdited).toEqual([]);
  });

  it("reading the map gives a legacy document's headings (and blocks) ids (editor), once", async () => {
    const legacy = new Y.Doc();
    Y.applyUpdate(legacy, h.row.yjsState);
    legacy.transact(() => {
      for (const el of legacy.getXmlFragment("default").toArray()) {
        if (el instanceof Y.XmlElement && el.nodeName === "heading") el.removeAttribute("sid");
      }
    });
    h.row.yjsState = Y.encodeStateAsUpdate(legacy);
    h.row.contentJson = deriveSnapshot(h.row.yjsState).json;
    expect(documentMap(h.row.contentJson).sections.every((s) => s.sid === "")).toBe(true);

    const map = await getMap();
    expect(map.sections.every((s) => /^[a-z0-9]{10}$/.test(s.sid))).toBe(true);
    expect(h.events.filter((e) => e === "store")).toHaveLength(1);
    // Stored: the next read needs no write.
    const again = await getMap();
    expect(again.sections.map((s) => s.sid)).toEqual(map.sections.map((s) => s.sid));
    expect(h.events.filter((e) => e === "store")).toHaveLength(1);
  });

  it("a write: version first, then ops + Sources merge in one write, then Moe's hashes", async () => {
    const map = await getMap();
    const market = map.sections[1]!;
    h.events.length = 0;

    const res = await post("sections", {
      reason: "Moe update: market",
      moeUpdateId: "upd_1",
      ops: [
        {
          kind: "replace_section",
          sid: market.sid,
          expectHash: market.hash,
          markdown: "## Market\n\nMarket is $12B [1], up from $10B [2].",
        },
        { kind: "insert_end", markdown: "## Outlook\n\nGrowth ahead [2]." },
      ],
      sources: [
        { localN: 1, title: "New report", url: "https://new.com/r" },
        { localN: 2, title: "One again", url: "https://www.one.com/" },
      ],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.results).toHaveLength(2);
    expect(body.results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    expect(body.versionId).toBe(h.versions[0]!.id);
    // The snapshot is the state BEFORE the write, and its name says so (f-dc11: "Moe filed: …" read as the filing).
    expect(h.versions[0]).toMatchObject({
      reason: "Before Moe update: market",
      moeUpdateId: "upd_1",
    });
    expect(docToMarkdown(deriveSnapshot(h.versions[0]!.yjsState).json)).toContain(
      "Market was $10B"
    );

    // Order: snapshot saved, then the store of the change, then the hashes.
    expect(h.events.indexOf("version:Before Moe update: market")).toBeLessThan(
      h.events.indexOf("store")
    );
    expect(h.events.indexOf("store")).toBeLessThan(h.events.indexOf("update-hashes"));

    // Sources renumbered: one.com keeps [1], the new report becomes [2].
    const text = md();
    expect(text).toContain("Market is $12B [2], up from $10B [1].");
    expect(text).toContain("Growth ahead [1].");
    expect(text.match(/## Sources/g)).toHaveLength(1);
    expect(text).toContain("2. [New report](https://new.com/r)");
    expect(text.indexOf("## Outlook")).toBeLessThan(text.indexOf("## Sources"));

    // Moe's hashes recorded for the replaced and the inserted section.
    const after = documentMap(deriveSnapshot(h.row.yjsState).json);
    const outlook = after.sections.find((s) => s.title === "Outlook")!;
    expect(h.row.moeSectionHashes[market.sid]).toBe(after.sections[1]!.hash);
    expect(h.row.moeSectionHashes[outlook.sid]).toBe(outlook.hash);
  });

  it("a write: a filing mark survives the write path and lands as moeFiling; undo removes exactly those", async () => {
    const market = (await getMap()).sections[1]!;
    const res = await post("sections", {
      reason: "Moe filed: market",
      moeUpdateId: "fil-1",
      ops: [
        {
          kind: "append_to_section",
          sid: market.sid,
          expectHash: market.hash,
          markdown: "Estimates differ by method.\n\n- one\n- two",
          mark: "fil-1",
        },
        { kind: "insert_end", markdown: "## Outlook\n\nGrowth ahead.", mark: "fil-1" },
      ],
      sources: [],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    const blocks = (deriveSnapshot(h.row.yjsState).json.content ?? []) as {
      type: string;
      attrs?: Record<string, unknown>;
    }[];
    const marked = blocks.filter((b) => b.attrs?.moeFiling === "fil-1").map((b) => b.type);
    // The appended paragraph and list, the new heading and its paragraph; nothing the analyst wrote.
    expect(marked).toEqual(["paragraph", "bulletList", "heading", "paragraph"]);

    const live = new Y.Doc();
    Y.applyUpdate(live, h.row.yjsState);
    const out = undoFilingOnYDoc(live, { filingId: "fil-1", placeholders: [], figure: null });
    expect(out).toMatchObject({ ok: true, removed: 4 });
    expect(docToMarkdown(deriveSnapshot(Y.encodeStateAsUpdate(live)).json)).toBe(
      docToMarkdown(
        deriveSnapshot(new Uint8Array(applyMarkdownEdit(emptyStateUpdate(), "replace", SEED))).json
      )
    );
  });

  it("an analyst edit after Moe's write shows up in analystEdited", async () => {
    const market = (await getMap()).sections[1]!;
    await post("sections", {
      reason: "r",
      ops: [
        { kind: "append_to_section", sid: market.sid, expectHash: market.hash, markdown: "More." },
      ],
    });
    expect((await getMap()).analystEdited).toEqual([]);
    // The analyst types into Market.
    const conn = await h.hocuspocus.openDirectConnection(DOC_ID, {
      userId: USER_ID,
      orgId: ORG_ID,
      name: "",
      color: "",
    });
    await conn.transact((doc) => {
      const body = doc.getXmlFragment("default").toArray()[3] as Y.XmlElement;
      (body.get(0) as Y.XmlText).insert(0, "Analyst: ");
    });
    await conn.disconnect();
    expect((await getMap()).analystEdited).toEqual([market.sid]);
  });

  it("when every op fails nothing is written and no version is kept", async () => {
    const res = await post("sections", {
      reason: "r",
      ops: [{ kind: "replace_section", sid: "nosuchsid0", expectHash: "x", markdown: "x" }],
      sources: [{ localN: 1, title: "N", url: "https://n.com" }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      versionId: null,
      results: [{ ok: false, reason: "missing" }],
    });
    expect(h.events).toContain("delete-version");
    expect(md()).not.toContain("n.com");
  });

  it("a viewer can read the map and versions but not write", async () => {
    h.role = "viewer";
    await getMap();
    expect(
      (await h.fastify.inject({ method: "GET", url: `/documents/${DOC_ID}/simpledoc/versions` }))
        .statusCode
    ).toBe(200);
    const res = await post("sections", {
      reason: "r",
      ops: [{ kind: "insert_end", markdown: "x" }],
    });
    expect(res.statusCode).toBe(403);
    expect(h.events).not.toContain("fetch");
  });

  it("rejects a malformed body with 400", async () => {
    const res = await post("sections", { reason: "", ops: [] });
    expect(res.statusCode).toBe(400);
  });

  it("restore puts a version back (after snapshotting the current state) and its Moe hashes", async () => {
    const market = (await getMap()).sections[1]!;
    const res1 = await post("sections", {
      reason: "Moe update",
      ops: [
        {
          kind: "replace_section",
          sid: market.sid,
          expectHash: market.hash,
          markdown: "Rewritten.",
        },
      ],
    });
    targetVersion = res1.json().versionId;
    expect(md()).toContain("Rewritten.");

    const res = await post(`versions/${targetVersion}/restore`);
    expect(res.statusCode).toBe(200);
    expect(h.versions.at(-1)!.reason).toBe("Before restore");
    expect(docToMarkdown(deriveSnapshot(h.versions.at(-1)!.yjsState).json)).toContain("Rewritten.");
    expect(md()).toContain("Market was $10B");
    expect(md()).not.toContain("Rewritten.");
    expect(h.row.moeSectionHashes).toEqual({}); // as before the Moe update
    // The section keeps its sid through the round trip.
    expect((await getMap()).sections[1]!.sid).toBe(market.sid);

    const list = await h.fastify.inject({
      method: "GET",
      url: `/documents/${DOC_ID}/simpledoc/versions`,
    });
    expect(list.json().map((v: { reason: string }) => v.reason)).toEqual([
      "Before restore",
      "Before Moe update",
    ]);
  });

  it("restore refuses a blank version: nothing is written, not even Before restore (f-dc11)", async () => {
    // The version saved before Moe's first filing into a new simpledoc: one empty paragraph.
    const blank = new Uint8Array(emptyStateUpdate());
    h.versions.push({
      id: "00000000-0000-0000-0000-0000000b1a00",
      yjsState: blank,
      contentJson: deriveSnapshot(blank).json,
      wordCount: 0,
      reason: "Before Moe filed: Add the week's news",
      createdBy: USER_ID,
      createdAt: new Date(),
      moeUpdateId: null,
      moeSectionHashes: {},
    });
    targetVersion = "00000000-0000-0000-0000-0000000b1a00";
    const before = md();
    h.events.length = 0;

    const res = await post(`versions/${targetVersion}/restore`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "version_empty" });
    expect(res.json().message).toMatch(/blank simpledoc/);
    expect(md()).toBe(before);
    expect(h.versions).toHaveLength(1);
    expect(h.events.filter((e) => e.startsWith("version:") || e === "store")).toEqual([]);
  });

  /** The current top-level blocks with their ids and the hashes a look would hold. */
  const blocksNow = async () => {
    const out = await loadSimpleDocForUpdate(h.fastify, ctx, DOC_ID);
    if (!out.ok) throw new Error(out.error);
    const blocks = (out.json.content ?? []) as { type: string; attrs?: Record<string, unknown> }[];
    const hashes = blockHashes(blocks as never);
    const text = (b: unknown): string =>
      JSON.stringify(b)
        .match(/"text":"([^"]*)"/g)
        ?.map((t) => t.slice(8, -1))
        .join("") ?? "";
    const idOf = (start: string) => blockIdOf(blocks.find((b) => text(b).startsWith(start))!)!;
    return { blocks, hashes, idOf };
  };

  it("block ops: one write, all applied, [D n] back to [n], marked, with their undo", async () => {
    const { hashes, idOf } = await blocksNow();
    const market = idOf("Market was");
    const players = idOf("Some players");
    const res = await post("sections", {
      reason: "Moe edit: market",
      moeUpdateId: "edit-1",
      ops: [
        {
          kind: "block_replace",
          id: market,
          expectHash: hashes.get(market)!.block,
          markdown: "Market was $10B [D1], now bigger [1].",
          mark: "edit-1",
        },
        { kind: "block_delete", id: players, expectHash: hashes.get(players)!.whole },
      ],
      sources: [{ localN: 1, title: "New report", url: "https://new.com/r" }],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { versionId: string; inverse: InverseOp[]; results: unknown[] };
    expect(body.results).toEqual([
      { ok: true, sid: null, insertedSids: [] },
      { ok: true, sid: null, insertedSids: [] },
    ]);
    expect(body.versionId).toBe(h.versions[0]!.id);
    // Each citation goes in as a filing writes it, a link to its source (walk of 11 Nov: never plain "[[13]]").
    expect(md()).toContain(
      "Market was $10B [[1]](https://one.com), now bigger [[2]](https://new.com/r)."
    );
    expect(md()).not.toContain("Some players.");
    expect(md()).toContain("2. [New report](https://new.com/r)");
    // An analyst's (or no one's) part stays so: the edit records no Moe hash for it.
    expect(h.row.moeSectionHashes).toEqual({});
    const live = new Y.Doc();
    Y.applyUpdate(live, h.row.yjsState);
    const marked = (deriveSnapshot(Y.encodeStateAsUpdate(live)).json.content ?? []).filter(
      (b) => (b as { attrs?: Record<string, unknown> }).attrs?.moeFiling === "edit-1"
    );
    expect(marked).toHaveLength(1);
    const undo = undoFilingOnYDoc(live, {
      filingId: "edit-1",
      inverse: body.inverse,
      placeholders: [],
      figure: null,
    });
    expect(undo).toMatchObject({ ok: true, changed: true });
    const back = docToMarkdown(deriveSnapshot(Y.encodeStateAsUpdate(live)).json);
    expect(back).toContain("Market was $10B [1].");
    expect(back).toContain("Some players.");
    expect(back).not.toContain("now bigger");
  });

  it("block ops are all or nothing: one stale op writes nothing and keeps no version", async () => {
    const { hashes, idOf } = await blocksNow();
    const market = idOf("Market was");
    const before = md();
    const res = await post("sections", {
      reason: "r",
      ops: [
        {
          kind: "block_replace",
          id: market,
          expectHash: hashes.get(market)!.block,
          markdown: "New.",
        },
        { kind: "block_delete", id: idOf("Some players"), expectHash: "stale" },
      ],
    });
    expect(res.json()).toMatchObject({
      versionId: null,
      results: [
        { ok: false, reason: "skipped" },
        { ok: false, reason: "changed" },
      ],
    });
    expect(md()).toBe(before);
    expect(h.events).toContain("delete-version");
  });

  it("a block op never writes into a block someone's caret is in; elsewhere it applies", async () => {
    const { hashes, idOf } = await blocksNow();
    const market = idOf("Market was");
    const players = idOf("Some players");
    // The analyst's editor holds the document open with its caret in the Market paragraph.
    const conn = await h.hocuspocus.openDirectConnection(DOC_ID, {
      userId: USER_ID,
      orgId: ORG_ID,
      name: "",
      color: "",
    });
    const doc = conn.document!;
    const el = doc
      .getXmlFragment("default")
      .toArray()
      .find((e) => e instanceof Y.XmlElement && e.getAttribute("bid") === market) as Y.XmlElement;
    const at = Y.relativePositionToJSON(
      Y.createRelativePositionFromTypeIndex(el.get(0) as Y.XmlText, 3)
    );
    // (Hocuspocus keeps the server's own state null; a client's state arrives as an awareness update. The test sets
    // the document's state directly: caretsOf reads every state the document's awareness holds.)
    doc.awareness!.setLocalState({ cursor: { anchor: at, head: at } });
    try {
      const busy = await post("sections", {
        reason: "r",
        ops: [
          {
            kind: "block_replace",
            id: market,
            expectHash: hashes.get(market)!.block,
            markdown: "X.",
          },
        ],
      });
      expect(busy.json()).toMatchObject({
        versionId: null,
        results: [{ ok: false, reason: "busy" }],
      });
      const ok = await post("sections", {
        reason: "r",
        ops: [
          {
            kind: "block_replace",
            id: players,
            expectHash: hashes.get(players)!.block,
            markdown: "Two players.",
          },
        ],
      });
      expect(ok.json()).toMatchObject({ results: [{ ok: true }] });
    } finally {
      doc.awareness!.setLocalState(null);
      await conn.disconnect();
    }
    expect(md()).toContain("Two players.");
    expect(md()).toContain("Market was $10B [1].");
  });

  it("section and block ops never go in one write", async () => {
    const res = await post("sections", {
      reason: "r",
      ops: [
        { kind: "insert_end", markdown: "x" },
        { kind: "block_delete", id: "abcdefghij", expectHash: "x" },
      ],
    });
    expect(res.statusCode).toBe(400);
  });

  it("restore of an unknown version is a 404", async () => {
    targetVersion = "none";
    const res = await post("versions/00000000-0000-0000-0000-000000000999/restore");
    expect(res.statusCode).toBe(404);
  });
});

describe("analystEditedSids", () => {
  it("lists only sections Moe wrote whose hash has changed", () => {
    const map = {
      title: null,
      sources: [],
      preambleWords: 0,
      sections: [
        { sid: "a", hash: "1" },
        { sid: "b", hash: "2" },
        { sid: "c", hash: "3" },
      ],
    } as unknown as DocMap;
    expect(analystEditedSids(map, { a: "1", b: "x" })).toEqual(["b"]);
  });
});
