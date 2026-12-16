/**
 * Report review service — the logic that does not touch models: which slides get researched, the estimate,
 * continuing a review a restart cut off, the guard on edits Moe proposes from a comment reply, and (against a fake
 * GCS bucket) the read-modify-write that remembers which findings were put on the deck.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeckSlide } from "../../moe-next/deck.js";

/* ── Fake GCS bucket ────────────────────────────────────────────────
 * In-memory objects with generation counters, so markFindingsPosted's precondition-based retry can be
 * exercised for real: `injectConflictOnce`, if set, runs at the start of the next save() — simulating a second tab's
 * write landing between this call's read and its write — before the precondition check runs.
 */
type FakeObj = { body: string; generation: number };
const gcsStore = new Map<string, FakeObj>();
let injectConflictOnce: (() => void) | null = null;

vi.mock("@google-cloud/storage", () => {
  class FakeFile {
    constructor(
      private path: string,
      private _opts?: { generation?: number | string }
    ) {}
    async exists() {
      return [gcsStore.has(this.path)];
    }
    async getMetadata() {
      const o = gcsStore.get(this.path);
      if (!o) throw Object.assign(new Error("not_found"), { code: 404 });
      return [{ generation: o.generation }];
    }
    async download() {
      const o = gcsStore.get(this.path);
      if (!o) throw Object.assign(new Error("not_found"), { code: 404 });
      return [Buffer.from(o.body)];
    }
    async save(
      body: string,
      opts?: { preconditionOpts?: { ifGenerationMatch?: number | string } }
    ) {
      if (injectConflictOnce) {
        const inject = injectConflictOnce;
        injectConflictOnce = null;
        inject();
      }
      const existing = gcsStore.get(this.path);
      const match = opts?.preconditionOpts?.ifGenerationMatch;
      // As in GCS, a generation of 0 means "must not exist yet".
      if (match !== undefined && Number(match) !== (existing?.generation ?? 0)) {
        throw Object.assign(new Error("precondition_failed"), { code: 412 });
      }
      gcsStore.set(this.path, { body, generation: (existing?.generation ?? 0) + 1 });
    }
  }
  class FakeBucket {
    file(path: string, opts?: { generation?: number | string }) {
      return new FakeFile(path, opts);
    }
  }
  class Storage {
    bucket() {
      return new FakeBucket();
    }
  }
  return { Storage };
});

import {
  MIN_WORDS,
  estimateReview,
  loadReview,
  markFindingsPosted,
  newReviewState,
  reviewableSlides,
  verifyEdits,
  type ReviewState,
} from "../report-review.js";

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const slide = (n: number, text: string, title = `Slide ${n}`): DeckSlide => ({
  n,
  path: `ppt/slides/slide${n}.xml`,
  title,
  texts: [text],
  tables: [],
  charts: [],
});

const deck = [
  slide(1, "Market Analysis", "Divider"),
  slide(2, `Global Capacity: 237 MMT (2023). EU: 20 percent. ${words(MIN_WORDS)}`),
  slide(3, words(MIN_WORDS + 5)),
];

describe("reviewableSlides / estimateReview", () => {
  it("researches slides with enough words and skips dividers", () => {
    expect(reviewableSlides(deck)).toEqual([2, 3]);
  });

  it("prices the slides plus the whole-deck check, and times them six at a time", () => {
    const e = estimateReview(50);
    expect(e.usd).toBeCloseTo(50 * 0.075 + 0.16, 5);
    expect(e.minutes).toBe(Math.ceil(50 / 6) * 1.5 + 3);
  });
});

describe("newReviewState", () => {
  const base = {
    documentId: "d1",
    workspaceId: "w1",
    userId: "u1",
    title: "ammonia.pptx",
    slides: deck,
  };

  it("starts fresh when there is no earlier review", () => {
    const s = newReviewState({ ...base, previous: null });
    expect(s.status).toBe("running");
    expect(s.toReview).toEqual([2, 3]);
    expect(s.reviewed).toEqual([]);
    expect(s.findings).toEqual([]);
  });

  it("continues a review that was cut off, keeping its findings, slides and start time", () => {
    const previous: ReviewState = {
      ...newReviewState({ ...base, previous: null }),
      status: "failed",
      startedAt: "2026-09-15T10:00:00.000Z",
      reviewed: [2],
      failedSlides: [3],
      deckCheck: "done",
      findings: [{ id: "f1", slide: 2, kind: "slide", label: "Outdated", comment: "x" }],
      usd: 0.07,
      error: "The review stopped before it finished.",
    };
    const s = newReviewState({ ...base, previous });
    expect(s.status).toBe("running");
    expect(s.startedAt).toBe("2026-09-15T10:00:00.000Z"); // one settlement for both parts
    expect(s.reviewed).toEqual([2]);
    expect(s.failedSlides).toEqual([]);
    expect(s.deckCheck).toBe("done");
    expect(s.findings).toHaveLength(1);
    expect(s.usd).toBe(0.07);
    expect(s.error).toBeUndefined();
  });

  it("starts over after a finished review, or when the deck changed shape", () => {
    const done: ReviewState = {
      ...newReviewState({ ...base, previous: null }),
      status: "done",
      reviewed: [2, 3],
    };
    expect(newReviewState({ ...base, previous: done }).reviewed).toEqual([]);
    const cutOff: ReviewState = { ...done, status: "failed", slideCount: 70 };
    expect(newReviewState({ ...base, previous: cutOff }).reviewed).toEqual([]);
  });
});

describe("verifyEdits", () => {
  it("keeps only edits whose text is really on the slide", () => {
    const edits = verifyEdits(deck[1], [
      { find: "EU: 20  percent", replace: "EU: 8-10 percent" }, // spacing differences are fine
      { find: "EU: 25 percent", replace: "EU: 8-10 percent" }, // not on the slide
      { find: "EU", replace: "EU" }, // no change
      { find: "", replace: "x" },
    ]);
    expect(edits).toEqual([{ find: "EU: 20  percent", replace: "EU: 8-10 percent" }]);
  });
});

describe("markFindingsPosted", () => {
  const path = "workspaces/w1/reviews/d1.json";
  const sidePath = "workspaces/w1/reviews/d1.posted.json";
  const seed = (state: Partial<ReviewState> & { posted?: string[] }) =>
    gcsStore.set(path, {
      body: JSON.stringify({
        posted: [],
        findings: [],
        status: "done",
        updatedAt: new Date().toISOString(),
        ...state,
      }),
      generation: 1,
    });
  const sideIds = () => JSON.parse(gcsStore.get(sidePath)!.body).ids as string[];

  beforeEach(() => {
    gcsStore.clear();
    injectConflictOnce = null;
  });

  it("records ids in the side object and is idempotent on repeat calls", async () => {
    seed({});
    expect(await markFindingsPosted("w1", "d1", ["a", "b"])).toEqual(["a", "b"]);
    expect(sideIds()).toEqual(["a", "b"]);
    // Same ids again: nothing new, so no write (generation stays put).
    const genBefore = gcsStore.get(sidePath)!.generation;
    expect(await markFindingsPosted("w1", "d1", ["a", "b"])).toEqual(["a", "b"]);
    expect(gcsStore.get(sidePath)!.generation).toBe(genBefore);
  });

  it("never writes the review object itself", async () => {
    seed({});
    await markFindingsPosted("w1", "d1", ["a"]);
    expect(gcsStore.get(path)!.generation).toBe(1);
  });

  it("keeps ids an older review saved inside the review object", async () => {
    seed({ posted: ["a"] });
    expect(await markFindingsPosted("w1", "d1", ["b"])).toEqual(["a", "b"]);
    expect((await loadReview("w1", "d1"))!.posted).toEqual(["a", "b"]);
  });

  it("returns an empty list, without writing, when there is no review to mark", async () => {
    expect(await markFindingsPosted("w1", "missing", ["a"])).toEqual([]);
    expect(gcsStore.has("workspaces/w1/reviews/missing.posted.json")).toBe(false);
  });

  it("survives the running review saving its own copy of the review over the top", async () => {
    seed({ status: "running" });
    await markFindingsPosted("w1", "d1", ["a", "b"]);
    // The runner rewrites the review from its in-memory state, which never saw these ids.
    seed({ status: "running", posted: [] });
    expect((await loadReview("w1", "d1"))!.posted).toEqual(["a", "b"]);
  });

  it("two tabs marking different findings at once both land — the second retries instead of erasing the first", async () => {
    seed({});
    // Tab B creates the side object between tab A's read and its write, so tab A's "must not exist yet"
    // precondition fails once and it retries with tab B's id merged in.
    injectConflictOnce = () => {
      gcsStore.set(sidePath, { body: JSON.stringify({ ids: ["from-tab-b"] }), generation: 1 });
    };
    const result = await markFindingsPosted("w1", "d1", ["from-tab-a"]);
    expect(result.sort()).toEqual(["from-tab-a", "from-tab-b"]);
    expect(sideIds().sort()).toEqual(["from-tab-a", "from-tab-b"]);
  });
});
