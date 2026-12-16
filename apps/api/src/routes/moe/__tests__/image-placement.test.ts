/**
 * Moe's image tool, shell side: the limits that need the turn or the database (pictures per answer, per day, the
 * balance), the eval stub and the bench's low quality, the provider's failures in the engine's words, and, through the
 * orchestrator with a scripted turn, the picture as the answer's segment: streamed live, saved with the answer (so it is
 * back after a reload) and metered as image.generate. No provider, no GCS: the draw is a fake.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";
import type * as Persistence from "../persistence.js";
import type * as MeteredUsage from "../../../lib/credits/metered-usage.js";
import type * as GenerateImage from "../../../registry-tools/generate_image.js";

const saved = vi.hoisted(() => [] as unknown[][]);
vi.mock("../persistence.js", async (importOriginal) => {
  const actual = await importOriginal<typeof Persistence>();
  return {
    ...actual,
    upsertAssistantTurnMessage: vi.fn(
      async (
        db: Parameters<typeof actual.upsertAssistantTurnMessage>[0],
        ctx: Parameters<typeof actual.upsertAssistantTurnMessage>[1],
        input: Parameters<typeof actual.upsertAssistantTurnMessage>[2]
      ) => {
        saved.push(input.segments as unknown[]);
        return actual.upsertAssistantTurnMessage(db, ctx, input);
      }
    ),
  };
});
const metered = vi.hoisted(() => [] as { operation: string; tool: unknown; model: unknown }[]);
vi.mock("../../../lib/credits/metered-usage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof MeteredUsage>();
  return {
    ...actual,
    recordUsageEvent: vi.fn(
      async (tx: unknown, e: { operation: string; tool?: unknown; model?: unknown }) => {
        metered.push({ operation: e.operation, tool: e.tool ?? null, model: e.model ?? null });
        return actual.recordUsageEvent(tx as never, e as never).catch(() => undefined);
      }
    ),
  };
});
// The draw the drawer calls by default: a fake picture, as stored, with the canvas when it is open.
const draws = vi.hoisted(() => [] as { canvas: unknown; quality: unknown }[]);
vi.mock("../../../registry-tools/generate_image.js", async (importOriginal) => {
  const actual = await importOriginal<typeof GenerateImage>();
  return {
    ...actual,
    drawImage: vi.fn(
      async (
        input: { quality?: string; alt?: string; prompt: string },
        _ctx: unknown,
        o: { canvas?: boolean }
      ) => {
        draws.push({ canvas: o.canvas, quality: input.quality });
        return {
          ok: true,
          imageId: "00000000-0000-4000-8000-0000000000a1",
          widthPx: 1024,
          heightPx: 1024,
          costUsd: 0.011,
          durationMs: 5,
          alt: input.alt ?? input.prompt,
          modelId: "gpt-image-1-mini",
          ...(o.canvas ? { blockId: "block-1" } : {}),
        };
      }
    ),
  };
});

import { createImageDrawer, stubGenerate, type ImageDrawerOpts } from "../image-placement.js";
import type { DrawnImage } from "../../../registry-tools/generate_image.js";
import type { MessageSegmentImage } from "../persistence.js";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const context = {
  logger: silent,
  userId: "u",
  workspaceId: "w",
  state: {},
} as unknown as ToolExecutionContext;
const REQ = {
  prompt: "A lighthouse at dusk",
  size: "1024x1024" as const,
  quality: "medium" as const,
  alt: "A lighthouse",
  model: "gpt-image-1-mini" as const,
};

function drawer(over: Partial<ImageDrawerOpts> = {}, out?: DrawnImage | Error) {
  const segs: MessageSegmentImage[] = [];
  const seen: { opts: unknown; quality: unknown }[] = [];
  const shell = createImageDrawer(context, {
    canvas: false,
    drawnToday: async () => 0,
    canAfford: () => true,
    onDrawn: (s) => segs.push(s),
    perTurn: 2,
    perDay: 25,
    draw: async (input, _c, opts) => {
      seen.push({ opts, quality: input.quality });
      if (out instanceof Error) throw out;
      return (
        out ?? {
          ok: true,
          imageId: "img-1",
          widthPx: 1536,
          heightPx: 1024,
          costUsd: 0.015,
          durationMs: 7000,
          alt: "A lighthouse",
          modelId: "gpt-image-1-mini",
          usage: { inputTokens: 10, outputTokens: 1000 },
        }
      );
    },
    ...over,
  });
  return { shell, segs, seen };
}

describe("createImageDrawer: the limits", () => {
  it("holds pictures per answer, counting before the first await (a round's calls run together)", async () => {
    const { shell } = drawer();
    expect(await Promise.all([shell.gate(0.011), shell.gate(0.011), shell.gate(0.011)])).toEqual([
      null,
      null,
      "per_turn",
    ]);
    shell.release();
    expect(await shell.gate(0.011)).toBeNull();
  });

  it("holds pictures per day, with this answer's own counted in; a count it cannot read is 0", async () => {
    const { shell } = drawer({ drawnToday: async () => 24 });
    expect(await shell.gate(0.011)).toBeNull();
    expect(await shell.gate(0.011)).toBe("daily");
    const off = drawer({ drawnToday: async () => 500, perDay: 0 });
    expect(await off.shell.gate(0.011)).toBeNull();
    const broken = drawer({ drawnToday: async () => Promise.reject(new Error("db down")) });
    expect(await broken.shell.gate(0.011)).toBeNull();
  });

  it("refuses when the balance would not cover the picture, and gives the place back", async () => {
    const { shell } = drawer({ canAfford: () => false, perTurn: 1 });
    expect(await shell.gate(0.011)).toBe("balance");
    const ok = drawer({ perTurn: 1 });
    expect(await ok.shell.gate(0.011)).toBeNull();
  });

  it("the eval stub skips the day's count and the balance, and draws without the provider", async () => {
    const { shell, seen } = drawer({
      stub: true,
      drawnToday: async () => 999,
      canAfford: () => false,
    });
    expect(await shell.gate(0.011)).toBeNull();
    await shell.draw(REQ);
    expect((seen[0]!.opts as { generate?: unknown }).generate).toBe(stubGenerate);
    const png = await stubGenerate({ prompt: "x", size: "1536x1024" });
    expect([png.costUsd, png.widthPx, png.heightPx, png.modelId]).toEqual([0, 1536, 1024, "stub"]);
  });

  it("the bench's turns draw at low quality, and the cost row says so", async () => {
    const { shell, seen } = drawer({ lowOnly: true });
    const res = await shell.draw(REQ);
    expect(seen[0]!.quality).toBe("low");
    expect(res).toMatchObject({ ok: true, quality: "low" });
  });
});

describe("createImageDrawer: the draw", () => {
  it("hands the picture over as the answer's segment, with what the cost row needs", async () => {
    const { shell, segs } = drawer();
    const res = await shell.draw(REQ);
    expect(segs).toEqual([
      { type: "image", imageId: "img-1", alt: "A lighthouse", widthPx: 1536, heightPx: 1024 },
    ]);
    expect(res).toEqual({
      ok: true,
      imageId: "img-1",
      widthPx: 1536,
      heightPx: 1024,
      alt: "A lighthouse",
      onCanvas: false,
      usd: 0.015,
      ms: 7000,
      modelId: "gpt-image-1-mini",
      quality: "medium",
      tokens: { input: 10, output: 1000 },
    });
  });

  it("marks a picture placed on the canvas too", async () => {
    const { shell, segs } = drawer(
      { canvas: true },
      {
        ok: true,
        imageId: "img-2",
        blockId: "b-1",
        widthPx: 1024,
        heightPx: 1024,
        costUsd: 0.011,
        alt: "x",
      }
    );
    const res = await shell.draw(REQ);
    expect(res).toMatchObject({ ok: true, onCanvas: true });
    expect(segs[0]).toMatchObject({ onCanvas: true });
  });

  it.each([
    ["safety_blocked", "blocked"],
    ["storage_failed", "unsaved"],
    ["provider_error", "down"],
    ["context_not_wired", "down"],
  ])("a %s draw is %s, and nothing reaches the answer", async (code, why) => {
    const { shell, segs } = drawer({}, { ok: false, code, message: "OpenAI said no" });
    expect(await shell.draw(REQ)).toEqual({ ok: false, why });
    expect(segs).toEqual([]);
  });
});

/** A scripted turn that draws one picture through the shell the orchestrator handed it, then answers. */
function drawingTurn() {
  const answer = fakeTurn();
  const inputs: TurnInput[] = [];
  const run = async (input: TurnInput) => {
    inputs.push(input);
    if (input.image) {
      expect(await input.image.gate(0.011)).toBeNull();
      const res = await input.image.draw({ ...REQ });
      // What the engine's drew() puts on the trace (moe-next/run.ts).
      if (res.ok)
        input.trace?.push({
          step: "draw",
          ms: res.ms,
          usd: res.usd,
          meter: { provider: "openai", model: res.modelId, units: { images: 1 } },
        });
    }
    return answer(input);
  };
  return Object.assign(run, { inputs });
}

describe("Moe run — a picture in the chat", () => {
  const turn = drawingTurn();
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({ orchestrator: { runTurn: turn } });
  });
  afterAll(async () => {
    await harness.close();
  });
  afterEach(() => {
    setSnapshot(EMPTY_SNAPSHOT);
    saved.length = 0;
    metered.length = 0;
    draws.length = 0;
    turn.inputs.length = 0;
  });

  const on = () =>
    setSnapshot({
      version: 1,
      values: new Map([["setting:image.enabled", 1]]),
      hashes: new Map([["setting:image.enabled", "on"]]),
    });

  it("is not offered while drawing is switched off", async () => {
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "Draw a lighthouse",
        sessionId: newSessionId(),
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    expect(turn.inputs[0]!.image).toBeUndefined();
  });

  it("streams the picture, saves it with the answer and meters it as image.generate", async () => {
    on();
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "Draw a lighthouse",
        sessionId: newSessionId(),
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    const seg = {
      type: "image",
      imageId: "00000000-0000-4000-8000-0000000000a1",
      alt: "A lighthouse",
      widthPx: 1024,
      heightPx: 1024,
    };
    const live = events.filter(
      (e) => e.type === "tool_call:completed" && e.name === "generate_image"
    );
    expect(live.map((e) => e.output)).toEqual([seg]);
    // The canvas is closed and the question does not name it: the chat only.
    expect(draws).toEqual([{ canvas: false, quality: "medium" }]);
    // Saved with the answer, so a reload shows it.
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.at(-1)).toContainEqual(seg);
    expect(metered).toContainEqual({
      operation: "image.generate",
      tool: "generate_image",
      model: "gpt-image-1-mini",
    });
  });

  it("places the picture on the canvas too when the question names it", async () => {
    on();
    await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "Draw a lighthouse and put it on the canvas",
        sessionId: newSessionId(),
      })
    );
    expect(draws).toEqual([{ canvas: true, quality: "medium" }]);
    expect(saved.at(-1)).toContainEqual(expect.objectContaining({ type: "image", onCanvas: true }));
  });
});
