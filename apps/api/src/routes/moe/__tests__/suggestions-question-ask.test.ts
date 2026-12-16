/**
 * Walk 11 Nov: a question showed on Billing as an Answer row and a separate "Suggested next questions" row. A workspace
 * set made just after an answer is part of that answer's question (one row per question); a set made long after it,
 * or with no answer to follow, stays its own ask.
 */
import { describe, expect, it } from "vitest";
import { questionAskOf, SUGGESTIONS_FOLLOW_ANSWER_MS } from "../suggestions.js";

const RUN = "06440af9-bb86-440d-8e0e-531df46b4351";
const saved = new Date("2026-11-11T17:06:28Z");

describe("questionAskOf: the question a workspace set joins", () => {
  it("a set made just after the answer joins that answer's question", () => {
    const at = new Date(saved.getTime() + 3_000);
    expect(questionAskOf({ run_id: RUN, question_seq: 12, created_at: saved }, at)).toBe(
      `${RUN}:turn-12`
    );
    // As Postgres hands them back: a numeric string and an ISO time.
    expect(
      questionAskOf({ run_id: RUN, question_seq: "12", created_at: saved.toISOString() }, at)
    ).toBe(`${RUN}:turn-12`);
  });

  it("a set made long after the answer, or with no question or answer, is its own ask", () => {
    const late = new Date(saved.getTime() + SUGGESTIONS_FOLLOW_ANSWER_MS + 1);
    expect(
      questionAskOf({ run_id: RUN, question_seq: 12, created_at: saved }, late)
    ).toBeUndefined();
    expect(
      questionAskOf({ run_id: RUN, question_seq: null, created_at: saved }, saved)
    ).toBeUndefined();
    expect(
      questionAskOf({ run_id: RUN, question_seq: 12, created_at: null }, saved)
    ).toBeUndefined();
    expect(questionAskOf(null, saved)).toBeUndefined();
  });
});
