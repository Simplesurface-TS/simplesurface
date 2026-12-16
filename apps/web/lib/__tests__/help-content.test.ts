/**
 * Help pages (Comms): the content in packages/shared/help reads, groups under the six headings in order, every link to a help
 * page goes somewhere, each page is about one screen, and none of it (nor the guides' words) says "report", "plans",
 * "credits" or "trial".
 */

import { describe, expect, it } from "vitest";
import { helpGroups, helpPage, helpPages, parseHelpPage } from "@/lib/help-content";
import { HELP_SLUGS } from "@/components/help/help-link";
import { GUIDE_COPY } from "@/components/guides/first-step-guides";

const BANNED = /\b(reports?|plans?|credits?|trials?)\b/i;

describe("help content", () => {
  it("groups the pages under the six headings, in order", () => {
    expect(helpGroups().map((g) => g.name)).toEqual([
      "Getting started",
      "Moe",
      "The simpledoc",
      "Files",
      "Workspaces",
      "Account",
    ]);
  });

  it("has a page for every planned topic", () => {
    expect(helpPages().map((p) => p.title)).toEqual([
      "What Simplesurface is",
      "Your first simpledoc",
      "Asking Moe",
      "Sources and citations",
      "Giving Moe your files",
      "Past conversations",
      "The simpledoc",
      "How Moe adds to the simpledoc",
      "Files made from the simpledoc",
      "Downloading and sharing",
      "Workspaces",
      "Files and sources",
      "The canvas",
      "Office files and PDFs",
      "People and roles",
      "Your settings",
      "Paying and what things cost",
      "Styles",
      "Your own template",
    ]);
  });

  it("every page the app links to exists", () => {
    for (const slug of Object.values(HELP_SLUGS)) expect(helpPage(slug), slug).not.toBeNull();
  });

  it("every link to a help page inside the pages goes to a page", () => {
    for (const p of helpPages()) {
      for (const [, slug] of p.body.matchAll(/\]\(\/help\/([a-z0-9-]+)\)/g))
        expect(helpPage(slug!), `${p.slug} → ${slug}`).not.toBeNull();
    }
  });

  it("each page is about one screen and has a summary", () => {
    for (const p of helpPages()) {
      expect(p.summary, p.slug).not.toBe("");
      expect(p.body.split(/\s+/).length, p.slug).toBeLessThan(330);
    }
  });

  it("never says report, plans, credits or trial (pages and guides)", () => {
    for (const p of helpPages())
      expect(`${p.title} ${p.summary} ${p.body}`, p.slug).not.toMatch(BANNED);
    expect(JSON.stringify(GUIDE_COPY)).not.toMatch(BANNED);
  });

  it("only the colleagues page waits for the colleagues switch", () => {
    expect(
      helpPages()
        .filter((p) => p.needs === "collab")
        .map((p) => p.slug)
    ).toEqual(["people-and-roles"]);
  });

  it("reads the header and refuses a page without one", () => {
    const p = parseHelpPage("x", "---\ntitle: X: one\ngroup: G\n---\n\nBody");
    expect(p).toMatchObject({
      title: "X: one",
      group: "G",
      summary: "",
      needs: null,
      body: "Body",
    });
    expect(() => parseHelpPage("y", "# No header")).toThrow();
  });
});
