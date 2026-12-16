/**
 * Moe reads our help pages (13 Nov): the index in read_help's reach line lists exactly the pages the web's /help index
 * shows (the collaboration page only while that is on), read_help returns a page and refuses an unknown name plainly,
 * the files are found from where the built API runs, and a figure a page read this turn states is not an uncited one.
 */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findHelpRoot, HELP_FILE } from "@simplesurface/shared/help";
import { EMPTY_SNAPSHOT, withContentScope } from "../../moe-content/store.js";
import {
  allHelpPages,
  helpIndex,
  helpPagesNow,
  helpRoot,
  readHelp,
  settleHelpFigures,
} from "../help.js";
import { reachLists, reachOf } from "../situation.js";
import { toolSpecs } from "../tools.js";
import { MOE } from "../agent.js";
import type { Claim } from "../cite.js";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_HELP = resolve(here, "../../../../../packages/shared/help");
/** A folder as the disk has it: locally the walk may meet the workspace link (node_modules/@simplesurface/shared). */
const real = (dir: string | null) => (dir ? realpathSync(dir) : dir);

/** Runs `fn` with collaboration switched on or off (setting:collab.enabled, as a draft). */
const withCollab = <T>(on: boolean, fn: () => T): T =>
  withContentScope(
    {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([["setting:collab.enabled", on ? 1 : 0]]),
      draftOf: "test",
    },
    fn
  );

const slugsOnDisk = () =>
  readdirSync(REPO_HELP)
    .filter((f) => HELP_FILE.test(f))
    .sort()
    .map((f) => HELP_FILE.exec(f)![1]!);

describe("the help pages Moe reads", () => {
  it("are the shared folder's files, the one copy the web reads too", () => {
    expect(real(helpRoot())).toBe(real(REPO_HELP));
    expect(allHelpPages().map((p) => p.slug)).toEqual(slugsOnDisk());
    expect(allHelpPages()).toHaveLength(19);
  });

  it("are found from where the built API runs in its image (/app/dist/moe-next)", () => {
    const image = new Set(["/app/packages/shared/help/01-what-simplesurface-is.md"]);
    expect(findHelpRoot("/app/dist/moe-next", (p) => image.has(p))).toBe(
      "/app/packages/shared/help"
    );
    // A help folder without the pages is passed over; none at all is null, never a guess.
    expect(findHelpRoot("/app/dist/moe-next", () => false)).toBeNull();
    // Locally, from the built dist as from src.
    const dist = resolve(here, "../../../dist/moe-next");
    expect(real(findHelpRoot(dist, existsSync))).toBe(real(REPO_HELP));
  });

  it("the index lists exactly the pages, the collaboration page only while it is on", () => {
    const on = withCollab(true, () => helpIndex());
    const off = withCollab(false, () => helpIndex());
    const listed = (index: string) =>
      [...index.matchAll(/^ {2}- ([a-z0-9-]+): /gm)].map((m) => m[1]);
    expect(listed(on)).toEqual(slugsOnDisk());
    const collabPages = allHelpPages()
      .filter((p) => p.needs === "collab")
      .map((p) => p.slug);
    expect(collabPages).toEqual(["people-and-roles"]);
    expect(listed(off)).toEqual(slugsOnDisk().filter((s) => !collabPages.includes(s)));
    // One line per page, its summary after its name.
    const page = allHelpPages().find((p) => p.slug === "paying-and-what-things-cost")!;
    expect(on).toContain(`  - paying-and-what-things-cost: ${page.summary}`);
    expect(withCollab(false, () => helpPagesNow()).some((p) => p.needs === "collab")).toBe(false);
  });

  it("rides in read_help's reach line, under the sentence saying when to use it", () => {
    const reach = reachOf({ tools: MOE.tools, has: () => true });
    expect(reach.offered).toContain("read_help");
    const { tools } = withCollab(true, () => reachLists(reach));
    const line = tools.split(/\n(?=- )/).find((l) => l.startsWith("- read_help: "))!;
    expect(line).toContain("not from the web or a guess");
    expect(line).toContain("[its title](/help/<name>)");
    expect(line).toContain("  - people-and-roles: ");
    expect(line).not.toContain("{{help_pages}}");
  });

  it("read_help returns the page's Markdown under a line naming it", () => {
    const read: string[] = [];
    const text = withCollab(true, () => readHelp({ page: "people-and-roles" }, read));
    expect(text.split("\n")[0]).toBe("Help page: People and roles (/help/people-and-roles)");
    expect(text).toContain("Press **Share** in the top bar.");
    expect(read).toHaveLength(1);
    // The address works as well as the name.
    expect(withCollab(true, () => readHelp({ page: "/help/the-canvas" }))).toContain(
      "(/docs/the-canvas)"
    );
  });

  it("read_help refuses an unknown name plainly, and a collaboration page while that is off", () => {
    const read: string[] = [];
    const unknown = withCollab(true, () => readHelp({ page: "pricing-plans" }, read));
    expect(unknown).toMatch(
      /^There is no help page called "pricing-plans"\. The pages are: what-simplesurface-is, /
    );
    const off = withCollab(false, () => readHelp({ page: "people-and-roles" }, read));
    expect(off).toBe(
      "Working with colleagues isn't available on this account yet, so its help page isn't shown here."
    );
    expect(read).toEqual([]);
  });

  it("is offered to Moe as a free tool, described in his terms", () => {
    const [spec] = toolSpecs(["read_help"]);
    expect(spec!.function.name).toBe("read_help");
    expect(spec!.function.description).toContain("Free and instant: no web, no cost.");
    expect(spec!.function.parameters).toMatchObject({ required: ["page"] });
  });
});

describe("a figure a help page states", () => {
  const claim = (raw: string, uncited: string[]): Claim => ({
    i: 0,
    raw,
    text: raw,
    cites: [],
    missingNumbers: [],
    uncitedNumbers: uncited,
  });

  it("is the page's, not an uncited figure; one no page read states stays", () => {
    const page =
      "The card says: _Up to $1.20 for 8 slides. You're charged what it costs, never more than this._";
    const claims = [
      claim("A deck card says up to $1.20 for 8 slides.", ["$1.20", "8 slides"]),
      claim("A 10-slide deck costs $3.40.", ["$3.40"]),
    ];
    settleHelpFigures(claims, [page]);
    expect(claims[0]!.uncitedNumbers).toEqual([]);
    expect(claims[1]!.uncitedNumbers).toEqual(["$3.40"]);
  });

  it('matches value and unit: a page\'s "8 slides" never clears an uncited "8%"', () => {
    const claims = [claim("Margins fell 8% in 2025.", ["8%"])];
    settleHelpFigures(claims, ["Up to $1.20 for 8 slides."]);
    expect(claims[0]!.uncitedNumbers).toEqual(["8%"]);
  });

  it("changes nothing when no help page was read", () => {
    const claims = [claim("Up to $1.20.", ["$1.20"])];
    settleHelpFigures(claims, []);
    expect(claims[0]!.uncitedNumbers).toEqual(["$1.20"]);
  });
});
