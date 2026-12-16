/**
 * The Library page on the server (Library pilot): a published publication is indexable, with its apex canonical, an
 * article preview, its own picture and Article structured data; an unknown or unpublished one is a 404 and never
 * indexable. Share links stay noindex (their own page test covers the rest).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const { notFoundMock, connectionMock } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  connectionMock: vi.fn(async () => undefined),
}));
vi.mock("next/navigation", () => ({ notFound: notFoundMock }));
vi.mock("next/server", () => ({ connection: connectionMock }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "simplesurface.ai" }) }));
vi.mock("@/lib/api", () => ({ API_URL: "https://api.test", apiFetch: vi.fn() }));
vi.mock("@/components/library/publication-reader", () => ({
  PublicationReader: () => null,
}));
vi.mock("../../../r/[token]/shared-document-client", () => ({ SharedDocumentClient: () => null }));

import LibraryPublicationPage, { generateMetadata } from "../[slug]/page";
import LibraryIndexPage from "../page";
import * as indexModule from "../page";
import { generateMetadata as shareMetadata } from "../../../r/[token]/page";

const fetchMock = vi.fn();
const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const params = (slug: string) => ({ params: Promise.resolve({ slug }) });

const PUB = {
  slug: "uk-housing-rents",
  title: "UK housing: rents outran pay",
  finding: "Private rents rose faster than pay in every English region from 2021 to 2025.",
  summary: "A deck and its companion workbook.",
  topic: "Housing",
  edition: 1,
  featured: true,
  firstPublishedAt: "2026-11-26T09:00:00.000Z",
  publishedAt: "2026-11-26T09:00:00.000Z",
  items: [
    {
      id: "i1",
      role: "deck",
      title: "UK housing",
      format: "simpleslides",
      outline: ["Rents", "Pay"],
    },
    {
      id: "i2",
      role: "workbook",
      title: "Housing model.xlsx",
      format: "xlsx",
      sheets: ["Model", "Sources"],
    },
  ],
};

beforeEach(() => {
  fetchMock.mockReset();
  notFoundMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("/library/<slug>", () => {
  it("a published publication is indexable, canonical on the apex, an article with its own picture", async () => {
    fetchMock.mockResolvedValue(answer(200, PUB));
    const m = await generateMetadata(params("uk-housing-rents"));
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.test/public/library/uk-housing-rents");
    expect(m.robots).toEqual({ index: true, follow: true });
    expect(m.alternates?.canonical).toBe("https://simplesurface.ai/library/uk-housing-rents");
    expect(m.title).toBe("UK housing: rents outran pay — Simplesurface Library");
    expect(String(m.description)).toContain(PUB.finding);
    const og = m.openGraph as Record<string, unknown>;
    expect(og.type).toBe("article");
    expect(og.url).toBe("https://simplesurface.ai/library/uk-housing-rents");
    expect(og.images).toEqual([
      expect.objectContaining({
        url: "https://simplesurface.ai/library/uk-housing-rents/preview-image",
        width: 1200,
        height: 630,
      }),
    ]);
  });

  it("renders the finding, the outline and Article structured data on the server", async () => {
    fetchMock.mockResolvedValue(answer(200, PUB));
    const html = renderToStaticMarkup(await LibraryPublicationPage(params("uk-housing-rents")));
    expect(html).toContain(PUB.finding);
    expect(html).toContain("<li>Rents</li>");
    expect(html).toContain("<li>Sources</li>");
    const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
    const data = JSON.parse(ld!);
    expect(data).toMatchObject({
      "@type": "Article",
      headline: PUB.title,
      datePublished: PUB.firstPublishedAt,
      url: "https://simplesurface.ai/library/uk-housing-rents",
      isAccessibleForFree: true,
    });
    // Copy rules: no internal names on the public page.
    expect(html).not.toMatch(/simpledoc|Moe|Excel|PowerPoint|Word document/i);
  });

  it("an unknown or unpublished publication is a 404 and never indexable", async () => {
    fetchMock.mockResolvedValue(answer(404, { error: "publication_not_found" }));
    const m = await generateMetadata(params("gone"));
    expect(m.robots).toEqual({ index: false, follow: false });
    await expect(LibraryPublicationPage(params("gone"))).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("/library", () => {
  // Walk 27 Nov: the index said "The first publications are on their way" while a piece was public. It was drawn at
  // build and that copy served to each new server instance's first visitor. Now it is drawn per request.
  it("is drawn when asked for, never at build: it waits for the request before reading the API", async () => {
    const order: string[] = [];
    connectionMock.mockImplementationOnce(async () => {
      order.push("request");
    });
    fetchMock.mockImplementation(async () => {
      order.push("read");
      return answer(200, { publications: [PUB] });
    });
    await LibraryIndexPage();
    expect(order).toEqual(["request", "read"]);
    expect("revalidate" in indexModule).toBe(false);
  });

  it("lists every published publication the API answers, with its finding and what it holds", async () => {
    fetchMock.mockResolvedValue(answer(200, { publications: [PUB] }));
    const html = renderToStaticMarkup(await LibraryIndexPage());
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.test/public/library");
    expect(html).toContain('href="/library/uk-housing-rents"');
    expect(html).toContain(PUB.finding);
    expect(html).toContain("Housing · Deck + Workbook");
    expect(html).not.toContain("on their way");
  });
});

describe("share links beside the Library", () => {
  it("stay noindex", async () => {
    fetchMock.mockResolvedValue(answer(200, { title: "Q3.pptx", format: "pptx" }));
    const m = await shareMetadata({ params: Promise.resolve({ token: "tok-1" }) });
    expect(m.robots).toEqual({ index: false, follow: false });
  });
});
