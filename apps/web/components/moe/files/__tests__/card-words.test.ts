import { describe, expect, it } from "vitest";
import type { FileJob } from "@simplesurface/shared";
import {
  buildingLine,
  capLine,
  costNotice,
  countsLine,
  endedWhy,
  expectedDoneAt,
  paceLine,
  staleLine,
  stoppedText,
  timeLeftWords,
  type DoneAt,
} from "../card-words";
import { cardOwners, isDuplicateCard, offerDrawnAt } from "../one-card";

const NOW = Date.parse("2026-10-19T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

/** The words the server sends with a running line (copy:jobs.RUNNING_LINE's defaults). */
const WORDS: NonNullable<FileJob["running"]>["words"] = {
  under: "under a minute left",
  one: "about a minute left",
  many: "about {{n}} min left",
  hours: "more than an hour left",
  over: "Taking longer than usual · {{stage}}",
  over_plain: "Taking longer than usual",
};

/** A running job as the server reads it at `atMs`: its stage and the time left then (null: past the usual time). */
const running = (stage: string, leftSeconds: number | null, atMs = NOW, over = {}) => ({
  format: "pptx" as const,
  steps: [
    "Reading the sources",
    "Planning the slides",
    "Building the slides",
    "Finishing the slides",
  ],
  stepIndex: 2,
  running: { stage, leftSeconds, at: iso(atMs), words: WORDS },
  ...over,
});

describe("the running line (F1 timer)", () => {
  it("says the stage first, then the time left in the job's words", () => {
    expect(buildingLine(running("Reading the sources", 150), NOW)).toBe(
      "Reading the sources · about 3 min left"
    );
    expect(buildingLine(running("Building the slides · 3 of 6", 70), NOW)).toBe(
      "Building the slides · 3 of 6 · about a minute left"
    );
    expect(buildingLine(running("Finishing the slides", 20), NOW)).toBe(
      "Finishing the slides · under a minute left"
    );
  });

  it("words the time in rounded plain terms, from the job's words", () => {
    expect(timeLeftWords(20, WORDS)).toBe("under a minute left");
    expect(timeLeftWords(60, WORDS)).toBe("about a minute left");
    expect(timeLeftWords(240, WORDS)).toBe("about 4 min left");
    expect(timeLeftWords(4000, WORDS)).toBe("more than an hour left");
    expect(timeLeftWords(240, { ...WORDS, many: "noch {{n}} Min." })).toBe("noch 4 Min.");
  });

  it("past the usual time it says so with the stage, never a time counting up", () => {
    const line = buildingLine(running("Finishing the slides", null), NOW);
    expect(line).toBe("Taking longer than usual · finishing the slides");
    expect(line).not.toMatch(/working|\d+ min/);
  });

  it("a change to slides made earlier names what it changes", () => {
    const job = running("Building the slides", 100, NOW, {
      editing: { fileId: "f1", slides: [2, 7], title: false },
    });
    expect(buildingLine(job, NOW)).toBe("Changing slides 2 and 7 · about 2 min left");
  });

  it("a job read with no running line names its step alone", () => {
    expect(
      buildingLine(
        { format: "docx", steps: ["Reading the simpledoc", "Writing"], stepIndex: 0 },
        NOW
      )
    ).toBe("Reading the simpledoc");
  });
});

/** A simpleslides deck's running job (deck-progress: "over" is the server's stall verdict). */
const DECK = { deck: "simpleslides" as const };

describe("the time left never rises, and never counts up", () => {
  /** Plays a job through successive reads, as the card does: each read sees the last one's answer. */
  const play = (reads: Array<{ t: number; stage: string; left: number | null }>) => {
    let doneAt: DoneAt | undefined;
    return reads.map(({ t, stage, left }) => {
      const now = NOW + t * 1000;
      const job = running(stage, left, now, DECK);
      doneAt = expectedDoneAt(job, doneAt);
      return {
        line: buildingLine(job, now, doneAt),
        left: doneAt === "over" ? 0 : ((doneAt as number) - now) / 1000,
      };
    });
  };

  it("counts down on a job that goes to plan", () => {
    const out = play([
      { t: 0, stage: "Reading the sources", left: 300 },
      { t: 30, stage: "Planning the slides", left: 260 },
      { t: 120, stage: "Building the slides · 2 of 6", left: 180 },
      { t: 240, stage: "Finishing the slides", left: 30 },
    ]);
    expect(out[0]!.line).toBe("Reading the sources · about 5 min left");
    for (let i = 1; i < out.length; i++) expect(out[i]!.left).toBeLessThanOrEqual(out[i - 1]!.left);
    expect(out.at(-1)!.line).toBe("Finishing the slides · under a minute left");
  });

  it("holds the earlier time when a later read's estimate would climb", () => {
    const out = play([
      { t: 0, stage: "Planning the slides", left: 120 },
      { t: 30, stage: "Building the slides · 1 of 6", left: 400 },
    ]);
    expect(out[1]!.left).toBe(90);
    expect(out[1]!.line).toBe("Building the slides · 1 of 6 · about 2 min left");
  });

  it("taking longer only while the server says the job has stalled; moving again, the stage and its time", () => {
    const out = play([
      { t: 0, stage: "Writing slide 5 of 6", left: 60 },
      { t: 200, stage: "Writing slide 5 of 6", left: null },
      { t: 260, stage: "Checking the slides", left: 120 },
    ]);
    expect(out[0]!.line).toMatch(/left$/);
    expect(out[1]!.line).toBe("Taking longer than usual · writing slide 5 of 6");
    // deck-progress (8 Dec): before, once over it stayed over while the deck went on to finish. It stalled past the
    // time it expected (no time shown then), so moving again it names its stage alone (review-1415 m4: never more
    // time than it showed before the stall).
    expect(out[2]!.line).toBe("Checking the slides");
    for (const o of out) expect(o.line).not.toMatch(/working/);
  });

  it("a card whose expected moment has passed between reads names the stage alone: past the time is not a stall", () => {
    const job = running("Checking the slides", 30, NOW, DECK);
    expect(buildingLine(job, NOW + 90_000)).toBe("Checking the slides");
    // The server's 0: past its usual time, still moving.
    expect(buildingLine(running("Saving", 0, NOW, DECK), NOW)).toBe("Saving");
  });

  it("review-1415 m4: after a stall clears, a deck's time left is never more than it showed before the stall", () => {
    const out = play([
      { t: 0, stage: "Writing slide 5 of 6", left: 300 },
      { t: 60, stage: "Writing slide 5 of 6", left: 240 },
      { t: 120, stage: "Writing slide 5 of 6", left: null },
      // Moving again: the server's fresh estimate (10 min) is more than the 3 min left when it stalled.
      { t: 420, stage: "Checking the slides", left: 600 },
      { t: 480, stage: "Checking the slides", left: 60 },
    ]);
    expect(out[1]!.line).toBe("Writing slide 5 of 6 · about 4 min left");
    expect(out[2]!.line).toBe("Taking longer than usual · writing slide 5 of 6");
    expect(out[3]!.line).toBe("Checking the slides · about 3 min left");
    expect(out[4]!.line).toBe("Checking the slides · about a minute left");
  });

  it("a file that is not a deck: past its usual time it says so, and stays so", () => {
    const docx = (stage: string, left: number | null, at: number) => ({
      format: "docx" as const,
      steps: ["Reading the simpledoc", "Writing the DOCX file"],
      stepIndex: 0,
      running: { stage, leftSeconds: left, at: iso(at), words: WORDS },
    });
    let doneAt = expectedDoneAt(docx("Reading the simpledoc", null, NOW));
    expect(doneAt).toBe("over");
    const later = docx("Writing the DOCX file", 210, NOW + 10_000);
    doneAt = expectedDoneAt(later, doneAt);
    expect(buildingLine(later, NOW + 10_000, doneAt)).toBe(
      "Taking longer than usual · writing the DOCX file"
    );
    // Its own countdown run out between reads: past its usual time.
    expect(buildingLine(docx("Writing the DOCX file", 30, NOW), NOW + 90_000)).toBe(
      "Taking longer than usual · writing the DOCX file"
    );
  });

  it("a change to a deck shows the server's stage, never only what it changes", () => {
    const job = running("Writing slide 3 of 14", 300, NOW, {
      deck: "simpleslides" as const,
      editing: { fileId: "f1", slides: [], title: false, adds: 14 },
    });
    expect(buildingLine(job, NOW)).toBe("Writing slide 3 of 14 · about 5 min left");
  });
});

describe("deck-progress: about how long, before Start", () => {
  const pace = { baseSeconds: 120, perSlideSeconds: 20, low: 0.85, high: 1.15 };

  it("a new deck: a range in whole minutes for its slides", () => {
    // 120 + 20 × 24 = 600 s: 8.5 to 11.5 minutes.
    expect(paceLine(pace, { slides: 24 })).toBe("About 9-12 minutes for 24 slides.");
  });

  it("a change: its new slides, its changed slides, or both", () => {
    // 120 + 20 × 14 = 400 s.
    expect(paceLine(pace, { adds: 14, changed: 0 })).toBe("About 6-8 minutes for 14 new slides.");
    expect(paceLine(pace, { adds: 1, changed: 0 })).toBe("About 2-3 minutes for 1 new slide.");
    expect(paceLine(pace, { adds: 0, changed: 2 })).toBe("About 2-3 minutes to change 2 slides.");
    expect(paceLine(pace, { adds: 2, changed: 1 })).toBe(
      "About 3-4 minutes for 2 new and 1 changed slide."
    );
  });

  it("never one exact minute, never under a minute; nothing to write, no line", () => {
    expect(paceLine({ ...pace, baseSeconds: 0, perSlideSeconds: 1 }, { slides: 2 })).toBe(
      "About 1-2 minutes for 2 slides."
    );
    expect(paceLine(pace, { adds: 0, changed: 0 })).toBeNull();
    expect(paceLine(pace, { slides: Number.NaN })).toBeNull();
  });
});

describe("the done card's facts", () => {
  it('says what the build cost once it has ended: "38¢", or "38¢ · not charged" on an unmetered account', () => {
    for (const status of ["done", "stopped", "failed"] as const) {
      expect(costNotice({ status, chargedUsd: 0.38, costUsd: 0.38, charged: true })).toEqual({
        kind: "cost",
        text: "38¢",
      });
      expect(costNotice({ status, chargedUsd: 0, costUsd: 0.38, charged: false })).toEqual({
        kind: "cost",
        text: "38¢ · not charged",
      });
    }
    // Never while it runs: the amount would only grow.
    expect(
      costNotice({ status: "running", chargedUsd: 0, costUsd: 0.38, charged: false })
    ).toBeNull();
    // A job that cost nothing says nothing (no "0¢").
    expect(costNotice({ status: "failed", chargedUsd: 0, costUsd: 0, charged: false })).toBeNull();
    // A job that ended before its cost was kept says what it charged.
    expect(costNotice({ status: "done", chargedUsd: 0.42 })).toEqual({ kind: "cost", text: "42¢" });
    expect(costNotice({ status: "done", chargedUsd: 0 })).toBeNull();
  });

  it("a charge that could not be written is still named, and a failure is not worded as a Stop", () => {
    expect(
      costNotice({ status: "stopped", chargedUsd: 0, settlementFailed: true, owedUsd: 0.048 })
    ).toEqual({ kind: "unrecorded", usd: 0.048 });
    expect(costNotice({ status: "stopped", chargedUsd: 0, settlementFailed: true })).toBeNull();
    // review-1415 B2: a file that is not a deck keeps its note, as on staging; a deck says who stopped it.
    expect(endedWhy("stopped", "Stopped while reading the sources.")).toBe(
      "Stopped while reading the sources."
    );
    expect(endedWhy("stopped", "Stopped while reading the sources.", true)).toBe(
      "You stopped it while reading the sources."
    );
    expect(endedWhy("failed", "Stopped while reading the sources.")).toBe(
      "It failed while reading the sources."
    );
  });

  it("a Stop says who stopped it; no price on work that was not charged; a charge that didn't save is named", () => {
    const base = { status: "stopped" as const, chargedUsd: 0 };
    expect(stoppedText(base)).toBe("You stopped it. Nothing was charged.");
    expect(stoppedText({ ...base, costUsd: 1.53, charged: false })).toBe(
      "You stopped it. Nothing was charged."
    );
    expect(stoppedText({ ...base, chargedUsd: 0.05, costUsd: 0.05, charged: true })).toBe(
      "You stopped it. 5¢ was charged."
    );
    // Before its cost was kept: what it charged.
    expect(stoppedText({ ...base, chargedUsd: 0.42 })).toBe("You stopped it. 42¢ was charged.");
    expect(stoppedText({ ...base, settlementFailed: true, owedUsd: 0.048 })).toBe(
      "You stopped it. The charge didn't save. It cost 5¢."
    );
    expect(stoppedText({ ...base, settlementFailed: true })).toBe("You stopped it.");
  });

  it('a deck short of the ask says "8 agreed · 5 made"; one as asked, or with no ask, says no count', () => {
    expect(countsLine({ counts: { asked: 8, made: 5 } })).toBe("8 agreed · 5 made");
    expect(countsLine({ counts: { asked: 8, made: 8 } })).toBeNull();
    expect(countsLine({})).toBeNull();
  });

  it("a file made before the latest simpledoc edit says it is older than the simpledoc; a current one says nothing", () => {
    expect(staleLine({ reportChangedSince: true })).toBe("older than the simpledoc");
    expect(staleLine({ reportChangedSince: false })).toBeNull();
  });
});

describe("one card per job", () => {
  const jobOfOffer = (id: string) => (id === "of1" ? "job1" : null);

  it("the offer's message owns the card; the saved file_job message draws nothing", () => {
    const messages = [{ fileOfferIds: ["of1"] }, {}, { fileJobId: "job1" }];
    const owners = cardOwners(messages, jobOfOffer);
    expect(owners.get("job1")).toBe(0);
    expect(isDuplicateCard(messages[0]!, 0, owners, jobOfOffer)).toBe(false);
    expect(isDuplicateCard(messages[2]!, 2, owners, jobOfOffer)).toBe(true);
  });

  it("with no offer behind it, a job message draws its own card", () => {
    const messages = [{ fileJobId: "job2" }];
    const owners = cardOwners(messages, jobOfOffer);
    expect(isDuplicateCard(messages[0]!, 0, owners, jobOfOffer)).toBe(false);
  });

  it("an offer not started yet owns no card", () => {
    const messages = [{ fileOfferIds: ["of9"] }];
    expect(cardOwners(messages, jobOfOffer).size).toBe(0);
  });
});

describe("where an offer's card is drawn", () => {
  const none = () => false;

  it("only answers at or after the last one holding a card draw theirs, as before", () => {
    const at = offerDrawnAt([{ fileOfferIds: ["A"] }, {}, { fileOfferIds: ["B"] }, {}], none);
    expect(at.get("A")).toBeUndefined();
    expect(at.get("B")).toBe(2);
  });

  it("review of #1310: a deck card kept apart is drawn under its own older answer, so a pointer to it is a link", () => {
    // Deck A's card, then deck B's under a newer answer, then Moe points back to A's card.
    const messages = [{ fileOfferIds: ["A"] }, { fileOfferIds: ["B"] }, {}];
    const at = offerDrawnAt(messages, (id) => id === "A");
    expect(at.get("A")).toBe(0);
    expect(at.get("B")).toBe(1);
    // The pointing answer (2) is not where A is drawn: it shows "The card is above", not a second, editable copy.
    expect((at.get("A") ?? 2) !== 2).toBe(true);
  });
});

describe("capLine (live 23 Nov: a deck started with no price said)", () => {
  it("a deck's line names its count, the cover in it and the Sources page on top", () => {
    expect(capLine({ capUsd: 3, slides: 26 }, true)).toBe(
      "Up to $3.00 for 26 slides, the cover included, plus a Sources page. You're charged what it costs, never more than this."
    );
  });
  it("an older offer's count answer reads as before", () => {
    expect(capLine({ capUsd: 1.5, slides: 45 }, false)).toBe(
      "Up to $1.50 for 45 slides. You're charged what it costs, never more than this."
    );
  });
});
