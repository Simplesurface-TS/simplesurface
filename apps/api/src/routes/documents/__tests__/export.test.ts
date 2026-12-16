/**
 * POST /documents/:docId/export/docx — the route's own logic with the database and the file store faked: what it
 * reads, what it refuses, and what it saves. (The Word file itself is tested in moe-next/writers/__tests__.)
 * GET /documents/:docId/download/docx|pdf: a simpledoc's Download. Any member, the file itself, nothing saved; the PDF
 * is the Word file printed by the Document Server (faked here), or a 503 in our words.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  selects: [] as unknown[][],
  inserted: [] as Record<string, unknown>[],
  access: true,
  role: "editor" as "owner" | "editor" | "viewer",
  stored: [] as { path: string; bytes: Buffer; mime: string }[],
  files: {} as Record<string, Buffer>,
}));

vi.mock("../../../db/with-rls.js", () => ({
  withRLS: async (_db: unknown, _ctx: unknown, fn: (tx: unknown) => unknown) => {
    const tx = {
      select: () => ({
        from: () => {
          // One queued result per query, taken when the query is awaited (with or without .limit()).
          const take = () => Promise.resolve(state.selects.shift() ?? []);
          const where = () => ({
            limit: take,
            then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
              take().then(ok, bad),
          });
          return { where };
        },
      }),
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          state.inserted.push(v);
          return { returning: async () => [{ id: "new-doc-id" }] };
        },
      }),
    };
    return fn(tx);
  },
}));
vi.mock("../../../lib/authz.js", () => ({
  requireWorkspaceAccess: async (
    _tx: unknown,
    reply: { status: (n: number) => { send: (b: unknown) => void } }
  ) => {
    if (state.access) return { role: state.role };
    reply.status(404).send({ error: "workspace_not_found" });
    return null;
  },
}));
const pdf = vi.hoisted(() => ({
  docxToPdf: vi.fn(async (_ws: string, _docx: Buffer, _title: string) =>
    Buffer.from("%PDF-1.7\n%fake\n%%EOF")
  ),
}));
vi.mock("../../../lib/simpledoc-pdf.js", () => pdf);
vi.mock("../../../lib/file-store.js", () => ({
  putFile: async (path: string, bytes: Buffer, mime: string) => {
    state.stored.push({ path, bytes, mime });
  },
  getFile: async (path: string) => state.files[path] ?? null,
}));

import documentExportRoutes from "../export.js";

const doc = (format = "simpledoc") => [
  { id: "d1", workspaceId: "w1", title: "Harbor: 2025", format },
];
const content = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Harbor report" }] },
    { type: "paragraph", content: [{ type: "text", text: "Revenue grew." }] },
  ],
};

describe("POST /documents/:docId/export/docx", () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    state.selects = [];
    state.inserted = [];
    state.stored = [];
    state.access = true;
    state.role = "editor";
    state.files = {};
    app = Fastify({ logger: false });
    app.decorate("db", {} as never);
    app.decorate("authenticate", async (req: { authUser?: unknown }) => {
      req.authUser = { id: "u1", activeOrgId: "o1" };
    });
    await app.register(documentExportRoutes);
  });

  it("saves a Word file in the same workspace and returns its document id and name", async () => {
    state.selects = [doc(), [{ contentJson: content }], [{ position: 3 }]];
    const res = await app.inject({ method: "POST", url: "/documents/d1/export/docx" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ documentId: "new-doc-id", fileName: "Harbor 2025.docx" });
    expect(state.stored).toHaveLength(1);
    expect(state.stored[0]!.path).toMatch(/^workspaces\/w1\/\d+-Harbor 2025\.docx$/);
    expect(state.stored[0]!.mime).toContain("wordprocessingml");
    expect(strFromU8(unzipSync(state.stored[0]!.bytes)["word/document.xml"]!)).toContain(
      "Revenue grew."
    );
    expect(state.inserted[0]).toMatchObject({
      workspaceId: "w1",
      title: "Harbor 2025.docx",
      format: "docx",
      position: 4,
      uploadedBy: "u1",
    });
  });

  it("embeds the report's own pictures and puts a line in place of one it cannot read", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    // A 1×1 PNG.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );
    state.files[`images/w1/${id}.png`] = png;
    const withPictures = {
      type: "doc",
      content: [
        ...content.content,
        {
          type: "image",
          attrs: { src: `https://api.example.test/api/images/${id}`, alt: "Shelf" },
        },
        { type: "image", attrs: { src: "https://elsewhere.example.com/cat.png", alt: "Cat" } },
        { type: "paragraph", content: [{ type: "text", text: "After the pictures." }] },
      ],
    };
    const row = {
      gcsPath: `images/w1/${id}.png`,
      mimeType: "image/png",
      sizeBytes: png.length,
      widthPx: 320,
      heightPx: 240,
    };
    state.selects = [doc(), [{ contentJson: withPictures }], [row], [{ position: 0 }]];
    const res = await app.inject({ method: "POST", url: "/documents/d1/export/docx" });
    expect(res.statusCode).toBe(200);
    expect(res.json().note).toBe("1 image could not be included.");
    const files = unzipSync(state.stored[0]!.bytes);
    expect(files["word/media/image1.png"]).toEqual(new Uint8Array(png));
    const xml = strFromU8(files["word/document.xml"]!);
    expect(xml).toContain(`<wp:extent cx="${320 * 9525}" cy="${240 * 9525}"/>`);
    expect(xml).toContain("Image could not be included.");
    expect(xml).toContain("After the pictures.");
  });

  it("gives a viewer the file as a download and adds nothing to the workspace (K2)", async () => {
    state.role = "viewer";
    state.selects = [doc(), [{ contentJson: content }]];
    const res = await app.inject({ method: "POST", url: "/documents/d1/export/docx" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("wordprocessingml");
    expect(res.headers["content-disposition"]).toBe(
      "attachment; filename*=UTF-8''Harbor%202025.docx"
    );
    expect(strFromU8(unzipSync(new Uint8Array(res.rawPayload))["word/document.xml"]!)).toContain(
      "Revenue grew."
    );
    expect(state.inserted).toHaveLength(0);
    expect(state.stored).toHaveLength(0);
  });

  it("refuses an empty document", async () => {
    state.selects = [doc(), [{ contentJson: null }]];
    const res = await app.inject({ method: "POST", url: "/documents/d1/export/docx" });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("document_empty");
    expect(state.stored).toHaveLength(0);
  });

  it("is for simple.docs only", async () => {
    state.selects = [doc("pdf")];
    const res = await app.inject({ method: "POST", url: "/documents/d1/export/docx" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("not_a_simple_doc");
  });

  it("is 404 for a missing document or one the caller cannot read", async () => {
    state.selects = [[]];
    expect((await app.inject({ method: "POST", url: "/documents/x/export/docx" })).statusCode).toBe(
      404
    );
    state.access = false;
    state.selects = [doc()];
    expect(
      (await app.inject({ method: "POST", url: "/documents/d1/export/docx" })).statusCode
    ).toBe(404);
    expect(state.stored).toHaveLength(0);
  });
});

describe("GET /documents/:docId/download/docx|pdf (a simpledoc's Download)", () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    state.selects = [];
    state.inserted = [];
    state.stored = [];
    state.access = true;
    state.role = "editor";
    state.files = {};
    pdf.docxToPdf.mockClear();
    app = Fastify({ logger: false });
    app.decorate("db", {} as never);
    app.decorate("authenticate", async (req: { authUser?: unknown }) => {
      req.authUser = { id: "u1", activeOrgId: "o1" };
    });
    await app.register(documentExportRoutes);
  });

  /** A simpledoc with a cited sentence and its Sources list, as the editor stores it. */
  const source = "https://harbor.example/annual-2025";
  const cited = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Harbor report" }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Revenue grew 12% in 2025 " },
          { type: "text", text: "[1]", marks: [{ type: "link", attrs: { href: source } }] },
          { type: "text", text: "." },
        ],
      },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Sources" }] },
      {
        type: "orderedList",
        attrs: { start: 1 },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "Harbor annual report 2025",
                    marks: [{ type: "link", attrs: { href: source } }],
                  },
                  { type: "text", text: ` — ${source}` },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  const disposition = (name: string) =>
    `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`;

  it("Word: the file itself, named for the simpledoc, its citation linked to its Sources entry; nothing saved", async () => {
    state.selects = [doc(), [{ contentJson: cited }]];
    const res = await app.inject({ method: "GET", url: "/documents/d1/download/docx" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("wordprocessingml");
    expect(res.headers["content-disposition"]).toBe(disposition("Harbor 2025.docx"));
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const xml = strFromU8(unzipSync(new Uint8Array(res.rawPayload))["word/document.xml"]!);
    expect(xml).toContain("Revenue grew 12% in 2025");
    // The citation is a number that jumps to its entry in the Sources list, which is kept.
    expect(xml).toContain('w:anchor="src_1"');
    expect(xml).toContain("Harbor annual report 2025");
    expect(state.inserted).toHaveLength(0);
    expect(state.stored).toHaveLength(0);
  });

  it("PDF: the Word file printed by the Document Server, a PDF attachment named for the simpledoc", async () => {
    state.selects = [doc(), [{ contentJson: cited }]];
    const res = await app.inject({ method: "GET", url: "/documents/d1/download/pdf" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe(disposition("Harbor 2025.pdf"));
    expect(res.rawPayload.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    // What was printed is the simpledoc's Word file, citations and Sources in it.
    expect(pdf.docxToPdf).toHaveBeenCalledTimes(1);
    const [ws, docx] = pdf.docxToPdf.mock.calls[0]!;
    expect(ws).toBe("w1");
    const xml = strFromU8(unzipSync(new Uint8Array(docx))["word/document.xml"]!);
    expect(xml).toContain('w:anchor="src_1"');
    expect(xml).toContain("Harbor annual report 2025");
    expect(state.stored).toHaveLength(0);
  });

  it("a PDF that can't be made now is a 503 in our words, never a broken file", async () => {
    pdf.docxToPdf.mockRejectedValueOnce(new Error("onlyoffice_convert_timeout"));
    state.selects = [doc(), [{ contentJson: cited }]];
    const res = await app.inject({ method: "GET", url: "/documents/d1/download/pdf" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      error: "export_unavailable",
      message: "The PDF couldn't be made just now. Try again in a minute.",
    });
  });

  it("any member may, a viewer too (as a deck's download); a non-member or a missing simpledoc is 404", async () => {
    for (const role of ["viewer", "editor", "owner"] as const) {
      state.role = role;
      for (const format of ["docx", "pdf"]) {
        state.selects = [doc(), [{ contentJson: cited }]];
        const res = await app.inject({ method: "GET", url: `/documents/d1/download/${format}` });
        expect(res.statusCode, `${role} ${format}`).toBe(200);
      }
    }
    expect(state.stored).toHaveLength(0);
    state.access = false;
    for (const format of ["docx", "pdf"]) {
      state.selects = [doc()];
      const res = await app.inject({ method: "GET", url: `/documents/d1/download/${format}` });
      expect(res.statusCode).toBe(404);
    }
    state.access = true;
    state.selects = [[]];
    const missing = await app.inject({ method: "GET", url: "/documents/x/download/docx" });
    expect(missing.statusCode).toBe(404);
  });

  it("simpledocs only, and an empty one is refused with its line", async () => {
    state.selects = [doc("simpleslides")];
    const deck = await app.inject({ method: "GET", url: "/documents/d1/download/pdf" });
    expect(deck.statusCode).toBe(400);
    expect(deck.json().error).toBe("not_a_simple_doc");
    state.selects = [doc(), [{ contentJson: null }]];
    const empty = await app.inject({ method: "GET", url: "/documents/d1/download/docx" });
    expect(empty.statusCode).toBe(422);
    expect(empty.json().error).toBe("document_empty");
    expect(pdf.docxToPdf).not.toHaveBeenCalled();
  });

  it("is signed in only: the routes run behind authenticate", async () => {
    const locked = Fastify({ logger: false });
    locked.decorate("db", {} as never);
    locked.decorate(
      "authenticate",
      async (_req: unknown, reply: { code: (n: number) => { send: (b: unknown) => void } }) => {
        reply.code(401).send({ error: "unauthorized" });
      }
    );
    await locked.register(documentExportRoutes);
    for (const format of ["docx", "pdf"]) {
      const res = await locked.inject({ method: "GET", url: `/documents/d1/download/${format}` });
      expect(res.statusCode).toBe(401);
    }
  });
});
