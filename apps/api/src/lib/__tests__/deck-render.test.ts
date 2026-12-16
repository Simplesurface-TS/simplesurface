import Fastify from "fastify";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// onlyoffice-config reads the secret when it loads.
vi.hoisted(() => {
  process.env.ONLYOFFICE_JWT_SECRET = "test-secret-for-deck-drafts";
});

const stored = new Map<string, Buffer>();
const deleted: string[] = [];
/** What went through the mock: tells a render that never reached it from one that did. */
const probe = { storages: 0, saves: 0 };
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    constructor() {
      probe.storages++;
    }
    bucket() {
      return {
        file: (key: string) => ({
          save: async (bytes: Buffer) => {
            probe.saves++;
            stored.set(key, bytes);
          },
          exists: async () => [stored.has(key)],
          download: async () => [stored.get(key)],
          delete: async () => {
            deleted.push(key);
            stored.delete(key);
          },
        }),
      };
    }
  },
}));

import { generateDownloadToken } from "../onlyoffice-config.js";
import {
  draftObjectKey,
  draftTokenScope,
  RENDER_SLOTS,
  renderSlides,
  slidesFromZip,
} from "../deck-render.js";
import deckDraftRoutes from "../../routes/deck-drafts.js";

const WS = "3c78d317-48b0-48bc-b242-575ae18c8d4d";
const DRAFT = "0f1e2d3c-4b5a-4968-8776-655443322110";
const png = (s: string) => strToU8(s);

describe("slidesFromZip", () => {
  it("returns the slides in slide order, not name order", () => {
    const zip = zipSync({
      "image10.png": png("ten"),
      "image2.png": png("two"),
      "image1.png": png("one"),
      "readme.txt": png("not a slide"),
    });
    expect(slidesFromZip(zip).map((s) => [s.n, s.png.toString()])).toEqual([
      [1, "one"],
      [2, "two"],
      [10, "ten"],
    ]);
  });

  it("refuses a zip with no slides", () => {
    expect(() => slidesFromZip(zipSync({ "a.txt": png("x") }))).toThrow("no slide images");
  });
});

describe("GET /deck-drafts/:workspaceId/:draftId", () => {
  const app = Fastify();
  beforeEach(async () => {
    stored.clear();
    stored.set(draftObjectKey(WS, DRAFT), Buffer.from("pptx bytes"));
    if (!app.hasRoute({ method: "GET", url: "/deck-drafts/:workspaceId/:draftId" }))
      await app.register(deckDraftRoutes);
  });
  const get = (token?: string, ws = WS, draft = DRAFT) =>
    app.inject({
      method: "GET",
      url: `/deck-drafts/${ws}/${draft}${token ? `?token=${encodeURIComponent(token)}` : ""}`,
    });

  it("serves the draft to a token minted for it", async () => {
    const res = await get(generateDownloadToken(WS, draftTokenScope(DRAFT), 300));
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("pptx bytes");
  });

  it("refuses a missing token, a token for another draft, and a document download token", async () => {
    expect((await get()).statusCode).toBe(403);
    const other = "11111111-2222-4333-8444-555555555555";
    expect((await get(generateDownloadToken(WS, draftTokenScope(other), 300))).statusCode).toBe(
      403
    );
    // A token DS was given for a workspace document names that document's file id, not this draft.
    expect((await get(generateDownloadToken(WS, DRAFT, 300))).statusCode).toBe(403);
    expect((await get(generateDownloadToken(other, draftTokenScope(DRAFT), 300))).statusCode).toBe(
      403
    );
  });

  it("refuses an expired token", async () => {
    expect((await get(generateDownloadToken(WS, draftTokenScope(DRAFT), -1))).statusCode).toBe(403);
  });
});

describe("renderSlides", () => {
  const calls: { url: string; body?: Record<string, unknown> }[] = [];
  beforeEach(() => {
    stored.clear();
    deleted.length = 0;
    calls.length = 0;
    vi.stubEnv("ONLYOFFICE_URL", "https://ds.test");
    vi.stubEnv("PUBLIC_API_URL", "https://api.test");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const zip = zipSync({ "image1.png": png("a"), "image2.png": png("b") });
  const ds = () =>
    vi.fn(async (url: string, init?: { body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, body });
      if (url === "https://ds.test/converter")
        return Response.json({ endConvert: true, fileUrl: "https://ds.test/cache/out.zip" });
      return new Response(zip);
    });

  it("draws every slide through the Document Server and deletes the draft", async () => {
    vi.stubGlobal("fetch", ds());
    const slides = await renderSlides(WS, Buffer.from("deck"));
    expect(slides.map((s) => s.n)).toEqual([1, 2]);
    const convert = calls[0]!.body!;
    expect(convert).toMatchObject({
      filetype: "pptx",
      outputtype: "png",
      thumbnail: { width: 1600, height: 900, aspect: 1, first: false },
    });
    expect(String(convert.url)).toMatch(
      new RegExp(`^https://api\\.test/deck-drafts/${WS}/[0-9a-f-]{36}\\?token=`)
    );
    expect(deleted).toHaveLength(1);
    expect(stored.size).toBe(0);
  });

  it("deletes the draft when the render fails, and renders at most RENDER_SLOTS at a time", async () => {
    // DS answers only when the test says so: which renders are in flight is set by the test, never by a clock.
    const answers: (() => void)[] = [];
    let atDs = 0;
    let mostDrafts = 0;
    probe.storages = 0;
    probe.saves = 0;
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url !== "https://ds.test/converter") return new Response(zip);
        atDs++;
        mostDrafts = Math.max(mostDrafts, stored.size);
        await new Promise<void>((r) => answers.push(r));
        return Response.json({ error: -4 });
      })
    );
    const n = RENDER_SLOTS + 1;
    // Where each render is, so a failure says which one stopped and how.
    const outcome: string[] = Array(n).fill("pending");
    const runs: Promise<unknown>[] = [];
    const start = (i: number) => {
      const run = renderSlides(WS, Buffer.from(`deck ${i}`)).then(
        (r) => ((outcome[i] = "resolved"), r),
        (e: unknown) => {
          outcome[i] = e instanceof Error ? e.message : String(e);
          throw e;
        }
      );
      // Settled at the end with allSettled; a render that fails earlier is not an unhandled rejection.
      run.catch(() => undefined);
      runs.push(run);
    };
    // Waits on state, not time; the generous limit only decides how long a real failure takes to report.
    const until = (want: number) =>
      vi.waitFor(
        () => {
          if (atDs !== want)
            throw new Error(
              `waiting for ${want} at DS: ${JSON.stringify({
                slots: RENDER_SLOTS,
                atDs,
                ...probe,
                drafts: stored.size,
                deleted: deleted.length,
                outcome,
                urls: urls.length,
              })}`
            );
        },
        { timeout: 30_000, interval: 5 }
      );

    // The renders start one at a time, each once the one before is held at DS. render() imports
    // @google-cloud/storage per call, and two of those imports in flight at once can hand one of them the REAL module:
    // vitest 3.2's factory-mock path shares the importer's callstack between concurrent imports
    // ("this will not work if user does Promise.all(import(), import())" in its source). On the CI runner that render
    // then failed on real GCS ("Could not load the default credentials") and freed its slot early. Starting each
    // render once the previous one is held at DS means no two imports are ever in flight together.
    for (let i = 0; i < RENDER_SLOTS; i++) {
      start(i);
      await until(i + 1);
    }
    // RENDER_SLOTS renders are at DS together, each with its draft saved.
    expect(stored.size).toBe(RENDER_SLOTS);
    // One more waits for a slot however long DS takes: no draft saved, no call to DS.
    start(RENDER_SLOTS);
    await new Promise((r) => setTimeout(r, 50));
    expect(atDs).toBe(RENDER_SLOTS);
    expect(stored.size).toBe(RENDER_SLOTS);

    // DS fails one: its draft is deleted, and only then does the waiting render take the slot.
    answers.shift()!();
    await until(n);
    expect(deleted).toHaveLength(1);
    expect(stored.size).toBe(RENDER_SLOTS);

    for (const answer of answers.splice(0)) answer();
    const results = await Promise.allSettled(runs);
    expect(outcome).toEqual(Array(n).fill("onlyoffice_convert_failed_-4"));
    expect(results.map((r) => r.status)).toEqual(Array(n).fill("rejected"));
    // Every render went through the mocked bucket, never real storage.
    expect(probe).toEqual({ storages: n, saves: n });
    expect(mostDrafts).toBe(RENDER_SLOTS);
    expect(deleted).toHaveLength(n);
    expect(stored.size).toBe(0);
  }, 60_000);
});
