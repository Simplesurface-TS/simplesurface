/**
 * Sprint 1B (C) — pure unit tests for the cold-resume re-attach helpers.
 * These pin the flag read + the two decisions that drive continue-in-place
 * (kill the split/duplicate bubble): seed derivation from the reloaded
 * transcript tail, and whether to continue vs. append. The React wiring in
 * moe-prompt.tsx is exercised via the flip/staging repro; here we lock the
 * logic that decides it.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  isResumeReattachEnabled,
  deriveColdResumeSeed,
  shouldContinueInPlace,
  resolveRoundContinuation,
} from "../resume-reattach";

describe("isResumeReattachEnabled", () => {
  const prev = process.env.NEXT_PUBLIC_MOE_RESUME_REATTACH;
  afterEach(() => {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_MOE_RESUME_REATTACH;
    else process.env.NEXT_PUBLIC_MOE_RESUME_REATTACH = prev;
  });

  it("is off by default and on only for exactly '1'", () => {
    delete process.env.NEXT_PUBLIC_MOE_RESUME_REATTACH;
    expect(isResumeReattachEnabled()).toBe(false);
    process.env.NEXT_PUBLIC_MOE_RESUME_REATTACH = "0";
    expect(isResumeReattachEnabled()).toBe(false);
    process.env.NEXT_PUBLIC_MOE_RESUME_REATTACH = "true";
    expect(isResumeReattachEnabled()).toBe(false);
    process.env.NEXT_PUBLIC_MOE_RESUME_REATTACH = "1";
    expect(isResumeReattachEnabled()).toBe(true);
  });
});

describe("deriveColdResumeSeed", () => {
  it("returns the assistant partial to continue when the tail is an assistant turn", () => {
    const segments = [{ type: "text", text: "Half the answer so far" }];
    expect(
      deriveColdResumeSeed({ role: "assistant", content: "Half the answer so far", segments })
    ).toEqual({ content: "Half the answer so far", segments, roundId: null });
  });

  it("defaults content to empty string when the assistant tail has none", () => {
    expect(deriveColdResumeSeed({ role: "assistant" })).toEqual({
      content: "",
      segments: undefined,
      roundId: null,
    });
  });

  it("returns null for a user tail (interrupted turn — assistant reply dropped)", () => {
    expect(deriveColdResumeSeed({ role: "user", content: "my prompt" })).toBeNull();
  });

  it("returns null for an absent tail", () => {
    expect(deriveColdResumeSeed(undefined)).toBeNull();
    expect(deriveColdResumeSeed(null)).toBeNull();
  });

  // Issue #3 — the tail's persisted round_id rides through so the caller can
  // later compare it against the resumed stream's own round id.
  it("carries the tail's roundId through when present", () => {
    expect(
      deriveColdResumeSeed({ role: "assistant", content: "x", roundId: "round-1" })
    ).toMatchObject({ roundId: "round-1" });
  });

  it("defaults roundId to null when the tail carries none (pre-migration / mixed-version row)", () => {
    expect(deriveColdResumeSeed({ role: "assistant", content: "x" })).toMatchObject({
      roundId: null,
    });
    expect(deriveColdResumeSeed({ role: "assistant", content: "x", roundId: null })).toMatchObject({
      roundId: null,
    });
  });
});

describe("shouldContinueInPlace", () => {
  const seed = { content: "x", segments: undefined };
  it("continues in place only when re-attach is on AND a seed exists", () => {
    expect(shouldContinueInPlace(true, seed)).toBe(true);
    expect(shouldContinueInPlace(true, null)).toBe(false);
    expect(shouldContinueInPlace(false, seed)).toBe(false);
    expect(shouldContinueInPlace(false, null)).toBe(false);
  });
});

// Issue #3 — resolveRoundContinuation refines shouldContinueInPlace's
// positional decision with explicit round identity, once it's known. Every
// test here is framed around the mixed-version contract (design note §0):
// missing identity on either side must reproduce EXACTLY the heuristic's own
// decision, never a new, more-cautious one.
describe("resolveRoundContinuation", () => {
  it("reattach off: always false, regardless of ids — Issue #3 never applies when the feature itself is off", () => {
    expect(resolveRoundContinuation(false, true, "r1", "r1")).toBe(false);
    expect(resolveRoundContinuation(false, false, "r1", "r2")).toBe(false);
    expect(resolveRoundContinuation(false, true, null, null)).toBe(false);
  });

  it("either id missing: returns the heuristic decision UNCHANGED (§0's mixed-version fallback)", () => {
    expect(resolveRoundContinuation(true, true, null, "r1")).toBe(true);
    expect(resolveRoundContinuation(true, false, null, "r1")).toBe(false);
    expect(resolveRoundContinuation(true, true, "r1", undefined)).toBe(true);
    expect(resolveRoundContinuation(true, false, "r1", undefined)).toBe(false);
    expect(resolveRoundContinuation(true, true, undefined, undefined)).toBe(true);
  });

  it("both ids known and MATCH: confirms continue — the ordinary resume path", () => {
    expect(resolveRoundContinuation(true, true, "round-abc", "round-abc")).toBe(true);
  });

  it("both ids known and DISAGREE: corrects the heuristic to append — the exact race this fix exists for", () => {
    // heuristicDecision is true (tail is an assistant message → shouldContinueInPlace
    // said "continue"), but the resumed stream's real round is a DIFFERENT one than
    // the hydrated tail's — the tail is a stale, already-closed round.
    expect(resolveRoundContinuation(true, true, "stale-round", "new-round")).toBe(false);
  });

  it("a non-string frameRoundId (e.g. an old/untagged frame's undefined field) is treated as unavailable, not a mismatch", () => {
    expect(resolveRoundContinuation(true, true, "round-abc", undefined)).toBe(true);
    expect(resolveRoundContinuation(true, true, "round-abc", 42)).toBe(true);
    expect(resolveRoundContinuation(true, true, "round-abc", null)).toBe(true);
  });
});
