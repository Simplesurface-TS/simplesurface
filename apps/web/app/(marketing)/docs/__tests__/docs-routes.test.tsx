// @vitest-environment jsdom

/**
 * Public docs routes: /docs lists every published page under its heading; /docs/<slug> is built for each page and
 * nothing else (any other slug is a 404); each has its own title, description and canonical address on the apex.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import DocsIndexPage, { metadata as indexMetadata } from "../page";
import DocPage, { dynamicParams, generateMetadata, generateStaticParams } from "../[slug]/page";
import { docsStamp, publicDocs } from "@/lib/public-docs";

const open = async (slug: string) => render(await DocPage({ params: Promise.resolve({ slug }) }));
const metadataOf = (slug: string) => generateMetadata({ params: Promise.resolve({ slug }) });

afterEach(cleanup);

describe("/docs", () => {
  it("lists every published page under its heading, each linking to /docs/<slug>", () => {
    render(<DocsIndexPage />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("How Simplesurface works");
    const groups = screen.getAllByTestId("docs-group");
    expect(groups.map((g) => within(g).getByRole("heading", { level: 2 }).textContent)).toEqual([
      "Getting started",
      "Moe",
      "The simpledoc",
      "Files",
      "Workspaces",
      "Account",
    ]);
    for (const doc of publicDocs()) {
      const link = screen.getByRole("link", { name: doc.title });
      expect(link.getAttribute("href")).toBe(`/docs/${doc.slug}`);
    }
    expect(screen.queryByRole("link", { name: "People and roles" })).toBeNull();
  });

  it("has its own title, description, canonical address and og:url", () => {
    expect(indexMetadata.title).toBe("Docs — Simplesurface");
    expect(String(indexMetadata.description)).toMatch(/^A quick tour of the workspace/);
    expect(indexMetadata.alternates?.canonical).toBe("https://simplesurface.ai/docs");
    expect(indexMetadata.openGraph?.url).toBe("https://simplesurface.ai/docs");
  });
});

describe("/docs/<slug>", () => {
  it("builds one page per published help file and nothing else", () => {
    expect(dynamicParams).toBe(false);
    expect(generateStaticParams()).toEqual(publicDocs().map((d) => ({ slug: d.slug })));
    expect(generateStaticParams()).not.toContainEqual({ slug: "people-and-roles" });
  });

  it("renders the page: title, summary, the help text, links that stay in /docs", async () => {
    await open("your-first-simpledoc");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your first simpledoc");
    const body = screen.getByTestId("docs-body");
    expect(body.textContent).toContain("Hand it over.");
    const hrefs = within(body)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/docs/files-made-from-the-simpledoc");
    expect(hrefs.every((h) => h?.startsWith("/docs/") || h?.startsWith("/legal/"))).toBe(true);
    expect(screen.getByRole("link", { name: /All docs/ }).getAttribute("href")).toBe("/docs");
    expect(screen.getByRole("link", { name: /^Next: Asking Moe/ }).getAttribute("href")).toBe(
      "/docs/asking-moe"
    );
  });

  it("stamps each page with the day it changed and the release that shipped it", async () => {
    for (const doc of publicDocs()) {
      await open(doc.slug);
      const stamp = docsStamp(doc)!;
      expect(stamp, doc.slug).toMatch(/^Updated \d{1,2} [A-Z][a-z]{2} \d{4} · /);
      expect(screen.getByText(stamp)).toBeTruthy();
      cleanup();
    }
    // sources-and-citations' text shipped in the 13 Nov release (packages/shared/help/releases.json).
    expect(docsStamp(publicDocs().find((d) => d.slug === "sources-and-citations")!)).toBe(
      "Updated 13 Nov 2026 · Shipped in the 13 Nov 2026 release"
    );
  });

  it("gives every page its own title, description, canonical address and og:url", async () => {
    const seen = new Set<string>();
    for (const doc of publicDocs()) {
      const meta = await metadataOf(doc.slug);
      expect(meta.title).toBe(`${doc.title} — Simplesurface Docs`);
      expect(meta.description).toBe(doc.summary);
      expect(meta.alternates?.canonical).toBe(`https://simplesurface.ai/docs/${doc.slug}`);
      expect(meta.openGraph?.url).toBe(`https://simplesurface.ai/docs/${doc.slug}`);
      seen.add(`${String(meta.title)}|${String(meta.description)}`);
    }
    expect(seen.size).toBe(publicDocs().length);
  });

  it("is a 404 for a help page that is not published, and for anything else", async () => {
    await expect(open("people-and-roles")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(open("nope")).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
