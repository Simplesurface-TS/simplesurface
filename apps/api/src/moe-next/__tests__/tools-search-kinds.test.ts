/**
 * G3: the search tool acts on the kind of an Exa failure. A refused filter retries once with the query alone and Moe
 * hears the results are unfiltered; a refused search is Exa's reason, never an outage; our account's failure is "not
 * available right now", never "down"; only a real outage marks the turn and puts the down line under the answer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ExaModule from "../../lib/search-providers/exa.js";

const exaSearch = vi.fn();
vi.mock("../../lib/search-providers/exa.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ExaModule>()),
  exaSearch: (...a: unknown[]) => exaSearch(...a),
}));

import { ExaError } from "../../lib/search-providers/exa.js";
import { runTool, type Activity, type ToolCtx } from "../tools.js";
import { newEvidence } from "../evidence.js";
import { SEARCH_DOWN_LINE } from "../search-down.js";
import { content, fill } from "../../moe-content/store.js";

type Seen = Omit<Activity, "at">;

function ctx(): ToolCtx & { seen: Seen[]; searchDown: { on: boolean }; usd: number[] } {
  const seen: Seen[] = [];
  const usd: number[] = [];
  return {
    ev: newEvidence(),
    spend: (u) => usd.push(u),
    budget: { searches: 4, reads: 4 },
    used: { searches: 0, reads: 0 },
    activity: (a) => seen.push(a),
    searchDown: { on: false },
    seen,
    usd,
  };
}

const prompts = () => content.get("prompt:tools.SEARCH_LINES") as Record<string, string>;
const lines = () => content.get("copy:tools.SEARCH_LINES") as Record<string, string>;

const refused = (message = "includeDomains is not supported with this category") =>
  new ExaError(`Exa 400: {"error":"${message}"}`, "refused", {
    status: 400,
    tag: "INVALID_REQUEST",
    exaMessage: message,
  });
const account = () => new ExaError("Exa 401: {}", "account", { status: 401 });
const down = () => new ExaError("Exa 503: {}", "down", { status: 503 });

const hit = {
  url: "https://www.ine.pt/xportal/xmain?xpid=INE&xpgid=ine_destaques",
  title: "Estimativas de População Residente 2024",
  published: "2025-06-16",
  highlights: ["Portugal's resident population was estimated at 10,749,635 at 31 December 2024."],
};

const INE = JSON.stringify({
  query: "INE Portugal população residente 2024 estimativa",
  category: "publication",
  sites: ["ine.pt"],
});

beforeEach(() => {
  exaSearch.mockReset();
});

describe("search tool — a refused filter (R7, the ine.pt search)", () => {
  it("retries once with the query alone, returns those results, and tells Moe they are unfiltered", async () => {
    exaSearch
      .mockRejectedValueOnce(refused())
      .mockResolvedValueOnce({ hits: [hit], usd: 0.007, dropped: [] });
    const c = ctx();
    const out = (await runTool("search", INE, c)).text;

    expect(exaSearch).toHaveBeenCalledTimes(2);
    expect(exaSearch.mock.calls[0]![0]).toMatchObject({
      category: "publication",
      sites: ["ine.pt"],
    });
    expect(exaSearch.mock.calls[1]![0]).toEqual({
      query: "INE Portugal população residente 2024 estimativa",
    });

    const unfiltered = fill(prompts().unfiltered!, { filters: "publication; sites: ine.pt" });
    expect(out.startsWith(`${unfiltered}\n\nResults for "`)).toBe(true);
    expect(out).toContain("10,749,635");
    // Not an outage: no flag, no down line, and the step says what it ran without.
    expect(c.searchDown.on).toBe(false);
    expect(c.seen.map((a) => a.text)).not.toContain(SEARCH_DOWN_LINE);
    expect(out).not.toContain(content.get("prompt:tools.SEARCH_DOWN"));
    const step = c.seen.find((a) => a.kind === "search")!;
    expect(step.text).toBe("Searched the web · 1 result");
    expect(step.detail).toBe(
      `INE Portugal população residente 2024 estimativa · ${fill(lines().unfiltered!, { filters: "publication; sites: ine.pt" })}`
    );
    expect(step.trace?.input).toEqual({
      query: "INE Portugal população residente 2024 estimativa",
      unfiltered: "publication; sites: ine.pt",
    });
    // One search on the budget, the retry's cost metered once.
    expect(c.used.searches).toBe(1);
    expect(c.usd).toEqual([0.007]);
  });

  it("a retry Exa refuses too is a refusal, with Exa's reason, never an outage", async () => {
    exaSearch.mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused("query too long"));
    const c = ctx();
    const out = (await runTool("search", INE, c)).text;
    expect(exaSearch).toHaveBeenCalledTimes(2);
    expect(out).toBe(fill(prompts().refused!, { error: "query too long" }));
    expect(c.searchDown.on).toBe(false);
    // A note with its line id, never a search row (the run counts search rows as searches made).
    expect(c.seen.map((a) => [a.kind, a.line, a.text])).toEqual([
      ["note", "search.refused", lines().refused],
    ]);
  });

  it("a retry that finds Exa down is an outage", async () => {
    exaSearch.mockRejectedValueOnce(refused()).mockRejectedValueOnce(down());
    const c = ctx();
    const out = (await runTool("search", INE, c)).text;
    expect(out).toBe(content.get("prompt:tools.SEARCH_DOWN"));
    expect(c.searchDown.on).toBe(true);
    expect(c.seen.map((a) => a.text)).toEqual([SEARCH_DOWN_LINE]);
  });
});

describe("search tool — a refused search with no filters", () => {
  it("is not retried: Moe hears Exa's reason, and search is not called down", async () => {
    exaSearch.mockRejectedValueOnce(refused("query must not be empty"));
    const c = ctx();
    const out = (await runTool("search", JSON.stringify({ query: "pet food India" }), c)).text;
    expect(exaSearch).toHaveBeenCalledTimes(1);
    expect(out).toBe(fill(prompts().refused!, { error: "query must not be empty" }));
    expect(c.searchDown.on).toBe(false);
    expect(c.seen.some((a) => a.kind === "search")).toBe(false);
    const step = c.seen.find((a) => a.line === "search.refused")!;
    expect(step.kind).toBe("note");
    expect(step.text).toBe(lines().refused);
    expect(step.detail).toBe("pet food India");
    expect(step.trace?.output).toMatchObject({ failed: "refused", status: 400 });
    expect(c.usd).toEqual([]);
  });
});

describe("search tool — our account", () => {
  it("is 'not available right now', never 'down': no flag, no down line, no retry", async () => {
    exaSearch.mockRejectedValueOnce(account());
    const c = ctx();
    const out = (await runTool("search", INE, c)).text;
    expect(exaSearch).toHaveBeenCalledTimes(1);
    expect(out).toBe(prompts().unavailable);
    expect(out).not.toMatch(/\bdown\b/i);
    expect(c.searchDown.on).toBe(false);
    expect(c.seen.map((a) => [a.kind, a.line, a.text])).toEqual([
      ["note", "search.unavailable", lines().unavailable],
    ]);
    expect(c.seen[0]!.trace?.output).toMatchObject({ failed: "account", status: 401 });
  });
});

describe("search tool — a filter the category does not take", () => {
  it("runs without it and tells Moe so; the step names only the filters it ran with", async () => {
    exaSearch.mockResolvedValueOnce({ hits: [hit], usd: 0.007, dropped: ["since"] });
    const c = ctx();
    const out = (
      await runTool(
        "search",
        JSON.stringify({ query: "heat pump makers", category: "company", since: "2024-01-01" }),
        c
      )
    ).text;
    expect(exaSearch).toHaveBeenCalledTimes(1);
    expect(out.startsWith(fill(prompts().unfiltered!, { filters: "since 2024-01-01" }))).toBe(true);
    const step = c.seen.find((a) => a.kind === "search")!;
    expect(step.detail).toBe(
      `heat pump makers (company) · ${fill(lines().unfiltered!, { filters: "since 2024-01-01" })}`
    );
    expect(step.trace?.input).toEqual({
      query: "heat pump makers",
      filters: "company",
      unfiltered: "since 2024-01-01",
    });
  });
});

describe("search tool — a fault that is not a sorted Exa failure", () => {
  it("is runTool's failed step, not an outage", async () => {
    exaSearch.mockRejectedValueOnce(new TypeError("Cannot read properties of undefined"));
    const c = ctx();
    const out = (await runTool("search", JSON.stringify({ query: "q" }), c)).text;
    expect(c.searchDown.on).toBe(false);
    expect(out).not.toBe(content.get("prompt:tools.SEARCH_DOWN"));
    expect(out).toContain("Cannot read properties of undefined");
    expect(c.seen.map((a) => a.text)).not.toContain(SEARCH_DOWN_LINE);
  });
});
