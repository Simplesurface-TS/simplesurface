import { describe, expect, it } from "vitest";
import type { Filing } from "@simplesurface/shared";
import { filingFromToolCalls, foldFilingPairs, restoredFilingState } from "../restore";
import { filingHasContent, forceIdFor, type FilingState } from "../types";

const filing: Filing = {
  id: "f1",
  threadId: "r1",
  documentId: "11111111-1111-4111-8111-111111111111",
  documentTitle: "Market report",
  createdReport: false,
  versionId: null,
  entries: [],
  question: null,
  offPlan: null,
  next: [],
  notFiled: null,
  undone: false,
  costUsd: 0,
  createdAt: "2026-10-07T10:42:00.000Z",
};

describe("filingFromToolCalls", () => {
  it("reads the stored filing, bare or wrapped, and ignores everything else", () => {
    expect(filingFromToolCalls([{ name: "moe_file", output: filing }])?.id).toBe("f1");
    expect(filingFromToolCalls([{ name: "moe_file", output: { filing } }])?.id).toBe("f1");
    expect(filingFromToolCalls([{ name: "moe_file_state", output: filing }])).toBeNull();
    expect(filingFromToolCalls([{ name: "moe_file", output: { id: 3 } }])).toBeNull();
    expect(filingFromToolCalls([{ name: "moe_file", output: null }])).toBeNull();
    expect(filingFromToolCalls(undefined)).toBeNull();
  });
});

describe("foldFilingPairs", () => {
  type Msg = {
    role: "user" | "assistant";
    content: string;
    messageId?: string;
    filing?: FilingState;
  };
  const answer: Msg = { role: "assistant", content: "About 40 billion." };
  const only: Msg = { role: "assistant", content: "", filing: restoredFilingState(filing) };

  it("puts a filing-only message under the answer before it and keeps the saved rows lined up", () => {
    const user: Msg = { role: "user", content: "How big?" };
    const out = foldFilingPairs([user, answer, only], ["u", "a", "f"]);
    expect(out.messages).toHaveLength(2);
    expect(out.messages[1]!.filing?.kind).toBe("filed");
    expect(out.raws).toEqual(["u", "a"]);
  });

  it("#96: a filing for one answer goes under that answer, even from after the next question", () => {
    const tocId = "22222222-2222-4222-8222-222222222222";
    const toc: Msg = { role: "assistant", content: "1. Summary …", messageId: tocId };
    const auto: Msg = {
      role: "assistant",
      content: "",
      filing: restoredFilingState({ ...filing, id: "f0", next: ["x"] }),
    };
    const ask: Msg = { role: "user", content: "Send the toc to a simple.doc" };
    const parts = restoredFilingState({ ...filing, id: "f2", forMessageId: tocId });
    const moe: Msg = { role: "assistant", content: "", filing: parts };
    const reply: Msg = {
      role: "assistant",
      content: "Your contents list is now the report's parts.",
    };
    const out = foldFilingPairs([toc, auto, ask, moe, reply], ["t", "f0", "q", "f2", "r"]);
    expect(out.raws).toEqual(["t", "q", "r"]);
    // The newer line replaces the one the answer had; "Try again" asks for the same answer.
    expect(out.messages[0]!.filing).toEqual(parts);
    expect(parts).toMatchObject({ forceMessageId: tocId });
    expect(out.messages[2]!.filing).toBeUndefined();
  });

  it("content Moe put in during a turn is stored before that turn's answer: its line goes under the answer", () => {
    const answerId = "33333333-3333-4333-8333-333333333333";
    const ask: Msg = { role: "user", content: "Create a simple.doc with a TOC" };
    const toc = restoredFilingState({ ...filing, id: "f3", forMessageId: answerId });
    const moe: Msg = { role: "assistant", content: "", filing: toc };
    const reply: Msg = {
      role: "assistant",
      content: "The TOC is in the report.",
      messageId: answerId,
    };
    const out = foldFilingPairs([ask, moe, reply], ["q", "f3", "r"]);
    expect(out.raws).toEqual(["q", "r"]);
    expect(out.messages[1]!.filing).toEqual(toc);
  });

  it("leaves a filing-only message alone when a question comes before it", () => {
    const user: Msg = { role: "user", content: "/update" };
    const out = foldFilingPairs([user, only], ["u", "f"]);
    expect(out.messages).toHaveLength(2);
    expect(out.raws).toEqual(["u", "f"]);
  });

  it("a turn stopped before its answer: its filing goes under its done line, one turn (H7)", () => {
    const user: Msg = { role: "user", content: "File the risks, then compare" };
    const done = { role: "assistant" as const, content: "", segments: [], work: { steps: [] } };
    const out = foldFilingPairs([user, only, done], ["u", "f", "d"]);
    expect(out.messages).toHaveLength(2);
    expect(out.raws).toEqual(["u", "d"]);
    expect(out.messages[1]).toMatchObject({ work: { steps: [] }, filing: only.filing });
  });
});

describe("filing helpers", () => {
  it("names an answer by its id, its sequence number, or 'latest' for the newest", () => {
    expect(forceIdFor({ messageId: "m", sequenceNum: 4, isNewest: true })).toBe("m");
    expect(forceIdFor({ sequenceNum: 4, isNewest: true })).toBe("seq:4");
    expect(forceIdFor({ isNewest: true })).toBe("latest");
    expect(forceIdFor({ isNewest: false })).toBeUndefined();
  });

  it("an empty filing has nothing to show", () => {
    expect(filingHasContent(filing)).toBe(false);
    expect(filingHasContent({ ...filing, next: ["x"] })).toBe(true);
    expect(filingHasContent({ ...filing, notFiled: "Your balance is empty." })).toBe(true);
  });
});
