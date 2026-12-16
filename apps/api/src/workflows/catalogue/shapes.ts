/**
 * The output-shape catalogue: what a helper is asked to return, and how code reads it. A shape's id and zod schema are
 * shared (moe/workflow.ts WORKFLOW_SHAPE_SCHEMAS); its reply instruction and parser live here. The helper gets one
 * re-ask when its reply does not parse (helper.ts).
 */
import { WORKFLOW_SHAPE_SCHEMAS, type WorkflowShapeId } from "@simplesurface/shared";

export type ShapeParse = { ok: true; value: unknown } | { ok: false; why: string };

export type OutputShape = {
  id: WorkflowShapeId;
  /** Appended to the helper's brief: how to write the final reply. */
  instruction: string;
  parse(text: string): ShapeParse;
};

const CITE = "Cite every fact with the passage ids you were shown, in square brackets: [S3.1].";

/** The first JSON object in a reply: a fenced block, else the outermost braces. */
export function jsonOf(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1]! : text;
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("no JSON object in the reply");
  return JSON.parse(body.slice(a, b + 1));
}

const json = (id: Exclude<WorkflowShapeId, "text">, fields: string): OutputShape => ({
  id,
  instruction:
    `Write your final reply as one JSON object and nothing else, with these fields: ${fields}. ` +
    CITE,
  parse(text) {
    let raw: unknown;
    try {
      raw = jsonOf(text);
    } catch (e) {
      return { ok: false, why: (e as Error).message };
    }
    const r = WORKFLOW_SHAPE_SCHEMAS[id].safeParse(raw);
    return r.success
      ? { ok: true, value: r.data }
      : {
          ok: false,
          why: r.error.issues
            .slice(0, 3)
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; "),
        };
  },
});

const SHAPES: Record<WorkflowShapeId, OutputShape> = {
  text: {
    id: "text",
    instruction: `Write your final reply as plain prose. ${CITE}`,
    parse: (text) =>
      text.trim() ? { ok: true, value: text.trim() } : { ok: false, why: "empty reply" },
  },
  outline: json(
    "outline",
    '"title", "scope" (optional), "sections": [{"id", "title", "covers", "tables" (list), "figures" (list)}]'
  ),
  section: json(
    "section",
    '"id", "title", "markdown" (the section, cited), "not_found" (figures you looked for and could not find)'
  ),
  list: json("list", '"items": [{"name", "note" (optional)}]'),
  note: json("note", '"text" (a short cited note)'),
  figure_list: json(
    "figure_list",
    '"figures": [{"label", "value" (as the source writes it), "unit", "period", "passage" (the id it is quoted from)}]'
  ),
};

export const outputShape = (id: WorkflowShapeId): OutputShape => SHAPES[id];
