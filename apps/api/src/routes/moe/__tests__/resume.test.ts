/**
 * resume.test.ts — Inc 8.7a.
 *
 * Pins the Last-Event-ID header parsing and the turn choice for the SSE resume route. The full
 * route (auth + RLS run-ownership + replay) is exercised by the DB-backed
 * integration suite + live-verify; this covers the pure cursor parsing,
 * which is load-bearing (a wrong cursor either re-replays billed-but-
 * already-seen frames or skips frames).
 */

import { describe, expect, it } from "vitest";
import { parseLastEventId, resumeRoundId } from "../resume.js";

describe("parseLastEventId", () => {
  it("parses a positive integer header", () => {
    expect(parseLastEventId("5")).toBe(5);
    expect(parseLastEventId("42")).toBe(42);
  });

  it("defaults to 0 (replay from start) for missing/empty/invalid headers", () => {
    expect(parseLastEventId(undefined)).toBe(0);
    expect(parseLastEventId("")).toBe(0);
    expect(parseLastEventId("abc")).toBe(0);
    expect(parseLastEventId("-3")).toBe(0); // negative → from start
    expect(parseLastEventId("0")).toBe(0);
  });

  it("floors a fractional value and takes the first of an array header", () => {
    expect(parseLastEventId("7.9")).toBe(7);
    expect(parseLastEventId(["9", "1"])).toBe(9);
  });
});

describe("resumeRoundId", () => {
  const A = "11111111-2222-4333-8444-555555555555";
  const B = "66666666-7777-4888-9999-aaaaaaaaaaaa";

  it("replays the turn the client names when it is a well-formed id", () => {
    expect(resumeRoundId(A, B)).toBe(A);
  });

  it("falls back to the run row's current turn when none (or a malformed one) is named", () => {
    expect(resumeRoundId(undefined, B)).toBe(B);
    expect(resumeRoundId("", B)).toBe(B);
    expect(resumeRoundId("not-a-uuid", B)).toBe(B);
  });

  it("is null when no turn is known: there is no stream to read", () => {
    expect(resumeRoundId(undefined, null)).toBeNull();
  });
});
