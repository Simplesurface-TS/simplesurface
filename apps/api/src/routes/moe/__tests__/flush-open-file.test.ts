/**
 * Walk 5 Nov, Check A: a turn's save of the open editor (deck-edit-services.ts flushOpenFileFor) asks the Document Server
 * only for a file the Office editor opens, and only when one is configured.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { flushOpenFileFor } from "../deck-edit-services.js";

/**
 * A fastify whose admin database answers the documents row read with `row`, and the running-job read (deck-edit-hold.ts
 * moeEditOf) with a change Moe is making to the file when `moeEditing`.
 */
const fastifyWith = (
  row: {
    fileId: string | null;
    version: number;
    format: string;
    replacedVersion?: number | null;
  } | null,
  moeEditing = false
) =>
  ({
    adminDb: {
      select: (cols: Record<string, unknown>) => ({
        from: () => ({
          where: () => ({
            limit: async () =>
              "detail" in cols
                ? moeEditing
                  ? [{ detail: { editing: { fileId: "doc", slides: [3], title: false } } }]
                  : []
                : row
                  ? [row]
                  : [],
          }),
        }),
      }),
    },
  }) as unknown as FastifyInstance;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a turn saves what the open editor holds", () => {
  it("an open deck: a force-save of its session; nothing unsaved reads none", async () => {
    vi.stubEnv("ONLYOFFICE_URL", "https://docs.example.com");
    vi.stubEnv("ONLYOFFICE_JWT_SECRET", "");
    const keys: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      keys.push(String((JSON.parse(String(init?.body)) as { key: string }).key));
      return new Response(JSON.stringify({ error: 4 }), { status: 200 });
    });
    const r = await flushOpenFileFor(fastifyWith({ fileId: "f1", version: 2, format: "pptx" }))(
      "ws",
      "doc"
    );
    expect(r).toBe("none");
    expect(keys).toEqual(["f1_v2", "f1_v1"]);
  });

  it("walk 5 Nov b: a deck Moe changed (left at v4): only sessions opened on or after the change are asked", async () => {
    vi.stubEnv("ONLYOFFICE_URL", "https://docs.example.com");
    vi.stubEnv("ONLYOFFICE_JWT_SECRET", "");
    const keys: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      keys.push(String((JSON.parse(String(init?.body)) as { key: string }).key));
      return new Response(JSON.stringify({ error: 4 }), { status: 200 });
    });
    const r = await flushOpenFileFor(
      fastifyWith({ fileId: "f1", version: 5, format: "pptx", replacedVersion: 4 })
    )("ws", "doc");
    expect(r).toBe("none");
    expect(keys).toEqual(["f1_v5", "f1_v4"]);
  });

  it("a deck Moe is changing now: nothing is asked (its save would be kept aside, and the turn would only wait)", async () => {
    vi.stubEnv("ONLYOFFICE_URL", "https://docs.example.com");
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const r = await flushOpenFileFor(
      fastifyWith({ fileId: "f1", version: 2, format: "pptx" }, true)
    )("ws", "doc");
    expect(r).toBe("none");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("a simpledoc, a PDF, or no Document Server configured: nothing is asked", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    vi.stubEnv("ONLYOFFICE_URL", "https://docs.example.com");
    for (const format of ["simpledoc", "pdf"])
      expect(
        await flushOpenFileFor(fastifyWith({ fileId: "f1", version: 2, format }))("ws", "doc")
      ).toBe("none");
    vi.stubEnv("ONLYOFFICE_URL", "");
    expect(
      await flushOpenFileFor(fastifyWith({ fileId: "f1", version: 2, format: "pptx" }))("ws", "doc")
    ).toBe("none");
    expect(fetched).not.toHaveBeenCalled();
  });
});
