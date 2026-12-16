// The Moe bench's render lane (deck-render.ts renderSlidesIfIdle): at most one bench render at a time, only on an idle
// slot with no slide review waiting, and "busy" after a short wait, so a review never waits behind the bench. The
// bucket is a fake whose save waits on a gate (the render then fails), so a render holds its slot as long as the test
// says.
//
// Everything here waits on the state the code exposes (a render at its bucket save, `_renderSlotsState`), never on a
// fixed time, and each test starts and ends with every slot free, so a late render of one test cannot spill into the
// next. A render that fails for any reason but our own release stops the wait at once with its error: renders are
// started with `.catch`, so without that a failed render only shows as "expected 1 to be 2" after the wait runs out.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const gates: Array<() => void> = [];
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return {
        file: () => ({
          save: () =>
            new Promise<void>((_, reject) => gates.push(() => reject(new Error("released")))),
          delete: async () => undefined,
        }),
      };
    }
  },
}));

const { RENDER_SLOTS, RenderBusyError, _renderSlotsState, renderSlides, renderSlidesIfIdle } =
  await import("../deck-render.js");
// render() imports the mocked SDK lazily. Load it once here so no render waits on that import: on the loaded CI runner
// (the full API suite, 3 forks) a render started right after another has been seen stuck past 60 s while each render
// alone takes milliseconds.
await import("@google-cloud/storage");

const SIZE = { width: 320, height: 180 };
const pptx = Buffer.from("x");
const settle = () => new Promise((r) => setTimeout(r, 10));
/** The most a test waits for the code to reach a state it should reach within milliseconds. */
const WAIT_MS = 20_000;

/** Renders that ended in anything but our own release, and every render a test started (so none outlives it). */
const failures: string[] = [];
const started: Array<Promise<unknown>> = [];
const track = <T>(p: Promise<T>) => {
  const settled = p.catch((e: Error) => {
    if (e.message !== "released") failures.push(e.message);
    return e;
  });
  started.push(settled);
  return settled;
};
const review = () => track(renderSlides("w", pptx));
const bench = (waitMs?: number) => track(renderSlidesIfIdle("w", pptx, SIZE, waitMs));

const until = async (what: string, ok: () => boolean) => {
  const deadline = Date.now() + WAIT_MS;
  while (!ok()) {
    if (failures.length) throw new Error(`a render failed before ${what}: ${failures[0]}`);
    if (Date.now() >= deadline) {
      throw new Error(
        `gave up waiting for ${what}: gates ${gates.length}, ${JSON.stringify(_renderSlotsState())}`
      );
    }
    await settle();
  }
};
/** Waits until `n` renders hold their slot at the bucket save. */
const holding = (n: number) => until(`${n} render(s) held a slot`, () => gates.length >= n);
/** Starts `n` reviews one after the other, each holding its slot before the next starts. */
const startReviews = async (n: number) => {
  for (let i = 0; i < n; i++) {
    review();
    await holding(i + 1);
  }
};
const isIdle = () => {
  const s = _renderSlotsState();
  return s.busy === 0 && s.waiting === 0 && !s.benchBusy;
};
/** Releases every held render (and the ones that take their slots meanwhile) until all slots are free again. */
const releaseAll = async () => {
  const deadline = Date.now() + WAIT_MS;
  while (!isIdle()) {
    if (Date.now() >= deadline)
      throw new Error(`slots never freed: ${JSON.stringify(_renderSlotsState())}`);
    while (gates.length) gates.shift()!();
    await settle();
  }
  await Promise.all(started.splice(0));
};

// Each wait is bounded by WAIT_MS and ends with a message; the test timeout only caps a test with a few of them.
describe("renderSlidesIfIdle", { timeout: 60_000 }, () => {
  beforeEach(() => {
    failures.length = 0;
    vi.stubEnv("PUBLIC_API_URL", "http://api.test");
  });
  afterEach(async () => {
    await releaseAll();
    expect(_renderSlotsState()).toEqual({ busy: 0, waiting: 0, benchBusy: false });
    expect(failures).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("runs on an idle slot, and a second bench render waits, then answers busy", async () => {
    const first = bench();
    await holding(1);
    expect(_renderSlotsState()).toMatchObject({ busy: 1, benchBusy: true });
    await expect(renderSlidesIfIdle("w", pptx, SIZE, 150)).rejects.toBeInstanceOf(RenderBusyError);
    await releaseAll();
    expect(((await first) as Error).message).toBe("released");
    expect(_renderSlotsState()).toEqual({ busy: 0, waiting: 0, benchBusy: false });
  });

  it("never takes a slot the slide reviews need: all slots busy means busy", async () => {
    await startReviews(RENDER_SLOTS);
    expect(_renderSlotsState()).toMatchObject({ busy: RENDER_SLOTS, waiting: 0 });
    await expect(renderSlidesIfIdle("w", pptx, SIZE, 150)).rejects.toBeInstanceOf(RenderBusyError);
  });

  // Review of PR #915, finding 11: the slot was freed, then the waiter woken a microtask later; a review arriving in
  // that gap took the slot too and `busy` went past RENDER_SLOTS.
  it("hands a freed slot straight to the waiting review: no caller slips in between", async () => {
    await startReviews(RENDER_SLOTS);
    review();
    expect(_renderSlotsState()).toMatchObject({ busy: RENDER_SLOTS, waiting: 1 });
    gates.shift()!();
    // The moment the waiter leaves the queue, a new review arrives (the same microtask turn: no timer in between).
    for (let i = 0; i < 10_000 && _renderSlotsState().waiting === 1; i++) await Promise.resolve();
    expect(_renderSlotsState().waiting).toBe(0);
    review();
    await until("the woken review held its slot", () => gates.length >= RENDER_SLOTS);
    await settle();
    // The woken review holds the freed slot; the new one waits for the next.
    expect(_renderSlotsState()).toMatchObject({ busy: RENDER_SLOTS, waiting: 1 });
    expect(gates.length).toBe(RENDER_SLOTS);
  });

  it("never queues ahead of a waiting review: a review waiting means busy", async () => {
    await startReviews(RENDER_SLOTS);
    review();
    expect(_renderSlotsState()).toMatchObject({ busy: RENDER_SLOTS, waiting: 1 });
    // One slot frees: the waiting review takes it, never the bench.
    gates.shift()!();
    await until("the waiting review took the freed slot", () => {
      const s = _renderSlotsState();
      return s.busy === RENDER_SLOTS && s.waiting === 0 && gates.length === RENDER_SLOTS;
    });
    await expect(renderSlidesIfIdle("w", pptx, SIZE, 150)).rejects.toBeInstanceOf(RenderBusyError);
  });
});
