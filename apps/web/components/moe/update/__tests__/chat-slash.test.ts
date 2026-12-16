import { describe, expect, it } from "vitest";
import { slashTokenOf, updateAsk } from "../chat-slash";

describe("the chat's /token", () => {
  it("is a token only when the whole message is a slash and letters", () => {
    expect(slashTokenOf("/")).toBe("/");
    expect(slashTokenOf("/dec")).toBe("/dec");
    expect(slashTokenOf("/update now")).toBeNull();
    expect(slashTokenOf("see /update")).toBeNull();
    expect(slashTokenOf(" /update")).toBeNull();
    expect(slashTokenOf("/usr/bin")).toBeNull();
    expect(slashTokenOf("https://x.com")).toBeNull();
  });

  it("/update with words is an ask; bare /update and other text are not", () => {
    expect(updateAsk("/update focus on pricing")).toBe("Add to the simpledoc: focus on pricing");
    expect(updateAsk("  /UPDATE  add the 2025 figure\nand a note ")).toBe(
      "Add to the simpledoc: add the 2025 figure\nand a note"
    );
    expect(updateAsk("/update")).toBeNull();
    expect(updateAsk("/updates please")).toBeNull();
    expect(updateAsk("please /update the doc")).toBeNull();
  });
});
