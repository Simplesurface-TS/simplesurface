/**
 * The share page on the server: its link-preview tags (title, the one fixed line, the picture) from the API's
 * non-counting preview read, a 404 for a revoked or unknown link, and the preview picture's 404 for the same.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { notFoundMock } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound: notFoundMock }));
const visitor = vi.hoisted(() => ({ xff: "198.51.100.1" }));
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({
      host: "staging.example.test",
      "x-forwarded-proto": "https",
      "x-forwarded-for": visitor.xff,
    }),
}));
vi.mock("@/lib/api", () => ({ API_URL: "https://api.test" }));
vi.mock("../shared-document-client", () => ({ SharedDocumentClient: () => null }));

import SharedDocumentPage, { generateMetadata } from "../page";
import { GET as previewImage } from "../preview-image/route";
import { previewTitle, shareDescription } from "../share-preview";
import { sharePictureLimit, sharePreviewLimit, visitorAddress } from "@/lib/visitor-limit";

const fetchMock = vi.fn();
const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const params = (token: string) => ({ params: Promise.resolve({ token }) });

beforeEach(() => {
  fetchMock.mockReset();
  notFoundMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  delete process.env.NEXT_PUBLIC_APP_URL;
  visitor.xff = "198.51.100.1";
  sharePreviewLimit.reset();
  sharePictureLimit.reset();
});
afterEach(() => vi.unstubAllGlobals());

describe("share page metadata", () => {
  it("a live link: title, a description built from the share, site name and a 1200x630 picture, all absolute", async () => {
    fetchMock.mockResolvedValue(answer(200, { title: "Q3 outlook.pptx", format: "pptx" }));
    const m = await generateMetadata(params("tok-1"));
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.test/public/shares/tok-1/preview");
    expect(m.title).toBe("Q3 outlook");
    expect(m.description).toBe(
      "Q3 outlook: a PPTX shared on Simplesurface. Open it to read, no account needed. It opens in your browser, with nothing to install."
    );
    const og0 = m.openGraph as Record<string, unknown>;
    expect(og0.description).toBe(m.description);
    expect((m.twitter as Record<string, unknown>).description).toBe(m.description);
    expect(m.robots).toEqual({ index: false, follow: false });
    const og = m.openGraph as Record<string, unknown>;
    expect(og.siteName).toBe("Simplesurface");
    expect(og.url).toBe("https://staging.example.test/r/tok-1");
    expect(og.images).toEqual([
      {
        url: "https://staging.example.test/r/tok-1/preview-image",
        width: 1200,
        height: 630,
        alt: "Q3 outlook",
      },
    ]);
    expect((m.twitter as Record<string, unknown>).card).toBe("summary_large_image");
  });

  it("uses the app's own origin when it is configured", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.test/";
    fetchMock.mockResolvedValue(answer(200, { title: "Deck", format: "simpleslides" }));
    const m = await generateMetadata(params("tok-2"));
    expect((m.openGraph as { url: string }).url).toBe("https://app.example.test/r/tok-2");
  });

  it("a revoked, unknown or expired link, or an API that can't answer: no preview tags", async () => {
    for (const status of [404, 410, 500]) {
      fetchMock.mockResolvedValueOnce(answer(status));
      const m = await generateMetadata(params(`tok-${status}`));
      expect(m.openGraph, String(status)).toBeUndefined();
      expect(m.robots).toEqual({ index: false, follow: false });
    }
  });
});

describe("share page", () => {
  it("is a 404 for a revoked or unknown link", async () => {
    fetchMock.mockResolvedValue(answer(404, { error: "share_not_found" }));
    await expect(SharedDocumentPage(params("gone"))).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renders the reader for an expired link (it says so itself) and when the API can't answer", async () => {
    fetchMock.mockResolvedValueOnce(answer(410));
    await expect(SharedDocumentPage(params("old"))).resolves.toBeTruthy();
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(SharedDocumentPage(params("down"))).resolves.toBeTruthy();
    expect(notFoundMock).not.toHaveBeenCalled();
  });
});

describe("preview picture", () => {
  it("is a 404, not cached, for a revoked, unknown or expired link — the deck's page is never asked for", async () => {
    for (const status of [404, 410]) {
      fetchMock.mockReset();
      fetchMock.mockResolvedValue(answer(status));
      const res = await previewImage(new Request("https://x.test"), params(`t-${status}`));
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });

  it("is kept at most a minute in shared caches, and never indexed", async () => {
    fetchMock.mockResolvedValue(answer(200, { title: "Q3 outlook.pptx", format: "pptx" }));
    const res = await previewImage(new Request("https://x.test"), params("live"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("each visitor has 20 a minute; past that a 429 before the API is asked, others unaffected", async () => {
    fetchMock.mockResolvedValue(answer(404));
    const ask = (xff: string) =>
      previewImage(
        new Request("https://x.test", { headers: { "x-forwarded-for": xff } }),
        params("t")
      );
    for (let i = 0; i < 20; i++) expect((await ask("203.0.113.9")).status).toBe(404);
    const calls = fetchMock.mock.calls.length;
    const over = await ask("203.0.113.9");
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(fetchMock.mock.calls.length).toBe(calls);
    // A spoofed first entry is not the visitor: the front end's last entry is.
    expect((await ask("10.0.0.1, 203.0.113.9")).status).toBe(429);
    expect((await ask("203.0.113.10")).status).toBe(404);
  });
});

describe("the preview read, per visitor", () => {
  it("past 60 a minute the page renders with no preview tags and the API is not asked", async () => {
    fetchMock.mockImplementation(async () =>
      answer(200, { title: "Deck", format: "simpleslides" })
    );
    visitor.xff = "203.0.113.50";
    for (let i = 0; i < 60; i++) await generateMetadata(params(`p-${i}`));
    const calls = fetchMock.mock.calls.length;
    const m = await generateMetadata(params("p-over"));
    expect(m.openGraph).toBeUndefined();
    expect(fetchMock.mock.calls.length).toBe(calls);
    await expect(SharedDocumentPage(params("p-over-page"))).resolves.toBeTruthy();
    // Another visitor still gets the tags.
    visitor.xff = "203.0.113.51";
    expect((await generateMetadata(params("p-other"))).openGraph).toBeTruthy();
  });
});

describe("visitorAddress", () => {
  it("is the last x-forwarded-for entry (the one the front end adds), else x-real-ip, else unknown", () => {
    expect(visitorAddress(new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" }))).toBe("2.2.2.2");
    expect(visitorAddress(new Headers({ "x-forwarded-for": " 3.3.3.3 " }))).toBe("3.3.3.3");
    expect(visitorAddress(new Headers({ "x-real-ip": "4.4.4.4" }))).toBe("4.4.4.4");
    expect(visitorAddress(new Headers())).toBe("unknown");
  });
});

describe("shareDescription", () => {
  it("a simpledoc or deck says every figure links to its source", () => {
    expect(shareDescription("Market scan", "simpledoc")).toBe(
      "Market scan: a simpledoc shared on Simplesurface. Every figure links to its source. Open it to read, no account needed."
    );
    expect(shareDescription("Q3 deck", "simpleslides")).toBe(
      "Q3 deck: a deck shared on Simplesurface. Every figure links to its source. Open it to read, no account needed."
    );
  });

  it("an uploaded file names its extension in capitals and makes no source claim", () => {
    const d = shareDescription("Budget.xlsx", "xlsx");
    expect(d).toBe(
      "Budget: an XLSX shared on Simplesurface. Open it to read, no account needed. It opens in your browser, with nothing to install."
    );
    expect(d).not.toMatch(/source/);
    expect(shareDescription("Contract.pdf", "pdf")).toContain("a PDF shared");
    expect(shareDescription("Notes.docx", "docx")).toContain("a DOCX shared");
  });

  it("is always 100 to 200 characters; a long title is cut with an ellipsis", () => {
    for (const format of ["simpledoc", "simpleslides", "pdf", "xlsx", "docx", "pptx"]) {
      for (const title of ["A", "x".repeat(60), "word ".repeat(120)]) {
        const d = shareDescription(`${title}.${format}`, format);
        expect(d.length, `${format} ${title.length}`).toBeGreaterThanOrEqual(100);
        expect(d.length, `${format} ${title.length}`).toBeLessThanOrEqual(200);
      }
    }
    const long = shareDescription("word ".repeat(120), "simpledoc");
    expect(long).toContain("…: a simpledoc shared");
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.length).toBeGreaterThan(190);
  });
});

describe("previewTitle", () => {
  it("drops a file extension, keeps everything else", () => {
    expect(previewTitle("Q3 plan.docx")).toBe("Q3 plan");
    expect(previewTitle("Market scan")).toBe("Market scan");
    expect(previewTitle(".pdf")).toBe("Shared on Simplesurface");
  });
});
