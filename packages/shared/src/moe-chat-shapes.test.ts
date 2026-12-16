// The chat window's shared shapes (LEAD-CONTRACT.md §8.3).
import { describe, expect, it } from "vitest";
import {
  fileJobSchema,
  moeRunSummarySchema,
  answerRepliesSchema,
  offerQuestionSchema,
  RUN_SUMMARY_MAX_STEPS,
  sourceSchema,
  sourceSite,
  threadReportStateSchema,
} from "./index.js";

const summary = {
  elapsedMs: 37_000,
  searches: 10,
  reads: 4,
  sources: 12,
  claims: 18,
  priceUsd: 0.13,
  charged: false,
  steps: [{ kind: "search", text: "Searched pod prices Germany · 6 results" }],
};

describe("run summary", () => {
  it("takes the done line's facts and up to 40 steps", () => {
    expect(moeRunSummarySchema.parse(summary)).toEqual(summary);
    const many = Array.from({ length: RUN_SUMMARY_MAX_STEPS + 1 }, () => summary.steps[0]);
    expect(moeRunSummarySchema.safeParse({ ...summary, steps: many }).success).toBe(false);
  });

  it("keeps the run's calculation results, which filing reads (wave 1.2 A1)", () => {
    const withCalcs = { ...summary, calcs: ["2,215.1 INR billion = 221,509.2 INR crore"] };
    expect(moeRunSummarySchema.parse(withCalcs)).toEqual(withCalcs);
    expect(moeRunSummarySchema.parse(summary)).not.toHaveProperty("calcs");
  });

  it("refuses a step kind the strip has no icon for", () => {
    expect(
      moeRunSummarySchema.safeParse({ ...summary, steps: [{ kind: "tool", text: "x" }] }).success
    ).toBe(false);
  });

  it("keeps stopped on a turn the analyst stopped (survives reload for every stopped turn)", () => {
    expect(moeRunSummarySchema.parse({ ...summary, stopped: true }).stopped).toBe(true);
    expect(moeRunSummarySchema.parse(summary)).not.toHaveProperty("stopped");
  });
});

describe("Source.site", () => {
  it("is the publisher host for a web page, null otherwise", () => {
    expect(sourceSite("https://www.statista.com/statistics/1")).toBe("statista.com");
    expect(sourceSite("document://0b6f5f3e-1111-4222-8333-444455556666")).toBeNull();
    expect(sourceSite("attachment://run/msg/1")).toBeNull();
    expect(sourceSite("not a url")).toBeNull();
  });

  it("is part of a source", () => {
    const base = {
      source_id: "s1",
      title: "Pods",
      url: "https://statista.com/x",
      published_at: null,
      excerpt: "",
    };
    expect(sourceSchema.safeParse(base).success).toBe(false);
    expect(sourceSchema.parse({ ...base, site: "statista.com" }).site).toBe("statista.com");
  });
});

describe("chips on the thread state", () => {
  it("keeps one kind per answer, up to the setting's top of five", () => {
    const messageId = "0b6f5f3e-1111-4222-8333-444455556677";
    const base = { documentId: null, exploring: false, nudges: [] };
    expect(
      threadReportStateSchema.safeParse({
        ...base,
        answerNext: { messageId, next: ["a?", "b?", "c?"] },
        answerReplies: null,
      }).success
    ).toBe(true);
    expect(
      answerRepliesSchema.safeParse({ messageId, replies: ["1", "2", "3", "4", "5", "6"] }).success
    ).toBe(false);
  });

  it("the next steps may carry one make step, of a kind the chat can act on", () => {
    const messageId = "0b6f5f3e-1111-4222-8333-444455556677";
    const base = { documentId: null, exploring: false, nudges: [] };
    const withMake = (make: unknown) =>
      threadReportStateSchema.safeParse({
        ...base,
        answerNext: { messageId, next: ["a?"], make },
        answerReplies: null,
      }).success;
    expect(withMake({ kind: "deck", text: "Make a 6-slide deck on India's 2025 solar" })).toBe(
      true
    );
    expect(withMake({ kind: "simpledoc", text: "Add the 24.5 GW finding to the simpledoc" })).toBe(
      true
    );
    expect(withMake({ kind: "video", text: "Make a video" })).toBe(false);
  });
});

describe("offer swatches and job progress", () => {
  it("carries 3–4 hex colours per Look option", () => {
    const q = {
      id: "look",
      label: "Look",
      options: ["Ledger"],
      picked: "Ledger",
      swatches: { Ledger: ["#1B2A41", "#8C5A14", "#C9A227", "#FFFFFF"] },
    };
    expect(offerQuestionSchema.parse(q).swatches?.Ledger).toHaveLength(4);
    expect(offerQuestionSchema.safeParse({ ...q, swatches: { Ledger: ["navy"] } }).success).toBe(
      false
    );
  });

  it("carries how far the current step has got", () => {
    const job = {
      id: "j",
      threadId: "t",
      format: "pptx",
      status: "running",
      steps: ["Reading the report"],
      stepIndex: 0,
      progress: { done: 2, total: 5 },
      quoteUsd: 0.2,
      chargedUsd: 0,
      documentId: null,
      fileName: null,
      units: null,
      flags: [],
      snapshotAt: "2026-10-08T10:00:00.000Z",
      reportChangedSince: false,
      endedNote: null,
      createdAt: "2026-10-08T10:00:00.000Z",
      updatedAt: "2026-10-08T10:00:00.000Z",
    };
    expect(fileJobSchema.parse(job).progress).toEqual({ done: 2, total: 5 });
    expect(fileJobSchema.safeParse({ ...job, progress: { done: 1, total: 0 } }).success).toBe(
      false
    );
  });
});
