/**
 * Moe's edit_simpledoc tool, bound to one turn of the chat (spec, view and wording: moe-next/edit-simpledoc.ts).
 *
 *   look  reads the simpledoc as it is now (live when it is open) and keeps each shown block's hash for the turn;
 *   ops   writes through the filing's write path (routes/documents/simpledoc-sections.ts: a version first, Sources
 *         merged, one transaction), all or nothing, never into a block someone's caret is in. The edit is stored on
 *         the thread as a filing (`edit-…`) with its undo, so the line under the answer has Show and Undo, and the
 *         margin's hover has Keep and Undo.
 *
 * Which simpledoc: the one the analyst's selection is in, else the one open beside the chat, else the thread's own simpledoc.
 * Whether to edit is Moe's call under its brief and the tool's description; no word list gates it (every edit has its
 * own Undo, and a version is saved before it).
 * The analyst's selection comes in the question in look form, with its hashes kept, so Moe can edit in one call.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Filing } from "@simplesurface/shared";
import type { BlockFailure, BlockOp, InverseOp, SimpleDocJSON } from "@simplesurface/simpledoc";
import { documentUrl, newEvidence, type EvidenceStore } from "../../moe-next/evidence.js";
import type { EditSimpledoc } from "../../moe-next/tools.js";
import {
  docFigures,
  editAsk,
  editLines,
  editSummary,
  failureLine,
  idIn,
  landedText,
  leftOutWords,
  lookView,
  partOf,
  prepareEditMarkdown,
  selectionView,
  type EditDone,
  type Handle,
} from "../../moe-next/edit-simpledoc.js";
import { EMPTY_INTERNALS, type StoredFiling } from "../../moe-next/filing/engine.js";
import type { LeftOut } from "../../moe-next/filing/leave-out.js";
import {
  blockIdOf,
  docCitationsToD,
  docToMarkdown,
  documentMap,
  renumberCitations,
} from "@simplesurface/simpledoc";
import { fill } from "../../moe-content/store.js";
import type { Filer } from "./file.js";
import { appendFiling, findFiling, newEditId, stateOf, updateFiling } from "./file-store.js";
import { loadThread, loadThreadMessages } from "./update-store.js";
import type { TurnOwner } from "./persistence.js";

export type EditSimpledocTurn = {
  /** The tool as the turn offers it (moe-next/tools.ts `ToolCtx.editSimpledoc`). */
  tool: EditSimpledoc;
  /** The analyst's selection in look form, for the question ("" when there is none). Its hashes are kept. */
  selectionText(): Promise<string>;
  /** After the answer is saved: the edits of this turn name it, so a reload shows their line under it. */
  finish(answer: { id: string }): Promise<void>;
};

type Loaded = { documentId: string; title: string; json: SimpleDocJSON };

const blocksOf = (json: SimpleDocJSON) =>
  (json as { content?: { type: string; attrs?: Record<string, unknown> }[] }).content ?? [];

export function editSimpledocTurn(
  fastify: FastifyInstance,
  filer: Filer,
  request: FastifyRequest,
  input: {
    threadId: string;
    /** The analyst's latest message: the question the figure checks read. */
    message: string;
    /** The simpledoc open beside the chat, if any. */
    openDocumentId: string | null;
    /** The analyst's selection in a simpledoc, sent with the message. */
    selection: { documentId: string; blockIds: string[] } | null;
    /** Shows the edit's line under this turn's answer. */
    emit: (out: { filing: Filing; current: boolean }) => void;
    /**
     * The turn's round id. The simpledoc is changed before the edit is stored, so once another turn owns the chat (Stop,
     * then send) the edit is stored hidden: its Undo record is kept (the margin mark and Versions show it), and nothing
     * shows under the next question.
     */
    roundId?: string;
    /** H4: the turn's one guard, asked right before the simpledoc is written: a stopped turn writes nothing. */
    guard?: () => Promise<void>;
  }
): EditSimpledocTurn {
  const ctx = filer.ctxOf(request);
  const port = filer.portFor(fastify, request);
  /** The hash each code Moe was shown stands for, this turn. */
  const shown = new Map<string, Handle>();
  /** The edits stored this turn, to be named on the answer once it is saved. */
  const pending: string[] = [];
  let target: Promise<string | null> | null = null;

  const load = async (documentId: string): Promise<Loaded | null> => {
    const doc = await port.load(documentId);
    return doc.ok ? { documentId, title: doc.map.title ?? doc.title, json: doc.json } : null;
  };

  /** The selection's simpledoc, else the one open beside the chat (in this chat's workspace), else the thread's own simpledoc. */
  const targetId = () =>
    (target ??= (async () => {
      if (input.selection) return input.selection.documentId;
      const thread = await loadThread(fastify.db, ctx, input.threadId);
      if (input.openDocumentId && thread) {
        const open = await port.load(input.openDocumentId);
        if (open.ok && open.workspaceId === thread.workspaceId) return input.openDocumentId;
      }
      if (!thread) return null;
      const messages = await loadThreadMessages(fastify.db, ctx, thread.id);
      return stateOf(messages).state.documentId;
    })());

  const remember = (handles: Map<string, Handle>) => {
    for (const [id, h] of handles) shown.set(id, h);
  };

  const selectionText = async (): Promise<string> => {
    if (!input.selection?.blockIds.length) return "";
    try {
      const doc = await load(input.selection.documentId);
      if (!doc) return "";
      const view = selectionView({
        json: doc.json,
        title: doc.title,
        blockIds: input.selection.blockIds,
      });
      if (!view) return "";
      remember(view.shown);
      return view.text;
    } catch (err) {
      fastify.log.warn({ err, runId: input.threadId }, "moe: could not read the selection");
      return "";
    }
  };

  const write = async (
    doc: Loaded,
    raw: Extract<ReturnType<typeof editAsk>, { kind: "ops" }>["ops"],
    ev: EvidenceStore | undefined,
    /** Told the edit's filing id once it is written (the turn ledger's record of it). */
    onFiled?: (filingId: string) => void
  ): Promise<string> => {
    const w = editLines();
    const blocks = blocksOf(doc.json);
    const known = new Set(documentMap(doc.json).sources.map((s) => s.n));
    const figures = docFigures(doc.json);
    const editId = newEditId(input.threadId);
    const ops: BlockOp[] = [];
    const done: EditDone[] = [];
    const leftOut: LeftOut[] = [];
    /** Replaces that would write what their block already says. */
    let unchanged = 0;
    // Each op's local source numbers, joined into one numbering for the write.
    const sources: { localN: number; title: string; url: string }[] = [];
    const byUrl = new Map<string, number>();
    const typeOf = (id: string) => blocks.find((b) => blockIdOf(b) === id)?.type ?? "block";
    const subtreeTypes = (id: string) => {
      const i = blocks.findIndex((b) => blockIdOf(b) === id);
      if (i < 0) return [];
      if (blocks[i]!.type !== "heading") return [blocks[i]!.type];
      const level = Number(blocks[i]!.attrs?.level) || 1;
      const out = [blocks[i]!.type];
      for (let k = i + 1; k < blocks.length; k++) {
        if (blocks[k]!.type === "heading" && (Number(blocks[k]!.attrs?.level) || 1) <= level) break;
        out.push(blocks[k]!.type);
      }
      return out;
    };

    for (const [i, r] of raw.entries()) {
      const id = idIn(r.id, shown);
      const after = r.op === "move" ? idIn(r.after, shown) : null;
      // An op on a block Moe was not shown this turn: look first.
      const anchorId = r.op === "insert_after" ? id : after;
      for (const need of [r.op === "insert_after" ? null : id, anchorId]) {
        if (need && need !== "top" && !shown.has(need)) return fill(w.no_handle, { id: need });
      }
      let markdown = "";
      if (r.op === "replace" || r.op === "insert_after") {
        const prepared = prepareEditMarkdown({
          markdown: r.markdown,
          ev: ev ?? newEvidence(),
          question: input.message || null,
          doc: figures,
          known,
          // The simpledoc being edited is never a source of its own text.
          self: documentUrl(doc.documentId),
        });
        leftOut.push(...prepared.leftOut);
        if (!prepared.markdown)
          return fill(w.left_all, { n: String(i + 1), notes: leftOutWords(prepared.leftOut) });
        const local = new Map<number, number>();
        for (const s of prepared.sources) {
          const key = s.url || `t:${s.title}`;
          let n = byUrl.get(key);
          if (n === undefined) {
            n = sources.length + 1;
            byUrl.set(key, n);
            sources.push({ localN: n, title: s.title, url: s.url });
          }
          local.set(s.localN, n);
        }
        markdown = renumberCitations(prepared.markdown, local).markdown;
      }
      const part = partOf(doc.json, r.op === "insert_after" && id === "top" ? "" : id);
      // A replace that writes what the block already says changes nothing: no version, no line, no second Undo.
      if (r.op === "replace" && sameAsBlock(blocks, id, markdown, known)) {
        unchanged++;
        continue;
      }
      if (r.op === "replace") {
        ops.push({
          kind: "block_replace",
          id,
          markdown,
          expectHash: shown.get(id)!.block,
          mark: editId,
        });
        done.push({
          kind: "rewrote",
          types: [typeOf(id)],
          where: part.where,
          sid: part.sid,
          part: null,
          ...(part.number ? { number: part.number } : {}),
        });
      } else if (r.op === "insert_after") {
        ops.push({ kind: "block_insert_after", after: id, markdown, mark: editId });
        const into = id === "top" ? partOf(doc.json, "") : part;
        done.push({
          kind: "added_to_part",
          types: markdownTypes(markdown),
          where: into.where,
          sid: part.sid,
          part: null,
          ...(into.number ? { number: into.number } : {}),
        });
      } else if (r.op === "delete") {
        ops.push({ kind: "block_delete", id, expectHash: shown.get(id)!.whole });
        const heading = typeOf(id) === "heading";
        done.push({
          kind: "removed",
          types: subtreeTypes(id),
          where: part.where,
          sid: heading ? null : part.sid,
          part: heading ? part.where : null,
          ...(part.number ? { number: part.number } : {}),
        });
      } else {
        ops.push({
          kind: "block_move",
          id,
          after: after!,
          expectHash: shown.get(id)!.whole,
          mark: editId,
        });
        const heading = typeOf(id) === "heading";
        const dest = after === "top" ? null : partOf(doc.json, after!);
        done.push({
          kind: "moved",
          types: subtreeTypes(id),
          where: dest?.where ?? "",
          sid: heading ? (blocksIdSid(blocks, id) ?? part.sid) : part.sid,
          part: heading ? part.where : null,
          top: after === "top",
          // A whole part moved is named by its own number; a block moved, by the part it went to.
          ...((heading ? part.number : dest?.number)
            ? { number: (heading ? part.number : dest?.number)! }
            : {}),
        });
      }
    }

    if (!ops.length && unchanged) return w.same;
    const summary = editSummary(done);
    // H4: nothing lands after Stop.
    await input.guard?.();
    const out = await port.applySections(doc.documentId, {
      ops,
      sources,
      reason: `Moe edit: ${summary.line}`.slice(0, 200),
      moeUpdateId: editId,
    });
    if (!out.ok) {
      fastify.log.warn(
        { runId: input.threadId, error: out.error },
        "moe: edit_simpledoc not written"
      );
      // K7 — someone else has it checked out: their line, and nothing changed.
      return out.line ?? w.could_not;
    }
    const failed = out.response.results.findIndex((r) => !r.ok && r.reason !== "skipped");
    if (failed >= 0 || !out.response.inverse) {
      const r = out.response.results[failed] as { ok: false; reason: BlockFailure } | undefined;
      const op = raw[failed];
      const where = op ? partOf(doc.json, idIn(op.id, shown)).where : "";
      return failureLine(r?.reason ?? "changed", failed + 1, where);
    }

    const filing: Filing = {
      id: editId,
      threadId: input.threadId,
      documentId: doc.documentId,
      documentTitle: doc.title || null,
      createdReport: false,
      versionId: out.response.versionId,
      entries: summary.entries,
      question: null,
      offPlan: null,
      notAdded: null,
      next: [],
      nudge: null,
      notFiled: null,
      ...(leftOut.length ? { notes: [leftOutWords(leftOut).trim()].filter(Boolean) } : {}),
      undone: false,
      addedSourceNs: out.response.addedSourceNs ?? [],
      line: summary.line,
      costUsd: 0,
      createdAt: filer.now().toISOString(),
    };
    const stored: StoredFiling = {
      filing,
      internals: { ...EMPTY_INTERNALS, edit: { inverse: out.response.inverse as InverseOp[] } },
    };
    const owner: TurnOwner | undefined = input.roundId
      ? { roundId: input.roundId, lost: "hide" }
      : undefined;
    await appendFiling(fastify.db, ctx, input.threadId, stored, owner);
    onFiled?.(editId);
    pending.push(editId);
    input.emit({ filing, current: true });
    fastify.log.info(
      {
        runId: input.threadId,
        filingId: editId,
        ops: ops.length,
        analystChars: input.message.length,
      },
      "moe: edited the simpledoc"
    );
    // What Moe wrote is what it has now been shown: a second edit this turn needs no new look.
    const fresh = await load(doc.documentId);
    let now = "";
    if (fresh) {
      const written = new Set((out.response.written ?? []).flat());
      const view = lookView({ json: fresh.json, title: fresh.title, look: "all" });
      for (const [id, h] of view.shown) if (written.has(id) || shown.has(id)) shown.set(id, h);
      // What landed, word for word, for the blocks Moe wrote words into: Moe quotes this, never its own draft
      // (walk of 11 Nov: the answer quoted a full version that was not what landed).
      const wrote = ops.flatMap((op, i) =>
        op.kind === "block_replace" || op.kind === "block_insert_after"
          ? (out.response.written?.[i] ?? [])
          : []
      );
      now = landedText(fresh.json, wrote);
    }
    return fill(w.done, {
      title: doc.title,
      changes: summary.line,
      notes: leftOutWords(leftOut),
      now: now ? `\n${fill(w.now, { text: now })}` : "",
    });
  };

  const tool: EditSimpledoc = async (args, ev) => {
    const w = editLines();
    const ask = editAsk(args);
    if (ask.kind === "wrong") return { text: ask.line };
    const documentId = await targetId();
    if (!documentId) return { text: w.no_doc };
    if (ask.kind === "look") {
      const doc = await load(documentId);
      if (!doc) return { text: w.no_doc };
      const view = lookView({ json: doc.json, title: doc.title, look: ask.look });
      remember(view.shown);
      return { text: view.text, looked: true };
    }
    let filingId: string | undefined;
    const text = await filer.queue.run(input.threadId, async () => {
      const doc = await load(documentId);
      if (!doc) return w.no_doc;
      return write(doc, ask.ops, ev, (id) => (filingId = id));
    });
    return filingId ? { text, filingId } : { text };
  };

  const finish = async (answer: { id: string }) => {
    const ids = pending.splice(0);
    for (const id of ids) {
      try {
        const found = await findFiling(fastify.db, ctx, id);
        if (found)
          await updateFiling(fastify.db, ctx, found.messageId, {
            ...found.stored,
            filing: { ...found.stored.filing, forMessageId: answer.id },
          });
      } catch (err) {
        fastify.log.warn(
          { err, runId: input.threadId, id },
          "moe: could not name the edit's answer"
        );
      }
    }
  };

  return { tool, selectionText, finish };
}

/* ───────────────────────────── small helpers ───────────────────────────── */

/**
 * True when `markdown` (an op's, made ready: the simpledoc's own sources as [D n]) says what block `id` already says,
 * read the way Moe was shown it. Spacing aside, word for word.
 */
function sameAsBlock(
  blocks: readonly { type: string; attrs?: Record<string, unknown> }[],
  id: string,
  markdown: string,
  known: ReadonlySet<number>
): boolean {
  const b = blocks.find((x) => blockIdOf(x) === id);
  if (!b || b.type === "heading") return false;
  const now = docCitationsToD(docToMarkdown({ type: "doc", content: [b] } as SimpleDocJSON), known);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  return flat(now) === flat(markdown);
}

/** The sid of the heading with this id, or null for any other block. */
function blocksIdSid(blocks: { type: string; attrs?: Record<string, unknown> }[], id: string) {
  const b = blocks.find((x) => blockIdOf(x) === id);
  return b?.type === "heading" && typeof b.attrs?.sid === "string" ? b.attrs.sid : null;
}

/** The top-level block types Markdown makes, for the line ("a paragraph", "a table"). */
function markdownTypes(markdown: string): string[] {
  const out: string[] = [];
  let inTable = false;
  for (const chunk of markdown.split(/\n\s*\n/)) {
    const t = chunk.trim();
    if (!t) continue;
    if (/^\|/.test(t)) {
      if (!inTable) out.push("table");
      inTable = true;
      continue;
    }
    inTable = false;
    if (/^#{1,6}\s/.test(t)) out.push("heading");
    else if (/^[-*+]\s/.test(t)) out.push("bulletList");
    else if (/^\d+[.)]\s/.test(t)) out.push("orderedList");
    else if (/^>/.test(t)) out.push("blockquote");
    else out.push("paragraph");
  }
  return out.length ? out : ["paragraph"];
}

/**
 * The analyst's selection in a simpledoc, from this turn's quotes: "Ask Moe" in the simpledoc puts the words in the
 * message box as a quote whose place names the simpledoc and the blocks they span. Null when no quote has one.
 */
export function simpledocSelection(
  quotes: readonly { place?: { kind: string; documentId: string; blockIds?: string[] } }[]
): { documentId: string; blockIds: string[] } | null {
  const place = quotes.find(
    (q) => q.place?.kind === "simpledoc" && q.place.blockIds?.length
  )?.place;
  return place ? { documentId: place.documentId, blockIds: place.blockIds!.slice(0, 50) } : null;
}
