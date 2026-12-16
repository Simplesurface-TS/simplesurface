/**
 * Moe's edit_file (moe-next/edit-file.ts): what code refuses before anything reaches the page (a file that is not a
 * DOCX of the workspace, malformed changes, a rewrite of a paragraph the editor marked as holding more than text), what
 * it sends, and the turn's fact the answer check reads.
 */
import { describe, expect, it } from "vitest";
import {
  EDIT_FILE_COPY_KEPT,
  EDIT_FILE_RESULTS,
  EDIT_FILE_SPEC,
  editFileTool,
  editOps,
  editOutcomeText,
  type EditCopy,
  type EditFileSent,
  type EditTarget,
} from "../edit-file.js";
import { MOE } from "../agent.js";
import { toolSpecs } from "../tools.js";

const DOC = "11111111-2222-4333-8444-555555555555";
const files: Record<string, EditTarget> = {
  [`document://${DOC}`]: { documentId: DOC, name: "Q3 plan.docx", format: "docx" },
  "document://deck": { documentId: "deck", name: "Board.pptx", format: "pptx" },
};

const COPY = {
  documentId: "77777777-2222-4333-8444-555555555555",
  name: "Q3 plan (before Moe's edit).docx",
};
const OTHER = "99999999-2222-4333-8444-555555555555";
files[`document://${OTHER}`] = { documentId: OTHER, name: "Notes.docx", format: "docx" };

/** `allowed`: the files quoted or read this turn (Q3 plan.docx unless said); `log`: copies, sends and drops, in order. */
function tool(
  rich: { documentId: string; text: string; rich: string[] }[] = [],
  opts: {
    allowed?: string[];
    copy?: (typeof COPY & { created?: boolean }) | null;
    canSend?: () => boolean | Promise<boolean>;
    send?: (s: EditFileSent) => boolean | void | Promise<boolean | void>;
    dropCopy?: (c: EditCopy) => void | Promise<void>;
    lease?: (documentId: string) => Promise<string | null>;
  } = {}
) {
  const sent: EditFileSent[] = [];
  const log: string[] = [];
  const allowed = new Set(opts.allowed ?? [DOC, "deck"]);
  const run = editFileTool({
    find: async (ref) => files[ref] ?? null,
    rich,
    ...(opts.canSend ? { canSend: opts.canSend } : {}),
    ...(opts.lease ? { lease: opts.lease } : {}),
    allowed: (id) => allowed.has(id),
    keepCopy: async (t) => {
      log.push(`copy ${t.name}`);
      if (opts.copy === null) return null;
      return opts.copy ?? COPY;
    },
    dropCopy: async (c) => {
      log.push(`drop ${c.name}`);
      await opts.dropCopy?.(c);
    },
    send: (s) => {
      log.push(`send ${s.name}`);
      if (opts.send) return opts.send(s);
      sent.push(s);
    },
  });
  return { run, sent, log };
}

describe("edit_file", () => {
  it("K7: a file someone else has checked out is left alone: no copy, nothing sent, their line to Moe", async () => {
    const line = "Priya is editing Q3 plan.docx, so I've left it alone.";
    const t = tool([], { lease: async () => line });
    const res = await t.run({
      file: `document://${DOC}`,
      ops: [{ op: "delete", before: "Old note." }],
    });
    expect(res).toEqual({ text: line, sent: null });
    expect(t.log).toEqual([]);
  });

  it("is one of Moe's tools, with its words as bench content", () => {
    expect(MOE.tools).toContain("edit_file");
    const [spec] = toolSpecs(["edit_file"]);
    expect(spec!.function.name).toBe("edit_file");
    expect(spec!.function.description).toBe(EDIT_FILE_SPEC.function.description);
    expect(spec!.function.description).toMatch(/never that it is done/);
  });

  it("sends the changes to the page and tells Moe to say what it is changing, not that it changed", async () => {
    const t = tool();
    const res = await t.run({
      file: `document://${DOC}`,
      ops: [
        { op: "replace", before: "Revenue grew a lot.", text: "Revenue grew 12%.", index: 4 },
        { op: "insert_after", before: "Outlook.", text: "Risks remain." },
        { op: "delete", before: "Old note." },
      ],
    });
    expect(t.sent).toEqual([
      {
        documentId: DOC,
        name: "Q3 plan.docx",
        ops: [
          { op: "replace", before: "Revenue grew a lot.", text: "Revenue grew 12%.", index: 4 },
          { op: "insert_after", before: "Outlook.", text: "Risks remain." },
          { op: "delete", before: "Old note." },
        ],
        copy: COPY,
      },
    ]);
    expect(res.text).toMatch(/1 rewrite, 1 addition and 1 deletion for Q3 plan\.docx/);
    expect(res.text).toMatch(/not that it is done/);
    expect(EDIT_FILE_RESULTS.sent).not.toMatch(/\{\{copy\}\}/);
    expect(EDIT_FILE_COPY_KEPT).toBe("A copy, {{copy}}, was kept first.");
    expect(res.text).toContain("A copy, Q3 plan (before Moe's edit).docx, was kept first.");
  });

  it("refuses a file that is not a DOCX of the workspace, and sends nothing", async () => {
    const t = tool();
    const missing = await t.run({ file: "document://nope", ops: [{ op: "delete", before: "x" }] });
    expect(missing.sent).toBeNull();
    expect(missing.text).toMatch(/no DOCX file/);
    const deck = await t.run({ file: "document://deck", ops: [{ op: "delete", before: "x" }] });
    expect(deck.text).toMatch(/Board\.pptx is not a DOCX/);
    expect(t.sent).toEqual([]);
  });

  it("changes only a DOCX quoted or read this turn: any other is refused, with nothing copied or sent", async () => {
    const t = tool();
    const res = await t.run({
      file: `document://${OTHER}`,
      ops: [{ op: "delete", before: "x" }],
    });
    expect(res.sent).toBeNull();
    expect(res.text).toBe(
      "Nothing was changed in Notes.docx: a DOCX can be changed only when the analyst quoted it or you read it this turn. Read it with read first, then make the change."
    );
    expect(t.log).toEqual([]);
    // Quoted (or read) this turn: it goes through.
    const ok = tool([], { allowed: [OTHER] });
    const sent = await ok.run({
      file: `document://${OTHER}`,
      ops: [{ op: "delete", before: "x" }],
    });
    expect(sent.sent?.documentId).toBe(OTHER);
  });

  it("keeps one copy of the file per turn, before its first edit, and names it", async () => {
    const t = tool();
    const ops = [{ op: "delete", before: "x" }];
    const first = await t.run({ file: `document://${DOC}`, ops });
    const second = await t.run({ file: `document://${DOC}`, ops });
    expect(t.log).toEqual(["copy Q3 plan.docx", "send Q3 plan.docx", "send Q3 plan.docx"]);
    expect(first.sent?.copy).toBe(COPY);
    expect(second.sent?.copy).toBe(COPY);
    expect(first.text).toContain(COPY.name);
  });

  it("does not keep a copy when the turn was stopped before the edit was sent", async () => {
    const t = tool([], { canSend: () => false });
    const res = await t.run({ file: `document://${DOC}`, ops: [{ op: "delete", before: "x" }] });
    expect(res).toEqual({
      text: "Nothing was changed: this turn was stopped before the edit was sent.",
      sent: null,
    });
    expect(t.log).toEqual([]);
    expect(t.sent).toEqual([]);
  });

  it("removes a copy it just kept when the edit is not sent", async () => {
    const t = tool([], { send: () => false });
    const res = await t.run({ file: `document://${DOC}`, ops: [{ op: "delete", before: "x" }] });
    expect(res).toEqual({
      text: "Nothing was changed: this turn was stopped before the edit was sent.",
      sent: null,
    });
    expect(t.log).toEqual([
      "copy Q3 plan.docx",
      "send Q3 plan.docx",
      "drop Q3 plan (before Moe's edit).docx",
    ]);
    expect(t.sent).toEqual([]);
  });

  it("leaves an existing pre-edit copy in place when this send does not land", async () => {
    const t = tool([], { copy: { ...COPY, created: false }, send: () => false });
    const res = await t.run({ file: `document://${DOC}`, ops: [{ op: "delete", before: "x" }] });
    expect(res.sent).toBeNull();
    expect(res.text).toMatch(/stopped before the edit was sent/);
    expect(t.log).toEqual(["copy Q3 plan.docx", "send Q3 plan.docx"]);
  });

  it("a rewrite to the words already there sends nothing and keeps no copy: nothing needed changing (walk 11 Nov)", async () => {
    const t = tool();
    const title = "European industrial vacuum pumps, 2024–2030";
    const res = await t.run({
      file: `document://${DOC}`,
      ops: [{ op: "replace", before: title, text: ` ${title} ` }],
    });
    expect(res.sent).toBeNull();
    expect(res.text).toBe(
      `Nothing needed changing in Q3 plan.docx: "${title}" already reads exactly as you asked, so nothing was sent to the editor and no copy was kept. Tell the analyst it already reads that way.`
    );
    expect(t.log).toEqual([]);
  });

  it("with real changes beside it, a rewrite to the same words is left out and the rest is sent", async () => {
    const t = tool();
    await t.run({
      file: `document://${DOC}`,
      ops: [
        { op: "replace", before: "Same words", text: "Same words" },
        { op: "replace", before: "Old intro", text: "New intro" },
      ],
    });
    expect(t.sent[0]!.ops).toEqual([{ op: "replace", before: "Old intro", text: "New intro" }]);
  });

  it("tells the shell whether the copy was made for this edit, so a failed edit leaves none behind", async () => {
    const seen: boolean[] = [];
    const made = editFileTool({
      find: async (ref) => files[ref] ?? null,
      rich: [],
      allowed: () => true,
      keepCopy: async () => ({ ...COPY, created: true }),
      send: (_s, o) => void seen.push(o.copyCreated),
    });
    await made({ file: `document://${DOC}`, ops: [{ op: "delete", before: "x" }] });
    const kept = editFileTool({
      find: async (ref) => files[ref] ?? null,
      rich: [],
      allowed: () => true,
      keepCopy: async () => ({ ...COPY, created: false }),
      send: (_s, o) => void seen.push(o.copyCreated),
    });
    await kept({ file: `document://${DOC}`, ops: [{ op: "delete", before: "x" }] });
    expect(seen).toEqual([true, false]);
  });

  it("a refused edit reads as a failure with its reason, never as nothing to do", () => {
    expect(
      editOutcomeText("Brief.docx", { status: "refused", count: 0, reasons: ["ambiguous"] })
    ).toBe(
      "the edit to Brief.docx failed, so nothing in it changed: a paragraph appeared more than once"
    );
  });

  it("changes nothing when no copy could be kept", async () => {
    const t = tool([], { copy: null });
    const res = await t.run({ file: `document://${DOC}`, ops: [{ op: "delete", before: "x" }] });
    expect(res.sent).toBeNull();
    expect(res.text).toBe(
      "Nothing was changed in Q3 plan.docx: a copy of the file as it is could not be kept, and it is not changed without one. Tell the analyst."
    );
    expect(t.sent).toEqual([]);
  });

  it("refuses incomplete changes, saying which", () => {
    expect(
      editOps([{ op: "replace", before: "A." }, { op: "move", before: "B." }, { op: "delete" }])
    ).toEqual({
      problems: ["change 1 has no text", "change 2 has no op", "change 3 has no before"],
    });
  });

  it("refuses to rewrite a paragraph the editor marked, so Moe can add after it this turn", async () => {
    const t = tool([{ documentId: DOC, text: "See the chart  below.", rich: ["image", "link"] }]);
    const res = await t.run({
      file: `document://${DOC}`,
      ops: [{ op: "replace", before: "See the chart below.", text: "Shorter." }],
    });
    expect(res.sent).toBeNull();
    expect(res.text).toMatch(/a picture and a link/);
    expect(res.text).toMatch(/insert_after/);
    // Adding after it, or another file's paragraph with the same words, goes through.
    const after = await t.run({
      file: `document://${DOC}`,
      ops: [{ op: "insert_after", before: "See the chart below.", text: "Note." }],
    });
    expect(after.sent).not.toBeNull();
  });
});
