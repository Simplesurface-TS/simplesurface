/**
 * onlyoffice-steps — canonical schema for the structured steps Moe
 * emits when writing into a Blitz OnlyOffice editor (docx / xlsx / pptx).
 *
 * A "step" is one atomic edit operation. Moe's `write_to_document` tool
 * accepts an array of these; the client side dispatches each step in
 * order against the live OnlyOffice editor through the Blitz bridge
 * plugin (see apps/web/public/onlyoffice-plugin/blitz/pluginCode.js).
 *
 * Pass 30 scope: only the step vocabulary that the V1 plugin actually
 * implements is allowed. ProseMirror-style position-aware ops from the
 * previous SuperDoc era (`setSelection`, `textFormat`, `replaceRange`)
 * are intentionally absent — OnlyOffice's plugin Api doesn't expose
 * stable document positions the way ProseMirror did, so there is no
 * clean analogue. If Moe needs to edit a specific range, it can do so
 * via a subsequent read of the doc + a structured insert; attempting
 * to retro-fit position semantics here would be a footgun.
 *
 * Why this lives in `packages/shared`:
 *   - The API's Anthropic tool-schema generator (moe-tools.ts) imports
 *     the Zod definition so validation happens server-side before any
 *     step reaches the client.
 *   - The web client imports the inferred TS types to keep the step
 *     dispatcher and the Zod schema in lockstep — adding an op here
 *     lights up both sides at compile time.
 *
 * Keep this file runtime-agnostic — no DOM, no React, no Node APIs.
 */

import { z } from "zod";

const InlineMark = z.enum(["bold", "italic", "underline", "code"]);

const TextRun = z.object({
  text: z.string(),
  marks: z.array(InlineMark).optional(),
});
export type OnlyOfficeTextRun = z.infer<typeof TextRun>;

export const InsertParagraphStep = z.object({
  op: z.literal("insertParagraph"),
  /** Plain text. Shortcut for a single unmarked run. */
  text: z.string().optional(),
  /** Inline runs with individual mark sets. Takes precedence over `text`. */
  runs: z.array(TextRun).optional(),
});

export const InsertHeadingStep = z.object({
  op: z.literal("insertHeading"),
  level: z.number().int().min(1).max(6),
  text: z.string().optional(),
  runs: z.array(TextRun).optional(),
});

export const InsertListItem = z.object({
  text: z.string().optional(),
  runs: z.array(TextRun).optional(),
});

export const InsertListStep = z.object({
  op: z.literal("insertList"),
  ordered: z.boolean().default(false),
  items: z.array(InsertListItem).min(1),
});

export const InsertTableStep = z.object({
  op: z.literal("insertTable"),
  headers: z.array(z.string()).optional(),
  rows: z.array(z.array(z.string())).min(1),
});

export const InsertPageBreakStep = z.object({
  op: z.literal("insertPageBreak"),
});

export const InsertImageStep = z.object({
  op: z.literal("insertImage"),
  url: z.string().min(1),
  alt: z.string().optional(),
});

export const InsertHtmlStep = z.object({
  op: z.literal("insertHtml"),
  /** Pre-rendered HTML fragment. Use sparingly — prefer structured ops. */
  html: z.string(),
});

export const OnlyOfficeStepSchema = z.discriminatedUnion("op", [
  InsertParagraphStep,
  InsertHeadingStep,
  InsertListStep,
  InsertTableStep,
  InsertPageBreakStep,
  InsertImageStep,
  InsertHtmlStep,
]);

export type OnlyOfficeStep = z.infer<typeof OnlyOfficeStepSchema>;

export const OnlyOfficeWriteInputSchema = z.object({
  steps: z.array(OnlyOfficeStepSchema).min(1),
});

export type OnlyOfficeWriteInput = z.infer<typeof OnlyOfficeWriteInputSchema>;
