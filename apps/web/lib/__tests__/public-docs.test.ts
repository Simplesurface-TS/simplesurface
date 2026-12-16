/**
 * The public docs (simplesurface.ai/docs) are the help pages in packages/shared/help: every page a signed-out reader
 * may see, with its own date, links that stay inside /docs, and words inside the public copy rules.
 */
import { describe, expect, it } from "vitest";
import { parseHelpPage, helpPages, helpReleases } from "../help-content";
import {
  DOCS_INDEX_DESCRIPTION,
  DOCS_INDEX_TITLE,
  docsDay,
  docsStamp,
  publicDoc,
  publicDocGroups,
  publicDocs,
  publicDocsUpdated,
  skipReason,
  toDocsLinks,
  toPublicDocs,
  withoutAppOnly,
} from "../public-docs";

/** Public copy rules. "Moe" is allowed inside docs pages only. */
const BANNED = /\b(AI-powered|credits?|verified|Word|Excel|PowerPoint)\b/;

describe("public docs", () => {
  it("publishes every help page except the ones behind a switch", () => {
    const skipped = helpPages().filter((p) => skipReason(p) !== null);
    expect(skipped.map((p) => p.slug)).toEqual(["people-and-roles"]);
    expect(publicDocs().map((d) => d.slug)).toEqual(
      helpPages()
        .filter((p) => p.slug !== "people-and-roles")
        .map((p) => p.slug)
    );
    expect(publicDoc("people-and-roles")).toBeNull();
    expect(publicDoc("asking-moe")?.title).toBe("Asking Moe");
  });

  it("groups them under the help headings, in order", () => {
    expect(publicDocGroups().map((g) => g.name)).toEqual([
      "Getting started",
      "Moe",
      "The simpledoc",
      "Files",
      "Workspaces",
      "Account",
    ]);
    expect(publicDocGroups().flatMap((g) => g.docs)).toHaveLength(publicDocs().length);
  });

  it("gives every page a summary (its description) and the day it last changed", () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const d of publicDocs()) {
      expect(d.summary.length, d.slug).toBeGreaterThan(20);
      expect(d.updated, `${d.slug}: add an "updated: YYYY-MM-DD" line to its help file`).toMatch(
        /^\d{4}-\d{2}-\d{2}$/
      );
      expect(d.updated! <= today, `${d.slug}: updated is in the future`).toBe(true);
    }
    expect(publicDocsUpdated()).toBe(
      publicDocs()
        .map((d) => d.updated!)
        .sort()
        .at(-1)
    );
  });

  it("keeps every link inside the public site: /docs pages that exist, or the legal pages", () => {
    for (const d of publicDocs()) {
      expect(d.body, d.slug).not.toContain("](/help");
      for (const [, href] of d.body.matchAll(/\]\(([^)]+)\)/g)) {
        const slug = /^\/docs\/([a-z0-9-]+)$/.exec(href!)?.[1];
        if (slug) expect(publicDoc(slug), `${d.slug} → ${href}`).not.toBeNull();
        else expect(href, d.slug).toMatch(/^\/legal\/(terms|privacy)$/);
      }
    }
  });

  it("turns help links into docs links, and a link to an unpublished page into plain words", () => {
    const published = new Set(["asking-moe"]);
    expect(toDocsLinks("See [Asking Moe](/help/asking-moe).", published)).toBe(
      "See [Asking Moe](/docs/asking-moe)."
    );
    expect(toDocsLinks("See [People and roles](/help/people-and-roles).", published)).toBe(
      "See People and roles."
    );
    expect(toDocsLinks("Back to [Help](/help).", published)).toBe("Back to [Help](/docs).");
    expect(toDocsLinks("[Terms](/legal/terms)", published)).toBe("[Terms](/legal/terms)");
  });

  it("leaves out a page behind the colleagues switch and unlinks mentions of it", () => {
    const page = (slug: string, extra: string, body: string) =>
      parseHelpPage(slug, `---\ntitle: ${slug}\ngroup: G\nsummary: S\n${extra}---\n\n${body}`);
    const docs = toPublicDocs([
      page("a", "updated: 2026-11-20\n", "Read [b](/help/b)."),
      page("b", "needs: collab\n", "Colleagues."),
    ]);
    expect(docs.map((d) => d.slug)).toEqual(["a"]);
    expect(docs[0]!.body).toBe("Read b.");
    expect(docs[0]!.updated).toBe("2026-11-20");
  });

  it("leaves out an app-only passage; the app's help and Moe keep it (29 Nov)", () => {
    expect(
      withoutAppOnly("One.\n\n<!-- app-only -->\n\n## Two\n\nTwo.\n\n<!-- /app-only -->\n\nThree.")
    ).toBe("One.\n\nThree.");
    for (const d of publicDocs()) expect(d.body, d.slug).not.toMatch(/app-only/);
  });

  it("stays inside the public copy rules (titles, summaries, bodies and the index's own words)", () => {
    for (const d of publicDocs())
      expect(`${d.title} ${d.summary} ${d.body}`, d.slug).not.toMatch(BANNED);
    expect(`${DOCS_INDEX_TITLE} ${DOCS_INDEX_DESCRIPTION}`).not.toMatch(BANNED);
    expect(`${DOCS_INDEX_TITLE} ${DOCS_INDEX_DESCRIPTION}`).not.toMatch(/\bMoe\b/);
  });

  it("stamps a page with its day and the release that shipped it, or says it is not in one yet", () => {
    expect(docsDay("2026-11-03")).toBe("3 Nov 2026");
    expect(docsStamp({ updated: "2026-11-20", release: "live-2026-11-21" })).toBe(
      "Updated 20 Nov 2026 · Shipped in the 21 Nov 2026 release"
    );
    expect(docsStamp({ updated: "2026-11-23", release: null })).toBe(
      "Updated 23 Nov 2026 · Not in a release yet"
    );
    expect(docsStamp({ updated: null, release: null })).toBeNull();
  });

  it("reads each page's release from releases.json, only while its text is the text stamped", () => {
    const releases = helpReleases();
    expect([...releases.keys()].sort()).toEqual(
      helpPages()
        .map((p) => p.slug)
        .sort()
    );
    for (const d of publicDocs()) {
      expect(d.release).toBe(releases.get(d.slug));
      if (d.release) expect(d.release).toMatch(/^live-\d{4}-\d{2}-\d{2}/);
    }
    // A page edited since its stamp: the docs say it is not in a release yet.
    const page = parseHelpPage("a", "---\ntitle: A\ngroup: G\nsummary: S\n---\n\nBody.");
    expect(toPublicDocs([page], new Map([["a", null]]))[0]!.release).toBeNull();
    expect(toPublicDocs([page], new Map([["a", "live-2026-11-23"]]))[0]!.release).toBe(
      "live-2026-11-23"
    );
  });
});
