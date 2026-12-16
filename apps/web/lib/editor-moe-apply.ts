/**
 * Moe's `edit_file`, on the page (Moe inside the editor, slice 2). The edit reaches the page as the tool call's frame
 * (`tool_call:completed`, name "edit_file", output: the file and its ops) while Moe is still answering; the turn never
 * waits on it. The page opens the DOCX in the editor if it is not the open one, applies the ops through the bridge in
 * one command (one Ctrl+Z), and returns the outcome and the line that goes under the answer, written from the editor's
 * read-back: what actually changed, or that nothing was changed and why. The outcome is then reported to the server
 * (`reportMoeEdit`), which stores it on the call's message: the line comes back after a reload, and Moe's next turn
 * knows whether the file changed.
 */
import type { MoeEditOutcome } from "@simplesurface/shared";
import type { EditorEditResult, EditorParagraphOp } from "./editor-moe";
import { getEditorRef } from "./document-editor-ref";
import { useWorkspaceStore } from "./workspace-store";
import { addCreatedDocument } from "./document-store";
import { apiFetch } from "./api";

/** Moe's tool whose frame carries an edit for the editor. */
export const EDIT_FILE_TOOL = "edit_file";

/** What the frame carries (apps/api moe-next/edit-file.ts EditFileSent); `copy`: the copy kept of the file first. */
export type MoeEditSent = {
  documentId: string;
  name: string;
  ops: EditorParagraphOp[];
  copy?: { documentId: string; name: string };
};

export function isMoeEditSent(v: unknown): v is MoeEditSent {
  const o = v as Partial<MoeEditSent> | null;
  return (
    !!o &&
    typeof o.documentId === "string" &&
    typeof o.name === "string" &&
    Array.isArray(o.ops) &&
    o.ops.length > 0
  );
}

/** A reason an outcome can carry (packages/shared validation/moe-lead.ts). */
type MoeEditReason = NonNullable<MoeEditOutcome["reasons"]>[number];
type MoeEditKind = NonNullable<MoeEditOutcome["kinds"]>[number];

const RICH: Record<string, string> = {
  image: "a picture",
  link: "a link",
  footnote: "a footnote mark",
  field: "a field",
  comment: "a comment",
};
const and = (xs: string[]) =>
  xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? "");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why the editor wrote nothing, as an outcome keys it (the bridge's `why`, and the page's own failures), in words. */
const REASON_WORDS: Record<string, string> = {
  changed: "a paragraph Moe meant to change no longer reads as it did when Moe read it",
  ambiguous: "a paragraph Moe meant to change appears more than once",
  twice: "two changes were aimed at the same paragraph",
  incomplete: "a change came through incomplete",
  not_opened: "it did not open in the editor",
  no_answer: "the editor did not answer",
  not_taken: "the editor did not take the change",
};

/** The bridge's refusal as an outcome key (empty, no_before and bad_op are all "incomplete"). */
const reasonKey = (why: string): MoeEditReason =>
  why === "changed" || why === "ambiguous" || why === "twice" || why === "rich"
    ? why
    : "incomplete";

const isKind = (k: string): k is MoeEditKind =>
  k === "image" ||
  k === "link" ||
  k === "footnote" ||
  k === "field" ||
  k === "comment" ||
  k === "other";

/** The outcome of one edit, from the editor's read-back (or why it could not run): what is stored and the line is built from. */
export function outcomeOf(res: EditorEditResult | null, failed?: MoeEditReason): MoeEditOutcome {
  if (!res) return { status: "failed", count: 0, reasons: [failed ?? "no_answer"] };
  if (!res.applied) {
    const kinds = [...new Set(res.refused.flatMap((r) => r.kinds ?? []))].filter(isKind);
    return {
      status: "refused",
      count: 0,
      reasons: [...new Set(res.refused.map((r) => reasonKey(r.why)))],
      ...(kinds.length ? { kinds } : {}),
    };
  }
  // Paragraphs as the read-back has them: a rewrite with blank lines also added paragraphs after it.
  const lines = (r: { after?: string }) => (r.after ? r.after.split("\n").length : 0);
  let rewritten = 0;
  let added = 0;
  let deleted = 0;
  for (const r of res.results) {
    if (r.op === "replace") {
      rewritten++;
      added += Math.max(0, lines(r) - 1);
    } else if (r.op === "insert_after") added += lines(r);
    else if (r.op === "delete") deleted++;
  }
  return {
    status: "applied",
    count: rewritten + added + deleted,
    rewritten,
    added,
    deleted,
    off: res.results.filter((r) => !r.done).length,
  };
}

/**
 * The line under the answer, from an outcome: the same words live and after a reload. `copy`: the copy kept of the file
 * before Moe's edit, named when the file changed (Ctrl+Z works only while the file stays open).
 */
export function editOutcomeLine(name: string, o: MoeEditOutcome, copy?: string): string {
  if (o.status !== "applied") {
    const out = (o.reasons ?? []).filter((r) => r !== "rich").map((r) => REASON_WORDS[r] ?? "");
    if (o.reasons?.includes("rich")) {
      const kinds = [...new Set((o.kinds ?? []).map((k) => RICH[k] ?? "other content"))];
      out.push(
        `a paragraph also holds ${and(kinds) || "more than text"}, which rewriting it would drop`
      );
    }
    // Said as what it is, a failure, and why: never the words of an edit that had nothing to do (walk 11 Nov).
    return `Moe's edit to ${name} didn't go through: ${and(out.filter(Boolean)) || "the editor refused the change"}. The file is as it was.`;
  }
  const rewritten = o.rewritten ?? 0;
  const kinds = [
    rewritten ? `${rewritten} rewritten` : "",
    o.added ? `${o.added} added` : "",
    o.deleted ? `${o.deleted} deleted` : "",
  ].filter(Boolean);
  const off = o.off ?? 0;
  const head = `Edited ${plural(o.count, "paragraph")} in ${name}${kinds.length > 1 ? ` (${and(kinds)})` : kinds[0] && !rewritten ? ` (${kinds[0]})` : ""}.`;
  const check = off
    ? ` ${off === 1 ? "One of them doesn't" : `${off} of them don't`} read as Moe wrote it; check the file.`
    : "";
  const kept = copy ? ` A copy, ${copy}, keeps it as last saved before the edit.` : "";
  return `${head}${check} Ctrl+Z in the file takes it back.${kept}`;
}

/** The line under the answer, from what the editor read back (or why it could not run). */
export function editLine(
  name: string,
  res: EditorEditResult | null,
  failed?: MoeEditReason
): string {
  return editOutcomeLine(name, outcomeOf(res, failed));
}

/** The word editor showing this document, once it is the open one (null after `ms`). */
async function editorFor(documentId: string, ms: number) {
  const end = Date.now() + ms;
  for (;;) {
    const h = getEditorRef("word");
    if (h && h.documentId?.() === documentId) return h;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * Edits already applied on this page, by tool call: a resumed stream replays its frames, and an insert_after
 * applied twice would add the paragraph twice. Kept for the page's life and, where the browser allows, the tab's.
 */
const applied = new Set<string>();
const SEEN_KEY = "moe.editsApplied";
function seen(id: string): boolean {
  if (applied.has(id)) return true;
  try {
    const list = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]") as unknown;
    return Array.isArray(list) && list.includes(id);
  } catch {
    return false;
  }
}
function remember(id: string) {
  applied.add(id);
  try {
    const list = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]") as unknown;
    const next = [...(Array.isArray(list) ? list : []), id].slice(-200);
    sessionStorage.setItem(SEEN_KEY, JSON.stringify(next));
  } catch {
    /* no storage: the page's own memory still stops a replay */
  }
}

/** How long a cold DOCX may take to open in the editor (a first conversion runs 10–30 s). */
const OPEN_MS = 60_000;

/**
 * Applies Moe's edit: opens the DOCX if it is not the open one, waits for the editor, runs the ops in one command and
 * returns the outcome and the line for under the answer. Null when this tool call was already applied on this page (a
 * replay).
 */
export async function applyMoeEdit(
  sent: MoeEditSent,
  toolUseId: string
): Promise<{ line: string; outcome: MoeEditOutcome } | null> {
  if (toolUseId && seen(toolUseId)) return null;
  if (toolUseId) remember(toolUseId);
  const done = (res: EditorEditResult | null, failed?: MoeEditReason) => {
    const outcome = outcomeOf(res, failed);
    return { line: editOutcomeLine(sent.name, outcome, sent.copy?.name), outcome };
  };
  try {
    if (getEditorRef("word")?.documentId?.() !== sent.documentId)
      useWorkspaceStore.getState().openTab(sent.documentId, "docx");
    const h = await editorFor(sent.documentId, OPEN_MS);
    if (!h) return done(null, "not_opened");
    await h.waitForReady(OPEN_MS);
    const out = done(await h.editParagraphs(sent.ops));
    // The copy kept before the edit is listed with the workspace's files once the file changed, so the analyst can
    // find it. An edit that changed nothing lists no copy: one made for it is removed when the outcome is reported.
    if (out.outcome.status === "applied" && sent.copy)
      void addCreatedDocument(sent.copy.documentId);
    return out;
  } catch {
    return done(null, "not_taken");
  }
}

/**
 * Tells the server what happened to a tool call's edit (routes/moe/edit-outcome.ts), so a reload shows the same line
 * and Moe's next turn knows whether the file changed. One retry; a failure is not the analyst's to see (the line under
 * the answer is already on their screen).
 */
export async function reportMoeEdit(
  runId: string,
  toolUseId: string,
  outcome: MoeEditOutcome
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await apiFetch("/moe/edit/outcome", {
        method: "POST",
        body: JSON.stringify({ runId, toolUseId, outcome }),
      });
      return;
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/**
 * The lines under a saved answer, from the stored outcomes of its turn's edit_file calls (the message rows
 * routes/moe/edit-outcome.ts writes): one `{ id, text }` per call that has an outcome, the same words as live.
 */
export function editLinesFromToolCalls(
  toolCalls: ReadonlyArray<{
    tool_use_id?: string;
    name: string;
    input?: unknown;
    output?: unknown;
  }>
): { id: string; text: string }[] {
  return toolCalls.flatMap((tc) => {
    if (tc.name !== EDIT_FILE_TOOL || !tc.tool_use_id) return [];
    const input = tc.input as { name?: unknown; copy?: unknown } | null | undefined;
    const name = input?.name;
    const copy = typeof input?.copy === "string" ? input.copy : undefined;
    const o = (tc.output as { outcome?: Partial<MoeEditOutcome> | null } | null | undefined)
      ?.outcome;
    if (typeof name !== "string" || !o || typeof o !== "object") return [];
    if (o.status !== "applied" && o.status !== "refused" && o.status !== "failed") return [];
    return [
      {
        id: tc.tool_use_id,
        text: editOutcomeLine(name, { count: 0, ...o } as MoeEditOutcome, copy),
      },
    ];
  });
}

/**
 * A saved edit_file call sits on its own message (no text) in front of the answer it belongs to, or behind it when the
 * answer was saved first. Folds each such message's lines into that answer (the next answer of the same turn, else the
 * one before) and drops the message. `raws` runs alongside `messages` and loses the same entries.
 */
export function foldEditLines<
  M extends {
    role: "user" | "assistant";
    content: string;
    editLines?: { id: string; text: string }[];
  },
  R,
>(messages: M[], raws: R[]): { messages: M[]; raws: R[] } {
  const only = (m: M) =>
    m.role === "assistant" && !m.content.trim() && (m.editLines?.length ?? 0) > 0;
  const target = (i: number): number => {
    for (let k = i + 1; k < messages.length && messages[k]!.role !== "user"; k++)
      if (messages[k]!.role === "assistant" && messages[k]!.content.trim()) return k;
    for (let k = i - 1; k >= 0 && messages[k]!.role !== "user"; k--)
      if (messages[k]!.role === "assistant" && messages[k]!.content.trim()) return k;
    return -1;
  };
  const extra = new Map<number, { id: string; text: string }[]>();
  const drop = new Set<number>();
  messages.forEach((m, i) => {
    if (!only(m)) return;
    const t = target(i);
    if (t < 0) return;
    extra.set(t, [...(extra.get(t) ?? []), ...m.editLines!]);
    drop.add(i);
  });
  const outM: M[] = [];
  const outR: R[] = [];
  messages.forEach((m, i) => {
    if (drop.has(i)) return;
    const more = extra.get(i);
    outM.push(more ? { ...m, editLines: [...(m.editLines ?? []), ...more] } : m);
    outR.push(raws[i]!);
  });
  return { messages: outM, raws: outR };
}
