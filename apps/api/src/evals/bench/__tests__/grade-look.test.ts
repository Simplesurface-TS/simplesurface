// The deck look judge (Phase 0, slice E): the pictures are the score renders without the cover, sent in the design check's
// batches; no renderer or a failed call is not graded; the scores and the spend are stored on the check row. Built from a
// fake vision call and a fake renderer (no real model is called).
import { describe, expect, it, vi } from "vitest";
import { turnOutcome, type BenchExpectation } from "@simplesurface/shared";
import type { Database } from "../../../db/index.js";
import { PER_CALL } from "../../../slide-maker/visual-review.js";
import { grade } from "../grade.js";
import { extrasFor } from "../judge.js";
import { judgeDeckLook, lookVerdictFor } from "../look-judge.js";
import type { JobRenders, ThumbnailDeps } from "../thumbnails.js";
import { input, jobFile } from "./fixtures.js";

const hoisted = vi.hoisted(() => ({ renders: null as unknown }));
vi.mock("../thumbnails.js", () => ({
  jobRenders: vi.fn(async () => hoisted.renders),
}));

const png = (n: number) => Buffer.from(`png-${n}`);
const pagesOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ n: i + 2, png: png(i + 2) }));
const rows = (score: number | null, page = 2, over: Record<number, number | null> = {}) => ({
  data: {
    rows: [4, 5, 6, 7].map((row) => ({
      row,
      score: row in over ? over[row] : score,
      page,
      why: `why ${row}`,
    })),
  },
  calls: [{ usd: 0.01 }],
});
const cover = { title: "T", subtitle: null };
const withCover = { cover, reader: null, slides: [] };
const noCover = { cover: null, reader: null, slides: [] };
const exp: BenchExpectation = { type: "deck_look_judge" };
const deps = {} as ThumbnailDeps;
const drawn = (count: number, over: Partial<JobRenders> = {}) => {
  hoisted.renders = {
    jobId: "job-pptx",
    available: true,
    pngs: Array.from({ length: count }, (_, i) => png(i + 1)),
    ...over,
  };
};
const imagesIn = (c: unknown) =>
  ((c as { messages: { content: unknown }[] }).messages[1]!.content as { type: string }[]).filter(
    (p) => p.type === "image_url"
  ).length;

describe("the deck look judge", () => {
  it("sends the pages in the design check's batch size, the system prompt first, and sums the spend", async () => {
    const call = vi.fn().mockResolvedValue(rows(2));
    const v = await judgeDeckLook("job-pptx", pagesOf(PER_CALL * 2 + 1), "serious", call);
    expect(call).toHaveBeenCalledTimes(3);
    expect(call.mock.calls.map((c) => imagesIn(c[0])).sort()).toEqual([1, PER_CALL, PER_CALL]);
    const first = call.mock.calls[0]![0] as {
      model: string;
      messages: { role: string; content: unknown }[];
    };
    expect(first.messages[0]!.role).toBe("system");
    expect(String(first.messages[0]!.content)).toContain("Row 4, chart for the message");
    expect(JSON.stringify(first.messages[1]!.content)).toContain("data:image/png;base64,");
    expect(v).toMatchObject({ fileId: "job-pptx", pages: PER_CALL * 2 + 1 });
    expect(v.ungraded).toBeUndefined();
    expect(v.usd).toBeCloseTo(0.03, 6);
    expect(v.scores.map((s) => [s.row, s.score])).toEqual([
      [4, 2],
      [5, 2],
      [6, 2],
      [7, 2],
    ]);
  });

  it("weights each batch by its pages, rounds a half down, and cites the weakest batch's page", async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(rows(2, 3))
      .mockResolvedValueOnce({ ...rows(0, 8), data: rows(0, 8).data });
    const v = await judgeDeckLook("j", pagesOf(PER_CALL * 2), "casual", call);
    // Two full batches, 2 and 0: the mean 1.
    expect(v.scores.every((s) => s.score === 1)).toBe(true);
    expect(v.scores[0]).toMatchObject({ quote: "page 8", why: "why 4" });
    const half = vi.fn().mockResolvedValueOnce(rows(2)).mockResolvedValueOnce(rows(1));
    const w = await judgeDeckLook("j", pagesOf(PER_CALL * 2), "casual", half);
    // 1.5 rounds down: strict.
    expect(w.scores.map((s) => s.score)).toEqual([1, 1, 1, 1]);
  });

  it("scores 0 for a row no page can be applied to, and ignores a page it was not given", async () => {
    const call = vi.fn().mockResolvedValue(rows(2, 99, { 4: null, 5: null, 6: null }));
    const v = await judgeDeckLook("j", pagesOf(2), "casual", call);
    expect(v.scores.map((s) => s.score)).toEqual([0, 0, 0, 2]);
    expect(v.scores[3]!.quote).toBe("");
  });

  it("uses the design check's model for the tier", async () => {
    const call = vi.fn().mockResolvedValue(rows(1));
    await judgeDeckLook("j", pagesOf(1), "serious", call);
    await judgeDeckLook("j", pagesOf(1), "casual", call);
    expect(typeof (call.mock.calls[0]![0] as { model: string }).model).toBe("string");
  });

  it("a failed call, or a reply without a score for every row, is ungraded and keeps what was spent", async () => {
    const broken = vi
      .fn()
      .mockResolvedValueOnce(rows(2))
      .mockRejectedValueOnce(Object.assign(new Error("host down"), { calls: [{ usd: 0.004 }] }));
    const a = await judgeDeckLook("j", pagesOf(PER_CALL + 1), "casual", broken);
    expect(a).toMatchObject({ ungraded: true, scores: [], why: "host down" });
    expect(a.usd).toBeCloseTo(0.014, 6);
    const partial = vi.fn().mockResolvedValue({
      data: {
        rows: [
          { row: 4, score: 2 },
          { row: 5, score: 7 },
        ],
      },
      calls: [{ usd: 0.001 }],
    });
    const b = await judgeDeckLook("j", pagesOf(1), "casual", partial);
    expect(b).toMatchObject({ ungraded: true, usd: 0.001 });
    const r = grade(input({ files: [jobFile("pptx")], lookJudged: { ...a, fileId: "job-pptx" } }), [
      exp,
    ]);
    expect(r.checks.find((c) => c.type === "deck_look_judge")).toMatchObject({
      pass: false,
      ungraded: true,
      usd: a.usd,
    });
    expect(r.checks.find((c) => c.type === "deck_look_judge")).not.toHaveProperty("scores");
    expect(turnOutcome(r.checks)).toBe("not_graded");
  });

  it("no renderer gives an ungraded verdict with the reason, and no model call", async () => {
    const call = vi.fn();
    const none = await lookVerdictFor(
      {} as Database,
      { id: "job-pptx", titles: withCover },
      "casual",
      undefined,
      call
    );
    expect(none).toMatchObject({
      ungraded: true,
      why: "there is no slide renderer on this server",
    });
    drawn(0, {
      available: false,
      pngs: [],
      message: "Preview unavailable: there is no slide renderer on this server.",
    });
    const off = await lookVerdictFor(
      {} as Database,
      { id: "job-pptx", titles: withCover },
      "casual",
      deps,
      call
    );
    expect(off).toMatchObject({ ungraded: true, why: "there is no slide renderer on this server" });
    expect(call).not.toHaveBeenCalled();
    const r = grade(input({ files: [jobFile("pptx")], lookJudged: off }), [exp]);
    const row = r.checks.find((c) => c.type === "deck_look_judge")!;
    expect(row).toMatchObject({ pass: false, ungraded: true });
    expect(row.detail).toContain("there is no slide renderer");
  });

  it("leaves the cover out (unless the plan has none) and numbers pages from the deck's own", async () => {
    const call = vi.fn().mockResolvedValue(rows(2));
    drawn(4);
    const v = await lookVerdictFor(
      {} as Database,
      { id: "job-pptx", titles: withCover },
      "casual",
      deps,
      call
    );
    expect(v.pages).toBe(3);
    expect(
      String(
        (call.mock.calls[0]![0] as { messages: { content: { text?: string }[] }[] }).messages[1]!
          .content[0]!.text
      )
    ).toContain("Pages 2, 3, 4");
    const call2 = vi.fn().mockResolvedValue(rows(2));
    const w = await lookVerdictFor(
      {} as Database,
      { id: "job-pptx", titles: noCover },
      "casual",
      deps,
      call2
    );
    expect(w.pages).toBe(4);
  });

  it("stores the scores and the spend on the check row; a min above a score fails it", async () => {
    drawn(3);
    const call = vi.fn().mockResolvedValue(rows(1, 3));
    const files = [jobFile("pptx", { titles: withCover })];
    const extras = await extrasFor(
      {} as Database,
      { runId: "r", roundId: "q", input: input({ files }), renders: deps },
      [exp],
      call
    );
    expect(extras.lookJudged).toMatchObject({ fileId: "job-pptx", pages: 2 });
    const r = grade(input({ files, ...extras }), [exp]);
    const row = r.checks.find((c) => c.type === "deck_look_judge")!;
    expect(row).toMatchObject({ pass: true });
    expect(row.usd).toBeCloseTo(0.01, 6);
    expect(row.scores).toHaveLength(4);
    expect(row.scores![0]).toMatchObject({ row: 4, score: 1, quote: "page 3" });
    expect(row.detail).toContain("row 6: 1/2");
    const strict = grade(input({ files, ...extras }), [
      { type: "deck_look_judge", min: { r4: 2, r7: 1 } },
    ]);
    const bad = strict.checks.find((c) => c.type === "deck_look_judge")!;
    expect(bad.pass).toBe(false);
    expect(bad.detail).toContain("row 4 scored 1, needs 2");
    expect(bad.detail).not.toContain("row 7 scored");
    expect(turnOutcome(strict.checks)).toBe("failed");
  });

  it("is ungraded, not failed, when there is no done deck or the judge did not run; calls nothing without the row", async () => {
    expect(grade(input(), [exp]).checks.find((c) => c.type === "deck_look_judge")).toMatchObject({
      ungraded: true,
      pass: false,
    });
    expect(
      grade(input({ files: [jobFile("pptx")] }), [exp]).checks.find(
        (c) => c.type === "deck_look_judge"
      )
    ).toMatchObject({
      ungraded: true,
    });
    const call = vi.fn();
    const out = await extrasFor(
      {} as Database,
      { runId: "r", roundId: "q", input: input({ files: [jobFile("pptx")] }) },
      [],
      call
    );
    expect(out).toEqual({});
    expect(call).not.toHaveBeenCalled();
  });
});
