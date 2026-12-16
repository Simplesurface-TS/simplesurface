/**
 * Moe's edit_file on the page (lib/editor-moe-apply.ts): the line under the answer is written from the editor's
 * read-back, and an edit reaches the editor once, opening the file first when another one is open.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MoeEditOutcome } from "@simplesurface/shared";
import {
  applyMoeEdit,
  editLine,
  editLinesFromToolCalls,
  editOutcomeLine,
  foldEditLines,
  isMoeEditSent,
  outcomeOf,
} from "../editor-moe-apply";
import { setEditorRef } from "../document-editor-ref";
import { useWorkspaceStore } from "../workspace-store";
import { addCreatedDocument } from "../document-store";

vi.mock("../document-store", async (orig) => ({
  ...(await orig()),
  addCreatedDocument: vi.fn(async () => {}),
}));
import type { OnlyOfficeEditorHandle } from "@/components/workspace/onlyoffice-editor";

const DOC = "11111111-2222-4333-8444-555555555555";

describe("the line under the answer", () => {
  it("says what changed, from the read-back", () => {
    expect(
      editLine("Q3 plan.docx", {
        applied: true,
        results: [
          { n: 0, op: "replace", done: true, before: "a", after: "b" },
          { n: 1, op: "replace", done: true, before: "c", after: "d" },
        ],
      })
    ).toBe("Edited 2 paragraphs in Q3 plan.docx. Ctrl+Z in the file takes it back.");
    expect(
      editLine("Q3 plan.docx", {
        applied: true,
        results: [
          { n: 0, op: "replace", done: false, before: "a", after: "x" },
          { n: 1, op: "insert_after", done: true, before: "c", after: "d\ne" },
        ],
      })
    ).toBe(
      "Edited 3 paragraphs in Q3 plan.docx (1 rewritten and 2 added). One of them doesn't read as Moe wrote it; check the file. Ctrl+Z in the file takes it back."
    );
  });

  it("says the edit failed, and why, in plain words: never the words of an edit with nothing to do (walk 11 Nov)", () => {
    expect(
      editLine("Q3 plan.docx", {
        applied: false,
        refused: [{ n: 0, why: "rich", kinds: ["image", "footnote"] }],
      })
    ).toBe(
      "Moe's edit to Q3 plan.docx didn't go through: a paragraph also holds a picture and a footnote mark, which rewriting it would drop. The file is as it was."
    );
    expect(
      editLine("Q3 plan.docx", { applied: false, refused: [{ n: 1, why: "changed" }] })
    ).toMatch(
      /^Moe's edit to Q3 plan\.docx didn't go through: a paragraph Moe meant to change no longer reads as it did/
    );
    expect(editLine("Q3 plan.docx", null, "not_opened")).toBe(
      "Moe's edit to Q3 plan.docx didn't go through: it did not open in the editor. The file is as it was."
    );
    expect(editLine("Brief.docx", { applied: false, refused: [{ n: 0, why: "ambiguous" }] })).toBe(
      "Moe's edit to Brief.docx didn't go through: a paragraph Moe meant to change appears more than once. The file is as it was."
    );
  });
});

describe("applying Moe's edit", () => {
  afterEach(() => setEditorRef("word", null));

  function editor(documentId: string) {
    const editParagraphs = vi.fn(async () => ({
      applied: true as const,
      results: [{ n: 0, op: "delete", done: true, before: "x" }],
    }));
    const h = {
      documentId: () => documentId,
      waitForReady: async () => {},
      editParagraphs,
    } as unknown as OnlyOfficeEditorHandle;
    return { h, editParagraphs };
  }

  it("opens the file when another is open, applies once, and ignores a replayed frame", async () => {
    const other = editor("other-doc");
    setEditorRef("word", other.h);
    const target = editor(DOC);
    const openTab = vi.fn(() => setEditorRef("word", target.h));
    const real = useWorkspaceStore.getState().openTab;
    useWorkspaceStore.setState({ openTab });
    try {
      const sent = {
        documentId: DOC,
        name: "Q3 plan.docx",
        ops: [{ op: "delete" as const, before: "x" }],
      };
      expect(isMoeEditSent(sent)).toBe(true);
      const done = await applyMoeEdit(sent, "edit-file-r1-1");
      expect(done?.line).toBe(
        "Edited 1 paragraph in Q3 plan.docx (1 deleted). Ctrl+Z in the file takes it back."
      );
      expect(done?.outcome).toEqual({
        status: "applied",
        count: 1,
        rewritten: 0,
        added: 0,
        deleted: 1,
        off: 0,
      });
      expect(openTab).toHaveBeenCalledWith(DOC, "docx");
      expect(target.editParagraphs).toHaveBeenCalledTimes(1);
      expect(other.editParagraphs).not.toHaveBeenCalled();
      expect(await applyMoeEdit(sent, "edit-file-r1-1")).toBeNull();
      expect(target.editParagraphs).toHaveBeenCalledTimes(1);
      expect(addCreatedDocument).not.toHaveBeenCalled();
    } finally {
      useWorkspaceStore.setState({ openTab: real });
    }
  });

  it("lists the copy kept before the edit with the workspace's files, and names it in the line", async () => {
    const target = editor(DOC);
    setEditorRef("word", target.h);
    const copy = {
      documentId: "77777777-2222-4333-8444-555555555555",
      name: "Q3 plan (before Moe's edit).docx",
    };
    const done = await applyMoeEdit(
      { documentId: DOC, name: "Q3 plan.docx", ops: [{ op: "delete", before: "x" }], copy },
      "edit-file-r2-1"
    );
    expect(addCreatedDocument).toHaveBeenCalledWith(copy.documentId);
    expect(done?.line).toBe(
      "Edited 1 paragraph in Q3 plan.docx (1 deleted). Ctrl+Z in the file takes it back. A copy, Q3 plan (before Moe's edit).docx, keeps it as last saved before the edit."
    );
  });

  it("an edit the editor refused lists no copy in the sidebar (walk 11 Nov: a stray '(before Moe's edit)')", async () => {
    const target = editor(DOC);
    target.editParagraphs.mockResolvedValueOnce({
      applied: false,
      refused: [{ n: 0, why: "ambiguous" }],
    } as never);
    setEditorRef("word", target.h);
    vi.mocked(addCreatedDocument).mockClear();
    const done = await applyMoeEdit(
      {
        documentId: DOC,
        name: "Q3 plan.docx",
        ops: [{ op: "replace", before: "Title", text: "Title, 2024" }],
        copy: {
          documentId: "77777777-2222-4333-8444-555555555556",
          name: "Q3 plan (before Moe's edit).docx",
        },
      },
      "edit-file-r3-1"
    );
    expect(done?.outcome.status).toBe("refused");
    expect(addCreatedDocument).not.toHaveBeenCalled();
  });
});

describe("the stored outcome", () => {
  const refusedRes = {
    applied: false as const,
    refused: [{ n: 0, why: "rich", kinds: ["image", "link"] }],
  };

  it("keys what the editor refused, and the line is the same from the outcome as live", () => {
    const outcome = outcomeOf(refusedRes);
    expect(outcome).toEqual({
      status: "refused",
      count: 0,
      reasons: ["rich"],
      kinds: ["image", "link"],
    });
    expect(editOutcomeLine("Q3 plan.docx", outcome)).toBe(editLine("Q3 plan.docx", refusedRes));
    expect(outcomeOf(null, "not_opened")).toEqual({
      status: "failed",
      count: 0,
      reasons: ["not_opened"],
    });
    expect(outcomeOf({ applied: false, refused: [{ n: 0, why: "no_before" }] }).reasons).toEqual([
      "incomplete",
    ]);
  });

  it("a reloaded answer shows the line from the stored outcome of its edit_file call", () => {
    const call = (outcome: unknown) => ({
      tool_use_id: "edit-file-r1-1",
      name: "edit_file",
      input: { documentId: DOC, name: "Q3 plan.docx", changes: 1 },
      output: { outcome },
    });
    expect(editLinesFromToolCalls([call(outcomeOf(refusedRes))])).toEqual([
      {
        id: "edit-file-r1-1",
        text: "Moe's edit to Q3 plan.docx didn't go through: a paragraph also holds a picture and a link, which rewriting it would drop. The file is as it was.",
      },
    ]);
    expect(
      editLinesFromToolCalls([
        call({ status: "applied", count: 1, rewritten: 1, added: 0, deleted: 0, off: 0 }),
      ])[0]?.text
    ).toBe("Edited 1 paragraph in Q3 plan.docx. Ctrl+Z in the file takes it back.");
    // Not reported (null), or not an outcome: no line.
    expect(editLinesFromToolCalls([call(null), call({ status: "x" })])).toEqual([]);
    expect(editLinesFromToolCalls([{ name: "web_search", output: {} }])).toEqual([]);
  });

  it("names the copy kept before the edit when the file changed, live and after a reload", () => {
    const applied = { status: "applied", count: 1, rewritten: 1, added: 0, deleted: 0, off: 0 };
    const copy = "Q3 plan (before Moe's edit).docx";
    const line =
      "Edited 1 paragraph in Q3 plan.docx. Ctrl+Z in the file takes it back. A copy, Q3 plan (before Moe's edit).docx, keeps it as last saved before the edit.";
    expect(editOutcomeLine("Q3 plan.docx", applied as MoeEditOutcome, copy)).toBe(line);
    expect(
      editLinesFromToolCalls([
        {
          tool_use_id: "edit-file-r1-1",
          name: "edit_file",
          input: { documentId: DOC, name: "Q3 plan.docx", changes: 1, copy },
          output: { outcome: applied },
        },
      ])[0]?.text
    ).toBe(line);
    // Nothing changed: the file is as it was, so the copy is not named.
    expect(
      editOutcomeLine("Q3 plan.docx", { status: "refused", count: 0, reasons: ["changed"] }, copy)
    ).not.toContain("A copy");
  });

  it("folds the saved edit message into its answer, the next one of the turn, else the one before", () => {
    const line = { id: "e1", text: "Nothing was changed in Q3 plan.docx: x." };
    const msgs = [
      { role: "user" as const, content: "shorten it" },
      { role: "assistant" as const, content: "", editLines: [line] },
      { role: "assistant" as const, content: "Changing it." },
      { role: "user" as const, content: "and this" },
      { role: "assistant" as const, content: "Done." },
      { role: "assistant" as const, content: "", editLines: [{ ...line, id: "e2" }] },
    ];
    const raws = msgs.map((_, i) => i);
    const out = foldEditLines(msgs, raws);
    expect(out.messages.map((m) => m.content)).toEqual([
      "shorten it",
      "Changing it.",
      "and this",
      "Done.",
    ]);
    expect(out.raws).toEqual([0, 2, 3, 4]);
    expect(out.messages[1]?.editLines).toEqual([line]);
    expect(out.messages[3]?.editLines?.map((l) => l.id)).toEqual(["e2"]);
  });
});
