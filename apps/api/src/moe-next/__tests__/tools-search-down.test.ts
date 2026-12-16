import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ExaModule from "../../lib/search-providers/exa.js";

const exaSearch = vi.fn();
vi.mock("../../lib/search-providers/exa.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ExaModule>()),
  exaSearch: (...a: unknown[]) => exaSearch(...a),
}));

import { ExaError } from "../../lib/search-providers/exa.js";
import { runTool, type ToolCtx } from "../tools.js";
import { newEvidence } from "../evidence.js";
import { SEARCH_DOWN_LINE } from "../search-down.js";
import { content } from "../../moe-content/store.js";

function ctx(over: Partial<ToolCtx> = {}): ToolCtx & { notes: string[] } {
  const notes: string[] = [];
  return {
    ev: newEvidence(),
    spend: () => {},
    budget: { searches: 4, reads: 4 },
    used: { searches: 0, reads: 0 },
    activity: (a) => notes.push(a.text),
    notes,
    ...over,
  };
}

beforeEach(() => {
  exaSearch.mockReset();
});

describe("search tool — Exa down", () => {
  it("hands Moe the search-down prompt and marks the turn so the answer can say so", async () => {
    // G3: only a real outage (kind down: no answer, 429, 5xx after the retries) is "down".
    exaSearch.mockRejectedValue(new ExaError("Exa 500: {}", "down", { status: 500 }));
    const searchDown = { on: false };
    const c = ctx({ searchDown });
    const out = (await runTool("search", JSON.stringify({ query: "pet food India" }), c)).text;
    expect(out).toBe(content.get("prompt:tools.SEARCH_DOWN"));
    expect(out).toBe(
      "Live web search is unavailable right now. Tell the analyst honestly that search can't run at the moment. " +
        "Do not invent results. Offer to help from what you already know, or suggest trying again shortly."
    );
    expect(searchDown.on).toBe(true);
    expect(c.notes).toEqual([SEARCH_DOWN_LINE]);
  });
});
