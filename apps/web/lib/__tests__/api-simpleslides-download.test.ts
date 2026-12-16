/**
 * A deck's Download (apiDownloadDeck): the file comes back as a Blob of its type; anything else (a refusal, a body of
 * the wrong type, an empty body, no network) throws the line the analyst reads: the server's own on its 503, ours
 * otherwise. Never a file that would not open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  getActiveClerkToken: vi.fn(async () => "tok"),
}));

import { apiDownloadDeck, DECK_EXPORT_FAILED } from "@/lib/api-simpleslides";

const PDF = "application/pdf";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("apiDownloadDeck", () => {
  it("asks the deck's own route with the session's token and returns the file as a Blob of its type", async () => {
    fetchMock.mockResolvedValue(new Response("%PDF-1.7", { headers: { "content-type": PDF } }));
    const blob = await apiDownloadDeck("d 1", "pdf");
    expect(blob.type).toBe(PDF);
    expect(await blob.text()).toBe("%PDF-1.7");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/documents\/d%201\/simpleslides\/pdf$/);
    expect((init as RequestInit).headers).toEqual({ Authorization: "Bearer tok" });
    fetchMock.mockResolvedValue(new Response("PK", { headers: { "content-type": PPTX } }));
    expect((await apiDownloadDeck("d1", "pptx")).type).toBe(PPTX);
  });

  it("on the server's 503, throws its words", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: "export_unavailable", message: "Not now." }, { status: 503 })
    );
    await expect(apiDownloadDeck("d1", "pdf")).rejects.toThrow("Not now.");
  });

  it("anything else that is not the file throws our own line, never a file", async () => {
    const cases: (() => Promise<Response>)[] = [
      async () =>
        Response.json({ error: "rate_limited", message: "Rate limit exceeded" }, { status: 429 }),
      async () => Response.json({ error: "document_not_found" }, { status: 404 }),
      async () => new Response("<html>oops</html>", { headers: { "content-type": "text/html" } }),
      async () => new Response("", { headers: { "content-type": PDF } }),
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ];
    for (const c of cases) {
      fetchMock.mockImplementationOnce(c);
      await expect(apiDownloadDeck("d1", "pdf")).rejects.toThrow(DECK_EXPORT_FAILED.pdf);
    }
  });
});
