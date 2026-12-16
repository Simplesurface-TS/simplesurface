/**
 * S6, the Bench's Looks studio: the request and response shapes of /admin/moe/looks (apps/api routes/admin/moe-looks.ts).
 * Import saves many `slides:look/<id>` records as drafts in one call; preview redraws fixed sample pages in each look
 * with no model call, with code's checks per page. Publishing many is the content store's publish with `keys`.
 */
import { z } from "zod";

/** At most this many looks in one import (the drafts cap, 200 per admin, is checked against what is already drafted). */
export const LOOKS_IMPORT_MAX = 200;
/** At most this many looks in one preview call. */
export const LOOKS_PREVIEW_MAX = 12;
/** A look record's JSON at most: a look is colours and a small kit, so its CSS stays lean. */
export const LOOK_RECORD_MAX_BYTES = 16 * 1024;
/** Body text against its ground: WCAG AA for normal text. */
export const LOOK_BODY_CONTRAST_MIN = 4.5;
/** A title against its ground: WCAG AA for large text. */
export const LOOK_TITLE_CONTRAST_MIN = 3;

export const LooksImportBodySchema = z
  .object({
    records: z
      .array(z.object({ id: z.string().max(80), record: z.unknown() }).strict())
      .min(1)
      .max(LOOKS_IMPORT_MAX),
  })
  .strict();
export type LooksImportBody = z.infer<typeof LooksImportBodySchema>;

/** Most templates read into shared looks in one call (each up to the template cap; the body's limit holds them). */
export const LOOKS_TEMPLATES_MAX = 20;

/**
 * 3.5.5, more shared looks by import, not code: templates (.pptx/.potx, base64) each read into a Bench look as the
 * workspace's "Use my template" reads one (template-to-look.ts), then saved as the caller's DRAFT through the same path
 * as `records`. `when` is the look's line on when to use it (what Moe picks by); `name` and `tags` are optional.
 */
export const LooksFromTemplateBodySchema = z
  .object({
    templates: z
      .array(
        z
          .object({
            id: z.string().max(80),
            fileName: z.string().min(1).max(200),
            /** The file's bytes, base64. */
            data: z.string().min(1),
            name: z.string().min(1).max(60).optional(),
            when: z.string().min(1).max(300).optional(),
            tags: z.array(z.string().max(30)).max(12).optional(),
          })
          .strict()
      )
      .min(1)
      .max(LOOKS_TEMPLATES_MAX),
  })
  .strict();
export type LooksFromTemplateBody = z.infer<typeof LooksFromTemplateBodySchema>;

/** One record's outcome: saved as a draft, or rejected with the reasons (the schema's or the contract's). */
export type LookImportResult =
  | { id: string; key: string; status: "saved" }
  | { id: string; key: string | null; status: "rejected"; reasons: string[] };

export type LooksImportResponse = {
  saved: number;
  rejected: number;
  results: LookImportResult[];
};

/** A batch refused before anything is saved: over the drafts cap or the published-version size. */
export type LooksImportRefusal = {
  error: "too_many_drafts" | "too_large" | "invalid_request";
  message: string;
};

export const LooksPreviewBodySchema = z
  .object({
    ids: z.array(z.string().max(80)).min(1).max(LOOKS_PREVIEW_MAX),
    draft: z.boolean().optional(),
    png: z.boolean().optional(),
  })
  .strict();
export type LooksPreviewBody = z.infer<typeof LooksPreviewBodySchema>;

/** One check on one page: fit (the body in its box), type (the kit's scale and faces), contrast (text on its ground). */
export type LookPageCheck = {
  id: "fit" | "type" | "contrast";
  ok: boolean;
  /** A warning: worth a look, never a failure (a body drawn a little smaller to fit). */
  warn?: boolean;
  why?: string;
};

export type LookPreviewPage = {
  /** "battery/cover", "battery/s_00000010", "example/example-kpi-band". */
  key: string;
  /** Which sample it is from: a deck's name, or "examples". */
  sample: string;
  /** In plain words: "Cover", "Capacity outlook", "Example: kpi band". */
  name: string;
  /** The page's HTML, drawn with the look's CSS (`css` on the look). */
  html: string;
  checks: LookPageCheck[];
  /** The page drawn as a PNG, base64, when `png` was asked and the renderer answered. */
  png?: string;
};

/** A colour pair the look's text stands on, and its contrast ratio. */
export type LookContrast = {
  pair: string;
  fg: string;
  bg: string;
  ratio: number;
  min: number;
  ok: boolean;
};

export type LookPreview = {
  id: string;
  /** False when no look of that id is in the scope (live, or with the admin's drafts): nothing else is set. */
  found: boolean;
  name?: string;
  draft?: boolean;
  css: string;
  slides: LookPreviewPage[];
  contrast: LookContrast[];
  /** Why the PNGs are missing when `png` was asked. */
  pngError?: string;
  /** A sample that could not be drawn at all, and why. */
  errors?: string[];
};

export type LooksPreviewResponse = { draft: boolean; looks: LookPreview[] };
