/**
 * A deck behind a share link (lib/document-shares/deck-share.ts): what the public reader gets, what a copy keeps, and
 * the first page picture's cache. The routes themselves are covered DB-backed in
 * routes/documents/__tests__/deck-shares-db.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SimpleDeck } from "@simplesurface/shared";
import {
  DrawnCache,
  SHARE_CACHE_BYTES,
  deckCoverPng,
  deckForCopy,
  publicDeck,
  resetDeckCovers,
  sharedDeckPdf,
} from "../deck-share.js";

const DECK: SimpleDeck = {
  kind: "simpleslides",
  v: 2,
  theme: "classic",
  title: "Market scan",
  css: ".ss-title{}",
  slides: [
    {
      id: "s_c",
      html: "<h1>Cover</h1>",
      refs: [],
      charts: [],
      cover: { sentence: null, date: "x" },
    },
    {
      id: "s_1",
      html: "<p>Page</p>",
      refs: ["S1:n1"],
      charts: [],
      env: { title: "Page", html: "<p>{S1:n1}</p>" },
      row: { title: "Page", settled: "Page", sources: ["S1"] },
      mark: { filingId: "f-1", line: "Changed", beforeVersion: 3 },
      typed: ["40%"],
    },
  ],
  plan: { v: 2, rows: {} },
  kit: { sha: "a".repeat(64) },
};

afterEach(() => {
  resetDeckCovers();
  vi.clearAllMocks();
});

describe("publicDeck", () => {
  it("is the title, the stylesheet and each page's id and HTML, in order — nothing else", () => {
    expect(publicDeck("Shared title", DECK)).toEqual({
      title: "Shared title",
      css: ".ss-title{}",
      slides: [
        { id: "s_c", html: "<h1>Cover</h1>" },
        { id: "s_1", html: "<p>Page</p>" },
      ],
    });
  });
});

describe("deckForCopy", () => {
  it("keeps the written forms, plan, kit and typed marks; leaves Moe's pending changes out", () => {
    const copy = deckForCopy(DECK);
    expect(copy.slides[1]!.mark).toBeUndefined();
    expect(copy.slides[1]!.env).toEqual(DECK.slides[1]!.env);
    expect(copy.slides[1]!.typed).toEqual(["40%"]);
    expect(copy.plan).toEqual(DECK.plan);
    expect(copy.kit).toEqual(DECK.kit);
    // The deck it was made from is unchanged.
    expect(DECK.slides[1]!.mark?.filingId).toBe("f-1");
  });
});

describe("deckCoverPng", () => {
  const png = Buffer.from("png-bytes");
  const page = { n: 1, png };
  const read = vi.fn(async () => DECK);

  it("draws the first page once: repeated and concurrent asks share one renderer call", async () => {
    const render = vi.fn(async (_deck: { css: string; slides: { html: string }[] }) => [page]);
    const opts = { render, available: () => true };
    const [a, b] = await Promise.all([
      deckCoverPng("path-1", read, opts),
      deckCoverPng("path-1", read, opts),
    ]);
    const c = await deckCoverPng("path-1", read, opts);
    expect([a, b, c]).toEqual([png, png, png]);
    expect(render).toHaveBeenCalledTimes(1);
    // The deck is read on the miss only, not for every ask.
    expect(read).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]![0]).toEqual({
      css: DECK.css,
      slides: [{ html: "<h1>Cover</h1>" }],
    });
  });

  it("draws again for a new stored copy (a saved edit)", async () => {
    const render = vi.fn(async () => [page]);
    const opts = { render, available: () => true };
    await deckCoverPng("path-1", read, opts);
    await deckCoverPng("path-2", read, opts);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("is null, and not cached, when the renderer is down or answers badly", async () => {
    const down = vi.fn(async () => null);
    expect(await deckCoverPng("p", read, { render: down, available: () => true })).toBeNull();
    const broken = vi.fn(async () => {
      throw new Error("boom");
    });
    expect(await deckCoverPng("p", read, { render: broken, available: () => true })).toBeNull();
    const ok = vi.fn(async () => [page]);
    expect(await deckCoverPng("p", read, { render: ok, available: () => true })).toEqual(png);
  });

  it("a cached picture is served even while the renderer is down", async () => {
    const render = vi.fn(async () => [page]);
    await deckCoverPng("p", read, { render, available: () => true });
    expect(await deckCoverPng("p", read, { render, available: () => false })).toEqual(png);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("does not call the renderer when its health check says it is down", async () => {
    const render = vi.fn(async () => [page]);
    expect(await deckCoverPng("p", read, { render, available: () => false })).toBeNull();
    expect(render).not.toHaveBeenCalled();
  });
});

describe("DrawnCache: capped by total bytes, not by count", () => {
  const file = (n: number) => Buffer.alloc(n, 1);

  it("drops the least recently used once the bytes pass the cap", async () => {
    const cache = new DrawnCache(100);
    await cache.get("a", async () => file(40));
    await cache.get("b", async () => file(40));
    await cache.get("a", async () => file(40)); // a used again: b is now the oldest
    await cache.get("c", async () => file(40));
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
    expect(cache.has("c")).toBe(true);
    expect(cache.size).toBe(80);
  });

  it("never keeps a file bigger than the cap, and keeps no null", async () => {
    const cache = new DrawnCache(100);
    expect((await cache.get("big", async () => file(101)))?.length).toBe(101);
    expect(cache.has("big")).toBe(false);
    expect(await cache.get("none", async () => null)).toBeNull();
    expect(cache.has("none")).toBe(false);
    expect(cache.size).toBe(0);
  });

  it("the shared caches hold 32 MB each", () => {
    expect(SHARE_CACHE_BYTES).toBe(32 * 1024 * 1024);
  });
});

describe("sharedDeckPdf", () => {
  it("prints once per key: repeated and concurrent asks share one print; a new key prints again", async () => {
    const pdf = Buffer.from("%PDF");
    const print = vi.fn(async () => pdf);
    const [a, b] = await Promise.all([
      sharedDeckPdf("share-1:p1", print),
      sharedDeckPdf("share-1:p1", print),
    ]);
    expect(await sharedDeckPdf("share-1:p1", print)).toBe(pdf);
    expect([a, b]).toEqual([pdf, pdf]);
    expect(print).toHaveBeenCalledTimes(1);
    await sharedDeckPdf("share-1:p2", print);
    expect(print).toHaveBeenCalledTimes(2);
  });

  it("a failed print is not kept", async () => {
    const down = vi.fn(async () => null);
    expect(await sharedDeckPdf("k", down)).toBeNull();
    expect(await sharedDeckPdf("k", async () => Buffer.from("%PDF"))).toEqual(Buffer.from("%PDF"));
  });
});
