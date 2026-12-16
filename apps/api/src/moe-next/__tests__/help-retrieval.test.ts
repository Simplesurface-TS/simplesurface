/**
 * The docs system (23 Nov, docs/DOCS-SYSTEM.md): code picks the help pages the turn's question is about, so read_help's
 * reach line lists those in full and names the rest (every page stays one read_help call away), and read_help can hand
 * the Bench the page's /docs address to link. Also the measurement the PR quotes: what the index costs per turn.
 */
import { describe, expect, it } from "vitest";
import { HELP_QUESTIONS, RESEARCH_QUESTIONS } from "@simplesurface/shared/help";
import { EMPTY_SNAPSHOT, withContentScope } from "../../moe-content/store.js";
import { estimateTokens } from "../../lib/context-budget.js";
import { allHelpPages, helpIndex, helpPagesFor, helpPagesNow, readHelp } from "../help.js";
import { reachLists, reachOf } from "../situation.js";
import { MOE } from "../agent.js";

const withDrafts = <T>(drafts: [string, unknown][], fn: () => T): T =>
  withContentScope({ snap: EMPTY_SNAPSHOT, drafts: new Map(drafts), draftOf: "test" }, fn);
const collab = (on: boolean): [string, unknown] => ["setting:collab.enabled", on ? 1 : 0];

const listed = (index: string) => [...index.matchAll(/^ {2}- ([a-z0-9-]+)/gm)].map((m) => m[1]);
const inFull = (index: string) => [...index.matchAll(/^ {2}- ([a-z0-9-]+): /gm)].map((m) => m[1]);

describe("the help index with the turn's question", () => {
  it("lists the picked pages first with their summaries, then every other page by name, each once", () => {
    const pages = allHelpPages();
    const picked = ["the-canvas", "workspaces"];
    const index = helpIndex(pages, picked);
    expect(inFull(index)).toEqual(picked);
    expect([...listed(index)].sort()).toEqual(pages.map((p) => p.slug).sort());
    expect(index).toContain(
      `  - the-canvas: ${pages.find((p) => p.slug === "the-canvas")!.summary}`
    );
    expect(index).toMatch(/^ {2}- asking-moe$/m);
    // No question: today's index, every page with its summary.
    expect(inFull(helpIndex(pages))).toEqual(pages.map((p) => p.slug));
    // A question about no page: every page by name.
    expect(inFull(helpIndex(pages, []))).toEqual([]);
  });

  it("rides in read_help's line from the reach, only when read_help is offered", () => {
    const ask = "How do I put a table on the canvas?";
    const reach = withDrafts([collab(true)], () =>
      reachOf({ tools: MOE.tools, has: () => true, ask })
    );
    expect(reach.help?.[0]).toBe("the-canvas");
    const { tools } = withDrafts([collab(true)], () => reachLists(reach));
    const line = tools.split(/\n(?=- )/).find((l) => l.startsWith("- read_help: "))!;
    expect(inFull(line)[0]).toBe("the-canvas");
    // Not offered: nothing picked. No question: no pick, the full index.
    expect(reachOf({ tools: ["search"], has: () => true, ask }).help).toBeUndefined();
    expect(reachOf({ tools: MOE.tools, has: () => true }).help).toBeUndefined();
  });

  it("never picks the collaboration page while that is off", () => {
    const ask = "How do I invite a colleague and give them Can view?";
    expect(withDrafts([collab(true)], () => helpPagesFor(ask))[0]).toBe("people-and-roles");
    expect(withDrafts([collab(false)], () => helpPagesFor(ask))).not.toContain("people-and-roles");
  });
});

describe("read_help's address to link", () => {
  const page = (slug: string) =>
    withDrafts([collab(true)], () => readHelp({ page: slug }).split("\n")[0]);

  it("is the public /docs page, or the app's /help page for one the public docs leave out", () => {
    expect(page("the-canvas")).toBe("Help page: The canvas (/docs/the-canvas)");
    expect(page("people-and-roles")).toBe("Help page: People and roles (/help/people-and-roles)");
  });
});

describe("what the index costs (estimateTokens, chars / 4)", () => {
  const tokens = (picked?: string[]) =>
    estimateTokens(withDrafts([collab(false)], () => helpIndex(helpPagesNow(), picked)));
  const asked = (asks: readonly string[]) =>
    asks.map((a) => tokens(withDrafts([collab(false)], () => helpPagesFor(a))));
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

  it("is under half the full index on a how-to question, and about a quarter on a research one", () => {
    const full = tokens();
    const howTo = mean(asked(HELP_QUESTIONS.map((q) => q.ask)));
    const research = mean(asked(RESEARCH_QUESTIONS));
    // 23 Nov, 16 pages (collaboration off): full 413; how-to mean 132 (min 109, max 163); research mean 127. The
    // bounds leave room for more pages.
    expect(full).toBeGreaterThan(300);
    expect(howTo / full).toBeLessThan(0.5);
    expect(research / full).toBeLessThan(0.4);
  });
});
