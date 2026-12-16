// @vitest-environment jsdom

/**
 * simplesheets phase 1, the web: Moe's change to a simplesheet shows its own line under the answer, with Open, Keep and
 * Undo. Undo goes through the API's undo (POST /moe/file/:id/undo); Keep settles the line. A turn that also put
 * something in the report keeps that line as it was. After a reload the change sits under the turn's answer, never in
 * an empty bubble of its own.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SIMPLESHEET_LINES_DEFAULT, type Filing } from "@simplesurface/shared";

const apiFetch = vi.fn();
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

import { FilingView, type FilingHandlers } from "../filing-view";
import { foldFilingPairs, restoredFilingState } from "../restore";
import { isSheetChange, mergeIntoTurn, turnTakenBack } from "../turn";
import { EDIT_SIMPLESHEET_TOOL, filingHasContent, type FilingState } from "../types";
import { apiUndoSheetChange, __resetSheetLinesForTests } from "@/lib/api-simplesheets";

const SHEET = "33333333-3333-4333-8333-333333333333";
const DOC = "11111111-1111-4111-8111-111111111111";

function sheetChange(over: Partial<Filing> = {}): Filing {
  return {
    id: "edit-r1-a",
    threadId: "r1",
    documentId: SHEET,
    documentTitle: "Heat pump model.xlsx",
    createdReport: false,
    versionId: null,
    entries: [],
    question: null,
    offPlan: null,
    notAdded: null,
    next: [],
    nudge: null,
    notFiled: null,
    undone: false,
    line: "Changed 2 cells in Heat pump model.xlsx",
    costUsd: 0,
    createdAt: "2026-11-18T10:00:00.000Z",
    ...over,
  };
}

function reportFiling(over: Partial<Filing> = {}): Filing {
  return sheetChange({
    id: "f1",
    documentId: DOC,
    documentTitle: "Heat pumps",
    line: undefined,
    entries: [
      { changeId: "c1", where: "2 · Market", sid: "s2", kind: "added_to_part", what: "table" },
    ],
    ...over,
  });
}

function handlers(sheet?: FilingHandlers["sheet"]): FilingHandlers {
  return {
    onShow: vi.fn(),
    onUndo: vi.fn(),
    onRetry: vi.fn(),
    onAnswerQuestion: vi.fn(),
    onAnswerOffPlan: vi.fn(),
    onAddAsPart: vi.fn(),
    onPickNext: vi.fn(),
    onNudgeLink: vi.fn(),
    ...(sheet ? { sheet } : {}),
  };
}

const filed = (f: Filing, earlier?: Filing[]): FilingState => ({
  kind: "filed",
  key: "k1",
  filing: f,
  ...(earlier ? { earlier } : {}),
});

beforeEach(() => {
  __resetSheetLinesForTests();
  window.localStorage.clear();
  apiFetch.mockReset();
  // The Bench's words fail to load: the shared defaults stand.
  apiFetch.mockRejectedValue(new Error("offline"));
});

afterEach(cleanup);

describe("a simplesheet change, recognised", () => {
  it("is a filing with its line and no entries; the report's filings are not", () => {
    expect(isSheetChange(sheetChange())).toBe(true);
    expect(isSheetChange(reportFiling())).toBe(false);
    expect(isSheetChange(reportFiling({ line: "Rewrote 1 paragraph in part 2" }))).toBe(false);
    expect(filingHasContent(sheetChange())).toBe(true);
    expect(EDIT_SIMPLESHEET_TOOL).toBe("edit_simplesheet");
  });

  it("joins the turn's line beside what went in the report, and is never 'taken back out of the simpledoc'", () => {
    const first = filed(sheetChange());
    const both = mergeIntoTurn(first, filed(reportFiling()), { dropUndone: true });
    expect(both.kind === "filed" && both.earlier?.map((f) => f.id)).toEqual(["edit-r1-a"]);
    const two = mergeIntoTurn(first, filed(sheetChange({ id: "edit-r1-b" })));
    expect(two.kind === "filed" && two.earlier?.map((f) => f.id)).toEqual(["edit-r1-a"]);
    const undone = filed(sheetChange({ undone: true }));
    expect(undone.kind === "filed" && turnTakenBack(undone)).toBe(false);
  });
});

describe("the change's line under the answer", () => {
  it("says what changed, with Open, Keep and Undo", () => {
    const onOpen = vi.fn();
    render(
      <FilingView
        state={filed(sheetChange())}
        handlers={handlers({ onOpen, onUndo: vi.fn() })}
        chatId="r1"
      />
    );
    expect(screen.getByTestId("moe-sheet-change").textContent).toContain(
      "Changed 2 cells in Heat pump model.xlsx"
    );
    fireEvent.click(screen.getByTestId("moe-sheet-change-open"));
    expect(onOpen).toHaveBeenCalledWith(SHEET);
    expect(screen.getByTestId("moe-sheet-change-keep").textContent).toBe(
      SIMPLESHEET_LINES_DEFAULT.keep
    );
    expect(screen.getByTestId("moe-sheet-change-undo").textContent).toBe(
      SIMPLESHEET_LINES_DEFAULT.undo
    );
    // Nothing went in the report: no report line, no "Taken back".
    expect(screen.queryByTestId("moe-filed-line")).toBeNull();
    expect(screen.queryByTestId("moe-filing-undone")).toBeNull();
  });

  it("Keep settles it: no Keep or Undo, and it stays settled on the next render", () => {
    const view = render(
      <FilingView
        state={filed(sheetChange())}
        handlers={handlers({ onOpen: vi.fn(), onUndo: vi.fn() })}
        chatId="r1"
      />
    );
    fireEvent.click(screen.getByTestId("moe-sheet-change-keep"));
    expect(screen.getByTestId("moe-sheet-change-kept").textContent).toBe(
      SIMPLESHEET_LINES_DEFAULT.kept
    );
    expect(screen.queryByTestId("moe-sheet-change-undo")).toBeNull();
    view.unmount();
    render(
      <FilingView
        state={filed(sheetChange())}
        handlers={handlers({ onOpen: vi.fn(), onUndo: vi.fn() })}
        chatId="r1"
      />
    );
    expect(screen.queryByTestId("moe-sheet-change-keep")).toBeNull();
  });

  it("Undo goes through the handler; a refusal says why, in the API's words or the held line", async () => {
    const onUndo = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "That part changed since.", held: false })
      .mockResolvedValueOnce({ ok: false, reason: null, held: true });
    render(
      <FilingView
        state={filed(sheetChange())}
        handlers={handlers({ onOpen: vi.fn(), onUndo })}
        chatId="r1"
      />
    );
    await act(async () => fireEvent.click(screen.getByTestId("moe-sheet-change-undo")));
    expect(onUndo).toHaveBeenCalledWith(expect.objectContaining({ id: "edit-r1-a" }));
    expect(screen.getByTestId("moe-sheet-change-notice").textContent).toBe(
      "That part changed since."
    );
    await act(async () => fireEvent.click(screen.getByTestId("moe-sheet-change-undo")));
    expect(screen.getByTestId("moe-sheet-change-notice").textContent).toBe(
      SIMPLESHEET_LINES_DEFAULT.undo_held
    );
  });

  it("an undone change says so, by the file's name, with nothing to press", () => {
    render(
      <FilingView
        state={filed(sheetChange({ undone: true }))}
        handlers={handlers({ onOpen: vi.fn(), onUndo: vi.fn() })}
        chatId="r1"
      />
    );
    expect(screen.getByTestId("moe-sheet-change-undone").textContent).toBe(
      "Undone. Heat pump model.xlsx is back as it was before this change."
    );
    expect(screen.queryByTestId("moe-sheet-change-undo")).toBeNull();
  });

  it("a turn that also filed into the report shows both lines, each with its own Undo", () => {
    const h = handlers({ onOpen: vi.fn(), onUndo: vi.fn() });
    render(<FilingView state={filed(reportFiling(), [sheetChange()])} handlers={h} chatId="r1" />);
    expect(screen.getByTestId("moe-filed-line").textContent).toContain("Market");
    expect(screen.getByTestId("moe-sheet-change")).toBeTruthy();
    fireEvent.click(screen.getByTestId("moe-filed-undo"));
    expect(h.onUndo).toHaveBeenCalledWith("k1");
  });

  it("a change copied in from another chat shows its words only", () => {
    render(
      <FilingView
        state={filed(sheetChange())}
        handlers={handlers({ onOpen: vi.fn(), onUndo: vi.fn() })}
        chatId="another"
      />
    );
    expect(screen.getByTestId("moe-sheet-change")).toBeTruthy();
    expect(screen.queryByTestId("moe-sheet-change-undo")).toBeNull();
    expect(screen.queryByTestId("moe-sheet-change-keep")).toBeNull();
  });

  it("uses the Bench's words once they load", async () => {
    apiFetch.mockImplementation((path: string) =>
      path === "/documents/simplesheets/lines"
        ? Promise.resolve({ keep: "Keep it", undo: "Take it back" })
        : Promise.reject(new Error("no"))
    );
    render(
      <FilingView
        state={filed(sheetChange())}
        handlers={handlers({ onOpen: vi.fn(), onUndo: vi.fn() })}
        chatId="r1"
      />
    );
    await waitFor(() =>
      expect(screen.getByTestId("moe-sheet-change-undo").textContent).toBe("Take it back")
    );
    expect(screen.getByTestId("moe-sheet-change-keep").textContent).toBe("Keep it");
  });
});

describe("Undo through the API's undo route", () => {
  it("posts to /moe/file/:id/undo and reads the undone filing back", async () => {
    apiFetch.mockResolvedValue(sheetChange({ undone: true }));
    const r = await apiUndoSheetChange("edit-r1-a");
    expect(apiFetch).toHaveBeenCalledWith("/moe/file/edit-r1-a/undo", { method: "POST" });
    expect(r.ok && r.filing.undone).toBe(true);
  });

  it("a 409 is a refusal with the API's reason, or the check-out held by someone else", async () => {
    apiFetch.mockRejectedValueOnce(
      Object.assign(new Error("HTTP 409"), { status: 409, body: { reason: "It changed." } })
    );
    expect(await apiUndoSheetChange("x")).toEqual({
      ok: false,
      reason: "It changed.",
      held: false,
    });
    apiFetch.mockRejectedValueOnce(
      Object.assign(new Error("checked_out"), { status: 409, body: { error: "checked_out" } })
    );
    expect(await apiUndoSheetChange("x")).toEqual({ ok: false, reason: null, held: true });
    apiFetch.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
    await expect(apiUndoSheetChange("x")).rejects.toThrow("boom");
  });
});

describe("after a reload", () => {
  type Msg = {
    role: "user" | "assistant";
    content: string;
    messageId?: string;
    filing?: FilingState;
    work?: unknown;
  };
  const user: Msg = { role: "user", content: "Set growth to 6%" };
  const change: Msg = {
    role: "assistant",
    content: "",
    filing: restoredFilingState(sheetChange()),
  };
  const answer: Msg = { role: "assistant", content: "Done: growth is 6% now.", messageId: "a1" };

  it("the change goes under the turn's answer: no empty bubble before it", () => {
    const out = foldFilingPairs([user, change, answer], ["u", "f", "a"]);
    expect(out.messages).toHaveLength(2);
    expect(out.messages[1]!.content).toBe("Done: growth is 6% now.");
    expect(out.messages[1]!.filing?.kind).toBe("filed");
    expect(out.raws).toEqual(["u", "a"]);
  });

  it("two changes in one turn both go under its answer", () => {
    const second: Msg = {
      role: "assistant",
      content: "",
      filing: restoredFilingState(sheetChange({ id: "edit-r1-b" })),
    };
    const out = foldFilingPairs([user, change, second, answer], ["u", "f1", "f2", "a"]);
    expect(out.messages).toHaveLength(2);
    const st = out.messages[1]!.filing;
    expect(st?.kind === "filed" && [st.filing.id, ...(st.earlier ?? []).map((f) => f.id)]).toEqual([
      "edit-r1-b",
      "edit-r1-a",
    ]);
  });

  it("a change with no answer after it (the turn stopped) stays where it was", () => {
    const next: Msg = { role: "user", content: "Again" };
    const out = foldFilingPairs([user, change, next], ["u", "f", "n"]);
    expect(out.messages).toHaveLength(3);
    expect(out.raws).toEqual(["u", "f", "n"]);
  });

  it("H7: a stopped turn's change goes under its done line", () => {
    const done: Msg = { role: "assistant", content: "", work: { rounds: 1 } };
    const out = foldFilingPairs([user, change, done], ["u", "f", "d"]);
    expect(out.messages).toHaveLength(2);
    expect(out.messages[1]!.work).toBeTruthy();
    expect(out.messages[1]!.filing?.kind).toBe("filed");
    expect(out.raws).toEqual(["u", "d"]);
  });
});
