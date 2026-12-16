// The full record of every model call (call-capture.ts, the Moe bench's Move 2a): what chat() captures, where it goes
// (the turn's mirrored row, or a row of its own outside the turn), the redaction and the row cap. No paid call: fetch
// is stubbed.
import { AsyncResource } from "node:async_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_CALL_BYTES,
  MAX_TOOL_CHARS,
  attachCalls,
  callLabel,
  captureOf,
  clipText,
  clipValue,
  currentCallRecord,
  enumsOf,
  fitCall,
  promptOf,
  recordCalls,
  redactSecrets,
  fitString,
  toolOfferOf,
  turnCapabilities,
} from "../call-capture.js";
import { noteBoxHealth, resetBoxHealth } from "../../file-maker/box-health.js";
import { chat, chatJSON } from "../llm.js";
import {
  MAX_RICH_FIELD_BYTES,
  NOOP_TURN_RECORD,
  capField,
  memoryTraceStore,
  mirrorTurnStep,
  recordToolCall,
  startTurnRecord,
  writeRecordHeader,
  dedupePrompt,
} from "../trace.js";
import { runTool, type ToolCtx } from "../tools.js";
import { newEvidence } from "../evidence.js";

const ON = { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-preview" };
const RUN = "11111111-1111-4111-8111-111111111111";
const ROUND = "22222222-2222-4222-8222-222222222222";
const WS = "33333333-3333-4333-8333-333333333333";

const newRecord = (env: Record<string, string | undefined> = ON) => {
  const store = memoryTraceStore();
  const rec = startTurnRecord({ runId: RUN, roundId: ROUND, workspaceId: WS, store, env });
  return { store, rec };
};

const okReply = (content: string, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content, ...extra } }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

const stubHost = (reply: () => Response) => {
  vi.stubEnv("FIREWORKS_API_KEY", "fw-test");
  vi.stubEnv("TOGETHER_API_KEY", "tg-test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => reply())
  );
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("chat() with no record on", () => {
  it("captures nothing and opens no context", async () => {
    stubHost(() => okReply("hello"));
    expect(currentCallRecord()).toBeUndefined();
    const r = await chat({ model: "glm-5.3-flash", messages: [{ role: "user", content: "hi" }] });
    expect(captureOf(r)).toBeUndefined();
    // The off record makes no context either.
    const out = await recordCalls(NOOP_TURN_RECORD, "x", async () => currentCallRecord());
    expect(out).toBeUndefined();
  });
});

describe("chat() inside a turn (attach): the mirror site's row carries the call", () => {
  it("captures the messages, tools and reply, and mirrorTurnStep writes them beside the summary", async () => {
    stubHost(() => okReply("the answer"));
    const { store, rec } = newRecord();
    const r = await (async () => {
      // After an await: the turn's context stays inside this flow (as in the orchestrator's handler).
      await null;
      attachCalls(rec, ROUND);
      return chat({
        model: "glm-5.3-flash",
        messages: [
          { role: "system", content: "You are Moe." },
          {
            role: "user",
            content: [
              { type: "text", text: "Look at this" },
              { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
            ],
          },
        ],
        tools: [
          {
            type: "function",
            function: { name: "search", description: "d", parameters: {} },
          },
        ],
      });
    })();
    const c = captureOf(r)!;
    expect(c.prompt.messages).toEqual([
      { role: "system", content: "You are Moe." },
      { role: "user", content: "Look at this", images: 1 },
    ]);
    expect(c.prompt.tools).toEqual(["search"]);
    expect(c.prompt.toolOffers).toEqual([{ name: "search", description: "d" }]);
    expect(c.prompt.capabilities).toMatchObject({
      xlsx: expect.any(Boolean),
      box: {
        kind: expect.stringMatching(/^(docker|cloud-run|none)$/),
        available: expect.any(Boolean),
      },
    });
    expect(c.reply).toEqual({ text: "the answer", finish: "stop" });
    // Attach mode writes no row of its own: the mirror site does.
    await rec.finish();
    expect(store.rows.filter((x) => x.kind === "model")).toHaveLength(0);

    const { store: s2, rec: r2 } = newRecord();
    mirrorTurnStep(r2, {
      step: "research",
      model: "GLM",
      host: "fireworks",
      ms: 5,
      usd: 0.001,
      output: { finish: "stop", chars: 10 },
      call: r,
    });
    await r2.finish();
    const row = s2.rows.find((x) => x.kind === "model")!;
    expect(row.label).toBe("research");
    expect((row.input as { prompt: unknown }).prompt).toEqual(c.prompt);
    expect(row.output).toEqual({ finish: "stop", chars: 10, reply: c.reply });
  });

  it("keeps a turn's row as before when its call was not captured", async () => {
    const { store, rec } = newRecord();
    mirrorTurnStep(rec, { step: "plan", model: "GLM", ms: 1, usd: 0, output: { a: 1 }, call: {} });
    await rec.finish();
    expect(store.rows.find((x) => x.kind === "model")!.output).toEqual({ a: 1 });
  });
});

/** Work started outside any turn: made at module load, before any test attaches a record. */
const elsewhere = new AsyncResource("elsewhere");

describe("chat() inside a record outside the turn (write): each call is its own model row", () => {
  it("writes the call with its label, cost and tokens; callLabel renames, a failed call is written too", async () => {
    stubHost(() => okReply('{"ok":true}'));
    const { store, rec } = newRecord();
    await recordCalls(rec, "filing", async () => {
      await chat({ model: "glm-5.3-flash", messages: [{ role: "user", content: "plan" }] });
      await callLabel("filing.write", () =>
        chatJSON({ model: "glm-5.3-flash", messages: [{ role: "user", content: "write" }] })
      );
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("bad request", { status: 400 }))
    );
    await recordCalls(rec, "voice.suggest", () =>
      chat({ model: "glm-5.3-flash", messages: [{ role: "user", content: "x" }] }).catch(() => null)
    );
    await rec.finish();
    const rows = store.rows.filter((x) => x.kind === "model");
    expect(rows.map((x) => x.label)).toEqual(["filing", "filing.write", "voice.suggest"]);
    expect(rows[0]!.host).toBe("fireworks");
    expect(rows[0]!.tokens).toEqual({ input: 100, cachedInput: 0, output: 10 });
    expect(rows[0]!.usd).toBeGreaterThan(0);
    expect((rows[1]!.input as { prompt: { json?: boolean } }).prompt.json).toBe(true);
    const failed = rows[2]!.output as { finish: string; reply: { finish: string; error: string } };
    expect(failed.reply.finish).toBe("error");
    expect(failed.reply.error).toMatch(/400/);
  });

  it("a record inside a turn links to the turn", async () => {
    // Work that started elsewhere (another request) never sees the turn's record. Asserted on a resource made at
    // module load, before any test attached a record, not on this test's own flow: on Node 22 (CI, the image) an
    // earlier test's enterWith context outlives that test into the runner's flow, so a resource made here would
    // already carry it. Node 24 ends it sooner.
    const { rec } = newRecord();
    const { rec: inner } = newRecord();
    const round = await (async () => {
      await null;
      attachCalls(rec, ROUND);
      return recordCalls(inner, "filing", async () => currentCallRecord()?.roundId);
    })();
    expect(round).toBe(ROUND);
    expect(elsewhere.runInAsyncScope(() => currentCallRecord())).toBeUndefined();
  });
});

describe("what the record keeps of a call", () => {
  it("takes keys and bearer tokens out and leaves links and source ids", () => {
    const text =
      "Authorization: Bearer abcdefghijklmnop12345 api_key=sk-proj-ABCDEFGHIJKLMNOPQRSTUV " +
      "see https://example.com/report?id=42 [S3.1] key fw_ABCDEFGHIJKLMNOPQRSTUV token eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY3.SflKxwRJSMeKKF2QT4fw";
    const out = redactSecrets(text);
    expect(out).not.toMatch(/abcdefghijklmnop12345|sk-proj-ABC|fw_ABCDEF|eyJhbGci/);
    expect(out).toContain("https://example.com/report?id=42");
    expect(out).toContain("[S3.1]");
  });

  it.each([
    ["an env-style API key", "EXA_API_KEY=3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f", "3f2a9c1e"],
    ["a 64-hex env key", `TOGETHER_API_KEY=${"ab12".repeat(16)}`, "ab12ab12"],
    ["an env-style secret", "RAZORPAY_KEY_SECRET=Zx9Yw8Vu7Ts6Rq5", "Zx9Yw8Vu"],
    [
      "a secret key whose value is a Clerk key",
      "CLERK_SECRET_KEY=sk_test_AbCdEfGhIjKlMnOp",
      "AbCdEfGh",
    ],
    ["a bare Clerk live key", "use sk_live_QwErTyUiOpAsDfGh here", "QwErTyUi"],
    ["a webhook secret", "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "MfKQ9r8G"],
    ["a query token", "https://x.example/cb?token=a1b2c3d4e5f6g7&x=1", "a1b2c3d4"],
    ["a client secret", "client_secret=GOCSPX-abcdef123456", "GOCSPX-a"],
    ["a JSON client secret", '{"client_secret": "s3cr3tValue99"}', "s3cr3tVa"],
  ])("takes out %s", (_what, text, secret) => {
    expect(redactSecrets(text)).not.toContain(secret);
  });

  it("leaves prose that only mentions a key or a token", () => {
    const prose = "The key: market share rose; token economics are covered in [S2.1].";
    expect(redactSecrets(prose)).toBe(prose);
  });

  it("cuts a prompt and reply to fit one row, head and tail kept, with a marker and the count", () => {
    const big = "a".repeat(150_000) + "THE END";
    const prompt = promptOf({
      messages: [
        { role: "system", content: big },
        { role: "user", content: "b".repeat(150_000) },
      ],
    });
    const reply = { text: "c".repeat(120_000), finish: "stop" };
    fitCall(prompt, reply);
    const bytes =
      Buffer.byteLength(JSON.stringify(prompt)) + Buffer.byteLength(JSON.stringify(reply));
    expect(bytes).toBeLessThanOrEqual(MAX_CALL_BYTES);
    expect(prompt.cutChars).toBeGreaterThan(0);
    expect(reply).toHaveProperty("cutChars");
    expect(prompt.messages[0]!.content).toMatch(/characters cut/);
    expect(prompt.messages[0]!.content.endsWith("THE END")).toBe(true);
    // The row keeps it whole: a field with the full record may hold more than the 64 KB summary cap.
    expect(capField({ prompt })).toEqual({ prompt });
    expect(MAX_RICH_FIELD_BYTES).toBeGreaterThan(MAX_CALL_BYTES);
  });

  it("leaves a small call as it is", () => {
    const prompt = promptOf({ messages: [{ role: "user", content: "hi" }], maxTokens: 50 });
    const reply = { text: "yo", finish: "stop" };
    fitCall(prompt, reply);
    expect(prompt).toEqual({ messages: [{ role: "user", content: "hi" }], maxTokens: 50 });
    expect(reply).toEqual({ text: "yo", finish: "stop" });
  });

  it("clips a tool's text and a large value", () => {
    expect(clipText("abcdef", 10)).toBe("abcdef");
    expect(clipText("x".repeat(100), 20)).toMatch(/characters cut/);
    expect(clipValue({ a: 1 })).toEqual({ a: 1 });
    const v = clipValue({ a: "y".repeat(MAX_TOOL_CHARS * 2) }) as { cut: boolean; json: string };
    expect(v.cut).toBe(true);
    expect(v.json.length).toBeLessThan(MAX_TOOL_CHARS + 100);
  });
});

describe("the rows trace.ts writes for records outside the turn", () => {
  it("writes a header first, and a tool call's exact arguments and result", async () => {
    const { store, rec } = newRecord();
    writeRecordHeader(rec, {
      scope: "post",
      jobId: null,
      parentJobId: null,
      forRoundId: ROUND,
      messageId: "m1",
    });
    recordToolCall(rec, "search", {
      args: '{"query":"x"}',
      result: "6 results",
      startedAt: Date.now(),
      ms: 3,
      decision: { guard: "argumentsJson", verdict: "pass" },
    });
    await rec.finish();
    expect(store.rows[0]!.seq).toBe(1);
    expect(store.rows[0]!.label).toBe("record");
    expect(
      (store.rows[0]!.input as { record: { scope: string; instance: string } }).record
    ).toMatchObject({
      scope: "post",
      forRoundId: ROUND,
      messageId: "m1",
    });
    const tool = store.rows.find((x) => x.label === "tool search")!;
    expect(tool.input).toEqual({ toolArgs: '{"query":"x"}' });
    expect(tool.output).toEqual({
      toolResult: "6 results",
      decision: { guard: "argumentsJson", verdict: "pass" },
    });
  });

  it("is off without MOE_TRACE even when the caller decided, and keeps more rows when asked", async () => {
    const store = memoryTraceStore();
    expect(
      startTurnRecord({
        runId: RUN,
        roundId: ROUND,
        workspaceId: WS,
        store,
        env: {},
        decided: true,
      }).enabled
    ).toBe(false);
    // On the live-named service a decided record is written (the caller checked the chat).
    expect(
      startTurnRecord({
        runId: RUN,
        roundId: ROUND,
        workspaceId: WS,
        store,
        env: { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-staging" },
        decided: true,
      }).enabled
    ).toBe(true);
    const rec = startTurnRecord({
      runId: RUN,
      roundId: ROUND,
      workspaceId: WS,
      store,
      env: ON,
      maxRows: 3,
    });
    for (let i = 0; i < 5; i++) rec.done("note", "x");
    await rec.finish();
    expect(store.rows.filter((r) => r.label === "x")).toHaveLength(3);
    expect(store.rows.find((r) => r.label === "trace truncated")!.output).toEqual({ max: 3 });
  });
});

describe("runTool on the record (the research tools' exact arguments and result)", () => {
  const ctx = (): ToolCtx => ({
    ev: newEvidence(),
    spend: () => {},
    budget: { searches: 1, reads: 1 },
    used: { searches: 0, reads: 0 },
    activity: () => {},
  });

  it("writes one row per call inside a turn, with the guard that refused bad arguments", async () => {
    const { store, rec } = newRecord();
    await (async () => {
      await null;
      attachCalls(rec, ROUND);
      await runTool("calculate", "{not json", ctx());
      await runTool("calculate", JSON.stringify({ expression: "2+2" }), ctx());
    })();
    await rec.finish();
    const rows = store.rows.filter((r) => r.label === "tool calculate");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.output).toMatchObject({
      toolResult: "The arguments for calculate were not valid JSON.",
      decision: { guard: "argumentsJson", verdict: "refused" },
    });
    expect((rows[1]!.input as { toolArgs: string }).toolArgs).toContain("2+2");
    expect(typeof (rows[1]!.output as { toolResult: unknown }).toolResult).toBe("string");
  });

  it("writes nothing with no record on", async () => {
    const out = (await runTool("calculate", "{bad", ctx())).text;
    expect(out).toMatch(/not valid JSON/);
  });
});

describe("storage (review fixes)", () => {
  it("keeps each system prompt once per record: later rows send a reference", () => {
    const { rec } = newRecord();
    const { rec: other } = newRecord();
    const system = "S".repeat(2_000);
    const prompt = {
      messages: [
        { role: "system" as const, content: system },
        { role: "user" as const, content: "q" },
      ],
    };
    const first = dedupePrompt(rec, prompt);
    const second = dedupePrompt(rec, prompt);
    expect(first.messages[0]).toMatchObject({ content: system });
    expect(first.messages[0]!.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(second.messages[0]).toEqual({
      role: "system",
      content: "",
      ref: first.messages[0]!.hash,
    });
    expect(second.messages[1]).toEqual({ role: "user", content: "q" });
    // Another record keeps its own copy; a short system text is never referenced.
    expect(dedupePrompt(other, prompt).messages[0]!.content).toBe(system);
    const short = { messages: [{ role: "system" as const, content: "hi" }] };
    expect(dedupePrompt(rec, short)).toEqual(dedupePrompt(rec, short));
  });

  it("an over-cap field with the full record keeps its head and its tail, not a 2,000-character preview", () => {
    const value = {
      prompt: { messages: [{ role: "user", content: `START${"x".repeat(300_000)}END` }] },
    };
    const out = capField(value) as { cut: boolean; preview: string };
    expect(out.cut).toBe(true);
    expect(out.preview.startsWith('{"prompt"')).toBe(true);
    expect(out.preview).toContain("END");
    expect(out.preview).toMatch(/characters cut/);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(208 * 1024);
  });

  it("cuts a value by its stored size, escapes and multi-byte characters counted", () => {
    const quoted = { text: '"quoted" ₹ '.repeat(30_000) };
    const out = clipValue(quoted, 150_000);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(150_000);
    expect((out as { cut: boolean }).cut).toBe(true);
    const s = fitString("é".repeat(100_000), 50_000, (t) => t);
    expect(Buffer.byteLength(JSON.stringify(s))).toBeLessThanOrEqual(50_000);
  });
});

describe("recorded tools equal what was sent", () => {
  afterEach(() => {
    resetBoxHealth();
    vi.unstubAllEnvs();
  });

  it("keeps each tool's description and parameter enums exactly as the call carried them", () => {
    const tools = [
      {
        type: "function" as const,
        function: {
          name: "make_file",
          description: "Offer a file. XLSX files can't be made here yet: say so in one line.",
          parameters: {
            type: "object",
            properties: {
              format: { type: "string", enum: ["pptx", "docx"] },
              what: { type: "string" },
            },
          },
        },
      },
      {
        type: "function" as const,
        function: {
          name: "search",
          description: "Search the web",
          parameters: { type: "object", properties: {} },
        },
      },
    ];
    const prompt = promptOf({
      messages: [{ role: "user", content: "excel please" }],
      tools,
    });
    expect(prompt.tools).toEqual(["make_file", "search"]);
    expect(prompt.toolOffers).toEqual([
      {
        name: "make_file",
        description: tools[0]!.function.description,
        enums: { format: ["pptx", "docx"] },
      },
      { name: "search", description: "Search the web" },
    ]);
    expect(toolOfferOf(tools[0]!)).toEqual(prompt.toolOffers![0]);
    expect(enumsOf(tools[0]!.function.parameters)).toEqual({ format: ["pptx", "docx"] });
  });

  it("records capability facts for the turn (xlsx and box health)", () => {
    vi.stubEnv("FILE_BOX_URL", "https://box.internal");
    vi.stubEnv("K_SERVICE", "api");
    noteBoxHealth("https://box.internal", false, Date.parse("2026-10-26T10:00:00.000Z"));
    expect(turnCapabilities()).toEqual({
      xlsx: false,
      box: {
        kind: "cloud-run",
        available: false,
        checkedAt: "2026-10-26T10:00:00.000Z",
        ok: false,
      },
    });
    noteBoxHealth("https://box.internal", true, Date.parse("2026-10-26T10:01:00.000Z"));
    const up = turnCapabilities();
    expect(up.xlsx).toBe(true);
    expect(up.box).toMatchObject({
      kind: "cloud-run",
      available: true,
      checkedAt: "2026-10-26T10:01:00.000Z",
      ok: true,
    });
  });
});
