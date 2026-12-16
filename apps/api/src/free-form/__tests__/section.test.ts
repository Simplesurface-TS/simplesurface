import { describe, expect, it } from "vitest";
import type { EventEntry } from "../../probe0/outputs.js";
import type { RunSink } from "../../probe0/sink.js";
import type { CallLogEntry } from "../../probe0/types.js";
import {
  httpLoopClient,
  isColdStartBusy,
  loopUsd,
  runFreeFormSection,
  type SectionRequest,
  type SectionResponse,
} from "../section.js";
import type { PageText } from "../reread.js";

const A = "https://vahan.example/a";
const B = "https://mercom.example/b";

const request: SectionRequest = {
  brief: "India electric two-wheelers: market",
  section_title: "Market size",
  section_spec: { covers: "sales by fiscal year" },
  report_title: "India electric two-wheelers",
  max_words: 300,
};

const response: SectionResponse = {
  markdown: [
    `Electric two-wheeler sales were 11.5 lakh units in FY25 ([Vahan](${A})).`,
    `Penetration of electric two-wheelers reached 6.1% in FY25 ([Mercom](${B})).`,
    "",
    "## References",
    `- [Vahan](${A})`,
  ].join("\n"),
  sources: [
    { url: A, title: "Vahan" },
    { url: B, title: "Mercom" },
  ],
  model: "deepseek-ai/DeepSeek-V4-Pro-0813",
  tokens_in: 20_000,
  tokens_out: 3_000,
  elapsed_ms: 90_000,
  usage: [
    { model: "deepseek-ai/DeepSeek-V4-Flash-0731", tokens_in: 10_000, tokens_out: 1_000 },
    { model: "deepseek-ai/DeepSeek-V4-Pro-0813", tokens_in: 10_000, tokens_out: 2_000 },
  ],
  search_usd: 0.03,
};

function recorder() {
  const events: EventEntry[] = [];
  const calls: CallLogEntry[] = [];
  const sink: RunSink = {
    event: (e) => events.push(e),
    call: (c) => calls.push(c),
    shouldStop: () => null,
  };
  return { sink, events, calls };
}

describe("free-form section: loop -> grade -> the live view's events", () => {
  it("emits section_written, reads, one value_settled per number, and a paid call", async () => {
    const { sink, events, calls } = recorder();
    const readPages = async (urls: string[]) =>
      new Map<string, PageText | null>(
        urls.map((u) => [
          u,
          u === A
            ? { url: u, text: "Electric two-wheeler sales were 11,50,790 units in FY2024-25." }
            : null,
        ])
      );
    const result = await runFreeFormSection(
      { sectionId: "market", request },
      { loop: { writeSection: async () => response }, readPages, sink, mode: "dry" }
    );

    expect(events.map((e) => e.kind)).toEqual([
      "section_requested",
      "section_written",
      "read_done",
      "read_failed",
      "value_settled",
      "value_settled",
      "section_graded",
    ]);
    const written = events[1]!.detail!;
    expect(written.markdown).toBe(response.markdown);
    const at = (s: string) => response.markdown.indexOf(s);
    expect(written.numbers).toEqual([
      { fieldId: "market:n1", start: at("11.5"), end: at("11.5") + 9, written: "11.5 lakh" },
      { fieldId: "market:n2", start: at("6.1%"), end: at("6.1%") + 4, written: "6.1%" },
    ]);
    const [found, flagged] = events.filter((e) => e.kind === "value_settled").map((e) => e.detail!);
    expect(found).toMatchObject({
      fieldId: "market:n1",
      stage: "final",
      outcome: "confirmed",
      value: 1_150_000,
      unit: "units",
      sourceValueText: "11,50,790",
      source: { url: A, host: "vahan.example" },
      passage: { kind: "sentence" },
    });
    expect(found!.doubts).toBeUndefined();
    expect(flagged).toMatchObject({
      fieldId: "market:n2",
      outcome: "amber",
      value: 6.1,
      unit: "%",
      doubts: ["The cited page could not be read."],
    });
    expect(result.summary).toMatchObject({ numbers: 2, found: 1, checkThis: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      stage: "free_form_section",
      kind: "model",
      mode: "dry",
      usdSource: "tokens_x_models.ts",
    });
    // 10k*0.14 + 1k*0.28 (Flash) + 10k*1.32 + 2k*3.96 (Pro), per million, plus search.
    expect(calls[0]!.usd).toBeCloseTo((1400 + 280 + 13200 + 7920) / 1e6 + 0.03, 9);
  });

  it("prefers what the model host charged (model_usd) over models.ts prices, and says so", async () => {
    const reported = {
      ...response,
      model: "deepseek/deepseek-v4-pro-0813",
      usage: [{ model: "deepseek/deepseek-v4-pro-0813", tokens_in: 20_000, tokens_out: 3_000 }],
      model_usd: 0.0123,
    };
    expect(loopUsd(reported)).toBeCloseTo(0.0123 + 0.03, 9);
    // models.ts lists this OpenRouter id since 2026-10-16 (OpenRouter is the last host), so with no charge reported
    // it is priced from the table: 20k * 1.32 + 3k * 3.96 per million, plus search.
    expect(loopUsd({ ...reported, model_usd: null })).toBeCloseTo(
      (20_000 * 1.32 + 3_000 * 3.96) / 1e6 + 0.03,
      9
    );
    // An OpenRouter id models.ts does not list costs nothing here.
    const unlisted = { ...reported, model: "vendor/unlisted-model", model_usd: null };
    unlisted.usage = [{ model: "vendor/unlisted-model", tokens_in: 20_000, tokens_out: 3_000 }];
    expect(loopUsd(unlisted)).toBeCloseTo(0.03, 9);
    const { sink, calls } = recorder();
    await runFreeFormSection(
      { sectionId: "market", request },
      { loop: { writeSection: async () => reported }, readPages: async () => new Map(), sink }
    );
    expect(calls[0]).toMatchObject({ usdSource: "loop_reported" });
    expect(calls[0]!.usd).toBeCloseTo(0.0423, 9);
  });

  it("prices an unknown model at nothing (the fixture test pins our models are known)", () => {
    expect(loopUsd({ ...response, usage: [], model: "x/unknown", search_usd: null })).toBe(0);
  });

  it("charges searches at Exa's price when the loop could not report Exa's own cost", () => {
    const res = { ...response, usage: [], model: "x/unknown", search_usd: null, search_calls: 5 };
    expect(loopUsd(res)).toBeCloseTo(0.035, 9);
  });

  it("httpLoopClient posts the request and surfaces an HTTP error with its body", async () => {
    const seen: { url: string; body: unknown }[] = [];
    const ok = httpLoopClient("http://loop.local/", {
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify(response), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect((await ok.writeSection(request)).model).toBe(response.model);
    expect(seen[0]).toEqual({ url: "http://loop.local/section", body: request });
    const bad = httpLoopClient("http://loop.local", {
      fetch: (async () => new Response("bad brief", { status: 422 })) as unknown as typeof fetch,
    });
    await expect(bad.writeSection(request)).rejects.toThrow("research loop: HTTP 422 bad brief");
  });

  describe("a cold-start 429 (Cloud Run: no available instance) is retried, never charged", () => {
    const busyBody = "The request was aborted because there was no available instance.";

    it("recognises Cloud Run's 429, and its 503 only when it says the same thing", () => {
      expect(isColdStartBusy(429, "")).toBe(true);
      expect(isColdStartBusy(429, "anything")).toBe(true);
      expect(isColdStartBusy(503, busyBody)).toBe(true);
      expect(isColdStartBusy(503, "not set: EXA_API_KEY")).toBe(false); // our own refusal, not Cloud Run's
      expect(isColdStartBusy(502, busyBody)).toBe(false);
    });

    it("retries with backoff, then succeeds -- the caller never sees the 429s", async () => {
      let calls = 0;
      const delaysAsked: number[] = [];
      const client = httpLoopClient("http://loop.local", {
        fetch: (async () => {
          calls++;
          if (calls <= 2) return new Response(busyBody, { status: 429 });
          return new Response(JSON.stringify(response), { status: 200 });
        }) as unknown as typeof fetch,
        retryDelayMs: (attempt) => {
          delaysAsked.push(attempt);
          return 0; // real backoff is seconds; a test asserts the schedule, not the wait
        },
      });
      const res = await client.writeSection(request);
      expect(res.model).toBe(response.model);
      expect(calls).toBe(3); // two 429s, then the 200
      expect(delaysAsked).toEqual([0, 1]); // one delay per retry, before the 3rd (successful) try
    });

    it("a 429 that never clears fails only after busyRetries is exhausted", async () => {
      let calls = 0;
      const client = httpLoopClient("http://loop.local", {
        fetch: (async () => {
          calls++;
          return new Response(busyBody, { status: 429 });
        }) as unknown as typeof fetch,
        retryDelayMs: () => 0,
      });
      await expect(client.writeSection(request)).rejects.toThrow(/HTTP 429/);
      expect(calls).toBe(5); // 1 first try + 4 retries (the default busyRetries)
    });

    it("a non-busy error (422) is never retried", async () => {
      let calls = 0;
      const client = httpLoopClient("http://loop.local", {
        fetch: (async () => {
          calls++;
          return new Response("bad brief", { status: 422 });
        }) as unknown as typeof fetch,
        retryDelayMs: () => 0,
      });
      await expect(client.writeSection(request)).rejects.toThrow(/HTTP 422/);
      expect(calls).toBe(1);
    });
  });
});
