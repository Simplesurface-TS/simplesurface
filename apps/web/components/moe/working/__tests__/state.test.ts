import { describe, expect, it } from "vitest";
import { costText } from "@simplesurface/shared";
import { costNotice } from "@/components/moe/files/card-words";
import type { MoeActivitySseEvent, MoeRunSummary } from "@/lib/chat-shapes";
import {
  applyActivity,
  applyEstimate,
  applyPhrased,
  applySummary,
  counterLine,
  doneLine,
  foldWork,
  listSteps,
  liveIsSofar,
  liveLine,
  startWork,
  workFromSummary,
} from "../state";

const T0 = 1_000_000;

function frame(over: Partial<MoeActivitySseEvent>): MoeActivitySseEvent {
  return {
    type: "activity",
    phase: "run",
    round: 1,
    action: "search",
    label: "",
    elapsedMs: 0,
    sourcesSoFar: 0,
    stepId: "",
    kind: "note",
    ...over,
  };
}

const SUMMARY: MoeRunSummary = {
  elapsedMs: 37000,
  searches: 10,
  reads: 4,
  sources: 18,
  claims: 12,
  priceUsd: 0.13,
  charged: true,
  steps: [
    { kind: "search", text: "Searched German capsule sales 2024" },
    { kind: "read", text: "Read statista.com" },
  ],
};

describe("the live line", () => {
  it("is the Ack until a round lands, then the round's raw line, then the narrator's phrasing", () => {
    let w = startWork(T0);
    // No placeholder words before the Ack.
    expect(liveLine(w)).toBe("");
    expect(liveLine(w, "Looking up the market size.")).toBe("Looking up the market size.");
    w = applyActivity(
      w,
      frame({ stepId: "r1", kind: "round", label: "Searching German capsule sales 2024" })
    );
    expect(liveLine(w, "Looking up the market size.")).toBe("Searching German capsule sales 2024");
    w = applyPhrased(w, "r1", "Comparing retailer shares for German capsules");
    expect(liveLine(w)).toBe("Comparing retailer shares for German capsules");
  });

  it("stays on the round while its results land, and moves to the check before the answer", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ stepId: "r1", kind: "round", label: "Searching X" }));
    w = applyActivity(w, frame({ stepId: "s1", kind: "search", label: "12 results" }));
    expect(liveLine(w)).toBe("Searching X");
    w = applyActivity(
      w,
      frame({ stepId: "c1", kind: "check", label: "Checking 18 claims against their sources" })
    );
    expect(liveLine(w)).toBe("Checking 18 claims against their sources");
  });

  it("a note (e.g. Starting research) is the line until a round; the terminal Done frame is never a step", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ label: "Starting research" }));
    w = applyActivity(w, frame({ kind: "round", label: "Searching the web (2 queries)" }));
    w = applyActivity(w, frame({ action: "complete", label: "Done" }));
    expect(liveLine(w)).toBe("Searching the web (2 queries)");
    expect(w.steps).toHaveLength(2);
  });

  it("the opening notes never take the Ack's place; Reconnecting and later notes do", () => {
    const ack = "On it: sizing the German capsule market.";
    let w = startWork(T0);
    w = applyActivity(w, frame({ stepId: "a1", label: "Starting research" }));
    w = applyActivity(
      w,
      frame({ stepId: "a2", label: "Deep research — many figures need reconciling" })
    );
    // Before the Ack lands the opening note is the line; once it lands the Ack is.
    expect(liveLine(w)).toBe("Deep research — many figures need reconciling");
    expect(liveLine(w, ack)).toBe(ack);
    // The notes stay in the steps.
    expect(w.steps.map((s) => s.text)).toContain("Starting research");
    w = applyActivity(w, frame({ stepId: "reconnecting", label: "Reconnecting" }));
    expect(liveLine(w, ack)).toBe("Reconnecting");
    w = applyActivity(w, frame({ stepId: "r1", kind: "round", label: "Searching X" }));
    w = applyActivity(
      w,
      frame({ stepId: "a3", label: "Research budget reached — writing the answer" })
    );
    expect(liveLine(w, ack)).toBe("Research budget reached — writing the answer");
  });

  it("a repeated step id replaces its line rather than adding one", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ stepId: "reconnecting", kind: "note", label: "Reconnecting" }));
    w = applyActivity(
      w,
      frame({ stepId: "reconnecting", kind: "note", label: "Reconnecting (2)" })
    );
    expect(w.steps).toHaveLength(1);
    expect(liveLine(w)).toBe("Reconnecting (2)");
  });
});

const WORDS = {
  under: "under a minute left",
  one: "about a minute left",
  many: "about {{n}} min left",
  hours: "more than an hour left",
  over: "Taking longer than usual · {{stage}}",
  over_plain: "Taking longer than usual",
};
const iso = (ms: number) => new Date(ms).toISOString();

describe("the counter", () => {
  it("reads sources · pages read, leaving out what is still zero, and never a clock", () => {
    let w = startWork(T0);
    expect(counterLine(w, T0 + 4000)).toBe("");
    w = applyActivity(w, frame({ kind: "search", label: "12 results", sourcesSoFar: 12 }));
    w = applyActivity(w, frame({ kind: "read", label: "Read a.com", sourcesSoFar: 12 }));
    w = applyActivity(w, frame({ kind: "read", label: "Read b.com", sourcesSoFar: 9 }));
    w = applyActivity(w, frame({ kind: "read", label: "Read c.com" }));
    expect(counterLine(w, T0 + 18_000)).toBe("12 sources · 3 pages read");
    // However long it runs, nothing counts up.
    expect(counterLine(w, T0 + 600_000)).toBe("12 sources · 3 pages read");
  });

  it("says 1 source and 1 page", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ kind: "read", label: "Read a.com", sourcesSoFar: 1 }));
    expect(counterLine(w, T0)).toBe("1 source · 1 page read");
  });
});

describe("the time left (run:estimate, from recent turns)", () => {
  const sized = (leftSeconds: number | null, overSeconds: number, at = T0) =>
    applyEstimate(
      applyActivity(startWork(T0), frame({ kind: "search", label: "6 results", sourcesSoFar: 6 })),
      { leftSeconds, overSeconds, at: iso(at), words: WORDS }
    );

  it("counts down calmly in the counter", () => {
    const w = sized(150, 220);
    expect(counterLine(w, T0)).toBe("6 sources · about 3 min left");
    expect(counterLine(w, T0 + 60_000)).toBe("6 sources · about 2 min left");
    expect(counterLine(w, T0 + 120_000)).toBe("6 sources · under a minute left");
  });

  it("never rises: a later estimate may only bring the end earlier", () => {
    let w = sized(120, 200);
    w = applyEstimate(w, {
      leftSeconds: 300,
      overSeconds: 400,
      at: iso(T0 + 10_000),
      words: WORDS,
    });
    expect(counterLine(w, T0 + 10_000)).toBe("6 sources · about 2 min left");
    w = applyEstimate(w, { leftSeconds: 30, overSeconds: 60, at: iso(T0 + 20_000), words: WORDS });
    expect(counterLine(w, T0 + 20_000)).toBe("6 sources · under a minute left");
  });

  it("holds 'under a minute' past its expected end, then says it is taking longer than usual, with the stage", () => {
    let w = sized(60, 95);
    w = applyActivity(
      w,
      frame({ kind: "round", stepId: "r2", label: "Comparing retailer shares" })
    );
    expect(liveLine(w, undefined, T0 + 80_000)).toBe("Comparing retailer shares");
    expect(counterLine(w, T0 + 80_000)).toBe("6 sources · under a minute left");
    expect(liveLine(w, undefined, T0 + 95_000)).toBe(
      "Taking longer than usual · Comparing retailer shares"
    );
    // Past the usual time the counter keeps its counts and drops the time: nothing counts up.
    expect(counterLine(w, T0 + 95_000)).toBe("6 sources");
    expect(counterLine(w, T0 + 900_000)).toBe("6 sources");
  });

  it("the Ack is the stage when nothing else is; Moe's words keep their own casing", () => {
    const w = sized(null, 0);
    expect(liveLine(w, "Looking at this…", T0)).toBe("Taking longer than usual · Looking at this…");
    expect(liveLine(w, "Germany's capsule market comes first.", T0)).toBe(
      "Taking longer than usual · Germany's capsule market comes first."
    );
    expect(liveLine(w, "I'm checking the figures.", T0)).toBe(
      "Taking longer than usual · I'm checking the figures."
    );
    expect(liveLine(w, undefined, T0)).toBe("Taking longer than usual");
  });

  it("with no stage yet the line is the Bench's over_plain as written; code never trims `over`", () => {
    const words = {
      ...WORDS,
      over: "Taking longer than usual: {{stage}}",
      over_plain: "Still on it",
    };
    const w = applyEstimate(startWork(T0), {
      leftSeconds: null,
      overSeconds: 0,
      at: iso(T0),
      words,
    });
    expect(liveLine(w, undefined, T0)).toBe("Still on it");
    expect(liveLine(w, "Looking at this…", T0)).toBe("Taking longer than usual: Looking at this…");
  });

  it("without an estimate there is no time and never 'taking longer'", () => {
    const w = applyActivity(
      startWork(T0),
      frame({ kind: "round", stepId: "r1", label: "Searching X" })
    );
    expect(liveLine(w, undefined, T0 + 3_600_000)).toBe("Searching X");
    expect(counterLine(w, T0 + 3_600_000)).toBe("");
  });
});

describe("the done line", () => {
  it("reads the summary: time, searches and pages, price", () => {
    const w = applySummary(foldWork(startWork(T0), T0 + 30_000), SUMMARY);
    expect(doneLine(w)).toBe("Worked 37s · 10 searches, 4 pages · 13¢");
  });

  it("says not charged on an unmetered account", () => {
    const w = workFromSummary({ ...SUMMARY, charged: false });
    expect(doneLine(w)).toBe("Worked 37s · 10 searches, 4 pages · 13¢ · not charged");
  });

  it("money M1: the done line, the file card and costText say one amount the same way", () => {
    for (const usd of [0.004, 0.13, 4.82]) {
      for (const charged of [true, false]) {
        const text = costText(usd, charged);
        const w = workFromSummary({ ...SUMMARY, priceUsd: usd, charged });
        expect(doneLine(w)).toBe(`Worked 37s · 10 searches, 4 pages · ${text}`);
        expect(
          costNotice({
            status: "done",
            chargedUsd: charged ? usd : 0,
            costUsd: usd,
            charged,
          })
        ).toEqual({ kind: "cost", text });
      }
    }
    expect(costText(0.004, true)).toBe("<1¢");
    expect(costText(0.13, false)).toBe("13¢ · not charged");
    expect(costText(4.82, true)).toBe("$4.82");
  });

  it("before the summary arrives it reads the live counts and the time it folded at, no price", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ kind: "search", label: "a" }));
    w = applyActivity(w, frame({ kind: "read", label: "b" }));
    w = foldWork(w, T0 + 64_000);
    expect(doneLine(w)).toBe("Worked 1m 4s · 1 search, 1 page");
  });

  it("a turn that never started does not say it worked", () => {
    const w = foldWork(startWork(T0), T0 + 200);
    expect(w.steps).toEqual([]);
    expect(doneLine(w)).toBe("");
    expect(doneLine(w)).not.toContain("Worked");
  });

  it("folding keeps the live height when watched live, and is idempotent", () => {
    const w = foldWork(startWork(T0), T0 + 5000);
    expect(w.folded).toBe(true);
    expect(w.heldHeight).toBe(true);
    expect(foldWork(w, T0 + 99_000)).toBe(w);
    expect(workFromSummary(SUMMARY).heldHeight).toBe(false);
  });
});

describe("the step list", () => {
  it("is the facts in order, without the round lines (those are the live line); counts are not printed twice", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ stepId: "r1", kind: "round", label: "Searching X; reading Y" }));
    w = applyActivity(
      w,
      frame({ stepId: "s1", kind: "search", label: "Searched X · 12 results", count: 12 })
    );
    w = applyActivity(w, frame({ stepId: "d1", kind: "read", label: "Read y.com" }));
    expect(listSteps(w)).toEqual([
      { kind: "search", text: "Searched the web · 12 results" },
      { kind: "read", text: "Read y.com" },
    ]);
  });

  it("is the summary's steps once the run has one", () => {
    expect(listSteps(workFromSummary(SUMMARY))).toEqual([
      { kind: "search", text: "Searched the web" },
      { kind: "read", text: "Read statista.com" },
    ]);
  });

  it("never prints the words typed into a search, from the live steps or the summary", () => {
    let w = startWork(T0);
    w = applyActivity(
      w,
      frame({ stepId: "s1", kind: "search", label: "Searched ev share germany 2025 · 3 results" })
    );
    w = applyActivity(
      w,
      frame({ stepId: "s2", kind: "search", label: "Searched site:iea.org ev" })
    );
    expect(listSteps(w).map((s) => s.text)).toEqual([
      "Searched the web · 3 results",
      "Searched the web",
    ]);
    // A line that is already plain stays as it is.
    w = applyActivity(
      w,
      frame({ stepId: "s3", kind: "search", label: "Searched the web · 1 result" })
    );
    w = applyActivity(w, frame({ stepId: "s4", kind: "search", label: "12 results" }));
    expect(
      listSteps(w)
        .map((s) => s.text)
        .slice(2)
    ).toEqual(["Searched the web · 1 result", "12 results"]);
  });

  it("narration (fact: false) is never listed, so a turn that ran no search lists nothing", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ stepId: "a1", label: "Working on it", fact: false }));
    w = foldWork(w, T0 + 4000);
    expect(listSteps(w)).toEqual([]);
    // The note stays among the raw steps; only the list leaves it out.
    expect(w.steps.map((s) => s.text)).toEqual(["Working on it"]);
  });

  it("goes by the fact mark, not by wording: a so-far line is live but never listed", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ kind: "round", stepId: "r1", label: "Searching EV share" }));
    w = applyActivity(
      w,
      frame({ kind: "search", stepId: "a1", label: "Searched the web · 3 results" })
    );
    w = applyActivity(
      w,
      frame({ kind: "note", stepId: "so1", label: "Found 3 pages so far.", fact: false })
    );
    expect(liveLine(w)).toBe("Found 3 pages so far.");
    expect(listSteps(w)).toEqual([{ kind: "search", text: "Searched the web · 3 results" }]);
  });

  it("a summary step marked fact: false is left out; one without the mark (saved before it) is a fact", () => {
    const w = workFromSummary({
      ...SUMMARY,
      steps: [
        { kind: "note", text: "Starting research", fact: false },
        { kind: "search", text: "Searched the web · 6 results" },
        { kind: "note", text: "Found 6 pages so far.", fact: false },
        { kind: "note", text: "Older note" },
      ],
    });
    expect(listSteps(w)).toEqual([
      { kind: "search", text: "Searched the web · 6 results" },
      { kind: "note", text: "Older note" },
    ]);
  });
});

describe("the chat voice's so-far line", () => {
  it("is the live line (two lines allowed) until the next round's line, and sits in the step list while live", () => {
    let w = startWork(T0);
    w = applyActivity(w, frame({ kind: "round", stepId: "r1", label: "Searching EV share" }));
    w = applyActivity(
      w,
      frame({ kind: "search", stepId: "a1", label: "Searched EV share · 3 results" })
    );
    w = applyActivity(w, frame({ kind: "round", stepId: "r2", label: "Reading example.com" }));
    w = applyActivity(
      w,
      frame({
        kind: "note",
        stepId: "so1",
        label: "Found 3 pages on EV share. Now reading the IEA's.",
      })
    );
    expect(liveLine(w, "Looking up EV share…")).toBe(
      "Found 3 pages on EV share. Now reading the IEA's."
    );
    expect(liveIsSofar(w, "Looking up EV share…")).toBe(true);
    expect(listSteps(w).map((s) => s.text)).toContain(
      "Found 3 pages on EV share. Now reading the IEA's."
    );
    w = applyActivity(w, frame({ kind: "round", stepId: "r3", label: "Reading iea.org" }));
    expect(liveLine(w)).toBe("Reading iea.org");
    expect(liveIsSofar(w)).toBe(false);
  });

  it("the opening note is only the fallback: the Ack takes its place", () => {
    const w = applyActivity(
      startWork(T0),
      frame({ kind: "note", stepId: "a1", label: "Starting research", round: 0 })
    );
    expect(liveLine(w)).toBe("Starting research");
    expect(liveLine(w, "Looking up EV share…")).toBe("Looking up EV share…");
    expect(liveIsSofar(w, "Looking up EV share…")).toBe(false);
  });
});

describe("empty searches, live (M-4)", () => {
  it("fold as the saved summary folds them: dropped before a search that found results, else one stays", () => {
    let w = startWork(T0);
    w = applyActivity(
      w,
      frame({ stepId: "s1", kind: "search", label: "Searched the web · no results" })
    );
    w = applyActivity(
      w,
      frame({ stepId: "s2", kind: "search", label: "Searched the web · no results" })
    );
    expect(listSteps(w).map((s) => s.text)).toEqual(["Searched the web · no results"]);
    w = applyActivity(
      w,
      frame({ stepId: "s3", kind: "search", label: "Searched the web · 6 results" })
    );
    expect(listSteps(w).map((s) => s.text)).toEqual(["Searched the web · 6 results"]);
  });
});
