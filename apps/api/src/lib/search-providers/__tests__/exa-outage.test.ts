import { afterEach, describe, expect, it, vi } from "vitest";
import { setOpsLogSink } from "../../ops-log.js";
import { EMPTY_SNAPSHOT, withContentScope } from "../../../moe-content/store.js";
import { ExaError, exaFailKind, exaSearch } from "../exa.js";

const lines: Record<string, unknown>[] = [];
let restore: () => void = () => {};
const capture = () => {
  lines.length = 0;
  restore = setOpsLogSink((l) => lines.push(JSON.parse(l)));
};
afterEach(() => {
  restore();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Exa's error envelope (docs.exa.ai/reference/search: requestId, error, tag). */
const envelope = (status: number, error: string, tag: string) =>
  new Response(JSON.stringify({ requestId: "r1", error, tag }), { status });

/** Runs `fn` with Exa's retries off, so a 429 or a 5xx fails for good at once. */
const noRetries = <T>(fn: () => Promise<T>): Promise<T> =>
  withContentScope(
    {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([["setting:exa.retries", 0]]),
      draftOf: "00000000-0000-4000-8000-000000000001",
    },
    fn
  );

const failureOf = async (p: Promise<unknown>): Promise<ExaError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ExaError);
    return e as ExaError;
  }
  throw new Error("expected the call to fail");
};

describe("G3: a failed Exa call is sorted into refused, account or down", () => {
  it("the status alone decides the kind", () => {
    for (const s of [400, 404, 409, 413, 422]) expect(exaFailKind(s), String(s)).toBe("refused");
    for (const s of [401, 402, 403]) expect(exaFailKind(s), String(s)).toBe("account");
    for (const s of [408, 429, 500, 502, 503]) expect(exaFailKind(s), String(s)).toBe("down");
  });

  it("refused (400): Exa's error and tag kept on the error; logged as refused with the filters, never its words or the query", async () => {
    capture();
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        envelope(400, "includeDomains is not supported for INE população", "INVALID_REQUEST")
      )
    );
    const e = await failureOf(
      exaSearch({
        query: "INE Portugal população residente 2024",
        category: "publication",
        sites: ["ine.pt"],
      })
    );
    expect(e.kind).toBe("refused");
    expect(e.status).toBe(400);
    expect(e.tag).toBe("INVALID_REQUEST");
    expect(e.exaMessage).toBe("includeDomains is not supported for INE população");
    expect(e.message).toMatch(/^Exa 400: /);
    expect(lines).toEqual([
      {
        level: 40,
        time: expect.any(Number),
        msg: "moe.web_search.refused",
        kind: "refused",
        code: "refused",
        reason: "Exa 400",
        tag: "INVALID_REQUEST",
        filters: ["category", "includeDomains"],
        category: "publication",
        sites: 1,
        mode: "search",
        engine: "moe-next",
      },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/população|not supported|ine.pt/);
  });

  it("our account (401): logged as an ERROR under its own message, with no query or reply text", async () => {
    capture();
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"error":"bad key for coffee pods"}', { status: 401 }))
    );
    const e = await failureOf(exaSearch({ query: "coffee pods market size" }));
    expect(e.kind).toBe("account");
    expect(e.message).toMatch(/Exa 401/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      msg: "moe.web_search.account",
      kind: "account",
      code: "auth",
      reason: "Exa 401",
      mode: "search",
      engine: "moe-next",
    });
    expect(lines[0]!.level).toBe(50);
    expect(JSON.stringify(lines)).not.toMatch(/coffee/);
  });

  it("our account (402): the bill, logged as payment", async () => {
    capture();
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => envelope(402, "Out of credits", "NO_CREDITS"))
    );
    const e = await failureOf(exaSearch({ query: "q" }));
    expect(e.kind).toBe("account");
    expect(lines).toEqual([
      expect.objectContaining({ msg: "moe.web_search.account", code: "payment" }),
    ]);
  });

  it("a missing key is our account, logged as not_configured", async () => {
    capture();
    vi.stubEnv("EXA_API_KEY", "");
    const e = await failureOf(exaSearch({ query: "q" }));
    expect(e.kind).toBe("account");
    expect(e.message).toMatch(/not configured/);
    expect(lines).toEqual([
      expect.objectContaining({ msg: "moe.web_search.account", code: "not_configured" }),
    ]);
  });

  it("down: no answer at all is the outage line, kind down", async () => {
    capture();
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      })
    );
    const e = await failureOf(exaSearch({ query: "q" }));
    expect(e.kind).toBe("down");
    expect(e.message).toBe("fetch failed");
    expect(lines).toEqual([
      expect.objectContaining({
        msg: "moe.web_search.unavailable",
        kind: "down",
        code: "unavailable",
      }),
    ]);
  });

  it("down: a timeout is the outage line, code timeout", async () => {
    capture();
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      })
    );
    const e = await failureOf(exaSearch({ query: "q" }));
    expect(e.kind).toBe("down");
    expect(lines).toEqual([
      expect.objectContaining({ msg: "moe.web_search.unavailable", kind: "down", code: "timeout" }),
    ]);
  });

  it("down: a 429 and a 503 after the retries are the outage line", async () => {
    for (const [status, code] of [
      [429, "rate_limited"],
      [503, "unavailable"],
    ] as const) {
      capture();
      vi.stubEnv("EXA_API_KEY", "k");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => envelope(status, "busy", "BUSY"))
      );
      const e = await noRetries(() => failureOf(exaSearch({ query: "q" })));
      expect(e.kind).toBe("down");
      expect(lines).toEqual([
        expect.objectContaining({ msg: "moe.web_search.unavailable", kind: "down", code }),
      ]);
      restore();
    }
  });

  it("a search that works logs nothing", async () => {
    capture();
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ results: [], costDollars: { total: 0.005 } }), {
            status: 200,
          })
      )
    );
    await exaSearch({ query: "q" });
    expect(lines).toEqual([]);
  });

  it("a reply with no cost is metered at the list price, and the gap logged (B-4)", async () => {
    capture();
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 }))
    );
    const r = await exaSearch({ query: "q" });
    expect(r.usd).toBe(0.008);
    expect(lines).toEqual([expect.objectContaining({ msg: "moe.cost.missing", provider: "exa" })]);
  });
});

describe("G3: filter combinations Exa's docs forbid are left out before the call", () => {
  /** The body of the one /search call `exaSearch` makes. */
  async function bodyOf(q: Parameters<typeof exaSearch>[0]) {
    vi.stubEnv("EXA_API_KEY", "k");
    let body: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        body = JSON.parse(init.body as string);
        return new Response(JSON.stringify({ results: [], costDollars: { total: 0.005 } }), {
          status: 200,
        });
      })
    );
    const r = await exaSearch(q);
    return { body, dropped: r.dropped };
  }

  it("people: no date filter and no excluded domains; the date is reported as dropped", async () => {
    const { body, dropped } = await bodyOf({
      query: "head of research",
      category: "people",
      since: "2024-01-01",
    });
    expect(body.category).toBe("people");
    expect(body).not.toHaveProperty("startPublishedDate");
    expect(body).not.toHaveProperty("excludeDomains");
    expect(dropped).toEqual(["since"]);
  });

  it("company: no date filter, but the excluded domains stay", async () => {
    const { body, dropped } = await bodyOf({
      query: "heat pump makers",
      category: "company",
      since: "2024-01-01",
    });
    expect(body).not.toHaveProperty("startPublishedDate");
    expect(body.excludeDomains).toEqual(expect.arrayContaining(["linkedin.com"]));
    expect(dropped).toEqual(["since"]);
  });

  it("people with sites: the sites are sent, never excluded domains", async () => {
    const { body } = await bodyOf({ query: "q", category: "people", sites: ["example.org"] });
    expect(body.includeDomains).toEqual(["example.org"]);
    expect(body).not.toHaveProperty("excludeDomains");
  });

  it("news and publication keep every filter they were given", async () => {
    for (const category of ["news", "publication"] as const) {
      const { body, dropped } = await bodyOf({
        query: "q",
        category,
        since: "2024-01-01",
        country: "pt",
      });
      expect(body.startPublishedDate).toBe("2024-01-01T00:00:00.000Z");
      expect(body.userLocation).toBe("PT");
      expect(body.excludeDomains).toEqual(expect.arrayContaining(["linkedin.com"]));
      expect(dropped).toEqual([]);
    }
  });

  it("the ine.pt search (publication + sites) is sent as asked: Exa's docs do not forbid it", async () => {
    const { body, dropped } = await bodyOf({
      query: "INE Portugal população residente 2024 estimativa",
      category: "publication",
      sites: ["ine.pt"],
    });
    expect(body.category).toBe("publication");
    expect(body.includeDomains).toEqual(["ine.pt"]);
    expect(body).not.toHaveProperty("excludeDomains");
    expect(dropped).toEqual([]);
  });
});
