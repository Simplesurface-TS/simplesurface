import { describe, expect, it } from "vitest";
import { boundHistory } from "../history-bound.js";

const turn = (text: string) => ({ role: "user" as const, text });

describe("boundHistory", () => {
  it("keeps the newest turns that fit and drops the older ones", () => {
    const history = [turn("a".repeat(40)), turn("b".repeat(40)), turn("c".repeat(40))];
    const out = boundHistory(history, 90);
    expect(out.tooLong).toBe(false);
    expect(out.dropped).toBe(1);
    expect(out.history.map((m) => m.text[0])).toEqual(["b", "c"]);
  });

  it("says the chat is too long when the newest turn alone does not fit", () => {
    const out = boundHistory([turn("a".repeat(50)), turn("b".repeat(200))], 80);
    expect(out.tooLong).toBe(true);
    expect(out.history).toEqual([]);
  });
});
