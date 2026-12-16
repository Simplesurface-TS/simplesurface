/**
 * Exa provider seam coverage: default selection, provider-reported cost,
 * search result mapping, page contents, and reader snapshots.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSearchProvider, getSearchProviderName } from "../index.js";
import { createExaProvider, readPageSnapshot } from "../exa.js";

const originalExaKey = process.env.EXA_API_KEY;

afterEach(() => {
  process.env.EXA_API_KEY = originalExaKey;
  globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("provider selection", () => {
  it("uses Exa as the only search provider", () => {
    process.env.EXA_API_KEY = "test-key";
    expect(getSearchProviderName()).toBe("exa");
    expect(createSearchProvider().name).toBe("exa");
  });

  it("throws web_search_not_configured when the Exa key is absent", () => {
    delete process.env.EXA_API_KEY;
    expect(() => createSearchProvider()).toThrow("web_search_not_configured");
  });
});

describe("Exa adapter", () => {
  it("maps search highlights and preserves Exa's reported cost", async () => {
    process.env.EXA_API_KEY = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              results: [
                {
                  title: "Market report",
                  url: "https://example.com/report",
                  publishedDate: "2026-08-01",
                  highlights: ["A sufficiently detailed highlighted passage from the report."],
                },
              ],
              costDollars: { total: 0.0123 },
            }),
            { status: 200 }
          )
      )
    );

    const outcome = await createExaProvider().searchOne("market report", { maxResults: 5 });

    expect(outcome.results).toEqual([
      {
        title: "Market report",
        url: "https://example.com/report",
        content: "A sufficiently detailed highlighted passage from the report.",
        publishedDate: "2026-08-01",
      },
    ]);
    expect(outcome.costUsd).toBe(0.0123);
  });

  it("uses Exa Contents for deep reads and preserves its reported cost", async () => {
    process.env.EXA_API_KEY = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              results: [
                {
                  title: "Full report",
                  url: "https://example.com/report",
                  text: "Full page text",
                  highlights: ["Relevant passage"],
                },
              ],
              statuses: [{ status: "success" }],
              costDollars: { total: 0.0042 },
            }),
            { status: 200 }
          )
      )
    );

    const outcome = await createExaProvider().deepRead("https://example.com/report", "revenue");

    expect(outcome).toEqual({
      title: "Full report",
      rawContent: "Full page text",
      costUsd: 0.0042,
    });
  });

  it("builds a stable reader snapshot from Exa Contents", async () => {
    process.env.EXA_API_KEY = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              results: [
                {
                  title: "Reader page",
                  url: "https://example.com/page",
                  text: "# Reader page",
                  publishedDate: "2026-08-02",
                },
              ],
              statuses: [{ status: "success" }],
              costDollars: { total: 0.0031 },
            }),
            { status: 200 }
          )
      )
    );

    const snapshot = await readPageSnapshot("https://example.com/page");

    expect(snapshot.costUsd).toBe(0.0031);
    expect(snapshot.source.title).toBe("Reader page");
    expect(snapshot.source.markdown).toBe("# Reader page");
    expect(snapshot.source.contentHash).toBe(
      createHash("sha256").update("# Reader page").digest("hex")
    );
  });
});
