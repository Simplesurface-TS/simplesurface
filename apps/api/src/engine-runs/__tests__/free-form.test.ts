// The free-form run path (slice 1B), no DB and no network: executeEngineRun with engine
// "free-form" and a real DbSink over a fake of the few Drizzle chains it calls (the same fake as
// execute.test.ts), the research loop reached through researchLoopFromEnv with a fake fetch that
// answers with the recorded India section (services/research-loop/fixtures/section-c.*) and the
// pages that run read. Pins the event sequence the live view folds, the spend on the row, and the
// stopped-run path for each way the service can fail.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Database } from "../../db/index.js";
import {
  LoopHttpError,
  loopUsd,
  type LoopPage,
  type SectionResponse,
} from "../../free-form/section.js";
import { DbSink } from "../db-sink.js";
import { executeEngineRun } from "../execute.js";
import {
  engineModeOf,
  FAILED_SECTION_USD,
  LoopAuthError,
  loopAuthHeaders,
  loopFailure,
  researchLoopFromEnv,
  runFreeFormRefusalChecks,
} from "../free-form.js";

type Row = Record<string, unknown>;
type EventRow = { seq: number; ms: number; kind: string; detail: Record<string, unknown> };

function makeFakeDb(initialRow: Row) {
  let row: Row = { ...initialRow };
  const eventRows: EventRow[] = [];
  const db = {
    update: (_table: unknown) => ({
      set: (values: Row) => ({
        where: async (_cond: unknown) => {
          row = { ...row, ...values };
        },
      }),
    }),
    insert: (_table: unknown) => ({
      values: async (rows: EventRow[]) => {
        eventRows.push(...rows);
      },
    }),
    select: (_cols: unknown) => ({
      from: (_table: unknown) => ({
        where: (_cond: unknown) => ({ limit: async (_n: number) => [row] }),
      }),
    }),
  };
  return { db: db as unknown as Database, getRow: () => row, getEventRows: () => eventRows };
}

const DIR = fileURLToPath(
  new URL("../../../../../services/research-loop/fixtures/", import.meta.url)
);
const json = <T>(path: string) => JSON.parse(readFileSync(`${DIR}${path}`, "utf8")) as T;
type IndexRow = { url: string; file: string; title: string; published_date: string | null };

/** The recorded India reply as the service sends it with include_pages: the pages it read. */
function indiaReply(): SectionResponse {
  const response = json<SectionResponse>("section-c.response.json");
  const pages: LoopPage[] = json<IndexRow[]>("pages/index.json").map((r) => ({
    url: r.url,
    title: r.title,
    text: readFileSync(`${DIR}pages/${r.file}`, "utf8"),
    published_date: r.published_date,
  }));
  return { ...response, pages };
}

type Sent = { url: string; headers: Record<string, string>; body: unknown };

function fakeFetch(answer: (url: string) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    sent.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return answer(url);
  }) as unknown as typeof fetch;
  return { f, sent };
}

async function runWith(fetchImpl: typeof fetch, env: NodeJS.ProcessEnv = {}) {
  const { db, getRow, getEventRows } = makeFakeDb({ id: "run-ff", status: "queued" });
  const sink = new DbSink(db, "run-ff");
  const loop = researchLoopFromEnv({ RESEARCH_LOOP_URL: "http://loop.test", ...env }, fetchImpl);
  await executeEngineRun(db, {
    runId: "run-ff",
    planId: "section-c",
    capUsd: 1,
    sink,
    mode: "dry",
    engine: "free-form",
    loop: loop!,
  });
  const rows = getEventRows().sort((a, b) => a.seq - b.seq);
  const events = rows
    .filter((r) => r.kind === "event")
    .map((r) => r.detail as { kind: string; detail?: Record<string, unknown> });
  const calls = rows.filter((r) => r.kind === "call").map((r) => r.detail);
  return { row: getRow(), events, calls };
}

describe("a free-form engine run over the recorded India section", () => {
  // Skipped in the public repository: it replays recorded third-party pages that are not redistributed.
  it.skip("writes the section, grades 68 numbers, and records the loop's spend on the row", async () => {
    const reply = indiaReply();
    const { f, sent } = fakeFetch(() => new Response(JSON.stringify(reply), { status: 200 }));
    const { row, events, calls } = await runWith(f);

    // One POST /section with the plan's brief, no token locally.
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("http://loop.test/section");
    expect(sent[0]!.headers.Authorization).toBeUndefined();
    expect(sent[0]!.body).toMatchObject({
      report_title: "India electric two-wheelers",
      section_title: "Market",
      region: "India",
      include_pages: true,
    });

    // The event sequence the live view folds.
    const kinds = events.map((e) => e.kind);
    expect(kinds[0]).toBe("section_requested");
    expect(kinds[1]).toBe("section_written");
    const reads = kinds.filter((k) => k === "read_done" || k === "read_failed");
    expect(kinds.slice(2, 2 + reads.length).every((k) => k.startsWith("read_"))).toBe(true);
    expect(kinds.filter((k) => k === "read_failed")).toEqual([]); // every page came with the reply
    expect(kinds.filter((k) => k === "value_settled")).toHaveLength(68);
    expect(kinds.slice(-2)).toEqual(["section_graded", "done"]);
    expect(events.at(-1)!.detail).toEqual({ stoppedReason: null });
    expect(events[1]!.detail).toMatchObject({ sectionId: "market", searches: 5 });
    expect(events.at(-2)!.detail).toMatchObject({ numbers: 68, found: 66, checkThis: 2 });
    const flagged = events.filter(
      (e) => e.kind === "value_settled" && e.detail!.outcome === "amber"
    );
    expect(flagged.map((e) => e.detail!.written)).toEqual(["14.16%", "16.10%"]);

    // Spend: V4 Pro tokens at models.ts prices plus Exa's own cost, on the call and the row.
    expect(calls).toHaveLength(1);
    const usd = loopUsd(reply);
    expect(usd).toBeCloseTo((56_886 * 1.32 + 2_549 * 3.96) / 1e6 + 0.035, 9);
    expect(calls[0]!.usd).toBeCloseTo(usd, 9);
    expect(row).toMatchObject({
      status: "done",
      stopReason: null,
      error: null,
      spentUsd: usd.toFixed(4),
    });
    const results = row.results as { mode: string; fields: { final: string }[] };
    expect(results.mode).toBe("free-form");
    expect(results.fields.filter((x) => x.final === "confirmed")).toHaveLength(66);
    expect(results.fields.filter((x) => x.final === "amber")).toHaveLength(2);
  });

  // Skipped in the public repository: it replays recorded third-party pages that are not redistributed.
  it.skip("on Cloud Run, signs the call with an ID token for the service's own URL", async () => {
    const reply = indiaReply();
    const { f, sent } = fakeFetch((url) =>
      url.startsWith("http://metadata.google.internal/")
        ? new Response("id-token-abc", { status: 200 })
        : new Response(JSON.stringify(reply), { status: 200 })
    );
    const loop = researchLoopFromEnv(
      { RESEARCH_LOOP_URL: "https://loop-xyz.a.run.app/", CLOUD_RUN_JOB: "blitz-v3-engine-job" },
      f
    )!;
    await loop.writeSection({ ...json("section-c.request.json") });
    expect(sent[0]!.url).toBe(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=https%3A%2F%2Floop-xyz.a.run.app"
    );
    expect(sent[0]!.headers["Metadata-Flavor"]).toBe("Google");
    expect(sent[1]!.url).toBe("https://loop-xyz.a.run.app/section");
    expect(sent[1]!.headers.Authorization).toBe("Bearer id-token-abc");
  });
});

describe("a free-form run when the research service fails: stopped, with a plain reason", () => {
  it("502 with the service's detail: stopped, the detail kept, the failed call charged", async () => {
    const body = JSON.stringify({
      detail: "RuntimeError: the research found no source material for this section",
    });
    const { f } = fakeFetch(() => new Response(body, { status: 502 }));
    const { row, events, calls } = await runWith(f);
    expect(events.map((e) => e.kind)).toEqual(["section_requested", "done"]);
    expect(events[1]!.detail).toMatchObject({ stoppedReason: "research_failed" });
    expect(row).toMatchObject({
      status: "stopped",
      stopReason: "research_failed",
      error:
        "The research service said: RuntimeError: the research found no source material for this section",
      spentUsd: FAILED_SECTION_USD.toFixed(4),
      results: null,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ usdSource: "reserve", error: "research_failed" });
  });

  it("no answer (timed out or unreachable): stopped, charged, since it may have spent", async () => {
    const { f } = fakeFetch(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const { row } = await runWith(f);
    expect(row).toMatchObject({
      status: "stopped",
      stopReason: "research_no_answer",
      error: null,
      spentUsd: FAILED_SECTION_USD.toFixed(4),
    });
  });

  it("503 (a key not set on the service): stopped, nothing charged", async () => {
    const { f } = fakeFetch(
      () => new Response(JSON.stringify({ detail: "not set: EXA_API_KEY" }), { status: 503 })
    );
    const { row, calls } = await runWith(f);
    expect(row).toMatchObject({
      status: "stopped",
      stopReason: "research_not_ready",
      error: "The research service said: not set: EXA_API_KEY",
      spentUsd: "0.0000",
    });
    expect(calls).toEqual([]);
  });

  it("the reasons by failure", () => {
    const http = (status: number) => loopFailure(new LoopHttpError(status, ""));
    expect(http(403)).toEqual({ reason: "research_refused", error: null, mayHaveSpent: false });
    expect(http(504)).toMatchObject({ reason: "research_timeout", mayHaveSpent: true });
    // Cloud Run's own HTML error page is not the service's detail.
    expect(
      loopFailure(new LoopHttpError(504, "<html><body>upstream timeout</body></html>")).error
    ).toBeNull();
    expect(http(422)).toMatchObject({ reason: "research_failed", mayHaveSpent: false });
    expect(loopFailure(new LoopAuthError("metadata server HTTP 404"))).toMatchObject({
      reason: "research_auth",
      mayHaveSpent: false,
    });
    expect(loopFailure(new TypeError("fetch failed"))).toEqual({
      reason: "research_no_answer",
      error: null,
      mayHaveSpent: true,
    });
  });
});

describe("free-form plumbing", () => {
  it("the mode lives in the row's estimate; anything else is the template engine", () => {
    expect(engineModeOf({ mode: "free-form", expectedUsd: 0.12 })).toBe("free-form");
    expect(engineModeOf({ totalUsd: [0.2, 0.39, 0.86] })).toBe("template");
    expect(engineModeOf(null)).toBe("template");
  });

  it("no token and no metadata call off Cloud Run", async () => {
    const { f, sent } = fakeFetch(() => new Response("x"));
    expect(await loopAuthHeaders("http://localhost:8080", {}, f)).toEqual({});
    expect(sent).toEqual([]);
  });

  it("refuses a live free-form run with no loop URL, above the hard cap, or under vitest", () => {
    expect(() => runFreeFormRefusalChecks(1, {})).toThrow(/RESEARCH_LOOP_URL is not set/);
    expect(() => runFreeFormRefusalChecks(6, { RESEARCH_LOOP_URL: "http://x" })).toThrow(
      /above the hard cap/
    );
    expect(() =>
      runFreeFormRefusalChecks(1, { RESEARCH_LOOP_URL: "http://x", VITEST: "1" })
    ).toThrow(/VITEST/);
  });
});
