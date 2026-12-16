// Moe's image tool (moe-next/image.ts): the spec and its skill, the bench's size, quality and price limits, the order
// of the checks before a paid call, and the tool in a research turn. No model and no provider is called: the check's
// model is a fake, and the shell is a fake whose draw is counted.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseSkill } from "@simplesurface/shared/skills";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../llm.js";

const calls: CallOpts[] = [];
let script: Msg[] = [];
const result = (message: Msg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});
vi.mock("../llm.js", async (orig) => ({
  ...((await orig()) as object),
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return result(script.shift() ?? { role: "assistant", content: "Done." }, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));

import {
  GENERATE_IMAGE_SPEC,
  fitPrice,
  generateImage,
  generateImageSpec,
  pickQuality,
  pickSize,
  readVerdict,
  type DrawResult,
  type ImageCtx,
  type ImageShell,
} from "../image.js";
import { runAgentTurn } from "../run.js";
import { MOE, systemPrompt } from "../agent.js";
import { skillsRoot } from "../../document-agents/skills.js";
import {
  EMPTY_SNAPSHOT,
  __clearDeriveMemoForTests,
  withContentScope,
  type ContentScope,
} from "../../moe-content/store.js";

const draft = (values: Record<string, unknown>): ContentScope => ({
  snap: EMPTY_SNAPSHOT,
  drafts: new Map(Object.entries(values)),
  draftOf: "00000000-0000-4000-8000-000000000001",
});

const DRAWN: DrawResult = {
  ok: true,
  imageId: "img-1",
  widthPx: 1024,
  heightPx: 1024,
  alt: "A lighthouse",
  onCanvas: false,
  usd: 0.011,
  ms: 8000,
  modelId: "gpt-image-1-mini",
};
const ASK = { prompt: "A lighthouse at dusk, flat illustration, navy and amber" };

/** A fake turn: the shell's draw and the check are counted; the check answers `verdict`. */
function fake(o: { verdict?: string | Error; room?: number; shell?: Partial<ImageShell> } = {}) {
  const seen = {
    draws: 0,
    checks: 0,
    released: 0,
    drew: [] as unknown[],
    activity: [] as string[],
  };
  const ctx: ImageCtx = {
    shell: {
      gate: async () => null,
      release: () => void seen.released++,
      draw: async () => {
        seen.draws++;
        return DRAWN;
      },
      ...o.shell,
    },
    room: () => o.room ?? 1,
    drew: (d) => seen.drew.push(d),
    record: () => {},
    activity: (a) => seen.activity.push(a.text),
    call: async (c) => {
      seen.checks++;
      if (o.verdict instanceof Error) throw o.verdict;
      return result({ role: "assistant", content: o.verdict ?? '{"refuse": false}' }, c.model);
    },
  };
  return { ctx, seen };
}

beforeEach(() => {
  calls.length = 0;
  script = [];
  __clearDeriveMemoForTests();
});

describe("the tool's spec", () => {
  it("with an empty store is the code's spec, its description followed by the skill on disk, byte for byte", () => {
    const disk = readFileSync(join(skillsRoot()!, "chat", "images", "SKILL.md"), "utf8");
    const spec = generateImageSpec();
    expect(spec.function.parameters).toEqual(GENERATE_IMAGE_SPEC.function.parameters);
    expect(spec.function.description).toBe(
      `${GENERATE_IMAGE_SPEC.function.description}\n\n${parseSkill(disk, "images").body.trim()}`
    );
  });

  it("the skill says never to draw a chart of figures, nor real people or logos, and names no other product", () => {
    const body = generateImageSpec().function.description;
    expect(body).toMatch(/Never draw a chart/);
    expect(body).toMatch(/real, named person/);
    expect(body).toMatch(/logo/);
    expect(body).not.toMatch(/\b(Word|PowerPoint|Excel)\b/);
    expect(body).not.toMatch(/the report/i);
  });

  it("a skill draft on the bench reaches the description", async () => {
    const disk = readFileSync(join(skillsRoot()!, "chat", "images", "SKILL.md"), "utf8");
    await withContentScope(
      draft({ "skill:chat/images/SKILL.md": `${disk}\n\nDraw only cats.` }),
      async () => {
        expect(generateImageSpec().function.description).toContain("Draw only cats.");
      }
    );
  });
});

describe("size, quality and price", () => {
  it("draws square at medium unless asked; wide only when the bench allows it", async () => {
    expect(pickQuality(undefined)).toBe("medium");
    expect(pickQuality("high")).toBe("high");
    expect(pickSize(undefined)).toBe("1024x1024");
    expect(pickSize("1536x1024")).toBe("1536x1024");
    await withContentScope(
      draft({ "setting:image.allow_wide": 0, "setting:image.quality": 1 }),
      async () => {
        expect(pickSize("1536x1024")).toBe("1024x1024");
        expect(pickQuality(undefined)).toBe("low");
      }
    );
  });

  it("holds the picture to the price cap: the quality steps down, then a wide picture becomes square", () => {
    expect(fitPrice("1024x1024", "high", "gpt-image-1-mini", 0.06)).toEqual({
      size: "1024x1024",
      quality: "high",
      usd: 0.036,
    });
    expect(fitPrice("1024x1024", "high", "gpt-image-1-mini", 0.02)).toEqual({
      size: "1024x1024",
      quality: "medium",
      usd: 0.011,
    });
    expect(fitPrice("1536x1024", "medium", "gpt-image-1-mini", 0.0055)).toEqual({
      size: "1024x1024",
      quality: "low",
      usd: 0.005,
    });
    expect(fitPrice("1024x1024", "low", "gpt-image-1-mini", 0.001)).toBeNull();
  });
});

describe("generate_image: the checks before a paid call", () => {
  it("draws, meters the picture and says one line", async () => {
    const { ctx, seen } = fake();
    const res = await generateImage(ASK, ctx);
    expect(res.drawn).toEqual({ imageId: "img-1", onCanvas: false });
    expect(seen.draws).toBe(1);
    expect(seen.drew).toEqual([
      {
        usd: 0.011,
        ms: 8000,
        provider: "openai",
        model: "gpt-image-1-mini",
        units: { images: 1, size: "1024x1024", quality: "medium" },
      },
    ]);
    expect(seen.activity).toEqual(["Drew an image"]);
    expect(res.text).toMatch(/do not describe it back/);
    expect(seen.released).toBe(0);
  });

  it("refuses a picture past what the question may still spend, before the gates or any call", async () => {
    const gate = vi.fn(async () => null);
    const { ctx, seen } = fake({ room: 0.005, shell: { gate } });
    const res = await generateImage(ASK, ctx);
    expect(res.refused).toBe("budget");
    expect(res.text).toContain("That would go past what this question can spend.");
    expect(gate).not.toHaveBeenCalled();
    expect([seen.checks, seen.draws]).toEqual([0, 0]);
  });

  it.each(["per_turn", "daily", "balance"] as const)(
    "refuses when the shell's gate says %s, with that line and no call",
    async (why) => {
      const { ctx, seen } = fake({ shell: { gate: async () => why } });
      const res = await generateImage(ASK, ctx);
      expect(res.refused).toBe(why);
      expect([seen.checks, seen.draws]).toEqual([0, 0]);
    }
  );

  it("refuses what the check says is on its list, before any paid call, and gives the place back", async () => {
    const { ctx, seen } = fake({ verdict: '{"refuse": true, "why": "a real, named person"}' });
    const res = await generateImage({ prompt: "A portrait of a famous CEO" }, ctx);
    expect(res.refused).toBe("check_refused");
    expect(res.text).toContain("(a real, named person)");
    expect(res.text).toContain("I don't draw that kind of picture.");
    expect(seen.draws).toBe(0);
    expect(seen.released).toBe(1);
  });

  it("asks the check with the bench's list, so a drafted list is what judges", async () => {
    const asked: string[] = [];
    const { ctx } = fake();
    const call: ImageCtx["call"] = async (c) => {
      asked.push(String(c.messages[0]!.content));
      return result({ role: "assistant", content: '{"refuse": false}' }, c.model);
    };
    await withContentScope(
      draft({ "prompt:image.CHECK": "Refuse any picture of a weapon. Anything else is fine." }),
      async () => {
        await generateImage(ASK, { ...ctx, call });
      }
    );
    expect(asked[0]).toContain("Refuse any picture of a weapon.");
    // The reply's shape stays code's, whatever the list says.
    expect(asked[0]).toContain('{"refuse": true or false');
    expect(asked[0]).not.toContain("real, identifiable person");
  });

  it("skips our check when the bench switches it off (OpenAI's own moderation still runs on the draw)", async () => {
    const { ctx, seen } = fake({ verdict: '{"refuse": true, "why": "x"}' });
    await withContentScope(draft({ "setting:image.check": 0 }), async () => {
      const res = await generateImage(ASK, ctx);
      expect(res.drawn).toBeDefined();
    });
    expect([seen.checks, seen.draws]).toEqual([0, 1]);
  });

  it("fails closed: no check, no picture", async () => {
    const { ctx, seen } = fake({ verdict: new Error("host down") });
    const res = await generateImage(ASK, ctx);
    expect(res.refused).toBe("down");
    expect(seen.draws).toBe(0);
    const bad = fake({ verdict: "I think it is fine" });
    expect((await generateImage(ASK, bad.ctx)).refused).toBe("down");
    expect(bad.seen.draws).toBe(0);
  });

  it("passes the provider's refusal and a storage failure on in plain words", async () => {
    for (const why of ["blocked", "unsaved", "down"] as const) {
      const { ctx } = fake({ shell: { draw: async () => ({ ok: false, why }) } });
      const res = await generateImage(ASK, ctx);
      expect(res.refused).toBe(why);
      expect(res.text).not.toMatch(/OpenAI|gpt-image|generate_image/);
    }
  });

  it("asks for a description when there is none", async () => {
    const { ctx, seen } = fake();
    const res = await generateImage({ prompt: "  " }, ctx);
    expect(res.text).toMatch(/Describe the picture/);
    expect([seen.checks, seen.draws]).toEqual([0, 0]);
  });

  it("reads the check's verdict only from the JSON asked for", () => {
    expect(readVerdict('{"refuse": false}')).toEqual({ refuse: false });
    expect(readVerdict('<think>hmm</think>{"refuse": true, "why": "a logo"}')).toEqual({
      refuse: true,
      why: "a logo",
    });
    expect(readVerdict('{"refuse": true}')).toEqual({
      refuse: true,
      why: "on the list of pictures not to draw",
    });
    expect(readVerdict('{"refuse": "no"}')).toBeNull();
    expect(readVerdict("fine")).toBeNull();
  });
});

describe("generate_image in a research turn", () => {
  const shell: ImageShell = {
    gate: async () => null,
    release: () => {},
    draw: async () => DRAWN,
  };

  it("is offered only with a shell; Moe's prompt never mentions drawing either way", async () => {
    await runAgentTurn({ agent: MOE, question: "Hi", depth: "quick" });
    expect(calls[0]!.tools!.map((t) => t.function.name)).not.toContain("generate_image");
    calls.length = 0;
    await runAgentTurn({ agent: MOE, question: "Hi", depth: "quick", image: shell });
    const names = calls[0]!.tools!.map((t) => t.function.name);
    expect(names).toContain("generate_image");
    const prompt = systemPrompt(MOE, "2026-10-22");
    expect(prompt).not.toMatch(/generate_image|draw (a|an|the|your) (picture|image|illustration)/i);
  });

  it("puts the picture's cost on the turn's trace as a draw step", async () => {
    // The check runs on the Groq model when Groq has a key here.
    process.env.GROQ_API_KEY = "test-groq-key";
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "g1",
            type: "function",
            function: { name: "generate_image", arguments: JSON.stringify(ASK) },
          },
        ],
      },
      // The picture check (a model call of its own).
      { role: "assistant", content: '{"refuse": false}' },
      { role: "assistant", content: "Here is a lighthouse at dusk." },
    ];
    const turn = await runAgentTurn({
      agent: MOE,
      question: "Draw a lighthouse",
      depth: "quick",
      image: shell,
    });
    const draw = turn.trace.find((s) => s.step === "draw");
    expect(draw).toMatchObject({
      usd: 0.011,
      meter: { provider: "openai", model: "gpt-image-1-mini" },
    });
    expect(turn.trace.some((s) => s.step === "image.check")).toBe(true);
    expect(turn.activity.some((a) => a.text === "Drew an image")).toBe(true);
    expect(calls[1]!.model).toBe("voice-groq");
    delete process.env.GROQ_API_KEY;
  });
});

describe("the canvas receipt with a picture (C6)", () => {
  it("the receipt is one line code rewrites as each block lands, a picture on the canvas included (C6)", async () => {
    // The picture check runs on the Groq model when Groq has a key here.
    process.env.GROQ_API_KEY = "test-groq-key";
    const call = (id: string, name: string, args: Record<string, unknown>) => ({
      id,
      type: "function" as const,
      function: { name, arguments: JSON.stringify(args) },
    });
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          call("t1", "place_on_canvas", { kind: "text", text: "Zepto leads." }),
          call("t2", "place_on_canvas", { kind: "chart", from: "B1" }),
        ],
      },
      {
        role: "assistant",
        content: "",
        tool_calls: [call("t3", "generate_image", { prompt: "A navy and teal abstract cover" })],
      },
      // The picture check.
      { role: "assistant", content: '{"refuse": false}' },
      { role: "assistant", content: "Here they are." },
    ];
    const canvasLines: { text: string; line?: string }[] = [];
    let n = 0;
    await runAgentTurn({
      agent: MOE,
      question: "Chart it and draw me a cover",
      depth: "quick",
      canvas: async () => ({ ok: true, blockId: `b-${++n}` }),
      image: {
        gate: async () => null,
        release: () => {},
        draw: async () => ({
          ok: true,
          imageId: "img-1",
          widthPx: 1024,
          heightPx: 1024,
          alt: "A cover",
          onCanvas: true,
          usd: 0,
          ms: 1,
          modelId: "stub",
        }),
      },
      onActivity: (a) => {
        if (a.kind === "canvas") canvasLines.push({ text: a.text, line: a.line });
      },
    });
    expect(canvasLines).toEqual([
      { text: "Placed on the canvas: a text block", line: "canvas.placed" },
      { text: "Placed on the canvas: a text block and a chart", line: "canvas.placed" },
      { text: "Placed on the canvas: a text block, a chart and a picture", line: "canvas.placed" },
    ]);
    delete process.env.GROQ_API_KEY;
  });

  it("a picture alone on the canvas keeps its own line: no receipt beside it", async () => {
    process.env.GROQ_API_KEY = "test-groq-key";
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "t1",
            type: "function",
            function: { name: "generate_image", arguments: JSON.stringify({ prompt: "A cover" }) },
          },
        ],
      },
      { role: "assistant", content: '{"refuse": false}' },
      { role: "assistant", content: "Here it is." },
    ];
    const lines: string[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "Draw me a cover",
      depth: "quick",
      canvas: async () => ({ ok: true, blockId: "b-1" }),
      image: {
        gate: async () => null,
        release: () => {},
        draw: async () => ({
          ok: true,
          imageId: "img-1",
          widthPx: 1024,
          heightPx: 1024,
          alt: "A cover",
          onCanvas: true,
          usd: 0,
          ms: 1,
          modelId: "stub",
        }),
      },
      onActivity: (a) => lines.push(a.text),
    });
    expect(lines).toContain("Drew an image and placed it on the canvas");
    expect(lines.some((l) => l.startsWith("Placed on the canvas"))).toBe(false);
    delete process.env.GROQ_API_KEY;
  });
});
