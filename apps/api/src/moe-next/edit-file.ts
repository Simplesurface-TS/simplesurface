/**
 * Moe's `edit_file` tool (Moe inside the editor, slice 2): Moe changes whole paragraphs of a DOCX in the analyst's
 * workspace (replace, add after, delete), each named by its words as Moe read them.
 *
 * The turn never waits on the browser (finalize-then-new-POST, as connectorConsent and planDecision): the edit goes to
 * the page as the tool call's frame, and the page applies it through the editor's bridge (opening the file first if it
 * is not open), in one command, so one Ctrl+Z takes it back. The bridge writes nothing unless every paragraph still
 * reads as Moe read it, and a line under the answer, written by code from the editor's read-back, says what actually
 * changed. So Moe's answer says what it is changing; code says what changed.
 *
 * What code refuses here, before anything is sent: a file that is not a DOCX of this workspace, a DOCX the analyst did
 * not quote and Moe did not read this turn, malformed ops, and a replace of a paragraph the editor marked as holding
 * more than text (a picture, a link, a footnote mark, a field, a comment anchor), which the editor's setter would drop
 * without a trace. That last is a data-loss guard, not a content check; the bridge holds the same guard for paragraphs
 * Moe read some other way.
 *
 * Ctrl+Z works only while the file stays open in the editor, so before an edit is sent code keeps one copy of the file
 * as last saved, a sibling document "<name> (before Moe's edit).docx". A file has at most one such copy: a later turn
 * reuses it. No copy, no edit. The copy is kept only when the edit is actually sent.
 *
 * The chat shell binds the tool to its workspace (routes/moe/orchestrator.ts); this module holds the spec, what the
 * arguments ask for and the words Moe hears back. Spec and words are bench content (prompt:edit-file.*).
 */
import type { MoeEditOutcome } from "@simplesurface/shared";
import type { ToolSpec } from "./llm.js";
import { specTexts, withSpecTexts } from "./spec-text.js";
import { defineTable, defineText, derive, fill } from "../moe-content/store.js";

export const EDIT_FILE_SPEC: ToolSpec = {
  type: "function",
  function: {
    name: "edit_file",
    description:
      "Change a DOCX file in the analyst's workspace: rewrite, add after or delete whole paragraphs. Use it only " +
      "when the analyst asks you to change the file. Name each paragraph by `before`: its exact words as you read " +
      "them, one paragraph, whole (a [¶n] line of a passage they selected, or a paragraph of the file you read). Put " +
      "every change to one file in one call. The editor applies it when it reaches the analyst's screen, in one step " +
      "they can undo, and changes nothing if any paragraph no longer reads as `before`. A rewritten paragraph keeps " +
      "its style but loses bold and italic inside it. A paragraph marked as also holding a picture, a link, a " +
      "footnote, a field or a comment is never rewritten: add after it instead, or tell the analyst. In your answer " +
      "say what you are changing, never that it is done: a line under your answer says what actually changed.",
    parameters: {
      type: "object",
      properties: {
        file: {
          type: "string",
          description:
            'The DOCX file\'s address, e.g. "document://<id>", from the passage or FILES.',
        },
        ops: {
          type: "array",
          description: "The changes, in the order they apply.",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["replace", "insert_after", "delete"] },
              before: {
                type: "string",
                description:
                  "The paragraph's exact words as you read them, whole, without its ¶ place or any marks you added.",
              },
              text: {
                type: "string",
                description:
                  "replace and insert_after: the new words. A blank line starts another paragraph in the same style.",
              },
              index: {
                type: "integer",
                description:
                  "The paragraph's ¶ place, when you have it: it only tells identical paragraphs apart.",
              },
            },
            required: ["op", "before"],
          },
        },
      },
      required: ["file", "ops"],
    },
  },
};

/** The tool's words (prompt:edit-file.SPEC), by path (spec-text.ts); its schema stays code. */
const EDIT_SPEC_KEY = "prompt:edit-file.SPEC";
const editTexts = defineTable(EDIT_SPEC_KEY, specTexts(EDIT_FILE_SPEC));
/** The spec as the turn's content scope words it. */
export const editFileSpec = (): ToolSpec =>
  derive("edit-file.SPEC", [EDIT_SPEC_KEY], () => withSpecTexts(EDIT_FILE_SPEC, editTexts()));

/** What Moe hears back (prompt:edit-file.RESULTS). Nothing here is shown to the analyst. */
export const EDIT_FILE_RESULTS = {
  sent: "Sent to the editor: {{count}} for {{name}}. It applies when your answer reaches the analyst, and changes nothing if a paragraph no longer reads as you gave it. In your answer say what you are changing, not that it is done; a line under your answer says what actually changed.",
  no_file:
    "There is no DOCX file at {{file}} in this workspace. Nothing was changed. Use the address from the passage or FILES.",
  not_in_turn:
    "Nothing was changed in {{name}}: a DOCX can be changed only when the analyst quoted it or you read it this turn. Read it with read first, then make the change.",
  no_copy:
    "Nothing was changed in {{name}}: a copy of the file as it is could not be kept, and it is not changed without one. Tell the analyst.",
  not_docx:
    "{{name}} is not a DOCX file; only DOCX files can be edited for now. Nothing was changed. Tell the analyst.",
  no_ops: "No changes were given. Nothing was changed.",
  bad_ops:
    "Nothing was changed: {{problems}}. Each change needs op (replace, insert_after or delete) and before (the paragraph's words); replace and insert_after need text.",
  rich: "Nothing was changed: {{paragraphs}} also holds {{kinds}}, which rewriting it would drop. Add after it with insert_after instead, or tell the analyst which change to make by hand.",
  too_many: "Nothing was changed: give at most {{max}} changes in one call.",
  nothing_to_change:
    "Nothing needed changing in {{name}}: {{paragraphs}} already reads exactly as you asked, so nothing was sent to the editor and no copy was kept. Tell the analyst it already reads that way.",
};
const resultWords = defineTable("prompt:edit-file.RESULTS", EDIT_FILE_RESULTS);
/** The copy kept of the file, named in the result (prompt:edit-file.COPY_KEPT). */
export const EDIT_FILE_COPY_KEPT = "A copy, {{copy}}, was kept first.";
const copyKept = defineText("prompt:edit-file.COPY_KEPT", EDIT_FILE_COPY_KEPT);

/** One change, as the bridge's editParagraphs takes it (apps/web lib/editor-moe.ts EditorParagraphOp). */
export type EditOp =
  | { op: "replace" | "insert_after"; before: string; text: string; index?: number }
  | { op: "delete"; before: string; index?: number };

/** The copy kept of a file before Moe's edit: one sibling document per file. */
export type EditCopy = { documentId: string; name: string };

/**
 * A rewrite to the words the paragraph already has (walk 11 Nov: "set its title to" the title it had). It changes
 * nothing, and sent to the editor it can fail for no reason the analyst asked about (the words appear twice).
 */
export const isNoChange = (o: EditOp): boolean =>
  o.op === "replace" && squash(o.before) === squash(o.text);

/** What the page receives in the tool call's frame: the file, the ops to apply and the copy kept first. */
export type EditFileSent = { documentId: string; name: string; ops: EditOp[]; copy?: EditCopy };

/** Most changes one call carries: a stop for a runaway call, not a limit an analyst meets. */
const MAX_OPS = 40;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const OPS = new Set(["replace", "insert_after", "delete"]);

/** The arguments' ops, or the problems with them (by change number, 1-based). */
export function editOps(raw: unknown): { ops: EditOp[] } | { problems: string[] } {
  const list = Array.isArray(raw) ? raw : [];
  const ops: EditOp[] = [];
  const problems: string[] = [];
  list.forEach((item, i) => {
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const op = str(o.op);
    const before = str(o.before).trim();
    const text = str(o.text);
    const index =
      typeof o.index === "number" && Number.isInteger(o.index) && o.index >= 0
        ? o.index
        : undefined;
    const n = `change ${i + 1}`;
    if (!OPS.has(op)) return void problems.push(`${n} has no op`);
    if (!before) return void problems.push(`${n} has no before`);
    if (op !== "delete" && !text.trim()) return void problems.push(`${n} has no text`);
    ops.push(
      op === "delete"
        ? { op: "delete", before, ...(index !== undefined ? { index } : {}) }
        : {
            op: op as "replace" | "insert_after",
            before,
            text,
            ...(index !== undefined ? { index } : {}),
          }
    );
  });
  return problems.length ? { problems } : { ops };
}

/** A DOCX of the workspace, as the chat shell finds it. */
export type EditTarget = { documentId: string; name: string; format: string };

/** A paragraph the editor marked as holding more than text, in a passage the analyst selected this turn. */
export type RichParagraph = { documentId: string; text: string; rich: string[] };

const RICH_WORDS: Record<string, string> = {
  image: "a picture",
  link: "a link",
  footnote: "a footnote mark",
  field: "a field",
  comment: "a comment",
};
const and = (xs: string[]) =>
  xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? "");
/** "a picture and a link"; anything the editor did not name is "other content". */
export const richWords = (kinds: readonly string[]) =>
  and([...new Set(kinds.map((k) => RICH_WORDS[k] ?? "other content"))]);

const countWords = (ops: EditOp[]) => {
  const n = (op: EditOp["op"]) => ops.filter((o) => o.op === op).length;
  const parts = [
    n("replace") ? `${n("replace")} rewrite${n("replace") === 1 ? "" : "s"}` : "",
    n("insert_after") ? `${n("insert_after")} addition${n("insert_after") === 1 ? "" : "s"}` : "",
    n("delete") ? `${n("delete")} deletion${n("delete") === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return and(parts);
};

/** The tool as the chat shell binds it: Moe's text back, and what was sent to the page (null when refused). */
export type EditFile = (
  args: Record<string, unknown>
) => Promise<{ text: string; sent: EditFileSent | null }>;

export function editFileTool(deps: {
  /** The workspace file a reference names (its document:// address, id or exact name), or null. */
  find: (ref: string) => Promise<EditTarget | null>;
  /** Paragraphs the editor marked in the passages the analyst selected this turn. */
  rich: readonly RichParagraph[];
  /**
   * Whether this turn may still send. False: the analyst stopped it and another turn owns the chat, so nothing is
   * copied and nothing is sent. Absent when a test does not model a stopped turn.
   */
  canSend?: () => boolean | Promise<boolean>;
  /** Whether this turn may edit the file: the analyst quoted it, or Moe read it, this turn. */
  allowed: (documentId: string) => boolean;
  /**
   * K7 — the file's check-out for this turn: null to go ahead (taken for the asker, or theirs already, or a workspace
   * of one), else the line that someone else is editing it. Absent when a test does not model check-out.
   */
  lease?: (documentId: string) => Promise<string | null>;
  /**
   * Keeps a copy of the file as last saved (one sibling per file). `created` is false when that sibling already
   * existed. Null when none could be kept.
   */
  keepCopy: (target: EditTarget) => Promise<(EditCopy & { created?: boolean }) | null>;
  /** Removes a copy this call just created, when the edit is then not sent. An existing sibling is left as it is. */
  dropCopy?: (copy: EditCopy) => void | Promise<void>;
  /**
   * Sends the edit to the page (the tool call's frame); the turn waits for it, so a stored record exists before the page
   * reports. False: not sent (the turn was stopped and another owns the chat), so nothing in the file changes.
   * `copyCreated`: the copy was made for this edit (not one kept before), so it goes if the editor then changes nothing.
   */
  send: (
    sent: EditFileSent,
    o: { copyCreated: boolean }
  ) => void | boolean | Promise<void | boolean>;
}): EditFile {
  /** Copies already resolved this turn, so a second edit of the same file does not look the sibling up again. */
  const copies = new Map<string, EditCopy>();
  return async (args) => {
    const w = resultWords();
    const refused = (text: string) => ({ text, sent: null });
    const ref = str(args.file).trim();
    const target = ref ? await deps.find(ref) : null;
    if (!target) return refused(fill(w.no_file, { file: ref || "that address" }));
    if (target.format !== "docx") return refused(fill(w.not_docx, { name: target.name }));
    // Before the allowed-set and before any copy: a stopped turn changes nothing and leaves no sibling behind.
    if (deps.canSend && (await deps.canSend()) === false)
      return refused("Nothing was changed: this turn was stopped before the edit was sent.");
    if (!deps.allowed(target.documentId))
      return refused(fill(w.not_in_turn, { name: target.name }));
    // K7 — someone else has it checked out: nothing is copied, nothing is sent.
    const held = deps.lease ? await deps.lease(target.documentId) : null;
    if (held) return refused(held);
    const asked = editOps(args.ops);
    if ("problems" in asked)
      return refused(fill(w.bad_ops, { problems: asked.problems.join("; ") }));
    if (!asked.ops.length) return refused(w.no_ops);
    if (asked.ops.length > MAX_OPS) return refused(fill(w.too_many, { max: String(MAX_OPS) }));
    // A rewrite of a paragraph that holds a picture, a link, a footnote mark, a field or a comment anchor would drop
    // them without a trace: refused here when the editor marked it, so Moe can choose another way this turn.
    const marked = deps.rich.filter((p) => p.documentId === target.documentId);
    const hits = asked.ops.flatMap((o) => {
      if (o.op !== "replace") return [];
      const p = marked.find((m) => squash(m.text) === squash(o.before));
      return p ? [p] : [];
    });
    if (hits.length)
      return refused(
        fill(w.rich, {
          paragraphs: and(
            hits.map((p) => `"${p.text.length > 80 ? `${p.text.slice(0, 79)}…` : p.text}"`)
          ),
          kinds: richWords(hits.flatMap((p) => p.rich)),
        })
      );
    // A rewrite to the words already there changes nothing: it is left out, and when nothing else is asked, nothing is
    // copied or sent, and Moe says nothing needed changing (never a failed edit, never a stray copy).
    const ops = asked.ops.filter((o) => !isNoChange(o));
    if (!ops.length) {
      return refused(
        fill(w.nothing_to_change, {
          name: target.name,
          paragraphs: and(
            asked.ops.map(
              (o) => `"${o.before.length > 80 ? `${o.before.slice(0, 79)}…` : o.before}"`
            )
          ),
        })
      );
    }
    let copy = copies.get(target.documentId) ?? null;
    let created = false;
    if (!copy) {
      const kept = await deps.keepCopy(target).catch(() => null);
      if (!kept) return refused(fill(w.no_copy, { name: target.name }));
      created = kept.created !== false;
      // A copy the shell marks `created` must not go out on the frame. One that is already just id and name is kept
      // as that object, so a second edit of the file this turn is the same copy.
      copy = "created" in kept ? { documentId: kept.documentId, name: kept.name } : kept;
    }
    const sent: EditFileSent = {
      documentId: target.documentId,
      name: target.name,
      ops,
      copy,
    };
    if ((await deps.send(sent, { copyCreated: created })) === false) {
      // The edit never landed. A sibling that already existed stays; one just created for this send does not.
      if (created) await Promise.resolve(deps.dropCopy?.(copy)).catch(() => undefined);
      else copies.set(target.documentId, copy);
      return refused("Nothing was changed: this turn was stopped before the edit was sent.");
    }
    copies.set(target.documentId, copy);
    return {
      text: `${fill(w.sent, { count: countWords(ops), name: target.name })} ${fill(copyKept(), { copy: copy.name })}`,
      sent,
    };
  };
}

/** The tool call's name on the message row that keeps what happened to it (routes/moe/edit-outcome.ts). */
export const EDIT_CALL = "edit_file";

const paragraphs = (n: number) => `${n} paragraph${n === 1 ? "" : "s"}`;
const REASON_FACTS: Record<string, string> = {
  changed: "a paragraph no longer read as Moe gave it",
  ambiguous: "a paragraph appeared more than once",
  twice: "two changes were aimed at one paragraph",
  incomplete: "a change was incomplete",
  not_opened: "the file did not open in the editor",
  no_answer: "the editor did not answer",
  not_taken: "the editor did not take the change",
};

/**
 * What the editor did with an edit Moe sent, in plain words for Moe and the answer check: what the page reported, or
 * (null) that it has not reported, which reads as not confirmed. A refused or failed edit says it failed and why, so it
 * is never mistaken for an edit with nothing to do (walk 11 Nov).
 */
export function editOutcomeText(name: string, o: MoeEditOutcome | null): string {
  if (!o)
    return `not confirmed: the editor has not reported on the edit to ${name}, so do not say it changed`;
  if (o.status === "applied") {
    const off = o.off ?? 0;
    return `the editor changed ${paragraphs(o.count)} of ${name}${off ? ` (${off} did not read back as Moe wrote it)` : ""}`;
  }
  const why = (o.reasons ?? []).map((r) =>
    r === "rich" ? `a paragraph also holds ${richWords(o.kinds ?? [])}` : (REASON_FACTS[r] ?? "")
  );
  return `the edit to ${name} failed, so nothing in it changed: ${and(why.filter(Boolean)) || "the editor refused the change"}`;
}

/** The stored outcome of an edit_file call row, or null (none yet, or not an outcome). */
export function storedOutcome(output: unknown): MoeEditOutcome | null {
  const o = (output as { outcome?: unknown } | null | undefined)?.outcome;
  if (!o || typeof o !== "object") return null;
  const st = (o as { status?: unknown }).status;
  return st === "applied" || st === "refused" || st === "failed" ? (o as MoeEditOutcome) : null;
}

/** One edit Moe sent in an earlier turn of the chat, as its stored call row has it. */
export type EarlierEdit = { name: string; outcome: MoeEditOutcome | null };

/** The edits among a chat's saved tool calls (the rows routes/moe/edit-outcome.ts writes), oldest first. */
export function earlierEdits(
  messages: readonly {
    role?: string;
    toolCalls?: readonly { name: string; input?: unknown; output?: unknown }[];
  }[]
): EarlierEdit[] {
  return messages.flatMap((m) =>
    (m.toolCalls ?? []).flatMap((t) => {
      if (t.name !== EDIT_CALL) return [];
      const name = (t.input as { name?: unknown } | null | undefined)?.name;
      return typeof name === "string" ? [{ name, outcome: storedOutcome(t.output) }] : [];
    })
  );
}
