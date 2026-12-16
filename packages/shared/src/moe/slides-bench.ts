/**
 * G2 "open the Bench up" (18 Nov): the simpleslides deck maker's catalogue as Bench content, added to, edited and
 * removed with no deploy. Six dynamic key families under one kind, `slides`:
 *
 *   slides:piece/<id>      a kind of slide part the planner can assign on its own (a ranked bar chart, a risk register)
 *   slides:example/<name>  one worked slide that shows a way to make a piece (separate from pieces: a piece can have many)
 *   slides:section/<id>    a question a reader must settle, with the pieces that may answer it
 *   slides:deck/<id>       a deck type: its reader, its ordered sections, its storyline lines and its limits
 *   slides:kit             the look's kit: fonts from the bundled set, capitals, the label row, the foot, extra CSS
 *   slides:look/<id>       a deck look (looks engine): its name, when to use it, its colours and its kit over slides:kit
 *
 * The schema follows the slides inventory study (strategy-and-product/slides-inventory-study-2026-11-18, §5). Fields
 * are of two kinds: the ones code checks (the shape, item limits, renderer, the names a record points at, the promise
 * rules) and the ones only models read (purpose, storyline, use and avoid lines, reviewer and Editor lines). Code checks
 * only what it can prove (the 18 Nov dividing line); everything that judges words, storyline, look or tone is here.
 */
import { z } from "zod";
import type { ContentKeyMeta } from "./content.js";

/* ── Closed lists (code's: each compiles to a check) ──────────── */

/** The data shapes (study §5a): what a piece draws and what a section needs from the truth contract. */
export const SLIDE_DATA_SHAPES = [
  "one_figure",
  "figure_set",
  "series",
  "ranking",
  "category_series",
  "parts",
  "parts_over_time",
  "bridge",
  "ranges",
  "two_measures",
  "size_mix",
  "amounts",
  "table",
  "statuses",
  "levels",
  "claims",
  "options",
  "gates",
  "risks",
  "steps",
  "events",
  "entities",
  "profile",
  "quotes",
  "framework",
  "tree",
  "sources",
  "sections",
  "beats",
  "picture",
] as const;
export type SlideDataShape = (typeof SLIDE_DATA_SHAPES)[number];

export const PIECE_FAMILIES = [
  "chart",
  "figure",
  "table",
  "text",
  "structure",
  "picture",
  "companion",
  "deck",
] as const;
export const FOOTPRINTS = ["full", "2/3", "3/5", "1/2", "2/5", "1/3"] as const;
/** The body's layouts (study §4.0): kit vocabulary, never a piece. */
export const SLIDE_LAYOUTS = [
  "full",
  "main-side",
  "side-main",
  "cols-2",
  "cols-3",
  "cols-4",
  "rows",
  "big-two-small",
] as const;
export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];

/**
 * The 12 slide types (Wave 1): what a slide is, whatever its words. Every plan row carries one, set by the planner or by
 * code (the cover, the Sources pages, a long deck's opener and summary, a slide added by hand), so a Style can lay out
 * each type its own way. A type is never a piece or an example: an example shows one type, and many may show the same.
 */
export const SLIDE_TYPES = [
  "cover",
  "section",
  "summary",
  "statement",
  "hero",
  "key_figures",
  "chart",
  "comparison_table",
  "two_column",
  "process",
  "pillars",
  "sources",
] as const;
export type SlideType = (typeof SLIDE_TYPES)[number];
export const isSlideType = (v: unknown): v is SlideType =>
  typeof v === "string" && (SLIDE_TYPES as readonly string[]).includes(v);

/** The charts code draws today (design/chart-kinds.ts): a piece's `chart:<kind>` renderer names one of these. */
export { SLIDE_CHART_KINDS } from "../design/chart-kinds.js";

/** A record's id: lower-case letters, digits and dashes (an example's name starts "example-"). */
export const SLIDE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const Slug = z.string().regex(SLIDE_SLUG_RE, "lower-case letters, digits and dashes");
const Line = (max = 600) => z.string().max(max);
const Lines = z.array(z.string().max(600)).max(30);
const Range = z
  .object({ min: z.number().int().min(0), max: z.number().int().min(0) })
  .strict()
  .refine((r) => r.min <= r.max, "min is above max");

/* ── Piece ─────────────────────────────────────────────────────── */

export const SlidePieceSchema = z
  .object({
    id: Slug,
    name: Line(120).min(1),
    family: z.enum(PIECE_FAMILIES),
    role: z.enum(["main", "companion", "both"]),
    shows: Line(),
    use_when: Line().min(1),
    avoid_when: Line().optional(),
    shape: z.enum(SLIDE_DATA_SHAPES),
    items: Range.optional(),
    series: Range.optional(),
    focus_max: z.number().int().min(0).max(10).optional(),
    words: z
      .object({
        min: z.number().int().min(0),
        max: z.number().int().min(0),
        per_item_max: z.number().int().min(0).optional(),
      })
      .strict()
      .optional(),
    footprint: z.array(z.enum(FOOTPRINTS)).max(6).optional(),
    min_height: z.number().int().min(0).max(720).optional(),
    strip: z.enum(["required", "optional", "none"]).optional(),
    pairs_with: z.array(Slug).max(20).optional(),
    ground: z.enum(["light", "dark", "either"]).optional(),
    /** `chart:<kind>` (a chart code draws), `kit:<class>` (a class in the house kit), `frame` or `picture`. */
    renderer: z.string().regex(/^(chart:[a-z_]+|kit:[a-z0-9-]+|frame|picture)$/),
    examples: z.array(Slug).max(20).optional(),
    /** Fixed to the promise rules this pass: a figure names its source wherever it is drawn. */
    sources_rule: z.enum(["per_item", "per_piece", "none"]).optional(),
    review_lines: Lines.optional(),
    edit_lines: Lines.optional(),
    /** Information only, for the engineering backlog: what code the piece still needs. */
    needs_code: Line().optional(),
    /** Text the Bench stream has yet to write: a draft record is never offered to the planner. */
    draft: z.boolean().optional(),
  })
  .strict();
export type SlidePiece = z.infer<typeof SlidePieceSchema>;

/* ── Section ───────────────────────────────────────────────────── */

export const SlideSectionSchema = z
  .object({
    id: Slug,
    name: Line(120).min(1),
    question: Line().min(1),
    purpose: Line().optional(),
    storyline: Line(1200).optional(),
    slides: z
      .object({
        min: z.number().int().min(0),
        max: z.number().int().min(0),
        default: z.number().int().min(0).optional(),
      })
      .strict()
      .optional(),
    /** The main pieces it may use, preferred first: the planner picks only from these. */
    pieces: z.array(Slug).min(1).max(20),
    needs: z
      .array(
        z
          .object({
            shape: z.enum(SLIDE_DATA_SHAPES),
            min_items: z.number().int().min(0).optional(),
            required: z.boolean().optional(),
          })
          .strict()
      )
      .max(10)
      .optional(),
    claims_guide: Line(1200).optional(),
    position: z.enum(["any", "first", "early", "late", "last"]).optional(),
    repeatable: z.boolean().optional(),
    ground: z.enum(["light", "dark", "either"]).optional(),
    title_rule: Line().optional(),
    ending: Line().optional(),
    review_lines: Lines.optional(),
    edit_lines: Lines.optional(),
    draft: z.boolean().optional(),
  })
  .strict();
export type SlideSection = z.infer<typeof SlideSectionSchema>;

/* ── Deck type ─────────────────────────────────────────────────── */

const SectionEntry = z
  .object({
    section: Slug,
    required_from: z.number().int().min(1).optional(),
    slides: Range.optional(),
    slot: z.union([z.number().int().min(1), z.literal("last-content")]).optional(),
    group: z.string().max(40).optional(),
    /** The Sources page: an appendix, outside the asked count (founder, 18 Nov). */
    outside_count: z.boolean().optional(),
  })
  .strict();
const PoolEntry = z
  .object({
    pool: z.literal(true),
    from: z.array(Slug).min(1).max(25),
    required_from: z.number().int().min(1).optional(),
    slides: Range.optional(),
  })
  .strict();
export type SlideDeckEntry = z.infer<typeof SectionEntry> | z.infer<typeof PoolEntry>;

/**
 * The thresholds code measures a page against, per deck type: each one, when set, stands in for the Bench setting of
 * the same meaning (setting:slides.title_words, setting:slides.empty_band_pct, setting:slides.card_ink_pct,
 * setting:slides.min_scale) and for the Editor's length window.
 */
export const SlideDeckLimitsSchema = z
  .object({
    title_words: z.number().int().min(4).max(40).optional(),
    empty_band_pct: z.number().int().min(0).max(100).optional(),
    card_ink_pct: z.number().int().min(0).max(100).optional(),
    shrink_floor_pct: z.number().int().min(50).max(100).optional(),
    edit_longer_pct: z.number().int().min(0).max(100).optional(),
    edit_shorter_pct: z.number().int().min(0).max(100).optional(),
  })
  .strict();
export type SlideDeckLimits = z.infer<typeof SlideDeckLimitsSchema>;

/** The promise rules (code's, for every deck type this pass): any other value is refused at save. */
export const SLIDE_PROMISE = {
  sources: "required",
  typed_numbers: "refused",
  source_foot: "on",
} as const;

export const SlideDeckSchema = z
  .object({
    id: Slug,
    name: Line(80).min(1),
    /** One line: when to use it (the outline card's list, and Moe's pick). */
    when: Line(300).min(1),
    reader: Line().optional(),
    decision: Line().optional(),
    sections: z
      .array(z.union([SectionEntry, PoolEntry]))
      .min(1)
      .max(40),
    variants: z.record(z.string(), z.array(z.union([SectionEntry, PoolEntry]))).optional(),
    length: z
      .object({
        min: z.number().int().min(1),
        max: z.number().int().min(1),
        default: z.number().int().min(1).optional(),
      })
      .strict()
      .optional(),
    cover: z
      .object({
        form: z.enum(["split-hero", "meta", "hook", "none"]),
        meta: z.array(z.string().max(60)).max(8).optional(),
      })
      .strict()
      .optional(),
    dividers_over: z.number().int().min(0).optional(),
    density: z.record(z.string(), z.unknown()).optional(),
    dark_max: z.number().int().min(0).optional(),
    rhythm: z.record(z.string(), z.unknown()).optional(),
    must_know: z
      .array(z.object({ item: Line(), mode: z.string().max(40) }).strict())
      .max(10)
      .optional(),
    deck_checks: Lines.optional(),
    ending: Line().optional(),
    tone: Line().optional(),
    look: z.string().max(40).optional(),
    page: z.literal("16:9").optional(),
    promise: z
      .object({
        sources: z.literal("required"),
        typed_numbers: z.literal("refused"),
        source_foot: z.literal("on"),
      })
      .strict()
      .optional(),
    frame: z
      .object({
        label_row: z.literal(true),
        page_mark: z.literal(true),
        source_foot: z.literal(true),
      })
      .strict()
      .optional(),
    /**
     * The storyline lines this deck type adds to the planner's prompt (prompt:slides.PLAN, at {{deck_storyline}}), the
     * writer's (prompt:slides.WRITE, at {{deck_write}}) and the reviewer's (prompt:slides.LOOK_REVIEW, at
     * {{deck_look}}). The Board decision paper holds today's lines as they were, so its prompts are today's.
     */
    plan_lines: Line(4000).optional(),
    write_lines: Line(4000).optional(),
    look_lines: Line(2000).optional(),
    /** The Editor's style for this deck type, after prompt:slides.EDIT (the base). */
    edit_style: Line(2000).optional(),
    /**
     * Which examples the planner reads: "all" (every body example, as before G2: the Board decision paper's seed) or
     * "sections" (the examples of the pieces its sections allow).
     */
    examples: z.enum(["all", "sections"]).optional(),
    /** The planner is shown the deck's sections and asked, per row, for a section, a piece and a layout. */
    plan_sections: z.boolean().optional(),
    limits: SlideDeckLimitsSchema.optional(),
    seed_note: Line(1000).optional(),
    draft: z.boolean().optional(),
  })
  .strict()
  .refine((d) => !d.length || d.length.min <= d.length.max, "length: min is above max");
export type SlideDeck = z.infer<typeof SlideDeckSchema>;

/* ── Example ───────────────────────────────────────────────────── */

/**
 * An example: the slide file (today's SKILL.md format, unchanged), either in `text` or read from the Bench skill key
 * named in `from` (the 21 seeds keep their files at skill:slides/example-<name>/SKILL.md, so edits made there hold),
 * plus the optional fields the study adds (§5e), each with a default.
 */
export const SlideExampleSchema = z
  .object({
    from: z
      .string()
      .regex(/^skill:slides\/example-[a-z0-9-]+\/SKILL\.md$/)
      .optional(),
    text: z.string().max(60_000).optional(),
    pieces: z
      .object({ main: Slug.nullable(), companions: z.array(Slug).max(4).optional() })
      .strict()
      .optional(),
    /** Section ids, or the cover ("cover"). Absent: any. */
    sections: z.array(Slug).max(25).optional(),
    deck_types: z.union([z.literal("any"), z.array(Slug).max(25)]).optional(),
    layout: z.enum(SLIDE_LAYOUTS).optional(),
    /** The slide type it shows (one of the 12). Absent: none named, and a row that adapts it names its own. */
    type: z.enum(SLIDE_TYPES).optional(),
    subject: z.string().max(80).optional(),
    draft: z.boolean().optional(),
  })
  .strict()
  .refine((e) => !!e.from !== !!e.text, "give exactly one of text or from");
export type SlideExampleRecord = z.infer<typeof SlideExampleSchema>;

/* ── Kit ───────────────────────────────────────────────────────── */

/**
 * The open fonts the slides may use: the font registry (apps/api/scripts/font-registry.mjs), all OFL, bundled and
 * embedded as data: URIs (a sealed page loads nothing else). A deck embeds only the faces its kit names. G2's seven
 * first, in their order, then the look registry's serif and sans faces.
 */
export const SLIDE_FONTS = [
  "Geist",
  "Inter",
  "IBM Plex Sans",
  "Arimo",
  "Newsreader",
  "IBM Plex Mono",
  "JetBrains Mono",
  "Source Serif 4",
  "Fraunces",
  "Playfair Display",
  "Libre Caslon Text",
  "EB Garamond",
  "Lora",
  "Merriweather",
  "Manrope",
  "DM Sans",
  "Work Sans",
  "Space Grotesk",
  "Public Sans",
  "Archivo",
] as const;
export type SlideFont = (typeof SLIDE_FONTS)[number];
/** The serif faces: their fallback stack is Georgia, "Times New Roman" (frame.ts), and a .pptx falls back to Georgia. */
export const SLIDE_SERIF_FONTS = [
  "Newsreader",
  "Source Serif 4",
  "Fraunces",
  "Playfair Display",
  "Libre Caslon Text",
  "EB Garamond",
  "Lora",
  "Merriweather",
] as const;
/** The faces a text (or title) font may be: the sans and serif ones. */
export const SLIDE_TEXT_FONTS = [
  "Geist",
  "Inter",
  "IBM Plex Sans",
  "Arimo",
  "Newsreader",
  "Source Serif 4",
  "Fraunces",
  "Playfair Display",
  "Libre Caslon Text",
  "EB Garamond",
  "Lora",
  "Merriweather",
  "Manrope",
  "DM Sans",
  "Work Sans",
  "Space Grotesk",
  "Public Sans",
  "Archivo",
] as const;
export type SlideTextFont = (typeof SLIDE_TEXT_FONTS)[number];
/** The monospace faces in the registry. */
export const SLIDE_MONO_FONTS = ["IBM Plex Mono", "JetBrains Mono"] as const;
/**
 * The faces the kit's `mono` slot (the label row, kickers, the foot, the nav) may be: a monospace face, or (W3-B) any
 * text face in the registry, so a Style can set its labels in its text face's tracked capitals.
 */
export const SLIDE_LABEL_FONTS = [...SLIDE_MONO_FONTS, ...SLIDE_TEXT_FONTS] as const;
/** True when `font` is one of the monospace faces (its fallback is Courier New). */
export const isMonoFont = (font: string | null | undefined): boolean =>
  (SLIDE_MONO_FONTS as readonly string[]).includes(font ?? "");
/** True when `font` is one of the serif faces (its fallbacks are Georgia's, not Arial's). */
export const isSerifFont = (font: string | null | undefined): boolean =>
  (SLIDE_SERIF_FONTS as readonly string[]).includes(font ?? "");
/**
 * The system font a .pptx should name for a registry face. None of the registry is installed with Windows or macOS by
 * default, so PowerPoint would substitute a face of its own choosing: serif faces fall back to Georgia, sans to Arial
 * (Arimo is Arial's metric twin), mono to Courier New, all on both systems.
 */
export const pptxFallbackFont = (
  font: string | null | undefined
): "Georgia" | "Arial" | "Courier New" =>
  isMonoFont(font) ? "Courier New" : isSerifFont(font) ? "Georgia" : "Arial";

export const SlideKitSchema = z
  .object({
    /** The body's face, and the titles' when `title_font` is unset. */
    font: z.enum(SLIDE_TEXT_FONTS).optional(),
    /**
     * The titles' face (the page title and the cover's), when it is not the body's: a serif title over a sans body.
     * Unset: the titles are in `font`, and the deck's CSS is as it was before the slot.
     */
    title_font: z.enum(SLIDE_TEXT_FONTS).optional(),
    /**
     * The label row's, the kickers' and the foot's face: a monospace face (the house's IBM Plex Mono), or any text face
     * of the registry (W3-B: Charter's labels in Geist).
     */
    mono: z.enum(SLIDE_LABEL_FONTS).optional(),
    /**
     * "sentence": small parts (label row, kicker, chip, table header, date, cover meta) are set as written. "upper":
     * set in capitals, as before G2.
     */
    caps: z.enum(["sentence", "upper"]).optional(),
    /** The label row over the title: its letter spacing (em) and size (px). */
    label_row: z
      .object({
        size: z.number().min(9).max(16).optional(),
        tracking: z.number().min(0).max(0.3).optional(),
      })
      .strict()
      .optional(),
    /** The foot: its size (px). */
    footer: z
      .object({ size: z.number().min(9).max(14).optional() })
      .strict()
      .optional(),
    /**
     * The title's size (px) and weight. A weight the title's face ships only as an extra (Archivo 800 and 900, say) is
     * embedded for it (font-registry.mjs). One the face lacks is drawn at the weight CSS matches among those the deck
     * embeds: in the text face a 500 falls to the 400 (900 to the heaviest it has); a title face of its own embeds its
     * nearest weight (a tie: the heavier) and is drawn at that.
     */
    title: z
      .object({
        size: z.number().min(24).max(48).optional(),
        weight: z
          .union([
            z.literal(300),
            z.literal(400),
            z.literal(500),
            z.literal(600),
            z.literal(700),
            z.literal(800),
            z.literal(900),
          ])
          .optional(),
      })
      .strict()
      .optional(),
    /**
     * Extra weights the deck embeds for its text, title and mono faces, beyond the house set (300/400/600, mono 500),
     * for the kit's CSS to set (IBM Plex Sans 500 for the body, IBM Plex Mono 400): each where the face ships it as an
     * extra (font-registry.mjs), else nothing. Unset: the deck embeds what it always has.
     */
    weights: z
      .array(
        z.union([z.literal(400), z.literal(500), z.literal(700), z.literal(800), z.literal(900)])
      )
      .max(5)
      .optional(),
    /**
     * W3-B: how a rail heads its column with the page's section: "digits" (01, 02; the default) or "roman" (I, II).
     * Read only on a page a Style's forms put in a rail.
     */
    rail_numeral: z.enum(["digits", "roman"]).optional(),
    /**
     * W3-A: the rule under the label row of a page in the house frame: "single" (a hairline; the default) or "double"
     * (Ledger's masthead: two hairlines, drawn as a real element the PPTX carries as two lines). Unset: as before.
     */
    label_rule: z.enum(["single", "double"]).optional(),
    /**
     * W3-B: a "Figure n" line over each chart and a "Table n" line over each table, numbered through the deck, as real
     * text (it reaches the PPTX). Unset: no labels, the page as before.
     */
    figure_labels: z.boolean().optional(),
    /** CSS added after the house kit (new kit classes, `ss-` only). No url(), @import or expressions. */
    css: z.string().max(20_000).optional(),
  })
  .strict();
export type SlideKitRecord = z.infer<typeof SlideKitSchema>;

/* ── Look ──────────────────────────────────────────────────────── */

/**
 * The simpleslides colour tokens a look sets: the same names as the `slides` block of the slide theme
 * (packages/shared/skills/design/theme/SKILL.md), light and dark. A token a look leaves out keeps the theme's.
 */
export const SLIDE_LOOK_TOKENS = [
  "ground",
  "panel",
  "tint",
  "title",
  "ink",
  "body",
  "muted",
  "faint",
  "accent",
  "accentInk",
  "highlight",
  "bad",
  "rule",
  "grid",
  "seriesLead",
  "seriesContext",
  "seriesTrack",
  "series2",
  "series3",
  "darkGround",
  "darkGroundTo",
  "darkPanel",
  "darkTitle",
  "darkBody",
  "darkMuted",
  "darkFaint",
  "darkAccent",
  "darkRule",
  "darkSeriesLead",
  "darkSeriesContext",
  "darkSeriesTrack",
] as const;
export type SlideLookToken = (typeof SLIDE_LOOK_TOKENS)[number];

/** A look's id: lower-case letters, digits and dashes, at most 40. */
export const SLIDE_LOOK_ID_RE = /^[a-z0-9-]{1,40}$/;
const Hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "a colour as #RRGGBB");

/** The colour slots of a PowerPoint theme's scheme a look may carry (a:clrScheme; the link colours stay the file's). */
export const PPTX_SCHEME_SLOTS = [
  "dk1",
  "lt1",
  "dk2",
  "lt2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
] as const;
export type PptxSchemeSlot = (typeof PPTX_SCHEME_SLOTS)[number];

/**
/**
 * The cover's variants (W2-C), each a layout of the cover's parts (apps/api simpleslides/frame.ts COVER_GEOMETRY):
 * "split" is today's cover, dark beside light. A Style picks one in `forms.cover.variant`; none: "split".
 */
export const SLIDE_COVERS = [
  "split",
  "poster",
  "side",
  "masthead",
  "centred",
  "band",
  "arcs",
  "grid",
] as const;
export type SlideCover = (typeof SLIDE_COVERS)[number];

/**
 * W2-A: how a Style frames a page (frame.ts FORM_GEOMETRY). `default` is the house frame (the label row and the title
 * over the body); `rail` sets the label row, the title and the deck's sections in a full-height rail at the left; `band`
 * sets them on a full-width band across the top; `panel` keeps the head over the body and stands a full-height panel
 * at one side, holding the page's hero figure.
 */
export const SLIDE_FRAMES = ["default", "rail", "band", "panel"] as const;
export type SlideFrame = (typeof SLIDE_FRAMES)[number];

/**
 * How a Style draws one slide type (or every type, under `all`): W2-A's frame, side and example; W2-C's cover variant,
 * read on `cover` only.
 */
export const SlideFormSchema = z
  .object({
    /** How the page is framed; absent: the `all` entry's, else default. */
    frame: z.enum(SLIDE_FRAMES).optional(),
    /** A panel's side; absent: the `all` entry's, else left. */
    side: z.enum(["left", "right"]).optional(),
    /**
     * The example the writer reads for a row of this type, in place of the one the planner picked: a published example
     * of the same type (bench/checks.ts holds the Style to it). Read from the type's own entry only, never from `all`.
     */
    example: Line(80).optional(),
    /** W2-C: the cover's layout (SLIDE_COVERS); none: "split". */
    variant: z.enum(SLIDE_COVERS).optional(),
  })
  .strict();
export type SlideForm = z.infer<typeof SlideFormSchema>;
/** The keys of a Style's `forms`: the slide types, and `all` for every type a type's own entry leaves out. */
export const SLIDE_FORM_KEYS = [...SLIDE_TYPES, "all"] as const;
export type SlideFormKey = (typeof SLIDE_FORM_KEYS)[number];

export const SlideLookSchema = z
  .object({
    /** The look's name as people see it ("Editorial"). */
    name: Line(60).min(1),
    /** One line for Moe and the menu: when to use it. */
    when: Line(300).min(1),
    tags: z.array(z.string().max(30)).max(12),
    /** A draft look is never offered (Moe, the card, the editor's menu); the Bench's preview still draws it. */
    draft: z.boolean().optional(),
    palette: z
      .object({
        /** The HTML deck's colour tokens, light and dark (the theme's `slides` block): a token left out keeps the theme's. */
        slides: z
          .object(
            Object.fromEntries(SLIDE_LOOK_TOKENS.map((t) => [t, Hex.optional()])) as Record<
              SlideLookToken,
              z.ZodOptional<typeof Hex>
            >
          )
          .strict(),
        /** The chart series colours, in order (the first is the lead): absent, the theme's. */
        series: z.array(Hex).min(1).max(12).optional(),
        /**
         * colour-gaps: the chart series from the second on as a chart on the dark ground draws them (the first is the
         * `darkSeriesLead` token), each at least 3:1 on the dark ground. Absent: the dark ground draws `series` from
         * the second on (a light series there can be under 3:1, or the ground itself).
         */
        darkSeries: z.array(Hex).min(1).max(11).optional(),
        /**
         * before-live-1 (F1): "own" draws every chart in the look's own colours (its lead, context grey, series, paper,
         * inks and gridlines; api slide-maker/theme.ts drawnInLook), as a template look, a look on a dark ground and a
         * Style that frames its pages already do. Absent: a light look that frames no page keeps the house chart
         * colours beside its own series (Classic and Editorial draw as before).
         */
        charts: z.enum(["own"]).optional(),
      })
      .strict(),
    /** The look's kit, laid over the Bench's slides:kit: what it leaves out is the kit's. */
    kit: SlideKitSchema.partial(),
    /** A line added to the picture prompt for decks in this look (the look's picture style). */
    picture_style: Line(600).optional(),
    /**
     * How the Style draws each slide type, by type (or `all`). Absent: every page in the house frame, as before forms.
     * The frame reads the page types' and `all` entries (W2-A); the `cover` entry is the cover's (W2-C: its `variant`,
     * a variant on any other type is refused). An empty `forms` is refused: it would class every page for nothing.
     */
    forms: z
      .record(z.enum(SLIDE_FORM_KEYS), SlideFormSchema)
      .refine((f) => Object.keys(f).length > 0, "forms is empty: leave it out for no forms")
      .refine((f) => Object.entries(f).every(([k, v]) => k === "cover" || !v?.variant), {
        message: "only the cover takes a variant",
      })
      .optional(),
    /** How full the look sets a page: information for the writer and the Bench; code reads nothing from it yet. */
    density: z.enum(["dense", "airy"]).optional(),
    /**
     * 3.5.5, a look read from a template: the PowerPoint theme the deck's file carries, as the template has it. `scheme`
     * is the template's own colour scheme (its name and the dark, light and accent slots the colour picker offers), so
     * an analyst editing the PPTX by hand picks the template's colours. Absent: the file's theme is the look's palette.
     */
    pptx: z
      .object({
        scheme: z
          .object({
            name: Line(60).optional(),
            ...(Object.fromEntries(PPTX_SCHEME_SLOTS.map((k) => [k, Hex.optional()])) as Record<
              PptxSchemeSlot,
              z.ZodOptional<typeof Hex>
            >),
          })
          .strict(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SlideLookRecord = z.infer<typeof SlideLookSchema>;

/**
 * A Style as the pickers and Moe are offered it: the one shape of it (validation/moe-lead.ts lookSummarySchema checks an
 * offer's against it; the web's lib/looks.ts reads it).
 */
export type LookSummary = {
  id: string;
  name: string;
  /** One line on when to use it. */
  when: string;
  tags: string[];
  /** A few CSS colours the Style draws with, for its colour strip. */
  swatches: string[];
  /**
   * W1-E: the URLs (API paths) of the Style drawn on three sample slides (its cover, a chart page, a table page), for
   * the Styles picker's cards. Absent where the server has no slide renderer: the picker shows the colour strip.
   */
  pictures?: string[];
  /** On the Bench only, not yet published. */
  draft?: boolean;
};

export const SLIDES_LOOK_PREFIX = "slides:look/";
export const slidesLookKey = (id: string): string => `${SLIDES_LOOK_PREFIX}${id}`;

/* ── Keys ──────────────────────────────────────────────────────── */

export const SLIDE_RECORD_KINDS = ["piece", "example", "section", "deck", "look"] as const;
export type SlideRecordKind = (typeof SLIDE_RECORD_KINDS)[number];
export const SLIDES_KIT_KEY = "slides:kit";
export const slidesKey = (kind: SlideRecordKind, id: string): string => `slides:${kind}/${id}`;
export const slidesPrefix = (kind: SlideRecordKind): `slides:${SlideRecordKind}/` =>
  `slides:${kind}/`;

/** "slides:piece/bars" → { kind: "piece", id: "bars" }; the kit → { kind: "kit" }; anything else → null. */
export function slidesKeyParts(
  key: string
): { kind: SlideRecordKind; id: string } | { kind: "kit" } | { kind: "look"; id: string } | null {
  if (key === SLIDES_KIT_KEY) return { kind: "kit" };
  const m = /^slides:(piece|example|section|deck|look)\/([^/]+)$/.exec(key);
  if (!m || !(m[1] === "look" ? SLIDE_LOOK_ID_RE : SLIDE_SLUG_RE).test(m[2]!)) return null;
  return { kind: m[1] as SlideRecordKind, id: m[2]! };
}

const LABELS: Record<SlideRecordKind | "kit" | "look", string> = {
  piece: "Slide piece",
  example: "Slide example",
  section: "Slide section type",
  deck: "Deck type",
  look: "Deck look",
  kit: "Slide kit",
};

/** The metadata of a `slides:` key, or undefined. */
export function slidesKeyMeta(key: string): ContentKeyMeta | undefined {
  const p = slidesKeyParts(key);
  if (!p) return undefined;
  return {
    key,
    kind: "slides",
    label: p.kind === "kit" ? LABELS.kit : `${LABELS[p.kind]}: ${p.id}`,
    value: "json",
  };
}

/** The schema a `slides:` key's value is checked against. */
export function slidesSchemaOf(key: string): z.ZodTypeAny | null {
  const p = slidesKeyParts(key);
  if (!p) return null;
  switch (p.kind) {
    case "kit":
      return SlideKitSchema;
    case "piece":
      return SlidePieceSchema;
    case "section":
      return SlideSectionSchema;
    case "deck":
      return SlideDeckSchema;
    case "example":
      return SlideExampleSchema;
    case "look":
      return SlideLookSchema;
  }
}

/* ── The deck type on the card ─────────────────────────────────── */

/** A deck type as the outline card lists it: its id, its name and its one line on when to use it. */
export type DeckTypeChoice = { id: string; name: string; when: string };
