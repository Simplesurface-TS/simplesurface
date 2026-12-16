/**
 * Langfuse as the Moe bench's trace viewer: the env gate, the OTLP wire options (auth and the ingestion-version header
 * that makes data show at once) and the project lookup behind the bench's "Open trace" link.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  _resetLangfuseForTests,
  buildLangfuseExporter,
  langfuseConfig,
  langfuseOtlpOptions,
  langfuseTraceUrlBase,
} from "../langfuse.js";

const FULL = {
  LANGFUSE_HOST: "https://cloud.langfuse.com/",
  LANGFUSE_PUBLIC_KEY: "pk-lf-x",
  LANGFUSE_SECRET_KEY: "sk-lf-x",
};

afterEach(() => _resetLangfuseForTests());

describe("langfuseConfig", () => {
  it("is null unless all three are set", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(langfuseConfig({})).toBeNull();
    expect(langfuseConfig({ LANGFUSE_HOST: FULL.LANGFUSE_HOST })).toBeNull();
    expect(
      langfuseConfig({ LANGFUSE_PUBLIC_KEY: "pk-lf-x", LANGFUSE_SECRET_KEY: "sk-lf-x" })
    ).toBeNull();
    expect(buildLangfuseExporter({})).toBeNull();
  });

  it("strips a trailing slash from the host", () => {
    expect(langfuseConfig(FULL)).toEqual({
      host: "https://cloud.langfuse.com",
      publicKey: "pk-lf-x",
      secretKey: "sk-lf-x",
    });
    expect(buildLangfuseExporter(FULL)).not.toBeNull();
  });
});

describe("langfuseOtlpOptions", () => {
  it("posts to the OTLP traces path with Basic auth and ingestion version 4", () => {
    const o = langfuseOtlpOptions(langfuseConfig(FULL)!);
    expect(o.url).toBe("https://cloud.langfuse.com/api/public/otel/v1/traces");
    expect(o.headers.Authorization).toBe(
      `Basic ${Buffer.from("pk-lf-x:sk-lf-x").toString("base64")}`
    );
    expect(o.headers["x-langfuse-ingestion-version"]).toBe("4");
  });
});

describe("langfuseTraceUrlBase", () => {
  const ok = (body: unknown) =>
    vi.fn(
      async () => new Response(JSON.stringify(body), { status: 200 })
    ) as unknown as typeof fetch;

  it("is the project's traces address, read once and kept", async () => {
    const f = ok({ data: [{ id: "cm123abc", name: "simplesurface" }] });
    expect(await langfuseTraceUrlBase(FULL, f)).toBe(
      "https://cloud.langfuse.com/project/cm123abc/traces/"
    );
    expect(await langfuseTraceUrlBase(FULL, f)).toBe(
      "https://cloud.langfuse.com/project/cm123abc/traces/"
    );
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = (f as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(url).toBe("https://cloud.langfuse.com/api/public/projects");
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
  });

  it("is null without Langfuse, and makes no call", async () => {
    const f = ok({ data: [{ id: "p" }] });
    expect(await langfuseTraceUrlBase({}, f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it("is null when the lookup fails, and waits before trying again", async () => {
    let t = 0;
    const f = vi.fn(async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    expect(await langfuseTraceUrlBase(FULL, f, () => t)).toBeNull();
    expect(await langfuseTraceUrlBase(FULL, f, () => t)).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
    t += 5 * 60_000 + 1;
    await langfuseTraceUrlBase(FULL, f, () => t);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("is null for an answer without a usable project id", async () => {
    expect(await langfuseTraceUrlBase(FULL, ok({ data: [] }))).toBeNull();
    _resetLangfuseForTests();
    expect(await langfuseTraceUrlBase(FULL, ok({ data: [{ id: "../x" }] }))).toBeNull();
  });
});
