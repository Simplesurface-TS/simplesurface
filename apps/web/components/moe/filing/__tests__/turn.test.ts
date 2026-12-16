import { describe, expect, it, vi } from "vitest";
import type { Filing, FilingEntry } from "@simplesurface/shared";
import { foldFilingPairs, restoredFilingState } from "../restore";
import type { FilingState } from "../types";
import {
  filedSummary,
  mergeIntoTurn,
  namesSentence,
  partName,
  partialUndoLine,
  threadReportEmptied,
  turnFilings,
  turnPartlyTakenBack,
  turnTakenBack,
  undoTurn,
  withFilings,
} from "../turn";

type Filed = Extract<FilingState, { kind: "filed" }>;

const DOC = "11111111-1111-4111-8111-111111111111";

const entry = (where: string, over: Partial<FilingEntry> = {}): FilingEntry => ({
  changeId: `c-${where}`,
  where,
  sid: `s-${where}`,
  kind: "new_part",
  what: "",
  ...over,
});

function filing(id: string, entries: FilingEntry[], over: Partial<Filing> = {}): Filing {
  return {
    id,
    threadId: "r1",
    documentId: DOC,
    documentTitle: "Report",
    createdReport: false,
    versionId: null,
    entries,
    question: null,
    offPlan: null,
    next: [],
    notFiled: null,
    undone: false,
    costUsd: 0,
    createdAt: "2026-10-14T10:00:00.000Z",
    ...over,
  };
}

const filed = (f: Filing, earlier?: Filing[]): Filed => ({
  kind: "filed",
  key: `f-${f.id}`,
  filing: f,
  ...(earlier ? { earlier } : {}),
});

const NAMES = ["Cover", "Market size", "Growth"];
const parts = (n: number) =>
  Array.from({ length: n }, (_, i) => entry(`${i + 1}. ${NAMES[i] ?? `Part ${i + 1}`}`));

describe("one turn, one line: grouping", () => {
  it("three filings in one turn become one state holding all three, oldest first", () => {
    const a = filing("f1", [entry("1 · Market size")]);
    const b = filing("f2", [entry("2 · Prices")]);
    const c = filing("f3", [entry("3 · Players")]);
    let state: FilingState = filed(a);
    state = mergeIntoTurn(state, filed(b), { dropUndone: true });
    state = mergeIntoTurn(state, filed(c), { dropUndone: true });
    expect(state.kind).toBe("filed");
    expect(turnFilings(state as Filed).map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
    // The key stays the first one's, so a call in flight still finds its message.
    expect((state as Filed).key).toBe("f-f1");
    expect(filedSummary(state as Filed)).toMatchObject({
      kind: "several",
      count: 3,
      text: "Added 3 parts to the simpledoc: Market size, Prices, Players",
    });
  });

  it("a filing seen twice replaces itself instead of doubling", () => {
    const a = filing("f1", [entry("1 · Market size")]);
    const again = filing("f1", [entry("1 · Market size"), entry("2 · Prices")]);
    const state = mergeIntoTurn(filed(a), filed(again)) as Filed;
    expect(turnFilings(state).map((f) => f.id)).toEqual(["f1"]);
    expect(state.filing.entries).toHaveLength(2);
  });

  it("a later filing that adds nothing does not take the line away from the earlier one", () => {
    const a = filing("f1", [entry("1 · Market size")]);
    const nothing = filing("f2", [], {
      notAdded: { text: "Not added: nothing new", suggestedTitle: "x", answer: null },
    });
    const state = mergeIntoTurn(filed(a), filed(nothing)) as Filed;
    expect(filedSummary(state)).toMatchObject({ kind: "single" });
  });

  it("after a reload the stored filings of one answer fold into one state", () => {
    const answerId = "22222222-2222-4222-8222-222222222222";
    type Msg = {
      role: "user" | "assistant";
      content: string;
      messageId?: string;
      filing?: FilingState;
    };
    const fl = (id: string, where: string) =>
      restoredFilingState(filing(id, [entry(where)], { forMessageId: answerId }));
    const msgs: Msg[] = [
      { role: "user", content: "Put it in" },
      { role: "assistant", content: "", filing: fl("f1", "1 · Market size") },
      { role: "assistant", content: "", filing: fl("f2", "2 · Prices") },
      { role: "assistant", content: "", filing: fl("f3", "3 · Players") },
      { role: "assistant", content: "Done.", messageId: answerId },
    ];
    const out = foldFilingPairs(msgs, msgs).messages;
    expect(out).toHaveLength(2);
    const state = out[1]!.filing as Filed;
    expect(turnFilings(state).map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
  });
});

describe("the compact wording", () => {
  it("one part keeps today's wording (a single entry)", () => {
    const s = filedSummary(filed(filing("f1", [entry("2 · Suppliers", { what: "table" })])));
    expect(s).toMatchObject({ kind: "single" });
    expect(s?.kind === "single" && s.entry.where).toBe("2 · Suppliers");
  });

  it("three parts are all named", () => {
    const s = filedSummary(filed(filing("f1", parts(3))));
    expect(s).toMatchObject({
      kind: "several",
      text: "Added 3 parts to the simpledoc: Cover, Market size, Growth",
    });
  });

  it("twelve parts name three and count the rest", () => {
    const s = filedSummary(filed(filing("f1", parts(12))));
    expect(s).toMatchObject({
      kind: "several",
      count: 12,
      text: "Added 12 parts to the simpledoc: Cover, Market size, Growth and 9 more",
    });
  });

  it("an edit of the simpledoc says its own line; beside a filing, after it", () => {
    const edit = filing(
      "edit-1",
      [entry("part 2 · Pricing", { kind: "rewrote", what: "2 paragraphs", sid: "s2" })],
      { line: "Rewrote 2 paragraphs in part 2 · Pricing" }
    );
    expect(filedSummary(filed(edit))).toMatchObject({
      kind: "several",
      text: "Rewrote 2 paragraphs in part 2 · Pricing",
      show: { sid: "s2" },
    });
    const added = filing("f1", [entry("3 · Outlook", { what: "a table" })]);
    expect(filedSummary(filed(edit, [added]))).toMatchObject({
      // The part is named by its title (staging 12 Nov: "to 1 · Compressor Technique" read as a stray "1").
      text: "Added a table to Outlook; Rewrote 2 paragraphs in part 2 · Pricing",
    });
    expect(filedSummary(filed({ ...edit, undone: true }))).toBeNull();
  });

  it("Show opens at the first part of the turn", () => {
    const a = filing("f1", [entry("1. Cover", { sid: "first" })]);
    const b = filing("f2", [entry("2. Market size", { sid: "second" })]);
    const s = filedSummary(filed(b, [a]));
    expect(s?.show.filing.id).toBe("f1");
    expect(s?.show.sid).toBe("first");
  });

  it("names read without their number", () => {
    expect(partName("1 · Market size")).toBe("Market size");
    expect(partName("2. Players")).toBe("Players");
    expect(partName("Executive summary")).toBe("Executive summary");
    expect(namesSentence(["a", "b", "c", "d"])).toBe("a, b, c and 1 more");
  });
});

describe("undo takes back the whole turn", () => {
  const a = filing("f1", [entry("1. Cover")]);
  const b = filing("f2", [entry("2. Market size")]);
  const c = filing("f3", [entry("3. Growth")]);
  const state = filed(c, [a, b]);
  const describeErr = (e: unknown) => (e instanceof Error ? e.message : "failed");

  it("calls the per-filing undo newest first, and reads as fully taken back", async () => {
    const calls: string[] = [];
    const undoOne = vi.fn(async (f: Filing) => {
      calls.push(f.id);
      return { ok: true as const, filing: { ...f, undone: true } };
    });
    const { filings, reason } = await undoTurn(state, undoOne, describeErr);
    expect(calls).toEqual(["f3", "f2", "f1"]);
    expect(reason).toBeUndefined();
    const after: Filed = { ...state, ...withFilings(state, filings) };
    expect(turnTakenBack(after)).toBe(true);
    expect(turnPartlyTakenBack(after)).toBe(false);
  });

  it("goes on past one that cannot be taken back and says exactly which", async () => {
    const undoOne = vi.fn(async (f: Filing) =>
      f.id === "f2"
        ? { ok: false as const, reason: "That part changed since; use the version list" }
        : { ok: true as const, filing: { ...f, undone: true } }
    );
    const { filings, reason } = await undoTurn(state, undoOne, describeErr);
    expect(undoOne.mock.calls.map(([f]) => f.id)).toEqual(["f3", "f2", "f1"]);
    expect(reason).toBe("That part changed since; use the version list");
    const after: Filed = { ...state, ...withFilings(state, filings) };
    expect(turnTakenBack(after)).toBe(false);
    expect(turnPartlyTakenBack(after)).toBe(true);
    expect(partialUndoLine(after)).toBe(
      "Taken back: Cover, Growth. Could not take back: Market size."
    );
  });

  it("a call that throws counts as one that could not be taken back", async () => {
    const undoOne = vi.fn(async (f: Filing) => {
      if (f.id === "f3") throw new Error("offline");
      return { ok: true as const, filing: { ...f, undone: true } };
    });
    const { filings, reason } = await undoTurn(state, undoOne, describeErr);
    expect(reason).toBe("offline");
    const after: Filed = { ...state, ...withFilings(state, filings) };
    expect(partialUndoLine(after)).toBe(
      "Taken back: Cover, Market size. Could not take back: Growth."
    );
  });

  it("filings already taken back are not called again (Try again retries the rest)", async () => {
    const half = filed(c, [{ ...a, undone: true }, b]);
    const undoOne = vi.fn(async (f: Filing) => ({
      ok: true as const,
      filing: { ...f, undone: true },
    }));
    await undoTurn(half, undoOne, describeErr);
    expect(undoOne.mock.calls.map(([f]) => f.id)).toEqual(["f3", "f2"]);
  });
});

describe("the report emptied by Undo", () => {
  const a = filing("f1", [entry("1. Cover")]);
  const gone = { ...a, undone: true };

  it("is true only when something was put in and all of it was taken back", () => {
    expect(threadReportEmptied([])).toBe(false);
    expect(threadReportEmptied([filed(filing("f0", []))])).toBe(false);
    expect(threadReportEmptied([filed(a)])).toBe(false);
    expect(threadReportEmptied([filed(gone)])).toBe(true);
  });

  it("stays false while any turn's part is still in, or a part could not be taken back", () => {
    const b = filing("f2", [entry("2. Market size")]);
    expect(threadReportEmptied([filed(gone), filed(b)])).toBe(false);
    expect(threadReportEmptied([filed(b, [gone])])).toBe(false);
    expect(threadReportEmptied([undefined, filed(gone)])).toBe(true);
  });
});
