/**
 * Unit tests for the `generate_image` registry tool (2026-05-21).
 *
 * What's pinned:
 *   - happy path: returns ok:true with blockId / imageId / costUsd
 *     after generating + uploading + DB-inserting + SSE-emitting
 *   - SSE event has the right shape (blockType=image, image content
 *     payload with imageId/gcsPath/widthPx/heightPx/source/alt)
 *   - sse_not_wired: no send callback → ok:false + no DB / GCS calls
 *   - context_not_wired: missing db / userId / workspaceId → ok:false
 *   - safety_blocked: provider error mentioning "safety" → coded as
 *     safety_blocked (so Moe can surface a rephrase prompt)
 *   - provider_error: other provider failures → coded provider_error
 *   - storage_failed: GCS upload throw → ok:false + no SSE
 *
 * Network call (OpenAI DALL·E) + GCS upload + DB insert are all
 * mocked so the test stays in-process.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

// ─── Mocks ──────────────────────────────────────────────────────

const generateImageWithOpenAIMock = vi.fn();
const uploadImageBytesToGCSMock = vi.fn();

vi.mock("../../lib/openai-image.js", () => ({
  generateImageWithOpenAI: (...args: unknown[]) => generateImageWithOpenAIMock(...args),
}));

vi.mock("../../lib/image-storage.js", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../../lib/image-storage.js");
  return {
    ...actual,
    uploadImageBytesToGCS: (...args: unknown[]) => uploadImageBytesToGCSMock(...args),
  };
});

vi.mock("../../db/with-rls.js", () => ({
  withRLS: async <T>(_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<T>): Promise<T> =>
    fn({
      insert: () => ({
        values: async () => undefined,
      }),
    }),
}));

// E — durability persist. Capture insertSpawnArtifact calls so we can assert
// the image block is recorded as a spawn artifact (survives reload).
const insertSpawnArtifactMock = vi.fn();
vi.mock("../../db/moe-spawn-artifacts.js", () => ({
  insertSpawnArtifact: (...args: unknown[]) => insertSpawnArtifactMock(...args),
}));

// A valid v4 UUID so the moeRunId guard (z.string().uuid()) passes and the
// durability persist runs, as it does for a real orchestrator run.
const RUN_UUID = "11111111-1111-4111-8111-111111111111";

// Import AFTER the mocks so the resolution picks them up.
const { default: generateImageTool } = await import("../generate_image.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

interface CapturedEvent {
  type: string;
  blockId: string;
  blockType: string;
  title?: string;
  content: Record<string, unknown>;
  geometry: { x: number; y: number; width: number; height: number };
  createdAt: string;
  sessionId?: string;
  sourceMessageSequenceNum?: number;
}

function buildContext(
  overrides: {
    send?: (e: Record<string, unknown>) => void;
    sessionId?: string;
    assistantSeq?: number;
    noDb?: boolean;
    noWorkspaceId?: boolean;
  } = {}
): ToolExecutionContext {
  const ctx: ToolExecutionContext = {
    logger: silentLogger,
    userId: "user-test",
    workspaceId: overrides.noWorkspaceId ? undefined : "ws-test",
    sessionId: overrides.sessionId ?? "run-test",
    requestId: "req-test",
    services: {
      send: overrides.send,
      ...(overrides.assistantSeq !== undefined
        ? { getAssistantSequenceNum: () => overrides.assistantSeq }
        : {}),
    } as Record<string, unknown>,
  };
  if (!overrides.noDb) {
    ctx.db = {} as unknown as ToolExecutionContext["db"];
  }
  return ctx;
}

function mockOpenAIOk(): void {
  generateImageWithOpenAIMock.mockResolvedValueOnce({
    pngBuffer: Buffer.from("fake-png-bytes"),
    mimeType: "image/png",
    widthPx: 1024,
    heightPx: 1024,
    costUsd: 0.015,
    durationMs: 8500,
  });
}

afterEach(() => {
  generateImageWithOpenAIMock.mockReset();
  uploadImageBytesToGCSMock.mockReset();
  insertSpawnArtifactMock.mockReset();
});

describe("generate_image — happy path", () => {
  it("returns ok:true with blockId / imageId / costUsd and emits canvas:block-spawned", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockResolvedValueOnce(undefined);
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = generateImageTool.schema.parse({
      prompt: "a person reading a book, flat illustration, cream palette",
    });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: {
        ok: boolean;
        blockId: string;
        imageId: string;
        costUsd: number;
        widthPx: number;
        heightPx: number;
      };
    };
    expect(result.output.ok).toBe(true);
    expect(typeof result.output.blockId).toBe("string");
    expect(typeof result.output.imageId).toBe("string");
    expect(result.output.costUsd).toBe(0.015);
    expect(result.output.widthPx).toBe(1024);
    expect(result.output.heightPx).toBe(1024);

    expect(events).toHaveLength(1);
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.type).toBe("canvas:block-spawned");
    expect(ev.blockType).toBe("image");
    expect(ev.blockId).toBe(result.output.blockId);
    expect(ev.content.imageId).toBe(result.output.imageId);
    expect(ev.content.source).toBe("moe-generated");
    expect(ev.content.widthPx).toBe(1024);
    expect(ev.content.heightPx).toBe(1024);
    expect(ev.content.mimeType).toBe("image/png");
    expect(typeof ev.content.gcsPath).toBe("string");
    expect((ev.content.gcsPath as string).startsWith("images/ws-test/")).toBe(true);

    expect(uploadImageBytesToGCSMock).toHaveBeenCalledTimes(1);
    expect(generateImageWithOpenAIMock).toHaveBeenCalledWith({
      prompt: input.prompt,
      size: "1024x1024",
      quality: "medium",
    });
  });

  it("uses input.alt as the SSE title + content.alt", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockResolvedValueOnce(undefined);
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = generateImageTool.schema.parse({
      prompt: "long prompt with subject style composition palette etc etc",
      alt: "Reader in a cozy chair",
    });
    await generateImageTool.execute(input, ctx);
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.title).toBe("Reader in a cozy chair");
    expect(ev.content.alt).toBe("Reader in a cozy chair");
  });

  it("defaults alt to the prompt when omitted", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockResolvedValueOnce(undefined);
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = generateImageTool.schema.parse({
      prompt: "an abstract pattern",
    });
    await generateImageTool.execute(input, ctx);
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.content.alt).toBe("an abstract pattern");
  });

  it("stamps sessionId + sourceMessageSequenceNum from the orchestrator context", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockResolvedValueOnce(undefined);
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({
      send: (e) => events.push(e),
      sessionId: "run-uuid-1",
      assistantSeq: 3,
    });
    const input = generateImageTool.schema.parse({ prompt: "x test" });
    await generateImageTool.execute(input, ctx);
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.sessionId).toBe("run-uuid-1");
    expect(ev.sourceMessageSequenceNum).toBe(3);
  });
});

describe("generate_image — E durability (spawn-artifact persist)", () => {
  it("persists the image as a spawn artifact so it survives reload", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockResolvedValueOnce(undefined);
    insertSpawnArtifactMock.mockResolvedValueOnce(undefined);
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e), sessionId: RUN_UUID, assistantSeq: 2 });
    const input = generateImageTool.schema.parse({
      prompt: "a durable test image",
      alt: "Durable",
    });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; blockId: string; imageId: string };
    };

    expect(result.output.ok).toBe(true);
    expect(insertSpawnArtifactMock).toHaveBeenCalledTimes(1);
    const args = insertSpawnArtifactMock.mock.calls[0]![1] as {
      workspaceId: string;
      moeRunId: string;
      blockId: string;
      blockType: string;
      title: string;
      content: { imageId: string; source: string };
      sourceMessageSequenceNum: number | null;
    };
    expect(args.moeRunId).toBe(RUN_UUID);
    expect(args.blockType).toBe("image");
    expect(args.blockId).toBe(result.output.blockId);
    expect(args.content.imageId).toBe(result.output.imageId);
    expect(args.content.source).toBe("moe-generated");
    expect(args.title).toBe("Durable");
    expect(args.sourceMessageSequenceNum).toBe(2);
    // The persisted artifact and the live SSE frame carry the SAME block id +
    // content, so the reload drain re-spawns the identical block (deduped).
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.blockId).toBe(args.blockId);
    expect(ev.content.imageId).toBe(args.content.imageId);
  });

  it("skips the persist for a non-UUID sessionId (eval/smoke) but still emits", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockResolvedValueOnce(undefined);
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e), sessionId: "smoke-not-a-uuid" });
    const input = generateImageTool.schema.parse({ prompt: "a smoke test image" });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true);
    expect(insertSpawnArtifactMock).not.toHaveBeenCalled();
    expect(events).toHaveLength(1); // live emit still happens
  });

  it("is best-effort: a persist failure never breaks the live emit or success", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockResolvedValueOnce(undefined);
    insertSpawnArtifactMock.mockRejectedValueOnce(new Error("db blip on artifact insert"));
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e), sessionId: RUN_UUID });
    const input = generateImageTool.schema.parse({ prompt: "a resilient test image" });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true); // success despite the persist failure
    expect(events).toHaveLength(1); // block still emitted live
  });
});

describe("generate_image — defensive paths", () => {
  it("returns sse_not_wired when no send callback is on the context", async () => {
    const ctx = buildContext({}); // no send
    const input = generateImageTool.schema.parse({ prompt: "a generic test prompt" });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("sse_not_wired");
    expect(generateImageWithOpenAIMock).not.toHaveBeenCalled();
    expect(uploadImageBytesToGCSMock).not.toHaveBeenCalled();
  });

  it("returns context_not_wired when db is missing", async () => {
    const ctx = buildContext({ send: () => {}, noDb: true });
    const input = generateImageTool.schema.parse({ prompt: "a generic prompt" });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("context_not_wired");
    expect(generateImageWithOpenAIMock).not.toHaveBeenCalled();
  });

  it("returns context_not_wired when workspaceId is missing", async () => {
    const ctx = buildContext({ send: () => {}, noWorkspaceId: true });
    const input = generateImageTool.schema.parse({ prompt: "a generic prompt" });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("context_not_wired");
  });
});

describe("generate_image — provider errors", () => {
  it("codes provider errors that mention 'safety' / 'OpenAI' as safety_blocked", async () => {
    generateImageWithOpenAIMock.mockRejectedValueOnce(
      new Error("OpenAI DALL·E 400: rejected as a result of our safety system")
    );
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = generateImageTool.schema.parse({ prompt: "anything" });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string; message?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("safety_blocked");
    expect(result.output.message).toMatch(/safety/i);
    expect(events).toHaveLength(0);
    expect(uploadImageBytesToGCSMock).not.toHaveBeenCalled();
  });

  it("codes other provider failures as provider_error", async () => {
    generateImageWithOpenAIMock.mockRejectedValueOnce(new Error("network timeout"));
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = generateImageTool.schema.parse({ prompt: "anything" });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string; message?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("provider_error");
    expect(result.output.message).toMatch(/network timeout/);
    expect(events).toHaveLength(0);
  });

  it("codes GCS upload failures as storage_failed", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockRejectedValueOnce(new Error("GCS 503 bucket unavailable"));
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = generateImageTool.schema.parse({ prompt: "anything" });
    const result = (await generateImageTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string; message?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("storage_failed");
    expect(events).toHaveLength(0);
  });
});

describe("generate_image — a clean prompt", () => {
  it("allows a clean prompt through to the provider", async () => {
    mockOpenAIOk();
    uploadImageBytesToGCSMock.mockResolvedValueOnce(undefined);
    const ctx = buildContext({ send: () => {} });
    const input = generateImageTool.schema.parse({ prompt: "a calm minimalist landscape" });
    await generateImageTool.execute(input, ctx);
    expect(generateImageWithOpenAIMock).toHaveBeenCalledTimes(1);
  });
});

describe("generate_image — schema validation", () => {
  it("rejects empty / 2-char prompts (min 3)", () => {
    expect(() => generateImageTool.schema.parse({ prompt: "ab" })).toThrow();
  });

  it("rejects prompts > 4000 chars", () => {
    expect(() => generateImageTool.schema.parse({ prompt: "x".repeat(4001) })).toThrow();
  });

  it("rejects unknown size values", () => {
    expect(() =>
      generateImageTool.schema.parse({ prompt: "ok prompt", size: "2048x2048" })
    ).toThrow();
  });

  it("accepts the three allowed (gpt-image) size values", () => {
    expect(() =>
      generateImageTool.schema.parse({ prompt: "ok prompt", size: "1024x1024" })
    ).not.toThrow();
    expect(() =>
      generateImageTool.schema.parse({ prompt: "ok prompt", size: "1536x1024" })
    ).not.toThrow();
    expect(() =>
      generateImageTool.schema.parse({ prompt: "ok prompt", size: "1024x1536" })
    ).not.toThrow();
  });

  it("rejects the retired dall-e-3 sizes (1792x1024 / 1024x1792)", () => {
    // Guards the migration: gpt-image does not accept these.
    expect(() =>
      generateImageTool.schema.parse({ prompt: "ok prompt", size: "1792x1024" })
    ).toThrow();
    expect(() =>
      generateImageTool.schema.parse({ prompt: "ok prompt", size: "1024x1792" })
    ).toThrow();
  });

  it("accepts the three quality tiers + rejects unknown", () => {
    for (const quality of ["low", "medium", "high"]) {
      expect(() => generateImageTool.schema.parse({ prompt: "ok prompt", quality })).not.toThrow();
    }
    expect(() =>
      generateImageTool.schema.parse({ prompt: "ok prompt", quality: "ultra" })
    ).toThrow();
  });

  it("rejects empty alt (when provided)", () => {
    expect(() => generateImageTool.schema.parse({ prompt: "ok prompt", alt: "" })).toThrow();
  });
});
