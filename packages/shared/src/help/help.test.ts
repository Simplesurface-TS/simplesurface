import { describe, expect, it } from "vitest";

import { findHelpRoot, parseHelpPage, readHelpPages, shownHelpPages } from "./index.js";

const PAGE = (title: string, needs = "") =>
  `---\ntitle: ${title}\ngroup: Account\nsummary: About ${title}.\n${needs ? `needs: ${needs}\n` : ""}---\n\n## Body\n\nText.`;

describe("the help pages' format", () => {
  it("reads the header and the body", () => {
    const p = parseHelpPage("your-settings", PAGE("Your settings"));
    expect(p).toMatchObject({
      slug: "your-settings",
      title: "Your settings",
      group: "Account",
      summary: "About Your settings.",
      needs: null,
    });
    expect(p.body).toBe("## Body\n\nText.");
  });

  it("reads the day a page last changed, when it is a real date", () => {
    const page = (updated: string) =>
      parseHelpPage("x", `---\ntitle: T\ngroup: G\nupdated: ${updated}\n---\nbody`).updated;
    expect(page("2026-11-23")).toBe("2026-11-23");
    expect(page("23 Nov 2026")).toBeNull();
    expect(page("2026-13-45")).toBeNull();
    expect(parseHelpPage("your-settings", PAGE("Your settings")).updated).toBeNull();
  });

  it("refuses a page without a header, a title or a group", () => {
    expect(() => parseHelpPage("x", "no header")).toThrow(/no --- header/);
    expect(() => parseHelpPage("x", "---\ngroup: A\n---\nbody")).toThrow(/title and a group/);
  });

  it("reads NN-slug.md files in order and passes other files over", () => {
    const files: Record<string, string> = {
      "02-people.md": PAGE("People", "collab"),
      "01-start.md": PAGE("Start"),
      "README.md": "not a page",
    };
    const pages = readHelpPages(Object.keys(files), (f) => files[f]!);
    expect(pages.map((p) => p.slug)).toEqual(["start", "people"]);
    expect(shownHelpPages(pages, true).map((p) => p.slug)).toEqual(["start", "people"]);
    expect(shownHelpPages(pages, false).map((p) => p.slug)).toEqual(["start"]);
  });

  it("finds the folder walking up: the repository, or the copy beside the built app", () => {
    const repo = new Set(["C:/repo/packages/shared/help/01-what-simplesurface-is.md"]);
    expect(findHelpRoot("C:/repo/apps/web", (p) => repo.has(p))).toBe(
      "C:/repo/packages/shared/help"
    );
    const image = new Set(["/app/packages/shared/help/01-what-simplesurface-is.md"]);
    expect(findHelpRoot("/app/dist/moe-next/", (p) => image.has(p))).toBe(
      "/app/packages/shared/help"
    );
    const installed = new Set([
      "/srv/node_modules/@simplesurface/shared/help/01-what-simplesurface-is.md",
    ]);
    expect(findHelpRoot("/srv/dist", (p) => installed.has(p))).toBe(
      "/srv/node_modules/@simplesurface/shared/help"
    );
    expect(findHelpRoot("/app/dist", () => false)).toBeNull();
  });
});
