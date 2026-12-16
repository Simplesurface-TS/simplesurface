/**
 * The docs system around the help pages (docs/DOCS-SYSTEM.md): the release stamps, the README's docs list, the /docs
 * address and the drift guard, each checked against the real files where it reads them.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  docsDrift,
  HELP_FILE,
  HELP_README_END,
  HELP_README_START,
  HELP_RELEASES_FILE,
  helpDocsPath,
  helpReadmeList,
  helpReleaseOf,
  helpSlugOfPath,
  helpSourceHash,
  isTestPath,
  NO_DOCS_LABEL,
  parseHelpFeatures,
  parseHelpPage,
  parseHelpReleases,
  releaseDay,
  releaseOfBranch,
  stampHelpReleases,
  staleUpdatedDays,
  unstampedPages,
  withHelpReadmeList,
} from "./index.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const DIR = join(REPO, "packages/shared/help");
const files = readdirSync(DIR)
  .filter((f) => HELP_FILE.test(f))
  .sort()
  .map((file) => ({
    file,
    slug: HELP_FILE.exec(file)![1]!,
    source: readFileSync(join(DIR, file), "utf8"),
  }));

const PAGE = (body: string, updated = "2026-11-20") =>
  `---\ntitle: T\ngroup: G\nsummary: S\nupdated: ${updated}\n---\n\n${body}\n`;

describe("the release a page shipped in", () => {
  it("names a release by its branch", () => {
    expect(releaseOfBranch("release/live-2026-11-23")).toBe("live-2026-11-23");
    expect(releaseOfBranch("refs/heads/release/live-2026-11-23-b")).toBe("live-2026-11-23-b");
    expect(releaseOfBranch("staging")).toBeNull();
    expect(releaseOfBranch("release/2026-11-23")).toBeNull();
    expect(releaseDay("live-2026-11-23-b")).toBe("2026-11-23");
  });

  it("hashes a page's text, not its line endings or its updated day", () => {
    expect(helpSourceHash(PAGE("Body."))).toBe(
      helpSourceHash(PAGE("Body.").replace(/\n/g, "\r\n"))
    );
    expect(helpSourceHash(PAGE("Body.", "2026-11-23"))).toBe(helpSourceHash(PAGE("Body.")));
    expect(helpSourceHash(PAGE("Body!"))).not.toBe(helpSourceHash(PAGE("Body.")));
    expect(helpSourceHash("")).toMatch(/^[0-9a-f]{8}$/);
  });

  it("gives a page its stamp while its text is the text stamped, and stamps only what changed", () => {
    const pages = [
      { slug: "a", source: PAGE("A.") },
      { slug: "b", source: PAGE("B.") },
    ];
    const first = stampHelpReleases(pages, {}, "live-2026-11-20");
    expect(first).toEqual({
      a: { release: "live-2026-11-20", hash: helpSourceHash(PAGE("A.")) },
      b: { release: "live-2026-11-20", hash: helpSourceHash(PAGE("B.")) },
    });
    const edited = [pages[0]!, { slug: "b", source: PAGE("B, changed.", "2026-11-22") }];
    expect(unstampedPages(edited, first)).toEqual(["b"]);
    expect(helpReleaseOf("b", edited[1]!.source, first)).toBeNull();
    const second = stampHelpReleases(edited, first, "live-2026-11-23");
    expect(second.a!.release).toBe("live-2026-11-20");
    expect(second.b!.release).toBe("live-2026-11-23");
    expect(unstampedPages(edited, second)).toEqual([]);
    // A page no longer in the folder loses its stamp; a bad release name is refused.
    expect(Object.keys(stampHelpReleases([pages[0]!], second, "live-2026-11-24"))).toEqual(["a"]);
    expect(() => stampHelpReleases(pages, {}, "staging")).toThrow(/not a release name/);
  });

  it("reads releases.json beside the pages: a stamp per real page, each a release name", () => {
    const releases = parseHelpReleases(readFileSync(join(DIR, HELP_RELEASES_FILE), "utf8"));
    const slugs = new Set(files.map((f) => f.slug));
    for (const [slug, s] of Object.entries(releases)) {
      expect(slugs, slug).toContain(slug);
      expect(releaseDay(s.release), slug).not.toBeNull();
    }
    expect(parseHelpReleases('{"$comment":"x","a":{"release":"nope","hash":"1"}}')).toEqual({});
  });
});

describe("where a page is published", () => {
  const page = (needs = "") =>
    parseHelpPage("p", `---\ntitle: T\ngroup: G\n${needs ? `needs: ${needs}\n` : ""}---\nbody`);

  it("links the public /docs page, or the app's /help page for one the docs leave out", () => {
    expect(helpDocsPath(page())).toBe("/docs/p");
    expect(helpDocsPath(page("collab"))).toBe("/help/p");
  });

  it("lists every page in the README, under its group, from the pages themselves", () => {
    const readme = readFileSync(join(REPO, "README.md"), "utf8");
    const list = helpReadmeList(
      files.map((f) => ({ file: f.file, page: parseHelpPage(f.slug, f.source) }))
    );
    expect(readme, "README.md's docs list is stale: run `pnpm help:readme`").toBe(
      withHelpReadmeList(readme, list)
    );
    for (const f of files) expect(list).toContain(`(packages/shared/help/${f.file})`);
    expect(list).toContain("### Getting started");
    expect(() => withHelpReadmeList("# no markers", list)).toThrow(/markers/);
    expect(withHelpReadmeList(`x\n${HELP_README_START}\nold\n${HELP_README_END}\ny`, "new")).toBe(
      `x\n${HELP_README_START}\n\nnew\n\n${HELP_README_END}\ny`
    );
  });
});

describe("the docs drift guard", () => {
  const features = parseHelpFeatures(readFileSync(join(DIR, "features.json"), "utf8"));

  it("maps folders that exist to pages that exist", () => {
    const slugs = new Set(files.map((f) => f.slug));
    expect(features.length).toBeGreaterThan(5);
    for (const f of features) {
      for (const p of f.paths) expect(existsSync(join(REPO, p)), `${f.name}: ${p}`).toBe(true);
      for (const s of f.pages) expect(slugs, `${f.name}: ${s}`).toContain(s);
    }
    expect(() =>
      parseHelpFeatures('{"features":[{"name":"x","paths":[],"pages":["a"]}]}')
    ).toThrow();
  });

  const canvas = "apps/web/components/canvas/board.tsx";
  const canvasPage = "packages/shared/help/13-the-canvas.md";

  it("fails a feature change without one of its pages, and passes with one or the no-docs label", () => {
    const misses = docsDrift({ changed: [canvas], labels: [], features });
    expect(misses).toEqual([{ feature: "The canvas", files: [canvas], pages: ["the-canvas"] }]);
    expect(docsDrift({ changed: [canvas, canvasPage], labels: [], features })).toEqual([]);
    expect(docsDrift({ changed: [canvas], labels: [NO_DOCS_LABEL], features })).toEqual([]);
    // Another feature's page does not cover it.
    expect(
      docsDrift({
        changed: [canvas, "packages/shared/help/11-workspaces.md"],
        labels: [],
        features,
      })
    ).toHaveLength(1);
  });

  it("passes tests, and files outside every feature", () => {
    const changed = [
      "apps/web/components/canvas/__tests__/board.test.tsx",
      "apps/web/components/canvas/board.test.ts",
      "apps/api/src/moe-next/help.ts",
      "docs/DOCS-SYSTEM.md",
    ];
    expect(docsDrift({ changed, labels: [], features })).toEqual([]);
    expect(isTestPath("apps/web/components/canvas/x.stories.tsx")).toBe(true);
    expect(isTestPath("apps/web/components/canvas/testing.tsx")).toBe(false);
    expect(helpSlugOfPath(canvasPage)).toBe("the-canvas");
    expect(helpSlugOfPath("packages/shared/help/features.json")).toBeNull();
  });

  it("fails a page whose text changed while its updated day stayed or went back", () => {
    const before = PAGE("Old.", "2026-11-20");
    expect(
      staleUpdatedDays([
        { slug: "same-day", before, after: PAGE("New.", "2026-11-20") },
        { slug: "earlier", before, after: PAGE("New.", "2026-11-19") },
        { slug: "no-day", before, after: "---\ntitle: T\ngroup: G\n---\nNew." },
        { slug: "moved", before, after: PAGE("New.", "2026-11-23") },
        { slug: "unchanged", before, after: before },
        { slug: "new-page", before: null, after: PAGE("New.") },
      ])
    ).toEqual(["same-day", "earlier", "no-day"]);
  });
});
