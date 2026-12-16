/**
 * The deck flow as walked on live, 23 Nov 2026. No database, no model, no spend.
 *
 *   cap      a deck under 40 slides started with no price said. Every deck's card now shows "Up to $X for N slides"
 *            for the rows it keeps, and what the build is charged never passes that figure.
 *   counter  25 agreed and the counter read "of 24": it counts the cover too.
 *   stall    "Finishing the slides" sat 10 minutes and more: the step had what the writing left of its time as well as
 *            its own; it now has its own alone, and the running line says what it is doing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileOfferSchema } from "@simplesurface/shared";
import {
  capShownFor,
  chargeableUsd,
  createOffer,
  jobCapUsd,
  providerCapFor,
  runFileJob,
  saveCard,
  signOffFor,
  startJob,
  type FileJobRecord,
  type NewJob,
} from "../file-jobs.js";
import { runningLine } from "../file-job-timing.js";
import { openOfferLine } from "../../routes/moe/briefing.js";
import { chatSlidesQuote, SLIDE_STEPS } from "../../document-agents/pptx.js";
import { briefingOf } from "../../document-agents/briefing.js";
import type { AgentDeps, DocumentAgent } from "../../document-agents/types.js";
import { finishDeadline, slidesDone } from "../../simpleslides/make.js";
import { lookTimeMs } from "../../simpleslides/look.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import {
  DOC_ID,
  THREAD,
  USER,
  WS,
  fakeServices,
  outlineOfRows,
  snapshotOf,
} from "../../document-agents/__tests__/helpers.js";

/** The billing margin the fake services price at (helpers.ts price: 1.2x). */
const MARGIN = 1.2;
const round6 = (usd: number) => Math.round(usd * 1e6) / 1e6;

const switchOn = (on: boolean) => {
  const v: [string, unknown][] = [["setting:slides.simpleslides", on ? 1 : 0]];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(v),
    hashes: new Map(v.map(([k, x]) => [k, String(x)])),
  };
  setSnapshot(snap);
};
afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

const deckInput = (rows: number) => ({
  threadId: THREAD,
  workspaceId: WS,
  userId: USER,
  documentId: DOC_ID,
  format: "pptx" as const,
  hints: { outline: outlineOfRows(rows) },
});

describe("the cap is said before Make, for every deck, and the build is held to it", () => {
  it("a deck of any size has a cap; only a deck of 40 or more is held to a sign-off at Start", () => {
    for (const n of [2, 12, 26, 39]) {
      expect(signOffFor(n, MARGIN)).toBeNull();
      expect(capShownFor(n, MARGIN)).toMatchObject({ slides: n });
      expect(capShownFor(n, MARGIN).capUsd).toBeGreaterThan(0);
    }
    // 3.5.16: marked, so the card asks for the sign-off apart from Make.
    expect(signOffFor(40, MARGIN)).toEqual({ ...capShownFor(40, MARGIN), required: true });
  });

  it("what the job is charged at most, margin included, is never above the cap the card showed", () => {
    for (const on of [false, true]) {
      switchOn(on);
      for (let n = 2; n <= 40; n++) {
        const shown = capShownFor(n, MARGIN).capUsd;
        // The job's estimate as it is stored (numeric, six places): a hair above the quote at worst.
        const estimateUsd = round6(chatSlidesQuote({ outline: outlineOfRows(n - 1) }).usd) + 1e-6;
        const cap = jobCapUsd({ estimateUsd, detail: { shownCapUsd: shown } as never }, MARGIN);
        const charged = round6(chargeableUsd(1_000, cap) * MARGIN);
        expect(charged, `${n} slides, switch ${on ? "on" : "off"}`).toBeLessThanOrEqual(shown);
        // And the stop point is the job's own rule, as before: the cap shown never raises it.
        expect(cap).toBeLessThanOrEqual((1.5 * estimateUsd * 1e6 + 1) / 1e6);
      }
    }
  });

  it("the card's cap follows the rows it keeps: a row removed lowers it, for that count", async () => {
    switchOn(true);
    const { svc } = fakeServices();
    const offer = fileOfferSchema.parse(await createOffer(svc, deckInput(11)));
    expect(offer.signOff).toEqual(capShownFor(12, MARGIN));
    const kept = offer.outline!.slice(1).map((r) => ({ id: r.id, title: r.title }));
    const saved = fileOfferSchema.parse(
      await saveCard(svc, offer.offerId, { cardVersion: 0, outline: kept })
    );
    expect(saved.signOff).toEqual(capShownFor(11, MARGIN));
    expect(saved.signOff!.capUsd).toBeLessThanOrEqual(offer.signOff!.capUsd);
  });

  it("Make on a deck under 40 starts with no second OK, and the job keeps the cap its card showed", async () => {
    const { svc, mem } = fakeServices();
    const offer = fileOfferSchema.parse(await createOffer(svc, deckInput(11)));
    const started = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: true,
    });
    expect(started).not.toHaveProperty("status", 422);
    const job = [...mem.jobs.values()][0]!;
    expect(job.detail.shownCapUsd).toBe(offer.signOff!.capUsd);
  });

  it("a job past its limit is charged the cap its card showed at most", async () => {
    const { svc, calls } = fakeServices();
    // The cap shown is under the job's own 1.5x rule here, so it is the one that holds.
    const job = (await svc.store.insertJob(
      jobRecord({ detail: { ...jobRecord().detail, shownCapUsd: 0.15 } })
    )) as FileJobRecord;
    const briefing = briefingOf(snapshotOf(), { skipEmptyParts: true });
    const agent = fakeAgent(async (deps) => {
      deps.onStep(3);
      deps.onSpend(0.5);
    });
    const done = runFileJob(
      svc,
      {
        steps: agent.steps,
        noun: agent.noun,
        leftOut: briefing.leftOut,
        make: (deps: AgentDeps) => agent.make(briefing, {}, deps),
      },
      job
    );
    await done;
    await vi.waitFor(() => expect(calls.settle).toHaveLength(1), { timeout: 3_000 });
    expect(calls.settle[0]!.billedUsd).toBeCloseTo(providerCapFor(0.15, MARGIN), 6);
    expect(round6(calls.settle[0]!.billedUsd * MARGIN)).toBeLessThanOrEqual(0.15);
  });
});

describe("Moe is told Make waits only where it does", () => {
  it("a deck under 40 carries its cap, but Moe's card line says no sign-off; a deck of 40 still says one", () => {
    const line = (slides: number) =>
      openOfferLine({
        id: "00000000-0000-4000-8000-000000000391",
        format: "pptx",
        detail: {
          documentTitle: "Coffee pods",
          outline: outlineOfRows(slides - 1),
          signOff: { capUsd: 3, estimateUsd: 1.7, slides },
        },
      });
    expect(JSON.stringify(line(12))).not.toContain("signOff");
    expect(JSON.stringify(line(40))).toContain("signOff");
  });
});

describe("the counter reads the number the card agreed", () => {
  it("25 slides agreed (24 rows and the cover): the counter counts to 25, the cover done from the start", () => {
    expect(slidesDone(0, 24)).toEqual({ done: 1, total: 25 });
    expect(slidesDone(10, 24)).toEqual({ done: 11, total: 25 });
    expect(slidesDone(24, 24)).toEqual({ done: 25, total: 25 });
    // The same number the card's cap line and the done card's counts use: the rows and the cover.
    expect(slidesDone(24, 24).total).toBe(capShownFor(25, MARGIN).slides);
  });
});

describe("the finishing step has its own time, and says what it is doing", () => {
  it("its deadline is its own time from when it starts, never what the writing had left as well", () => {
    const now = 1_000_000;
    // The writing finished 10 minutes inside its own limit: the step still has only its own time.
    expect(finishDeadline(now + 600_000, now)).toBe(now + lookTimeMs());
    // Writing that ran to its limit: never later than its own time after that.
    expect(finishDeadline(now - 60_000, now)).toBe(now - 60_000 + lookTimeMs());
  });

  it("the running line names what the step is doing; a step with a count keeps its count", () => {
    const base = {
      format: "pptx" as const,
      stepIndex: 3,
      createdAt: new Date("2026-11-23T10:00:00Z"),
      detail: {
        steps: ["Reading the sources", "Planning", "Building the slides", "Finishing the slides"],
        answers: {},
      },
    };
    const now = new Date("2026-11-23T10:05:00Z");
    expect(
      runningLine({ ...base, detail: { ...base.detail, doing: "tightening the wording" } }, now)
        .stage
    ).toBe("Finishing the slides · tightening the wording");
    expect(runningLine(base, now).stage).toBe("Finishing the slides");
    expect(
      runningLine(
        {
          ...base,
          stepIndex: 2,
          detail: { ...base.detail, doing: null, progress: { done: 3, total: 26 } },
        },
        now
      ).stage
    ).toBe("Building the slides · 3 of 26");
  });
});

/* ── helpers (as lib/__tests__/file-jobs.test.ts has them) ───────── */

function jobRecord(over: Partial<NewJob> = {}): NewJob {
  return {
    id: "00000000-0000-4000-8000-000000000271",
    kind: "job",
    offerId: "00000000-0000-4000-8000-000000000371",
    workspaceId: WS,
    userId: USER,
    threadId: THREAD,
    documentId: DOC_ID,
    format: "pptx",
    status: "running",
    stepIndex: 0,
    estimateUsd: 0.1,
    quoteUsd: 0.12,
    spentUsd: 0,
    chargedUsd: 0,
    resultDocumentId: null,
    snapshotPath: null,
    snapshotAt: new Date("2026-10-08T10:42:00.000Z"),
    stopRequested: false,
    heartbeatAt: new Date(),
    finishedAt: null,
    detail: {
      title: "Coffee pods, Germany",
      steps: SLIDE_STEPS,
      answers: {},
      onlyPartsWithMaterial: true,
      units: null,
      flags: [],
      fileName: null,
      summary: null,
      endedNote: null,
      spendBySteps: [],
      trace: [],
    },
    ...over,
  };
}

function fakeAgent(work: (deps: AgentDeps) => Promise<void>): DocumentAgent {
  return {
    format: "pptx",
    noun: "slides",
    steps: SLIDE_STEPS,
    minWords: 1,
    skipsEmptyParts: true,
    quote: () => ({ usd: 0.1, units: "about 3 slides" }),
    questions: () => [],
    async make(_b, _a, deps) {
      await work(deps);
      return {
        bytes: Buffer.from("pptx"),
        fileName: "Coffee pods, Germany.pptx",
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        units: "3 slides",
        flags: ["1 slide is worth checking: 2."],
        trace: [{ step: "Writers", usd: 0.05, ms: 1 }],
        summary: "3 slides from the report.",
      };
    },
  };
}
