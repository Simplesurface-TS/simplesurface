import { describe, expect, it } from "vitest";
import type { Filing } from "@simplesurface/shared";
import type { ChatMessage } from "@/components/workspace/moe-prompt";
import { keepShownExtras, withSavedChips } from "../use-filing";

const ASKED = "11111111-1111-4111-8111-111111111111";
const replies = { messageId: ASKED, replies: ["Europe only", "Global"] };

const filing = { id: "f1", documentId: "d1" } as Filing;

const question: ChatMessage = { role: "user", content: "How big is the market?", messageId: "u1" };
const answer: ChatMessage = { role: "assistant", content: "Which region?", messageId: ASKED };

describe("withSavedChips", () => {
  it("hands the same array back when there is nothing to add (no new messages, no re-render)", () => {
    const shown = [question, { ...answer, answerReplies: replies }];
    expect(withSavedChips(shown, { answerReplies: replies, answerNext: null })).toBe(shown);
    const plain = [question, answer];
    expect(withSavedChips(plain, { answerReplies: null, answerNext: null })).toBe(plain);
  });

  it("puts the chips under the message they name", () => {
    const out = withSavedChips([question, answer], { answerReplies: replies, answerNext: null });
    expect(out[1]?.answerReplies).toEqual(replies);
  });

  it("the make step travels with the next questions, and alone", () => {
    const make = { kind: "deck" as const, text: "Make a 6-slide deck on the capsule market" };
    const both = withSavedChips([question, answer], {
      answerReplies: null,
      answerNext: { messageId: ASKED, next: ["Who leads in France?"], make },
    });
    expect(both[1]?.answerNext).toEqual({
      key: `nx-${ASKED}`,
      messageId: ASKED,
      next: ["Who leads in France?"],
      make,
    });
    const alone = withSavedChips([question, answer], {
      answerReplies: null,
      answerNext: { messageId: ASKED, next: [], make },
    });
    expect(alone[1]?.answerNext?.make).toEqual(make);
  });
});

describe("keepShownExtras", () => {
  it("a re-read keeps the chips and the answered nudge the thread on screen shows", () => {
    const shown: ChatMessage[] = [
      question,
      {
        ...answer,
        answerReplies: replies,
        filing: { kind: "filed", key: "k1", filing, nudgeChoice: "accepted" },
      },
    ];
    const read: ChatMessage[] = [
      { ...question },
      { ...answer, filing: { kind: "filed", key: "k2", filing } },
    ];
    const out = keepShownExtras(shown, read);
    expect(out[1]?.answerReplies).toEqual(replies);
    expect(out[1]?.filing).toMatchObject({ kind: "filed", key: "k2", nudgeChoice: "accepted" });
  });

  it("takes nothing across another filing or a message the read does not have, and keeps what the read brings", () => {
    const shown: ChatMessage[] = [
      {
        ...answer,
        filing: { kind: "filed", key: "k1", filing, nudgeChoice: "declined" },
      },
    ];
    const other = { ...filing, id: "f2" };
    const read: ChatMessage[] = [
      question,
      { ...answer, filing: { kind: "filed", key: "k2", filing: other } },
    ];
    expect(keepShownExtras(shown, read)).toBe(read);

    const next = { key: `nx-${ASKED}`, messageId: ASKED, next: ["And 2025?"] };
    const own = [{ ...answer, answerNext: next }];
    expect(keepShownExtras([{ ...answer, answerReplies: replies }], own)).toBe(own);
  });
});
