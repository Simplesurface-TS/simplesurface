/**
 * W1-E, the Styles picker's pictures: each Style drawn on three sample slides, cached by its id and record version,
 * drawn once per key (single flight), with no pictures (the colour strip) where there is no renderer or it fails. The
 * renderer and the file store are fakes; nothing here needs a browser.
 */
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lookRecord, offeredLooks } from "../bench/looks.js";
import { LOOK_PICTURES, lookPictureUrls, lookPictureVersion } from "../look-picture-urls.js";
import {
  FAILED_RETRY_MS,
  RENDERS_AT_ONCE,
  PICTURE_RENDER_TIMEOUT_MS,
  lookPicture,
  lookPictureDeck,
  lookPictureDeps,
  lookPicturesDir,
  resetLookPictures,
  type LookPictureDeps,
} from "../look-pictures.js";

const classic = () => lookRecord("classic")!;

/** A fake renderer (one PNG-ish buffer per page) and an in-memory store. */
function fakes(over: Partial<LookPictureDeps> = {}) {
  const store = new Map<string, Buffer>();
  let t = 1_000;
  const render = vi.fn(async (deck: { slides: { html: string }[] }) =>
    deck.slides.map((_, i) => Buffer.from(`png-${i + 1}`))
  );
  const deps: LookPictureDeps = {
    canRender: () => true,
    render,
    getFile: vi.fn(async (p: string) => store.get(p) ?? null),
    putFile: vi.fn(async (p: string, b: Buffer) => void store.set(p, b)),
    deletePrefix: vi.fn(async (prefix: string) => {
      for (const k of [...store.keys()]) if (k.startsWith(prefix)) store.delete(k);
    }),
    now: () => t,
    ...over,
  };
  return { deps, store, render, advance: (ms: number) => (t += ms) };
}

/** A Style's three pictures, asked for at once as a card asks for them; null unless all three came. */
async function pictures(
  look: { id: string; rec: ReturnType<typeof classic> },
  deps: LookPictureDeps,
  log?: { warn: (obj: Record<string, unknown>, msg: string) => void }
): Promise<Buffer[] | null> {
  const got = await Promise.all(
    Array.from({ length: LOOK_PICTURES }, (_, i) => lookPicture(look, i + 1, deps, log))
  );
  return got.some((g) => g === null) ? null : (got as Buffer[]);
}

/** Lets every pending promise callback run. */
const settle = () => new Promise((r) => setImmediate(r));

beforeEach(() => resetLookPictures());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("the pages a Style is shown on", () => {
  it("the battery sample's cover, a chart page and a table page, with the deck's CSS", () => {
    const deck = lookPictureDeck("classic", classic());
    expect(deck.slides).toHaveLength(LOOK_PICTURES);
    const [cover, chart, table] = deck.slides.map((s) => s.html);
    expect(cover).toContain("investment committee");
    expect(chart).toContain("<svg");
    expect(table).toContain("ss-table");
    expect(deck.css.length).toBeGreaterThan(1000);
  });

  it("drawn in the Style asked for: another record draws other pages", () => {
    const editorial = lookRecord("editorial")!;
    expect(lookPictureDeck("editorial", editorial).css).not.toBe(
      lookPictureDeck("classic", classic()).css
    );
  });
});

describe("the version and the URLs", () => {
  it("a changed record is a new version; the same record the same", () => {
    const rec = classic();
    expect(lookPictureVersion(rec)).toBe(lookPictureVersion(structuredClone(rec)));
    expect(lookPictureVersion({ ...rec, name: "Classic two" })).not.toBe(lookPictureVersion(rec));
  });

  it("a new release is a new version", () => {
    const rec = classic();
    vi.stubEnv("COMMIT_SHA", "aaa");
    const a = lookPictureVersion(rec);
    vi.stubEnv("COMMIT_SHA", "bbb");
    expect(lookPictureVersion(rec)).not.toBe(a);
  });

  it("no renderer configured: no URLs, and the summaries carry no pictures (the strip)", () => {
    vi.stubEnv("SLIDE_RENDER_URL", "");
    expect(lookPictureUrls("classic", classic())).toEqual([]);
    expect(offeredLooks().every((l) => l.pictures === undefined)).toBe(true);
  });

  it("a renderer configured: three URLs per Style, named by its id and version", () => {
    vi.stubEnv("SLIDE_RENDER_URL", "https://render.example");
    const v = lookPictureVersion(classic());
    expect(lookPictureUrls("classic", classic())).toEqual([
      `/documents/simpleslides/looks/classic/pictures/1?v=${v}`,
      `/documents/simpleslides/looks/classic/pictures/2?v=${v}`,
      `/documents/simpleslides/looks/classic/pictures/3?v=${v}`,
    ]);
    const offered = offeredLooks();
    expect(offered.length).toBeGreaterThan(0);
    for (const l of offered) expect(l.pictures).toHaveLength(LOOK_PICTURES);
  });
});

describe("lookPicture", () => {
  const look = () => ({ id: "classic", rec: classic() });

  it("draws once and caches under the id and version; the next ask is a cache hit", async () => {
    const { deps, store, render } = fakes();
    const first = await pictures(look(), deps);
    expect(first?.map(String)).toEqual(["png-1", "png-2", "png-3"]);
    expect(render).toHaveBeenCalledTimes(1);
    const dir = lookPicturesDir("classic", lookPictureVersion(classic()));
    expect([...store.keys()].sort()).toEqual([`${dir}1.png`, `${dir}2.png`, `${dir}3.png`]);

    const again = await pictures(look(), deps);
    expect(again?.map(String)).toEqual(["png-1", "png-2", "png-3"]);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("a cache hit reads only the picture asked for", async () => {
    const { deps } = fakes();
    await pictures(look(), deps);
    vi.mocked(deps.getFile).mockClear();
    expect(String(await lookPicture(look(), 2, deps))).toBe("png-2");
    const dir = lookPicturesDir("classic", lookPictureVersion(classic()));
    expect(vi.mocked(deps.getFile).mock.calls).toEqual([[`${dir}2.png`]]);
  });

  it("a cache hit needs no renderer (pictures drawn before stay served)", async () => {
    const { deps } = fakes();
    await pictures(look(), deps);
    const later = { ...deps, canRender: () => false, render: vi.fn() };
    expect((await pictures(look(), later))?.map(String)).toEqual(["png-1", "png-2", "png-3"]);
    expect(later.render).not.toHaveBeenCalled();
  });

  it("single flight: many asks at once wait for one render", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { deps } = fakes({
      render: vi.fn(async (deck: { slides: { html: string }[] }) => {
        await gate;
        return deck.slides.map((_, i) => Buffer.from(`png-${i + 1}`));
      }),
    });
    const asks = Array.from({ length: 6 }, () => pictures(look(), deps));
    release();
    const got = await Promise.all(asks);
    expect(deps.render).toHaveBeenCalledTimes(1);
    for (const g of got) expect(g?.map(String)).toEqual(["png-1", "png-2", "png-3"]);
  });

  it("another version is another key: a changed record is drawn again, and only its set is kept", async () => {
    const { deps, render, store } = fakes();
    await pictures(look(), deps);
    const two = { ...classic(), name: "Classic two" };
    await pictures({ id: "classic", rec: two }, deps);
    expect(render).toHaveBeenCalledTimes(2);
    const dir = lookPicturesDir("classic", lookPictureVersion(two));
    expect([...store.keys()].sort()).toEqual([`${dir}1.png`, `${dir}2.png`, `${dir}3.png`]);
  });

  it("at most RENDERS_AT_ONCE Styles are drawn at once; the rest wait their turn", async () => {
    let running = 0;
    let most = 0;
    const { deps } = fakes({
      render: vi.fn(async (deck: { slides: { html: string }[] }) => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 5));
        running -= 1;
        return deck.slides.map((_, i) => Buffer.from(`png-${i + 1}`));
      }),
    });
    const styles = Array.from({ length: 5 }, (_, i) => ({
      id: `s${i}`,
      rec: { ...classic(), name: `S${i}` },
    }));
    const got = await Promise.all(styles.map((s) => pictures(s, deps)));
    expect(got.every((g) => g?.length === LOOK_PICTURES)).toBe(true);
    expect(deps.render).toHaveBeenCalledTimes(5);
    expect(most).toBe(RENDERS_AT_ONCE);
  });

  it("a finished render hands its slot to a waiter: a Style asked for in that moment waits too (review-1385 race)", async () => {
    // One render finishes while a new Style is asked for, at every offset (in microtasks) between the two.
    for (let offset = 0; offset < 7; offset += 1) {
      resetLookPictures();
      let running = 0;
      let most = 0;
      const gates: (() => void)[] = [];
      const { deps } = fakes({
        render: vi.fn(async (deck: { slides: { html: string }[] }) => {
          running += 1;
          most = Math.max(most, running);
          await new Promise<void>((go) => gates.push(go));
          running -= 1;
          return deck.slides.map((_, i) => Buffer.from(`png-${i + 1}`));
        }),
      });
      const style = (i: number) => ({
        id: `s${offset}-${i}`,
        rec: { ...classic(), name: `S${offset}-${i}` },
      });
      const asks = [0, 1, 2].map((i) => lookPicture(style(i), 1, deps));
      await settle();
      expect(running).toBe(RENDERS_AT_ONCE);
      gates.shift()!();
      for (let k = 0; k < offset; k += 1) await Promise.resolve();
      asks.push(lookPicture(style(3), 1, deps));
      await settle();
      while (gates.length > 0) {
        gates.shift()!();
        await settle();
      }
      const got = await Promise.all(asks);
      expect(got.every((g) => String(g) === "png-1")).toBe(true);
      expect(deps.render).toHaveBeenCalledTimes(4);
      expect({ offset, most }).toEqual({ offset, most: RENDERS_AT_ONCE });
    }
  }, 30_000);

  it("fallback: no renderer is no pictures, nothing drawn", async () => {
    const { deps, render } = fakes({ canRender: () => false });
    expect(await pictures(look(), deps)).toBeNull();
    expect(render).not.toHaveBeenCalled();
  });

  it("fallback: one Style's failed render pauses every Style's renders for a while (process-wide)", async () => {
    const { deps, advance } = fakes({ render: vi.fn(async () => null) });
    expect(await pictures(look(), deps)).toBeNull();
    const other = { id: "editorial", rec: lookRecord("editorial")! };
    expect(await pictures(other, deps)).toBeNull();
    expect(deps.render).toHaveBeenCalledTimes(1);
    advance(FAILED_RETRY_MS + 1);
    vi.mocked(deps.render).mockImplementation(async (deck) =>
      deck.slides.map((_, i) => Buffer.from(`png-${i + 1}`))
    );
    expect((await pictures(other, deps))?.map(String)).toEqual(["png-1", "png-2", "png-3"]);
    expect(deps.render).toHaveBeenCalledTimes(2);
  });

  it("fallback: a renderer that never answers is given up after PICTURE_RENDER_TIMEOUT_MS; the Styles queued behind it and later asks get no pictures at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const signals: AbortSignal[] = [];
    const { deps } = fakes({
      now: () => Date.now(),
      render: vi.fn((_deck: unknown, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<Buffer[] | null>(() => undefined);
      }),
    });
    const style = (i: number) => ({ id: `s${i}`, rec: { ...classic(), name: `S${i}` } });
    const done: (Buffer[] | null | "waiting")[] = ["waiting", "waiting", "waiting"];
    const asks = [0, 1, 2].map((i) => pictures(style(i), deps).then((g) => (done[i] = g)));
    await vi.advanceTimersByTimeAsync(PICTURE_RENDER_TIMEOUT_MS - 1);
    expect(done).toEqual(["waiting", "waiting", "waiting"]);
    expect(deps.render).toHaveBeenCalledTimes(RENDERS_AT_ONCE);

    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(asks);
    expect(done).toEqual([null, null, null]);
    // The third Style waited for a slot; by then renders were paused, so it was never sent to the renderer.
    expect(deps.render).toHaveBeenCalledTimes(RENDERS_AT_ONCE);
    expect(signals.every((s) => s.aborted)).toBe(true);

    // Within the pause, another Style answers at once, drawing nothing.
    const before = Date.now();
    expect(await pictures(style(3), deps)).toBeNull();
    expect(Date.now()).toBe(before);
    expect(deps.render).toHaveBeenCalledTimes(RENDERS_AT_ONCE);
  });

  it("fallback: a failed render is no pictures, not tried again for a while, then tried again", async () => {
    const { deps, advance, store } = fakes({ render: vi.fn(async () => null) });
    expect(await pictures(look(), deps)).toBeNull();
    expect(await pictures(look(), deps)).toBeNull();
    expect(deps.render).toHaveBeenCalledTimes(1);
    advance(FAILED_RETRY_MS + 1);
    expect(await pictures(look(), deps)).toBeNull();
    expect(deps.render).toHaveBeenCalledTimes(2);
    expect(store.size).toBe(0);
  });

  it("fallback: a renderer that throws, or answers the wrong number of pages, is no pictures", async () => {
    const warn = vi.fn();
    const throws = fakes({
      render: vi.fn(async () => {
        throw new Error("down");
      }),
    });
    expect(await pictures(look(), throws.deps, { warn })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    resetLookPictures();
    const short = fakes({ render: vi.fn(async () => [Buffer.from("one")]) });
    expect(await pictures(look(), short.deps)).toBeNull();
    expect(short.store.size).toBe(0);
  });

  it("a cache that cannot be written still serves the pictures drawn", async () => {
    const warn = vi.fn();
    const { deps } = fakes({
      putFile: vi.fn(async () => {
        throw new Error("bucket");
      }),
    });
    expect((await pictures(look(), deps, { warn }))?.map(String)).toEqual([
      "png-1",
      "png-2",
      "png-3",
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("the server's render (lookPictureDeps.render)", () => {
  /** A renderer at SLIDE_RENDER_URL that answers `busy` (429 or 503) to its first `times` asks, then draws each page. */
  async function renderer(busy: number, times: number) {
    const page = (
      await sharp({
        create: { width: 64, height: 36, channels: 3, background: "#123456" },
      })
        .png()
        .toBuffer()
    ).toString("base64");
    let asks = 0;
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      asks++;
      if (asks <= times) return new Response("busy", { status: busy });
      const body = JSON.parse(String(init?.body)) as { slides: unknown[] };
      return Response.json({ slides: body.slides.map((_, i) => ({ n: i + 1, png: page })) });
    });
    vi.stubEnv("SLIDE_RENDER_URL", "http://localhost:8090");
    vi.stubEnv("K_SERVICE", "");
    vi.stubEnv("CLOUD_RUN_JOB", "");
    vi.stubGlobal("fetch", fetchImpl);
    return fetchImpl;
  }
  afterEach(() => vi.unstubAllGlobals());

  it.each([429, 503])(
    "a renderer busy (%i) once is asked again, and the Style is drawn (one busy answer does not pause every Style)",
    async (status) => {
      const fetchImpl = await renderer(status, 1);
      const drawn = await lookPictureDeps.render(
        lookPictureDeck("classic", classic()),
        new AbortController().signal
      );
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(drawn).toHaveLength(LOOK_PICTURES);
      const meta = await sharp(drawn![0]!).metadata();
      expect([meta.width, meta.height]).toEqual([960, 540]);
    }
  );

  it("the retries stop when the render is given up: an abort during the wait draws nothing and asks no more", async () => {
    const fetchImpl = await renderer(429, 10);
    const stop = new AbortController();
    const pending = lookPictureDeps.render(lookPictureDeck("classic", classic()), stop.signal);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    stop.abort();
    expect(await pending).toBeNull();
    await new Promise((r) => setTimeout(r, 600));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
