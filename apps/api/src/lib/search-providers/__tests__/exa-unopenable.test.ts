import { afterEach, describe, expect, it, vi } from "vitest";

import { exaSearch } from "../exa.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("exaSearch drops links the reader cannot check", () => {
  it("drops Exa's own library pages and library proxies, keeps the rest in order", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              results: [
                { url: "https://www.mdpi.com/2071-1050/16/1/1", title: "Paper" },
                {
                  url: "https://exa.ai/library/publication/supply-chain-bpo-market-to-hit-49-2-billion",
                  title: "Supply Chain BPO Market to Hit $49.2 Billion by 2030",
                },
                { url: "https://exa.ai/library/organization/zwitch", title: "Zwitch" },
                { url: "https://libproxy.university.edu/x", title: "Proxy" },
                { url: "https://exa.ai/blog/library-update", title: "Exa's own blog post" },
              ],
              costDollars: { total: 0.007 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
      )
    );
    const { hits } = await exaSearch({ query: "supply chain BPO market", category: "publication" });
    expect(hits.map((h) => h.url)).toEqual([
      "https://www.mdpi.com/2071-1050/16/1/1",
      "https://exa.ai/blog/library-update",
    ]);
  });
});
