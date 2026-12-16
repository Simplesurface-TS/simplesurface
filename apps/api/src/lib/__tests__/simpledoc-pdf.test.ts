/**
 * A simpledoc's PDF (lib/simpledoc-pdf.ts): its Word file saved as a draft, fetched by the Document Server through
 * GET /doc-drafts/:workspaceId/:draftId with a token scoped to that draft, printed as a PDF, the draft deleted after.
 * A deck draft's token never opens a doc draft, nor the other way round.
 */
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ONLYOFFICE_JWT_SECRET = "test-secret-for-doc-drafts";
});

const stored = new Map<string, Buffer>();
const deleted: string[] = [];
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return {
        file: (key: string) => ({
          save: async (bytes: Buffer) => void stored.set(key, bytes),
          exists: async () => [stored.has(key)],
          download: async () => [stored.get(key)],
          delete: async () => {
            deleted.push(key);
            stored.delete(key);
          },
        }),
      };
    }
  },
}));

import { generateDownloadToken } from "../onlyoffice-config.js";
import { draftTokenScope } from "../deck-render.js";
import { docDraftObjectKey, docDraftTokenScope, docxToPdf } from "../simpledoc-pdf.js";
import deckDraftRoutes from "../../routes/deck-drafts.js";

const WS = "3c78d317-48b0-48bc-b242-575ae18c8d4d";
const DRAFT = "0f1e2d3c-4b5a-4968-8776-655443322110";

describe("GET /doc-drafts/:workspaceId/:draftId", () => {
  const app = Fastify();
  beforeEach(async () => {
    stored.clear();
    stored.set(docDraftObjectKey(WS, DRAFT), Buffer.from("docx bytes"));
    if (!app.hasRoute({ method: "GET", url: "/doc-drafts/:workspaceId/:draftId" }))
      await app.register(deckDraftRoutes);
  });
  const get = (token?: string, path = "doc-drafts") =>
    app.inject({
      method: "GET",
      url: `/${path}/${WS}/${DRAFT}${token ? `?token=${encodeURIComponent(token)}` : ""}`,
    });

  it("serves the Word draft to a token minted for it, as a Word file", async () => {
    const res = await get(generateDownloadToken(WS, docDraftTokenScope(DRAFT), 300));
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("wordprocessingml");
    expect(res.body).toBe("docx bytes");
  });

  it("refuses no token, a deck draft's token, and an expired one; a doc token opens no deck draft", async () => {
    expect((await get()).statusCode).toBe(403);
    expect((await get(generateDownloadToken(WS, draftTokenScope(DRAFT), 300))).statusCode).toBe(
      403
    );
    expect((await get(generateDownloadToken(WS, docDraftTokenScope(DRAFT), -1))).statusCode).toBe(
      403
    );
    const docToken = generateDownloadToken(WS, docDraftTokenScope(DRAFT), 300);
    expect((await get(docToken, "deck-drafts")).statusCode).toBe(403);
  });
});

describe("docxToPdf", () => {
  const calls: { url: string; body?: Record<string, unknown> }[] = [];
  beforeEach(() => {
    stored.clear();
    deleted.length = 0;
    calls.length = 0;
    vi.stubEnv("ONLYOFFICE_URL", "https://ds.test");
    vi.stubEnv("PUBLIC_API_URL", "https://api.test");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const ds = (out: Buffer) =>
    vi.fn(async (url: string, init?: { body?: string }) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
      if (url === "https://ds.test/converter")
        return Response.json({ endConvert: true, fileUrl: "https://ds.test/cache/out.pdf" });
      return new Response(out);
    });

  it("prints the Word file through the Document Server from a token-scoped draft, then deletes the draft", async () => {
    vi.stubGlobal("fetch", ds(Buffer.from("%PDF-1.7 printed")));
    const pdf = await docxToPdf(WS, Buffer.from("docx"), "Harbor 2025.docx");
    expect(pdf.toString()).toBe("%PDF-1.7 printed");
    expect(calls[0]!.body).toMatchObject({
      filetype: "docx",
      outputtype: "pdf",
      title: "Harbor 2025.docx",
    });
    expect(String(calls[0]!.body!.url)).toMatch(
      new RegExp(`^https://api\\.test/doc-drafts/${WS}/[0-9a-f-]{36}\\?token=`)
    );
    expect(deleted).toHaveLength(1);
    expect(stored.size).toBe(0);
  });

  it("what comes back must be a PDF; the draft goes either way", async () => {
    vi.stubGlobal("fetch", ds(Buffer.from("<html>error</html>")));
    await expect(docxToPdf(WS, Buffer.from("docx"), "x.docx")).rejects.toThrow("not a pdf");
    expect(stored.size).toBe(0);
  });
});
