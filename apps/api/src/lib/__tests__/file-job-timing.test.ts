/**
 * F1 timer: a file job's stage times, the medians of recent jobs of its kind, and the running line the card reads.
 */
import { describe, expect, it } from "vitest";
import { content, withContentScope } from "../../moe-content/store.js";
import { lookTimeMs } from "../../simpleslides/look.js";
import { changeBaseMs, changePerSlideMs, expectPerSlideMs } from "../../simpleslides/switch.js";
import {
  firstPace,
  markStage,
  paceOf,
  runningLine,
  scalesWithSlides,
  secondsLeft,
  sizeOf,
  stageEstimates,
  stalled,
  timeWords,
  timingKind,
  type FinishedTiming,
  type TimedJob,
} from "../file-job-timing.js";

const T0 = Date.parse("2026-11-18T10:00:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000);
const iso = (s: number) => at(s).toISOString();
const outline = (rows: number) =>
  JSON.stringify(Array.from({ length: rows }, (_, i) => ({ title: `Row ${i + 1}`, from: [] })));

const DECK_STEPS = [
  "Reading the sources",
  "Planning the slides",
  "Building the slides",
  "Finishing the slides",
];

/** A finished deck of `slides` slides whose four stages took `secs` seconds each. */
const finished = (slides: number, secs: number[]): FinishedTiming => {
  let t = 0;
  const stages = secs.map((s) => {
    const start = iso(t);
    t += s;
    return start;
  });
  return { stages, finishedAt: at(t), size: slides };
};

describe("stage starts", () => {
  it("marks each stage as it starts; a skipped stage starts with the next", () => {
    let s = markStage(undefined, 0, at(0));
    expect(s).toEqual([iso(0)]);
    s = markStage(s, 1, at(10));
    s = markStage(s, 3, at(40));
    expect(s).toEqual([iso(0), iso(10), iso(40), iso(40)]);
    // A stage already marked keeps its start.
    expect(markStage(s, 1, at(99))).toEqual(s);
  });

  it("a deck's size is its outline's rows and the cover; anything else counts as one", () => {
    expect(sizeOf({ outline: outline(5) })).toBe(6);
    expect(sizeOf({})).toBe(1);
    expect(sizeOf({ outline: "not json" })).toBe(1);
  });

  it("a deck change's size is the slides it writes: each changed or added, never one removed or moved", () => {
    const edit = (kinds: (string | undefined)[]) =>
      JSON.stringify({ fileId: "f", changes: kinds.map((kind, i) => ({ kind, slide: i + 1 })) });
    const deckEdit = (e: string) => ({ deck: "simpleslides", edit: e });
    // 8 Dec: 14 new slides and two changed; a removal is code's.
    expect(sizeOf(deckEdit(edit([...Array(14).fill("add"), "change", undefined, "remove"])))).toBe(
      16
    );
    expect(sizeOf(deckEdit(edit(["remove", "move"])))).toBe(1);
    expect(sizeOf(deckEdit(JSON.stringify({ fileId: "f", changes: [], title: "New" })))).toBe(1);
    expect(sizeOf(deckEdit("not json"))).toBe(1);
  });

  it("review-1415 B1: a change to a .pptx made the older way still counts as one, as on staging", () => {
    const edit = JSON.stringify({
      fileId: "f",
      changes: [{ slide: 1 }, { slide: 2 }, { kind: "add", after: 2 }],
    });
    expect(sizeOf({ edit })).toBe(1);
    expect(scalesWithSlides({ edit }, 0)).toBe(true);
  });

  it("the kind is the format, an HTML deck, a change", () => {
    expect(timingKind("pptx", { deck: "simpleslides" })).toEqual({
      format: "pptx",
      deck: true,
      edit: false,
    });
    expect(timingKind("pptx", { edit: "{}" })).toEqual({ format: "pptx", deck: false, edit: true });
  });
});

describe("the medians of recent jobs of the kind", () => {
  it("each stage's median time per slide, so a big deck is measured against its own size", () => {
    const est = stageEstimates(
      [
        finished(6, [12, 60, 120, 60]),
        finished(12, [24, 120, 240, 120]),
        finished(6, [6, 30, 300, 60]),
      ],
      4
    );
    // Per slide: read 2, 2, 1 → 2 s; plan 10, 10, 5 → 10 s; write 20, 20, 50 → 20 s; finish 10, 10, 10 → 10 s.
    expect(est).toEqual([2000, 10000, 20000, 10000]);
  });

  it("a deck change: only the writing step is per slide; reading, planning and checking keep their whole time", () => {
    const answers = { deck: "simpleslides", edit: "{}" };
    expect([0, 1, 2, 3, 4].map((i) => scalesWithSlides(answers, i))).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
    const est = stageEstimates(
      [
        finished(1, [8, 30, 40, 5, 90]),
        finished(2, [8, 30, 40, 5, 90]),
        finished(4, [8, 30, 40, 5, 90]),
      ],
      5,
      (i) => scalesWithSlides(answers, i)
    );
    // Writing 40, 20, 10 s a slide → 20 s; every other step its whole time.
    expect(est).toEqual([8000, 30000, 20000, 5000, 90000]);
  });

  it("needs three finished jobs; fewer, and the card keeps the whole-job estimate", () => {
    expect(stageEstimates([finished(6, [10, 10, 10, 10]), finished(6, [10, 10, 10, 10])], 4)).toBe(
      null
    );
    expect(stageEstimates([], 4)).toBe(null);
  });

  it("a stage a job never reached took it no time; a job with broken times is left out", () => {
    const est = stageEstimates(
      [
        { stages: [iso(0), iso(30)], finishedAt: at(60), size: 1 },
        { stages: [iso(0), iso(30)], finishedAt: at(60), size: 1 },
        { stages: [iso(0), iso(30)], finishedAt: at(60), size: 1 },
        { stages: ["yesterday"], finishedAt: at(60), size: 1 },
      ],
      3
    );
    expect(est).toEqual([30000, 30000, 0]);
  });
});

/** A running deck of 6 slides (5 rows and the cover) at stage `stepIndex`, which started `inStage` seconds ago. */
const deck = (over: Partial<TimedJob["detail"]> = {}, stepIndex = 0, startedAgo = 0): TimedJob => ({
  format: "pptx",
  stepIndex,
  createdAt: at(-600),
  detail: {
    steps: DECK_STEPS,
    answers: { deck: "simpleslides", outline: outline(5), expectMs: "240000" },
    stages: markStage(undefined, stepIndex, at(-startedAgo)),
    ...over,
  },
});
/** Per slide: read 2 s, plan 10 s, write 20 s, finish 10 s; a 6-slide deck: 12, 60, 120, 60 s. */
const EST = [2000, 10000, 20000, 10000];

describe("how long a running job has left", () => {
  it("from the medians: the rest of this stage plus the stages after it, scaled to the deck's slides", () => {
    expect(secondsLeft(deck({ stageEstimates: EST }, 1, 20), at(0))).toBe(40 + 120 + 60);
    expect(secondsLeft(deck({ stageEstimates: EST }, 3, 10), at(0))).toBe(50);
  });

  it("review-1415 M1: a 14-slide change over a history of 1-slide edits: about 11 min left at its start, not 38", () => {
    // The review's history (sim.ts): four one- and two-slide edits, each step's whole time.
    const history = [
      finished(1, [8, 30, 40, 5, 90]),
      finished(2, [8, 35, 50, 5, 100]),
      finished(1, [7, 25, 35, 4, 80]),
      finished(1, [9, 30, 45, 5, 95]),
    ];
    const answers = {
      deck: "simpleslides",
      edit: JSON.stringify({
        fileId: "f",
        changes: Array.from({ length: 14 }, (_, i) => ({ kind: "add", after: 11 + i })),
      }),
    };
    const est = stageEstimates(history, 5, (i) => scalesWithSlides(answers, i))!;
    const job: TimedJob = {
      format: "pptx",
      stepIndex: 0,
      createdAt: at(0),
      detail: {
        steps: ["Reading", "Planning", "Writing", "Checking the figures", "Looking"],
        answers,
        stages: [iso(0)],
        stageEstimates: est,
        movedAt: iso(0),
      },
    };
    // 8 + 30 + 37.5 × 14 + 5 + 92.5 s: only the writing grows with the slides (it was 2,300 s, every step × 14).
    expect(secondsLeft(job, at(0))).toBe(672.5);
    expect(secondsLeft(job, at(0))!).toBeLessThanOrEqual(11.5 * 60);
  });

  it("a stage near its end still has a little left; a deck past its usual time but still moving has none, never null", () => {
    // Finishing took 60 s on the medians: at 70 s it is not yet past (60 × 1.25 + 20 = 95 s).
    expect(secondsLeft(deck({ stageEstimates: EST }, 3, 70), at(0))).toBe(20);
    // deck-progress: past its usual time is not "taking longer" for a deck that is not stalled (6 min quiet here).
    expect(secondsLeft(deck({ stageEstimates: EST }, 3, 96), at(0))).toBe(0);
    expect(secondsLeft(deck({ stageEstimates: EST }, 2, 200), at(0))).toBe(60);
  });

  it("without medians, an HTML deck keeps its own expected time; past it, still moving, nothing left", () => {
    const fresh = deck({}, 1, 0);
    expect(secondsLeft({ ...fresh, createdAt: at(-40) }, at(0))).toBe(200);
    expect(secondsLeft({ ...fresh, createdAt: at(-400) }, at(0))).toBe(0);
  });

  it("without medians, another file reads its steps once a fair way in, else its format's usual time", () => {
    const docx: TimedJob = {
      format: "docx",
      stepIndex: 0,
      createdAt: at(-10),
      detail: { steps: ["Reading the simpledoc", "Writing the DOCX file"], answers: {} },
    };
    expect(secondsLeft(docx, at(0))).toBe(35);
    expect(secondsLeft({ ...docx, createdAt: at(-600) }, at(0))).toBe(null);
    expect(secondsLeft({ ...docx, stepIndex: 1, createdAt: at(-60) }, at(0))).toBe(60);
  });
});

describe("the running line the card reads", () => {
  it("names the job's own step, with a deck's count, and the time left then", () => {
    const job = deck(
      { stageEstimates: EST, progress: { done: 3, total: 5, label: "3 of 5 slides" } },
      2,
      60
    );
    const line = runningLine(job, at(0));
    // deck-progress: a deck's stage is worded from what it reports (3 of 5 done, the cover counted: the 4th is next).
    expect(line.stage).toBe("Writing slide 4 of 5");
    expect(line.leftSeconds).toBe(60 + 60);
    expect(line.at).toBe(iso(0));
    expect(line.words).toEqual({
      under: "under a minute left",
      one: "about a minute left",
      many: "about {{n}} min left",
      hours: "more than an hour left",
      over: "Taking longer than usual · {{stage}}",
      over_plain: "Taking longer than usual",
    });
  });

  it("a workbook's count is its maker's rounds, so its line is the step alone", () => {
    const xlsx: TimedJob = {
      format: "xlsx",
      stepIndex: 1,
      createdAt: at(-30),
      detail: {
        steps: ["Reading the material", "Writing the file"],
        answers: {},
        progress: { done: 1, total: 4, label: "Round 2 · 34 s" },
      },
    };
    expect(runningLine(xlsx, at(0)).stage).toBe("Writing the file");
  });

  it("a deck quiet for a real while carries no time (null), so the card says it is taking longer", () => {
    expect(runningLine(deck({ stageEstimates: EST }, 3, 500), at(0)).leftSeconds).toBe(null);
  });

  it("its words are the Bench's (copy:jobs.RUNNING_LINE)", () => {
    expect(content.get("copy:jobs.RUNNING_LINE")).toMatchObject({
      count: "{{done}} of {{total}}",
      over: "Taking longer than usual · {{stage}}",
      over_plain: "Taking longer than usual",
    });
  });

  it("a table published before over_plain existed keeps its rows and takes the default over_plain", () => {
    const published = {
      count: "{{done}} of {{total}}",
      under: "under a minute",
      one: "a minute",
      many: "{{n}} min",
      hours: "over an hour",
      over: "Slower than usual: {{stage}}",
    };
    const words = withContentScope(
      {
        snap: {
          version: 1,
          values: new Map([["copy:jobs.RUNNING_LINE", published]]),
          hashes: new Map(),
        },
        drafts: null,
        draftOf: null,
      },
      () => timeWords()
    );
    expect(words).toEqual({
      under: "under a minute",
      one: "a minute",
      many: "{{n}} min",
      hours: "over an hour",
      over: "Slower than usual: {{stage}}",
      over_plain: "Taking longer than usual",
    });
  });
});

describe("deck-progress: a deck's stage in words, from what its job reports", () => {
  const stage = (over: Partial<TimedJob["detail"]>, stepIndex: number) =>
    runningLine(deck(over, stepIndex, 10), at(0)).stage;
  const change = (adds: number) => ({
    answers: { deck: "simpleslides", edit: "{}" },
    editing: { adds },
  });

  it("reading keeps the job's own step; planning counts the slides the card agreed", () => {
    expect(stage({}, 0)).toBe("Reading the sources");
    expect(stage({}, 1)).toBe("Planning 6 slides");
    // A long deck's openers count, as the card's count does (deckSlides, set at Start).
    expect(stage({ deckSlides: 24 }, 1)).toBe("Planning 24 slides");
  });

  it("a change writes all its slides at once: how many, then how many are done", () => {
    expect(stage({ ...change(14), progress: { done: 0, total: 16 } }, 2)).toBe("Writing 16 slides");
    expect(stage({ ...change(14), progress: { done: 3, total: 16 } }, 2)).toBe(
      "Writing 16 slides · 3 done"
    );
  });

  it("a change plans its new slides, else its changes", () => {
    expect(stage(change(14), 1)).toBe("Planning 14 new slides");
    expect(stage(change(1), 1)).toBe("Planning the new slide");
    expect(stage(change(0), 1)).toBe("Planning the changes");
  });

  it("writing says the slide being written of all of them; checking says what it is doing; then Saving", () => {
    expect(stage({}, 2)).toBe("Writing the slides");
    expect(stage({ progress: { done: 11, total: 24 } }, 2)).toBe("Writing slide 12 of 24");
    expect(stage({ progress: { done: 24, total: 24 } }, 2)).toBe("Writing slide 24 of 24");
    expect(stage({}, 3)).toBe("Checking the slides");
    // A change's fifth step (the look) is checking too.
    expect(stage({ doing: "improving 3 slides" }, 4)).toBe(
      "Checking the slides · improving 3 slides"
    );
    expect(stage({ saving: true, progress: { done: 3, total: 6 } }, 3)).toBe("Saving");
  });

  it("a file that is not a deck keeps its step's own name", () => {
    const docx: TimedJob = {
      format: "docx",
      stepIndex: 1,
      createdAt: at(-30),
      detail: { steps: ["Reading the simpledoc", "Writing the DOCX file"], answers: {} },
    };
    expect(runningLine(docx, at(0)).stage).toBe("Writing the DOCX file");
  });
});

describe("deck-progress: taking longer than usual is a stall, never the clock", () => {
  /** A deck at `stepIndex` since `startedAgo` s, whose last report was `quiet` s ago. */
  const quietDeck = (
    stepIndex: number,
    startedAgo: number,
    quiet: number,
    over: Partial<TimedJob["detail"]> = {}
  ) => deck({ movedAt: iso(-quiet), ...over }, stepIndex, startedAgo);

  it("8 Dec: a 14-slide change far past one-slide medians, still writing a slide a minute, is never over", () => {
    const job = quietDeck(2, 300, 50, {
      answers: { deck: "simpleslides", edit: "{}" },
      editing: { adds: 14 },
      stageEstimates: [5000, 5000, 30000, 10000, 60000],
      progress: { done: 9, total: 14 },
    });
    const line = runningLine(job, at(0));
    expect(line.leftSeconds).not.toBe(null);
    // A change writes its slides at once: how many are done.
    expect(line.stage).toBe("Writing 14 slides · 9 done");
  });

  it("while counting slides: over once no slide has been written for 4 minutes", () => {
    const counting = { progress: { done: 3, total: 10 } };
    expect(stalled(quietDeck(2, 600, 240, counting), at(0))).toBe(false);
    expect(stalled(quietDeck(2, 600, 241, counting), at(0))).toBe(true);
    expect(secondsLeft(quietDeck(2, 600, 241, counting), at(0))).toBe(null);
  });

  it("a step with no count: 6 minutes; reading or planning, longer when the step usually takes longer", () => {
    expect(stalled(quietDeck(3, 400, 359), at(0))).toBe(false);
    expect(stalled(quietDeck(3, 400, 361), at(0))).toBe(true);
    // Planning 6 slides usually takes 360 s here: 360 × 1.25 + 20 = 470 s.
    const slow = { stageEstimates: [2000, 60000, 20000, 60000] };
    expect(stalled(quietDeck(1, 500, 460, slow), at(0))).toBe(false);
    expect(stalled(quietDeck(1, 500, 471, slow), at(0))).toBe(true);
    // Checking has its own time whatever the deck's size: never stretched by medians scaled to the slides.
    expect(stalled(quietDeck(3, 500, 361, slow), at(0))).toBe(true);
  });

  it("the last report is the latest of the step's start and its last word, and the job's own start", () => {
    // No movedAt (a job started before this): the step's start stands for it.
    expect(stalled(deck({}, 3, 300), at(0))).toBe(false);
    expect(stalled(deck({}, 3, 400), at(0))).toBe(true);
    // A word said since the step started moves it on.
    expect(stalled(deck({ movedAt: iso(-10) }, 3, 400), at(0))).toBe(false);
  });

  it("saving is over after 4 quiet minutes", () => {
    expect(stalled(quietDeck(4, 300, 200, { saving: true }), at(0))).toBe(false);
    expect(stalled(quietDeck(4, 300, 250, { saving: true }), at(0))).toBe(true);
  });

  it("a file that is not a deck still goes over on its usual time", () => {
    const docx: TimedJob = {
      format: "docx",
      stepIndex: 0,
      createdAt: at(-600),
      detail: {
        steps: ["Reading the simpledoc", "Writing the DOCX file"],
        answers: {},
        movedAt: iso(-1),
      },
    };
    expect(secondsLeft(docx, at(0))).toBe(null);
  });
});

describe("deck-progress: a deck's pace before it starts", () => {
  /** A finished job of `size` slides that took `secs` seconds in all. */
  const took = (size: number, secs: number): FinishedTiming => ({
    stages: [iso(0), iso(10)],
    finishedAt: at(secs),
    size,
  });

  /** The setting's time a slide (setting:slides.expect_per_slide_ms, 30 s). */
  const SETTING = 30;
  /** What the card says for `n` slides (card-words paceLine's arithmetic): [low, high] whole minutes. */
  const minutes = (h: FinishedTiming[], n: number): [number, number] => {
    const p = paceOf(h, SETTING)!;
    const secs = p.baseSeconds + p.perSlideSeconds * n;
    const lo = Math.max(1, Math.round((secs * p.low) / 60));
    return [lo, Math.max(lo + 1, Math.round((secs * p.high) / 60))];
  };

  it("a line through recent jobs: a base every deck has, and a time a slide", () => {
    // 120 s + 20 s a slide, exactly.
    const pace = paceOf([took(5, 220), took(10, 320), took(25, 620), took(15, 420)], SETTING);
    expect(pace).toEqual({ baseSeconds: 120, perSlideSeconds: 20, low: 0.85, high: 1.15 });
  });

  it("the band is the middle half of what the jobs took against the line, at least 15% either side", () => {
    const pace = paceOf(
      [took(10, 200), took(10, 300), took(10, 400), took(10, 500), took(10, 600)],
      SETTING
    )!;
    // One size: the median time (400 s) at 10 slides, the setting's 30 s a slide; the jobs took 0.5 to 1.5 of it.
    expect(pace).toEqual({ baseSeconds: 100, perSlideSeconds: 30, low: 0.75, high: 1.25 });
  });

  it("never a base below 0; a line that falls with size takes the median time and the setting's time a slide", () => {
    const steep = paceOf([took(2, 10), took(10, 290), took(20, 610)], SETTING)!;
    expect(steep.baseSeconds).toBe(0);
    expect(steep.perSlideSeconds).toBeGreaterThan(29);
    // Bigger decks that took less: 450 s at 10 slides, then 30 s a slide.
    const falling = paceOf([took(8, 500), took(10, 450), took(12, 400)], SETTING)!;
    expect(falling).toMatchObject({ baseSeconds: 150, perSlideSeconds: 30 });
  });

  it("a job far slower a slide than the rest is left out; the time a slide is at most 4 times the setting's", () => {
    // 2,400 s for one slide: 16 times the others' median a slide.
    expect(paceOf([took(1, 150), took(1, 140), took(1, 2400), took(1, 160)], SETTING)).toEqual(
      paceOf([took(1, 150), took(1, 140), took(1, 160)], SETTING)
    );
    const slow = paceOf([took(2, 400), took(4, 1400), took(6, 2400)], 10)!;
    expect(slow.perSlideSeconds).toBe(40);
  });

  describe("review-1415 M2: every row of the review's table lands in a sane band", () => {
    const smalls = [took(1, 150), took(2, 170), took(1, 140)];
    const mixed = [
      ...smalls,
      took(14, 366),
      took(5, 220),
      took(3, 200),
      took(1, 130),
      took(2, 160),
    ];
    it.each([
      ["3 one- and two-slide edits, 140-170 s", smalls, 14, [7, 9]],
      ["the same and one 14-slide change at 366 s", [...smalls, took(14, 366)], 14, [5, 7]],
      ["8 mixed changes", mixed, 25, [9, 12]],
      [
        "new decks of 8-25 slides, 380-700 s",
        [took(11, 400), took(25, 700), took(15, 500), took(20, 620), took(8, 380)],
        25,
        [10, 13],
      ],
      // Was "About 53-72 minutes".
      [
        "all the same size: 3 one-slide edits",
        [took(1, 150), took(1, 170), took(1, 140)],
        25,
        [12, 17],
      ],
      // Was "About 14-33 minutes".
      [
        "8 jobs, one 1-slide job that took 40 min",
        mixed.map((j, i) => (i === 6 ? took(1, 2400) : j)),
        14,
        [5, 7],
      ],
      // Was "About 18-41 minutes".
      [
        "8 jobs, one 14-slide job that took 40 min",
        mixed.map((j, i) => (i === 3 ? took(14, 2400) : j)),
        14,
        [8, 10],
      ],
    ] as const)("%s", (_, history, n, band) => {
      const [lo, hi] = minutes([...history], n);
      expect([lo, hi]).toEqual(band);
      // Sane: a few minutes a deck, never an hour (the 8 Dec 14-slide change took 6 min).
      expect(hi).toBeLessThanOrEqual(20);
      expect(lo).toBeGreaterThanOrEqual(3);
    });
  });

  it("needs three finished jobs with good times", () => {
    expect(paceOf([took(5, 200), took(6, 240)], SETTING)).toBe(null);
    expect(
      paceOf(
        [took(5, 200), took(6, 240), { stages: ["yesterday"], finishedAt: at(60), size: 4 }],
        SETTING
      )
    ).toBe(null);
  });
});

describe("prelive-2: a deck's pace before three of its kind have finished", () => {
  const settings = () => ({
    lookMs: lookTimeMs(),
    perSlideMs: expectPerSlideMs(),
    changeBaseMs: changeBaseMs(),
    changePerSlideMs: changePerSlideMs(),
  });
  /** What the card says for `n` slides (card-words paceLine's arithmetic): [low, high] whole minutes. */
  const minutes = (edit: boolean, n: number): [number, number] => {
    const p = firstPace(edit, settings());
    const secs = p.baseSeconds + p.perSlideSeconds * n;
    const lo = Math.max(1, Math.round((secs * p.low) / 60));
    return [lo, Math.max(lo + 1, Math.round((secs * p.high) / 60))];
  };

  it("a change takes its own base and time a slide, never a new deck's finishing time", () => {
    expect(firstPace(true, settings())).toEqual({
      baseSeconds: 25,
      perSlideSeconds: 15,
      low: 0.8,
      high: 1.3,
    });
    // 8 Dec walk: "About 5-8 minutes to change 1 slide"; a 1-slide change on $ takes about 20-30 s.
    expect(minutes(true, 1)).toEqual([1, 2]);
    expect(minutes(true, 2)).toEqual([1, 2]);
    expect(minutes(true, 14)).toEqual([3, 5]);
  });

  it("a new deck's first pace is unchanged: the look's own time and the writing's time a slide", () => {
    expect(firstPace(false, settings())).toEqual({
      baseSeconds: Math.round(lookTimeMs() / 1000),
      perSlideSeconds: Math.round(expectPerSlideMs() / 1000),
      low: 0.8,
      high: 1.3,
    });
    expect(firstPace(false, settings())).toEqual({
      baseSeconds: 360,
      perSlideSeconds: 30,
      low: 0.8,
      high: 1.3,
    });
    // The 8 Dec walk's new deck: "7-12 minutes for 6 slides".
    expect(minutes(false, 6)).toEqual([7, 12]);
  });

  it("each kind reads only its own settings", () => {
    const base = settings();
    const changed = { ...base, changeBaseMs: 60_000, changePerSlideMs: 20_000 };
    expect(firstPace(false, changed)).toEqual(firstPace(false, base));
    expect(firstPace(true, changed)).toMatchObject({ baseSeconds: 60, perSlideSeconds: 20 });
    const slower = { ...base, lookMs: 600_000, perSlideMs: 45_000 };
    expect(firstPace(true, slower)).toEqual(firstPace(true, base));
  });
});
