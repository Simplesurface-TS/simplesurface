import { z } from "zod";
import { ContentModeSchema } from "../moe/content.js";
import { MAKE_CHIP_KINDS } from "../moe/suggestion-chips.js";

import { answerRepliesSchema, nudgeRecordSchema, nudgeSchema } from "./moe-lead.js";

/**
 * Smart update (/update) — wire schemas shared by the API, the web app and the
 * builders working on top of the foundation. The contract (invariants, routes,
 * file ownership) is apps/api/src/moe-next/LEAD-CONTRACT.md.
 *
 * Part 1 — the foundation's own routes (implemented):
 *   POST /documents/:id/simpledoc/sections   simpleDocSectionsRequestSchema
 *   POST /documents/:id/simpledoc/versions/:vid/restore  (no body)
 *
 * Part 2 — shapes for the builders (types + zod only; no implementation here):
 *   UpdateProposal / UpdateChange / UpdateApplyRequest / UpdateApplyResult / Suggestion.
 */

/* ───────────────────── Part 1: section operations ───────────────────── */

const SID = z.string().min(1).max(64);
const MARKDOWN = z.string().max(200_000);
const HASH = z.string().min(1).max(64);
/** The section's one-line card headline, set only when the heading has none (an analyst's headline is kept). */
const HEADLINE = z.string().min(1).max(300).optional();

/** One section operation (mirrors `SectionOp` in @simplesurface/simpledoc). */
export const simpleDocSectionOpSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("insert_after"),
    afterSid: SID.nullable(),
    markdown: MARKDOWN,
    mark: z.string().min(1).max(128).optional(),
  }),
  z.object({
    kind: z.literal("insert_end"),
    markdown: MARKDOWN,
    mark: z.string().min(1).max(128).optional(),
  }),
  z.object({
    kind: z.literal("replace_section"),
    sid: SID,
    markdown: MARKDOWN,
    expectHash: HASH,
    mark: z.string().min(1).max(128).optional(),
    headline: HEADLINE,
  }),
  z.object({
    kind: z.literal("append_to_section"),
    sid: SID,
    markdown: MARKDOWN,
    expectHash: HASH,
    mark: z.string().min(1).max(128).optional(),
    headline: HEADLINE,
  }),
]);
export type SimpleDocSectionOpInput = z.infer<typeof simpleDocSectionOpSchema>;

/**
 * One block op of Moe's `edit_simpledoc` (mirrors `BlockOp` in @simplesurface/simpledoc). `id` / `after` are block ids
 * (`bid`, `sid`, `tid`, `cid`; `after` may also be "top"). A call's block ops apply all or nothing.
 */
export const simpleDocBlockOpSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("block_replace"),
    id: SID,
    markdown: MARKDOWN,
    expectHash: HASH,
    mark: z.string().min(1).max(128).optional(),
  }),
  z.object({
    kind: z.literal("block_insert_after"),
    after: SID,
    markdown: MARKDOWN,
    mark: z.string().min(1).max(128).optional(),
  }),
  z.object({ kind: z.literal("block_delete"), id: SID, expectHash: HASH }),
  z.object({
    kind: z.literal("block_move"),
    id: SID,
    after: SID,
    expectHash: HASH,
    mark: z.string().min(1).max(128).optional(),
  }),
]);
export type SimpleDocBlockOpInput = z.infer<typeof simpleDocBlockOpSchema>;

/** A source the incoming Markdown cites by its local number ([1], [2] … as in the chat). */
export const incomingSourceSchema = z.object({
  localN: z.number().int().min(1).max(9999),
  title: z.string().max(1000),
  url: z.string().max(4000),
});
export type IncomingSourceInput = z.infer<typeof incomingSourceSchema>;

/**
 * `POST /documents/:id/simpledoc/sections`. Saves a version first, then applies
 * the Sources merge + ops + the rebuilt Sources section in one transaction.
 */
export const simpleDocSectionsRequestSchema = z.object({
  /** Section ops, or block ops (never both in one request). */
  ops: z
    .array(z.union([simpleDocSectionOpSchema, simpleDocBlockOpSchema]))
    .min(1)
    .max(50),
  /** Sources the ops' Markdown cites by local number; merged into the doc's Sources list. */
  sources: z.array(incomingSourceSchema).max(500).optional(),
  /** Shown in the version list ("Moe update: market size"). */
  reason: z.string().min(1).max(200),
  /** The chat update this write belongs to (UpdateProposal.id). */
  moeUpdateId: z.string().min(1).max(128).optional(),
});
export type SimpleDocSectionsRequest = z.infer<typeof simpleDocSectionsRequestSchema>;

/** One op's outcome (mirrors `SectionOpResult`). */
export const simpleDocSectionOpResultSchema = z.union([
  z.object({ ok: z.literal(true), sid: z.string().nullable(), insertedSids: z.array(z.string()) }),
  z.object({
    ok: z.literal(false),
    // busy / sources / invalid / skipped: block ops only (a caret in the block, the Sources section, an op that
    // cannot be done as asked, an op left out because another op of the call failed).
    reason: z.enum(["changed", "missing", "empty", "busy", "sources", "invalid", "skipped"]),
  }),
]);
export type SimpleDocSectionOpResult = z.infer<typeof simpleDocSectionOpResultSchema>;

export const simpleDocSectionsResponseSchema = z.object({
  /** The snapshot saved BEFORE the write — restore it to undo. Null when every op failed. */
  versionId: z.string().uuid().nullable(),
  results: z.array(simpleDocSectionOpResultSchema),
  version: z.number().int(),
  /** Source numbers this write added to the Sources list (cited by what it wrote). Filing undo removes them. */
  addedSourceNs: z.array(z.number().int()).optional(),
  /** Block ops: the undo of the whole write (`InverseOp[]` of @simplesurface/simpledoc), when it applied. */
  inverse: z.array(z.unknown()).optional(),
  /** Block ops: the ids of the top-level blocks each op wrote, when it applied. */
  written: z.array(z.array(z.string())).optional(),
});
export type SimpleDocSectionsResponse = z.infer<typeof simpleDocSectionsResponseSchema>;

/** `GET /documents/:id/simpledoc/versions` item. */
export const simpleDocVersionSchema = z.object({
  id: z.string().uuid(),
  reason: z.string(),
  createdAt: z.string(),
  createdBy: z.string().uuid().nullable(),
  wordCount: z.number().int(),
  moeUpdateId: z.string().nullable(),
  /** K7: a check-in's number (check-in, release or expiry), kept beyond the newest 50; null otherwise. */
  checkinN: z.number().int().nullable().optional(),
});
export type SimpleDocVersion = z.infer<typeof simpleDocVersionSchema>;

/* ───────────────────── Part 2: builder shapes ───────────────────── */

/** A pair of figures that disagree: what the doc says vs what Moe found. */
export const updateConflictSchema = z.object({
  existing: z.object({ value: z.string(), cite: z.number().int().nullable() }),
  incoming: z.object({ value: z.string(), cite: z.number().int().nullable() }),
});
export type UpdateConflict = z.infer<typeof updateConflictSchema>;

export const updateChangeKindSchema = z.enum([
  "add_section",
  "replace_section",
  "append_to_section",
  "conflict",
  "new_document",
]);
export type UpdateChangeKind = z.infer<typeof updateChangeKindSchema>;

/** One proposed change, shown as one row of the preview card. */
export const updateChangeSchema = z.object({
  id: z.string().min(1).max(64),
  kind: updateChangeKindSchema,
  /** The section changed (replace/append/conflict); null for add/new_document. */
  targetSid: z.string().nullable(),
  /** add_section: insert after this section (null = right after the title). */
  afterSid: z.string().nullable(),
  /** One plain line the analyst reads ("Update market size with the 2025 figure"). */
  label: z.string().max(300),
  /** The section's current Markdown (replace/append/conflict), else null. */
  before: z.string().nullable(),
  /** The Markdown to write (citations in Moe's local numbering; `sourceNs` lists them). */
  after: z.string(),
  /** Local source numbers `after` cites. */
  sourceNs: z.array(z.number().int()),
  /** The target section was edited by the analyst since Moe last wrote it (protected). */
  analystEdited: z.boolean(),
  conflict: updateConflictSchema.nullable(),
  /** Pre-ticked in the preview card. False for analyst-edited targets and conflicts. */
  defaultAccept: z.boolean(),
  /**
   * Builder B (additive): sentences the writer produced but code left out because a figure in them is in neither
   * the sources nor the section, one line each: "Left out: <sentence> (this figure isn't in the sources)".
   * Shown on the preview card under the change. Empty when nothing was left out.
   */
  leftOut: z.array(z.string().max(400)).max(20).default([]),
});
export type UpdateChange = z.infer<typeof updateChangeSchema>;

/** What `/update` proposes for one open document (or a new one). */
export const updateProposalSchema = z.object({
  id: z.string().min(1).max(128),
  threadId: z.string(),
  /** Null when the proposal is "make a new document". */
  documentId: z.string().uuid().nullable(),
  instructions: z.string().max(4000),
  changes: z.array(updateChangeSchema),
  estCostUsd: z.number().min(0),
  createdAt: z.string(),
});
export type UpdateProposal = z.infer<typeof updateProposalSchema>;

/** The analyst's choices on a proposal. */
export const updateApplyRequestSchema = z.object({
  proposalId: z.string().min(1).max(128),
  /** Change ids to apply. */
  accepted: z.array(z.string()),
  /** For accepted conflicts: which figure to keep. */
  conflictChoices: z.record(z.string(), z.enum(["existing", "incoming"])),
});
export type UpdateApplyRequest = z.infer<typeof updateApplyRequestSchema>;

export const updateApplyResultSchema = z.object({
  documentId: z.string().uuid(),
  /** The snapshot saved before applying — the undo line restores it. */
  versionId: z.string().uuid().nullable(),
  applied: z.array(z.string()),
  skipped: z.array(z.string()),
  failed: z.array(z.object({ id: z.string(), reason: z.string() })),
});
export type UpdateApplyResult = z.infer<typeof updateApplyResultSchema>;

/** A suggestion chip under the chat ("2 sections cite nothing — find sources?"). */
export const suggestionSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(["update", "unsourced", "conflict", "empty_section", "other"]),
  /** What the chip says. */
  text: z.string().max(200),
  /** What is sent to Moe when the chip is clicked. */
  prompt: z.string().max(4000),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

/* ───────────────────── Part 3: filing (smart update, add-first) ───────────────────── */
/*
 * Decided by Joshua, 7 Oct: Moe files what the analyst finds into the report as they explore, marks it as new, and
 * asks only when a choice is theirs. Replaces the preview card. Contract: apps/api/src/moe-next/LEAD-CONTRACT.md Appendix F.
 */

/**
 * `POST /moe/file`: only on the analyst's ask — "Add to report" under one answer (`forceMessageId`), or "Add everything
 * from this chat to the report" (/update, `everything`). The server refuses a request with neither: nothing is filed
 * after an answer by itself.
 */
export const fileRequestSchema = z.object({
  threadId: z.string().min(1).max(128),
  /** The simple.doc open in the editor, if any. The thread's report wins once it has one. */
  openDocumentId: z.string().uuid().nullable(),
  /** "Add to report" under one answer: file that answer even if it is outside the plan. */
  forceMessageId: z.string().min(1).max(128).optional(),
  /** /update: file every answer of the chat not yet in the report. */
  everything: z.literal(true).optional(),
  /** Sent only from a bench workspace: the Moe bench may record this filing (on the live service, nothing else is). */
  bench: z.boolean().optional(),
  /** With `bench`, from a platform admin: run on that admin's content-store drafts (moe-content/scope.ts). */
  content: ContentModeSchema,
});
export type FileRequest = z.infer<typeof fileRequestSchema>;

/** The kinds of block a filing's entry holds or touched (FilingEntry.shapes). */
export const FILING_SHAPES = ["table", "list", "paragraph", "heading", "chart", "quote"] as const;
export type FilingShape = (typeof FILING_SHAPES)[number];

/** One thing Moe put into the report. */
export const filingEntrySchema = z.object({
  changeId: z.string().min(1).max(64),
  /** Where it went, as the analyst reads it: "1 · Market size", or the new part's title. */
  where: z.string().max(200),
  /** The section it went into (the new heading's sid for a new part). */
  sid: z.string().nullable(),
  // rewrote / removed / moved: an edit Moe made to what the simpledoc already holds (edit_simpledoc); its new text goes
  // in as added_to_part.
  kind: z.enum([
    "added_to_part",
    "new_part",
    "filled_planned_part",
    "figure_updated",
    "rewrote",
    "removed",
    "moved",
  ]),
  /** Short what-it-is ("how the estimates differ"); empty when `where` says enough. */
  what: z.string().max(200),
  /** A new part with no material yet (a contents heading with nothing under it): "1. Executive summary: nothing yet". */
  empty: z.boolean().optional(),
  /** A new part that mostly restates figures the report already has: where they are ("part 3"). */
  repeats: z.string().max(200).optional(),
  /**
   * Added to a part: how many of the write's sentences, list items and table rows the part already had word for word,
   * and so were left out (filing/engine.ts). Absent when none were.
   */
  repeated: z.number().int().min(1).max(1000).optional(),
  /**
   * What the write holds, counted by code from the Markdown it wrote: "a table and 2 paragraphs". Absent on a part
   * with nothing under it, on a figure change, and on filings stored before it existed.
   */
  holds: z.string().max(80).optional(),
  /**
   * The kinds of block the write holds or touched, typed (H1): what the answer check reads, so it never parses the
   * words. Absent on filings stored before it existed.
   */
  shapes: z.array(z.enum(FILING_SHAPES)).max(8).optional(),
  /** The number of the part it went into, as the simpledoc numbers it ("3", "2.1"); absent when no numbered part. */
  part: z.string().max(16).optional(),
});
export type FilingEntry = z.infer<typeof filingEntrySchema>;

/** The one interruption: the report and today's sources give different figures for the same measure. */
export const filingQuestionSchema = z.object({
  changeId: z.string().min(1).max(64),
  /** Plain words: "Your report says Crusoe charges $3.90 … Today's sources say $3.20 … Which should the report use?" */
  text: z.string().max(600),
  where: z.string().max(200),
  existing: z.object({ value: z.string().max(100), cite: z.number().int().nullable() }),
  incoming: z.object({ value: z.string().max(100), cite: z.number().int().nullable() }),
  /** Set once answered. */
  answer: z.enum(["incoming", "existing", "both"]).nullable(),
});
export type FilingQuestion = z.infer<typeof filingQuestionSchema>;

/** Material that fits no part of the plan (a detour). Offered at most once per detour. */
export const filingOffPlanSchema = z.object({
  /** "Water use isn't part of the report's plan yet." */
  text: z.string().max(300),
  /** Title for "Add it as a part" ("Energy and water limits"). */
  suggestedTitle: z.string().max(120),
  /** For "Back to the report": the first part with no material, and a question that would start it. */
  nextPart: z.object({ where: z.string().max(200), question: z.string().max(300) }).nullable(),
  answer: z.enum(["add", "chat", "back"]).nullable(),
});
export type FilingOffPlan = z.infer<typeof filingOffPlanSchema>;

/**
 * A filing that put nothing in: said under the answer, never silent ("Not added: fits no part · Add it as a part").
 * "Add it as a part" files the answer as a new part.
 */
export const filingNotAddedSchema = z.object({
  /** "Not added: fits no part" / "Not added: nothing new for the report". */
  text: z.string().max(300),
  /** Title for "Add it as a part". */
  suggestedTitle: z.string().max(120),
  answer: z.enum(["add"]).nullable(),
});
export type FilingNotAdded = z.infer<typeof filingNotAddedSchema>;

/** One filing: the result of one `POST /moe/file`. Stored on the thread (tool call `moe_file`). */
export const filingSchema = z.object({
  id: z.string().min(1).max(128),
  threadId: z.string(),
  /** The report filed into; null when nothing was filed and no report exists yet. */
  documentId: z.string().uuid().nullable(),
  documentTitle: z.string().nullable(),
  /** This filing created the report (the chat had none). */
  createdReport: z.boolean(),
  /** Version saved before writing; null when nothing was written. */
  versionId: z.string().uuid().nullable(),
  entries: z.array(filingEntrySchema),
  question: filingQuestionSchema.nullable(),
  offPlan: filingOffPlanSchema.nullable(),
  /** Nothing went in and Moe asks nothing: the line that says so. Absent on filings stored before it existed. */
  notAdded: filingNotAddedSchema.nullable().optional(),
  /** 0–2 next questions: concrete research questions that continue what the analyst pursued or start the first empty part. */
  next: z.array(z.string().max(200)).max(2),
  /** At most one nudge for the lead line, after the nudge budget (release #73). */
  nudge: nudgeSchema.nullable().optional(),
  /**
   * The one answer this filing was asked for ("Add to report", "Use as the report's parts", or Moe asked in the chat):
   * its line shows under that answer, live and after a reload. Absent on the filing after each answer.
   */
  forMessageId: z.string().uuid().optional(),
  /** Why nothing was filed, in plain words, when that matters ("Your balance is empty."); else null. */
  notFiled: z.string().max(300).nullable(),
  /**
   * What the filing left out or could not do, one plain line each, shown under the filed line ("I left out 1 sentence:
   * its figure had no source."). Absent when there is nothing to say, and on filings stored before it existed.
   */
  notes: z.array(z.string().max(300)).max(6).optional(),
  undone: z.boolean(),
  /** Source numbers this filing added to the Sources list; undo removes those no remaining text cites. */
  addedSourceNs: z.array(z.number().int()).optional(),
  /**
   * An edit of the simpledoc (Moe's edit_simpledoc, id `edit-…`): the line under the answer, in plain words ("Rewrote
   * 2 paragraphs in part 2 · Market size"). Absent on a filing.
   */
  line: z.string().max(400).optional(),
  /** What the filing's model calls cost the provider (the engine's sum); never shown. */
  costUsd: z.number().min(0),
  /**
   * What the filing cost at our prices (money M1), from the metered record: the charged amount, or on an account never
   * charged what it would have cost. The line says it ("Added to 2 · Market size · 3¢"). Absent on older filings.
   */
  priceUsd: z.number().min(0).optional(),
  /** False on an account never charged: the line says "· not charged". Absent on older filings. */
  charged: z.boolean().optional(),
  createdAt: z.string(),
});
export type Filing = z.infer<typeof filingSchema>;

/** `GET /moe/file/thread/:threadId`: the thread's report state. */
export const threadReportStateSchema = z.object({
  documentId: z.string().uuid().nullable(),
  /** "Just exploring" (threads from before 14 Oct): no nudges until a report is made. */
  exploring: z.boolean(),
  /** The lead line's nudges so far, so a reloaded chat shows an answered nudge without its link (LEAD-CONTRACT.md §3). */
  nudges: z.array(nudgeRecordSchema).default([]),
  /**
   * "Next steps" under the newest answer: the follow-ups Moe wrote with it (apps/api moe-next/chips.ts
   * `next_questions`), so the live chat and a reload show them. Null when there are none.
   */
  answerNext: z
    .object({
      messageId: z.string().uuid(),
      next: z.array(z.string().max(200)).max(5),
      /** The one step that turns the answer into something (chips.ts `make`); absent when Moe wrote none. */
      make: z.object({ kind: z.enum(MAKE_CHIP_KINDS), text: z.string().max(200) }).optional(),
    })
    .nullable()
    .optional(),
  /** "Reply with" under the newest answer (moe-next/chips.ts `reply_with`), never with `answerNext` for one answer. */
  answerReplies: answerRepliesSchema.nullable().optional(),
});
export type ThreadReportState = z.infer<typeof threadReportStateSchema>;

/** `POST /moe/file/:filingId/answer`. */
/** Sent only from a bench workspace; with `content: "draft"`, from a platform admin: the admin's content drafts. */
const FILING_ANSWER_MARKER = { bench: z.boolean().optional(), content: ContentModeSchema };
export const filingAnswerRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("question"),
    choice: z.enum(["incoming", "existing", "both"]),
    ...FILING_ANSWER_MARKER,
  }),
  z.object({
    kind: z.literal("offPlan"),
    choice: z.enum(["add", "chat", "back"]),
    ...FILING_ANSWER_MARKER,
  }),
  /** "Add it as a part" on a "Not added" line. */
  z.object({ kind: z.literal("notAdded"), choice: z.literal("add"), ...FILING_ANSWER_MARKER }),
  /** The lead line's one nudge (LEAD-CONTRACT.md §3). */
  z.object({
    kind: z.literal("nudge"),
    choice: z.enum(["accepted", "declined"]),
    ...FILING_ANSWER_MARKER,
  }),
]);
export type FilingAnswerRequest = z.infer<typeof filingAnswerRequestSchema>;
