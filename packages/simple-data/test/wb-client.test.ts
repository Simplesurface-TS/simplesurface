import { describe, expect, it, vi } from "vitest";
import { WbClient, WbNotFoundError } from "../src/wb/client.js";

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("WbClient", () => {
  it("handles the [meta, null] empty-response landmine without throwing", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, [
          { page: 1, pages: 0, per_page: "200", total: 0, lastupdated: null },
          null,
        ])
      );
    const client = new WbClient({ fetchImpl, maxRetries: 0 });
    const { rows, lastUpdated } = await client.fetchSeries(["IND"], "EG.GDP.PUSE.KO.87", {
      dateRange: "2020:2023",
      sourceId: "2",
    });
    expect(rows).toEqual([]);
    expect(lastUpdated).toBeNull();
  });

  it("fetchSeries returns lastUpdated from the response's own meta, no second request (closeout brief item 1)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, [
        { page: 1, pages: 1, per_page: "200", total: 1, lastupdated: "2026-08-01" },
        [
          {
            indicator: { id: "NY.GDP.MKTP.CD", value: "x" },
            country: { id: "IN", value: "India" },
            countryiso3code: "IND",
            date: "2023",
            value: 1.5,
          },
        ],
      ])
    );
    const client = new WbClient({ fetchImpl, maxRetries: 0 });
    const { rows, lastUpdated } = await client.fetchSeries(["IND"], "NY.GDP.MKTP.CD", {
      dateRange: "2020:2023",
      sourceId: "2",
    });
    expect(rows).toHaveLength(1);
    expect(lastUpdated).toBe("2026-08-01");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("combines rows across paginated responses", async () => {
    const page1 = [
      { page: 1, pages: 2, per_page: "1", total: 2 },
      [
        {
          id: "CTRY1",
          iso2Code: "C1",
          name: "Country One",
          region: { id: "ABC", value: "Region" },
        },
      ],
    ];
    const page2 = [
      { page: 2, pages: 2, per_page: "1", total: 2 },
      [
        {
          id: "CTRY2",
          iso2Code: "C2",
          name: "Country Two",
          region: { id: "ABC", value: "Region" },
        },
      ],
    ];
    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      const page = parsed.searchParams.get("page");
      return jsonResponse(200, page === "2" ? page2 : page1);
    });
    const client = new WbClient({ fetchImpl });
    const rows = await client.fetchCountries();
    expect(rows.map((r) => r.id)).toEqual(["CTRY1", "CTRY2"]);
  });

  it("retries on a 5xx and eventually succeeds", async () => {
    let calls = 0;
    const fetchImpl = vi.fn().mockImplementation(async () => {
      calls++;
      if (calls < 3) return jsonResponse(502, {});
      return jsonResponse(200, [
        { page: 1, pages: 1, per_page: "100", total: 1 },
        [{ id: "S1", name: "Source One" }],
      ]);
    });
    const client = new WbClient({ fetchImpl, maxRetries: 5 });
    const rows = await client.fetchSources();
    expect(rows).toEqual([{ id: "S1", name: "Source One" }]);
    expect(calls).toBe(3);
  });

  it("busts the cache with a unique param on retry so a cached error is never replayed", async () => {
    const urls: string[] = [];
    let calls = 0;
    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      urls.push(url);
      calls++;
      if (calls === 1) return jsonResponse(502, {});
      return jsonResponse(200, [
        { page: 1, pages: 1, per_page: "100", total: 1 },
        [{ id: "S1", name: "Source One" }],
      ]);
    });
    const client = new WbClient({ fetchImpl, maxRetries: 3 });
    await client.fetchSources();
    expect(urls[0]).not.toContain("_retry=");
    expect(urls[1]).toContain("_retry=");
  });

  it("throws a WbApiError (not a raw error) after exhausting retries", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(502, {}));
    const client = new WbClient({ fetchImpl, maxRetries: 1 });
    await expect(client.fetchSources()).rejects.toThrow(/WB API/);
  });

  it("accepts meta.sourceid: null on a later page without failing validation (fix-up brief §4)", async () => {
    // Verified live 2026-08-05: mrv=5 pagination reaches page 2+ for the first
    // time (mrv=1 never paginated), and WB's meta on later pages sometimes
    // returns `sourceid: null` explicitly rather than omitting the field.
    const page1 = [
      { page: 1, pages: 2, per_page: "1", total: 2, sourceid: "2" },
      [
        {
          indicator: { id: "X", value: "X" },
          country: { id: "I", value: "I" },
          countryiso3code: "IND",
          date: "2023",
          value: 1,
        },
      ],
    ];
    const page2 = [
      { page: 2, pages: 2, per_page: "1", total: 2, sourceid: null },
      [
        {
          indicator: { id: "X", value: "X" },
          country: { id: "K", value: "K" },
          countryiso3code: "KEN",
          date: "2023",
          value: 2,
        },
      ],
    ];
    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      const page = new URL(url).searchParams.get("page");
      return jsonResponse(200, page === "2" ? page2 : page1);
    });
    const client = new WbClient({ fetchImpl });
    const rows = await client.fetchMrv("X", { sourceId: "2", mrv: 5 });
    expect(rows.map((r) => r.countryiso3code)).toEqual(["IND", "KEN"]);
  });

  it("throws WbNotFoundError (not a generic validation error) when both the source-hinted and fallback requests report not-found", async () => {
    // Real shape, verified live 2026-08-05: some default-corpus indicators
    // are catalogued under a source WB's data endpoint doesn't actually serve
    // them from (e.g. SP.POP.TOTL under source=6). Genuinely-missing
    // indicators still report not-found even without the source hint.
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, [
        {
          message: [{ id: "175", key: "Invalid format", value: "The indicator was not found." }],
        },
      ])
    );
    const client = new WbClient({ fetchImpl, maxRetries: 0 });
    await expect(client.fetchMrv("SP.POP.TOTL", { sourceId: "6", mrv: 5 })).rejects.toThrow(
      WbNotFoundError
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries once without &source= on not-found and succeeds (coverage brief §1c, IDS/source 6)", async () => {
    // Real shape, verified live 2026-08-05: BN.CAB.XOKA.CD is a real,
    // served indicator, but WB rejects `&source=6` on this endpoint as
    // not-found; the identical request without a source filter succeeds.
    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      if (new URL(url).searchParams.has("source")) {
        return jsonResponse(200, [
          {
            message: [{ id: "175", key: "Invalid format", value: "The indicator was not found." }],
          },
        ]);
      }
      return jsonResponse(200, [
        { page: 1, pages: 1, per_page: "400", total: 1 },
        [
          {
            indicator: { id: "BN.CAB.XOKA.CD", value: "x" },
            country: { id: "IN", value: "India" },
            countryiso3code: "IND",
            date: "2023",
            value: -1.5,
          },
        ],
      ]);
    });
    const client = new WbClient({ fetchImpl, maxRetries: 0 });
    const rows = await client.fetchMrv("BN.CAB.XOKA.CD", { sourceId: "6", mrv: 5 });
    expect(rows).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [firstUrl, secondUrl] = fetchImpl.mock.calls.map((c) => c[0] as string);
    expect(new URL(firstUrl!).searchParams.get("source")).toBe("6");
    expect(new URL(secondUrl!).searchParams.has("source")).toBe(false);
  });

  it("fetchMrv passes the mrv param through and paginates like other endpoints", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, [
        { page: 1, pages: 1, per_page: "400", total: 1 },
        [
          {
            indicator: { id: "X", value: "X" },
            country: { id: "I", value: "I" },
            countryiso3code: "IND",
            date: "2023",
            value: 1,
          },
        ],
      ])
    );
    const client = new WbClient({ fetchImpl });
    await client.fetchMrv("X", { sourceId: "2", mrv: 5 });
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("mrv=5"), expect.anything());
  });
});
