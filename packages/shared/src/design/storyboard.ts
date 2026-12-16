/**
 * The storyboard a model returns for one checked section (DESIGN-LIBRARY §8.2), as types and the
 * zod schema code checks it with (check V1). Pure.
 *
 * The storyboard only chooses and words: a skeleton and blocks per slide, the headline, takeaways
 * and so-what, which numbers go where (as refs), and which paragraphs and tables each slide draws
 * on. Code owns every coordinate, font, colour, fit and number.
 */

import { z } from "zod";

import { CALC_OPS, type CalcOp } from "./numbers.js";

export const NumSchema = z.union([
  z.object({ ref: z.string().min(1) }),
  z.object({
    calc: z.enum(CALC_OPS as [CalcOp, ...CalcOp[]]),
    of: z.array(z.string().min(1)).min(1),
  }),
]);

const Point = z.object({ label: z.string(), value: NumSchema });
const Rating = z.enum(["High", "Medium", "Low"]);
const Cell = z.union([
  NumSchema,
  z.object({ text: z.string() }),
  z.object({ rating: Rating }),
  z.object({ trend: z.enum(["up", "down", "flat"]) }),
]);
const Side = z.object({
  title: z.string(),
  tone: z.enum(["up", "down", "neutral"]),
  items: z.array(z.object({ text: z.string(), impact: Rating.optional() })),
});
const Quad = z.object({ title: z.string(), items: z.array(z.string()) });
const Axis = z.object({ title: z.string(), low: z.string(), high: z.string() });

export const BlockSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("column"),
    title: z.string(),
    series: z.array(z.object({ name: z.string().optional(), points: z.array(Point) })).optional(),
    from_table: z.string().optional(),
    focus: z.string().optional(),
    forecast_from: z.string().optional(),
    growth: z.enum(["cagr", "yoy"]).optional(),
  }),
  z.object({
    type: z.literal("bar_ranked"),
    title: z.string(),
    items: z.array(Point).optional(),
    from_table: z.string().optional(),
    focus: z.string().optional(),
  }),
  z.object({
    type: z.literal("stacked"),
    title: z.string(),
    labels: z.array(z.string()).optional(),
    series: z.array(z.object({ name: z.string(), values: z.array(NumSchema) })).optional(),
    from_table: z.string().optional(),
    percent: z.boolean().optional(),
    focus: z.string().optional(),
  }),
  z.object({
    type: z.literal("line"),
    title: z.string(),
    series: z.array(z.object({ name: z.string(), points: z.array(Point) })).optional(),
    from_table: z.string().optional(),
    focus: z.string().optional(),
  }),
  z.object({
    type: z.literal("donut"),
    title: z.string(),
    parts: z.array(Point).optional(),
    from_table: z.string().optional(),
    focus: z.string().optional(),
  }),
  z.object({
    type: z.literal("waterfall"),
    title: z.string(),
    start: Point,
    steps: z.array(Point.extend({ direction: z.enum(["up", "down"]) })),
    end: Point.optional(),
  }),
  z.object({
    type: z.literal("scatter"),
    title: z.string(),
    x_title: z.string(),
    y_title: z.string(),
    items: z.array(
      z.object({ label: z.string(), x: NumSchema, y: NumSchema, size: NumSchema.optional() })
    ),
    focus: z.string().optional(),
  }),
  z.object({
    type: z.literal("area"),
    title: z.string(),
    labels: z.array(z.string()),
    series: z.array(z.object({ name: z.string(), values: z.array(NumSchema) })),
    focus: z.string().optional(),
  }),
  z.object({
    type: z.literal("combo"),
    title: z.string(),
    labels: z.array(z.string()).min(2),
    bars: z
      .array(z.object({ name: z.string(), values: z.array(NumSchema) }))
      .min(1)
      .max(2),
    line: z.object({ name: z.string(), values: z.array(NumSchema) }),
  }),
  z.object({
    type: z.literal("table"),
    title: z.string(),
    columns: z.array(z.string()).optional(),
    rows: z.array(z.object({ label: z.string(), cells: z.array(Cell) })).optional(),
    from_table: z.string().optional(),
    focus_row: z.string().optional(),
  }),
  z.object({
    type: z.literal("kpi_tiles"),
    title: z.string().optional(),
    tiles: z.array(z.object({ value: NumSchema, label: z.string(), delta: NumSchema.optional() })),
  }),
  z.object({
    type: z.literal("points"),
    title: z.string().optional(),
    items: z.array(
      z.object({ icon: z.string().optional(), heading: z.string(), text: z.string() })
    ),
    /** Set only by the slide maker's fallback (salvage.ts): a slide whose material gives one sentence shows it as
     *  its one card. No prompt names it; every other points block takes 2 to 6 items. */
    fallback: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal("two_sided"),
    title: z.string().optional(),
    left: Side,
    right: Side,
  }),
  z.object({
    type: z.literal("timeline"),
    title: z.string(),
    events: z.array(z.object({ date: z.string(), text: z.string() })),
  }),
  z.object({
    type: z.literal("flow"),
    title: z.string(),
    stages: z.array(z.object({ name: z.string(), text: z.string(), value: NumSchema.optional() })),
  }),
  z.object({
    type: z.literal("matrix_2x2"),
    title: z.string(),
    x: Axis.optional(),
    y: Axis.optional(),
    quadrants: z.tuple([Quad, Quad, Quad, Quad]),
    focus: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(),
  }),
  z.object({
    type: z.literal("profile"),
    name: z.string(),
    figures: z.array(z.object({ label: z.string(), value: NumSchema })),
    facts: z.array(z.object({ label: z.string(), text: z.string() })),
  }),
]);

export const SlideSchema = z.object({
  skeleton: z.enum(["panel", "full", "two", "summary"]),
  headline: z.string().min(1),
  takeaways: z.array(z.object({ lead: z.string(), text: z.string() })).optional(),
  notes: z.array(z.string()).optional(),
  sowhat: z.string().optional(),
  blocks: z.array(BlockSchema).min(1),
  findings: z
    .array(z.object({ lead: z.string(), text: z.string(), section: z.string().optional() }))
    .optional(),
  from: z.array(z.string()).default([]),
});

/**
 * A slide the design stage gave up on after its repair (§8.4): code shows the plain slides for the
 * paragraphs and tables in `from`, with the reason. It stands in the storyboard where the slide
 * was, so the other slides keep their places. `tried` is the model's last attempt, kept for the
 * design lab; nothing draws it.
 */
export const PlainSlideSchema = z.object({
  plain: z.object({
    check: z.enum(["V1", "V2", "V3", "V4", "V5", "V6", "V7", "V8"]),
    reason: z.string().min(1),
  }),
  from: z.array(z.string()),
  tried: z.unknown().optional(),
});
export type PlainSlide = z.infer<typeof PlainSlideSchema>;

/** The opener's extras, one per section: a lede and a picture tag (§3.3; pictures come later). */
export const OpenerSchema = z.object({
  lede: z.string().optional(),
  picture: z.string().optional(),
});

/** The storyboard's frame; each slide is checked on its own, so one bad slide never sinks the rest. */
export const StoryboardSchema = z.object({
  section: z.string().min(1),
  slides: z.array(z.unknown()),
  unused: z.array(z.string()).optional(),
  opener: OpenerSchema.optional(),
});

export type NumSpec = z.infer<typeof NumSchema>;
export type Block = z.infer<typeof BlockSchema>;
export type BlockType = Block["type"];
export type BlockOf<T extends BlockType> = Extract<Block, { type: T }>;
export type Slide = z.infer<typeof SlideSchema>;
export type SkeletonId = Slide["skeleton"] | "opener";
export type StoryboardFrame = z.infer<typeof StoryboardSchema>;
export type Cell = z.infer<typeof Cell>;
export type TwoSide = z.infer<typeof Side>;

export const BLOCK_TYPES: readonly BlockType[] = [
  "column",
  "bar_ranked",
  "stacked",
  "line",
  "donut",
  "waterfall",
  "scatter",
  "area",
  "combo",
  "table",
  "kpi_tiles",
  "points",
  "two_sided",
  "timeline",
  "flow",
  "matrix_2x2",
  "profile",
];

/** A zod issue in plain words: "slides.0.blocks.0.series: Required". */
export function issueText(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) return "does not match the schema";
  const where = first.path.join(".");
  return where ? `${where}: ${first.message}` : first.message;
}
