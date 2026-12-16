import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallResult } from "../llm.js";
import { readImages, imagePassages, imageTitle } from "../vision.js";

const ok = (content: string) =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content } }],
      usage: { prompt_tokens: 1200, completion_tokens: 300 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

type Sent = { host: string; body: Record<string, unknown> };

function stubHosts(respond: (host: string, body: Record<string, unknown>) => Response) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const host = new URL(url).hostname;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push({ host, body });
      return respond(host, body);
    })
  );
  return sent;
}
const imageUrlOf = (body: Record<string, unknown>) =>
  (
    (body.messages as { content: { type: string; image_url?: { url: string } }[] }[])[0]
      .content as { type: string; image_url?: { url: string } }[]
  ).find((p) => p.type === "image_url")?.image_url?.url ?? "";

describe("moe-next image reader", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("reads an image with GLM-5.3 Flash on Fireworks, sending it as a data URI with low reasoning", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    const sent = stubHosts(() =>
      ok("Bar chart.\n\n| Year | Revenue |\n|---|---|\n| 2025 | $4.2bn |")
    );
    const calls: CallResult[] = [];
    const out = await readImages([{ mediaType: "image/png", dataBase64: "AAAA" }], {
      onCall: (c) => calls.push(c),
    });
    expect(out).toEqual([
      { n: 1, ok: true, text: "Bar chart.\n\n| Year | Revenue |\n|---|---|\n| 2025 | $4.2bn |" },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0].host).toBe("api.fireworks.ai");
    expect(sent[0].body.model).toBe("accounts/fireworks/models/glm-5p3-flash");
    expect(sent[0].body.reasoning_effort).toBe("low");
    expect(imageUrlOf(sent[0].body)).toBe("data:image/png;base64,AAAA");
    // The paid call is reported for metering, priced at GLM-5.3 Flash's Fireworks rates.
    expect(calls).toHaveLength(1);
    expect(calls[0].usd).toBeCloseTo((1200 * 0.15 + 300 * 0.5) / 1e6, 10);
  });

  it("fails over to Qwen3.5 9B on Together with thinking off when Fireworks is down", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    const sent = stubHosts((host) =>
      host === "api.fireworks.ai" ? new Response("down", { status: 404 }) : ok("A table.")
    );
    const calls: CallResult[] = [];
    const out = await readImages([{ mediaType: "image/jpeg", dataBase64: "BBBB" }], {
      onCall: (c) => calls.push(c),
    });
    expect(out[0]).toEqual({ n: 1, ok: true, text: "A table." });
    expect(sent.map((s) => s.host)).toEqual(["api.fireworks.ai", "api.together.xyz"]);
    const together = sent[1].body;
    expect(together.model).toBe("Qwen/Qwen3.5-9B");
    expect(together.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(together.reasoning_effort).toBeUndefined();
    expect(imageUrlOf(together)).toBe("data:image/jpeg;base64,BBBB");
    expect(calls[0]).toMatchObject({ host: "together", model: "image-reader" });
    expect(calls[0].usd).toBeCloseTo((1200 * 0.17 + 300 * 0.25) / 1e6, 10);
  });

  it("reads images in parallel and reports one that cannot be read without failing the rest", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    stubHosts((_host, body) =>
      imageUrlOf(body).endsWith("BAD")
        ? new Response("unsupported image", { status: 400 })
        : ok(`Read ${imageUrlOf(body).slice(-4)}`)
    );
    const calls: CallResult[] = [];
    const out = await readImages(
      [
        { mediaType: "image/png", dataBase64: "GOOD" },
        { mediaType: "image/gif", dataBase64: "BAD" },
        { mediaType: "image/webp", dataBase64: "FINE" },
      ],
      { onCall: (c) => calls.push(c) }
    );
    expect(out[0]).toEqual({ n: 1, ok: true, text: "Read GOOD" });
    expect(out[1]).toMatchObject({ n: 2, ok: false });
    expect((out[1] as { error: string }).error).toMatch(/fireworks 400/);
    expect(out[2]).toEqual({ n: 3, ok: true, text: "Read FINE" });
    expect(calls).toHaveLength(2);
  });

  it("treats an empty reply as a failed read", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    stubHosts(() => ok(""));
    const out = await readImages([{ mediaType: "image/png", dataBase64: "AAAA" }], {
      onCall: () => {},
    });
    expect(out[0]).toMatchObject({ n: 1, ok: false });
  });

  it("splits the write-up into passages, keeping a table whole, and titles it from its first words", () => {
    const text =
      "## Bar chart: revenue by region, FY2025\n\n| Region | Revenue |\n|---|---|\n| India | $1.2bn |\n| US | $3.0bn |\n\nSource: company filing.";
    expect(imagePassages(text)).toEqual([
      "## Bar chart: revenue by region, FY2025",
      "| Region | Revenue |\n|---|---|\n| India | $1.2bn |\n| US | $3.0bn |",
      "Source: company filing.",
    ]);
    expect(imageTitle(1, text)).toBe("Image 1: Bar chart: revenue by region, FY2025");
    expect(
      imageTitle(3, "A photo of a whiteboard listing ten quarterly sales targets by team")
    ).toBe("Image 3: A photo of a whiteboard listing ten quarterly…");
    expect(imageTitle(2, "")).toBe("Image 2");
  });
});
