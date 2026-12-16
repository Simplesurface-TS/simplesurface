/**
 * Report review — the client logic that keeps comments in step with the review: posting each finding once, reading
 * the editor's comment objects, and telling the analyst's replies to Moe apart from everyone else's.
 */
import { describe, expect, it } from "vitest";
import {
  commentKey,
  describeEditOutcome,
  findingsOnDeck,
  findingsSummary,
  findingsToPost,
  isActionableFinding,
  parseEditorComment,
  pendingReply,
  type ReviewFinding,
} from "../report-review";

const finding = (slide: number, comment: string, label = "Outdated"): ReviewFinding => ({
  id: `f${slide}`,
  slide,
  kind: "slide",
  label,
  comment,
});

describe("findingsOnDeck", () => {
  it("returns findings the deck already shows that aren't recorded as posted yet", () => {
    const a = finding(3, "Incorrect — the CEO named is wrong.");
    const b = finding(4, "Outdated — the capacity figure is from 2019.");
    const c = finding(5, "Checked and current: capacity.", "Checked");
    const onDeck = [a.comment, "Incorrect —  the CEO    named is wrong.", c.comment];
    // a and c are on the deck (c was posted before non-actionable labels were suppressed); b isn't.
    expect(findingsOnDeck([a, b, c], onDeck)).toEqual([a, c]);
    // Already recorded: nothing to add.
    expect(findingsOnDeck([a, b, c], onDeck, new Set(["f3", "f5"]))).toEqual([]);
    expect(findingsOnDeck([a, b, c], [], ["f3"])).toEqual([]);
  });
});

describe("findingsToPost", () => {
  it("skips findings already on the deck, even re-wrapped by the editor", () => {
    const a = finding(
      12,
      "Moe review: the slide is outdated.\n\nOutdated — EU share is 8-10%, not 20%."
    );
    const b = finding(24, "Incorrect — the US is not the largest importer.");
    const onDeck = ["Moe review:  the slide is outdated. Outdated — EU share is 8-10%, not 20%."];
    expect(findingsToPost([a, b], onDeck)).toEqual([b]);
    expect(commentKey("  a\n b  ")).toBe("a b");
  });

  it("skips findings already marked posted server-side, even once deleted from the deck", () => {
    const a = finding(3, "Incorrect — the CEO named is wrong.");
    const b = finding(4, "Outdated — the capacity figure is from 2019.");
    // Nothing on the deck (the analyst deleted a's comment) — the id-based mark is what stops it coming back.
    expect(findingsToPost([a, b], [], new Set(["f3"]))).toEqual([b]);
    expect(findingsToPost([a, b], [], ["f3"])).toEqual([b]);
  });

  it("never posts a 'Checked' or 'Could not verify' finding (CEO decision 2026-09-16)", () => {
    const checked = finding(2, "Checked and current: capacity, exports.", "Checked");
    const unverifiable = finding(2, "Could not verify — proprietary forecast.", "Could not verify");
    const wrong = finding(2, "Incorrect — the figure is stale.", "Incorrect");
    expect(findingsToPost([checked, unverifiable, wrong], [])).toEqual([wrong]);
  });

  it("matches suppressed labels robustly but never drops an unrecognised label", () => {
    expect(isActionableFinding({ label: "checked" })).toBe(false);
    expect(isActionableFinding({ label: "  — Checked." })).toBe(false);
    expect(isActionableFinding({ label: "COULD NOT VERIFY" })).toBe(false);
    expect(isActionableFinding({ label: "Could Not Verify:" })).toBe(false);
    // Unrecognised free text from the engine always stays actionable — fail toward showing too much.
    expect(isActionableFinding({ label: "Note" })).toBe(true);
    expect(isActionableFinding({ label: "Checked but see note" })).toBe(true);
  });
});

describe("findingsSummary", () => {
  it("counts actionable vs. non-actionable without dropping anything from the record", () => {
    const findings = [
      finding(1, "a", "Incorrect"),
      finding(2, "b", "Checked"),
      finding(3, "c", "Could not verify"),
      finding(4, "d", "Outdated"),
    ];
    expect(findingsSummary(findings)).toEqual({ actionable: 2, suppressed: 2 });
  });
});

describe("parseEditorComment / pendingReply", () => {
  // The slide editor's shape (DS 9.4, as read from the live editor): names only, no user ids.
  const moeComment = {
    Id: "5202",
    Data: {
      Text: "Incorrect — EU: 20 percent.",
      Time: "1789508509000",
      UserName: "Moe",
      QuoteText: null,
      Solved: false,
      Replies: [
        { Text: "go ahead", Time: "1789508762786", UserName: "Joshua", Solved: false, Replies: [] },
      ],
    },
  };
  const me = { id: "u-1", name: "Joshua" };

  it("reads the editor's comment shape and finds this user's reply to Moe", () => {
    const c = parseEditorComment(moeComment)!;
    expect(c.id).toBe("5202");
    expect(c.author).toBe("Moe");
    expect(pendingReply(c, me)).toEqual({ text: "go ahead", count: 1 });
  });

  it("ignores replies from co-editors, Moe's own replies, and other people's comments", () => {
    expect(pendingReply(parseEditorComment(moeComment)!, { id: "u-2", name: "Priya" })).toBeNull();
    const answered = {
      ...moeComment,
      Data: {
        ...moeComment.Data,
        Replies: [...moeComment.Data.Replies, { Text: "Done.", UserName: "Moe" }],
      },
    };
    expect(pendingReply(parseEditorComment(answered)!, me)).toBeNull();
    const someoneElses = { Id: "c2", Data: { ...moeComment.Data, UserName: "Priya" } };
    expect(pendingReply(parseEditorComment(someoneElses)!, me)).toBeNull();
    expect(parseEditorComment({ Data: { Text: "no id" } })).toBeNull();
  });

  it("goes by user id when the editor sends one", () => {
    const withIds = {
      Id: "c3",
      Data: {
        ...moeComment.Data,
        Replies: [{ Text: "go ahead", UserName: "Joshua", UserId: "u-1" }],
      },
    };
    expect(pendingReply(parseEditorComment(withIds)!, me)).toEqual({ text: "go ahead", count: 1 });
    expect(pendingReply(parseEditorComment(withIds)!, { id: "u-9", name: "Joshua" })).toBeNull();
  });
});

describe("describeEditOutcome", () => {
  const edit = (find: string, replace: string) => ({ find, replace });

  it("resolves and keeps Moe's own reply when every edit actually changed the slide", () => {
    const out = describeEditOutcome([edit("49%", "54%")], [1], "Done.");
    expect(out).toEqual({ reply: "Done.", resolve: true });
  });

  it("never resolves, and never says the edit landed, when nothing changed", () => {
    // The exact failure from 2026-09-16: three figures in separate text boxes, one `find` spanning all three.
    const out = describeEditOutcome([edit("49% | 47% | 3%", "54% | 44% | 2%")], [0], "Done.");
    expect(out.resolve).toBe(false);
    expect(out.reply).not.toMatch(/^Done\.?$/);
    expect(out.reply).toContain("49% | 47% | 3%");
    expect(out.reply).toContain("54% | 44% | 2%");
  });

  it("says which edits landed and which didn't when only some applied, and does not resolve", () => {
    const out = describeEditOutcome(
      [edit("Trinidad 44%", "Trinidad 54%"), edit("Canada 47%", "Canada 44%")],
      [1, 0],
      "Done."
    );
    expect(out.resolve).toBe(false);
    expect(out.reply).toContain("1 of 2");
    expect(out.reply).toContain("Canada 47%");
    expect(out.reply).toContain("Canada 44%");
  });

  it("treats a comment with no proposed edits as a plain reply, never resolved by this gate", () => {
    expect(describeEditOutcome([], [], "Noted.")).toEqual({ reply: "Noted.", resolve: false });
  });
});
