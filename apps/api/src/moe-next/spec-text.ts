/**
 * A tool spec's words as a content-store table (moe-content/store.ts): the description strings only, by path. The
 * parameter schemas (names, types, enums, required) are scaffold and stay code.
 *
 *   "search"               the tool's own description
 *   "search.query"         a parameter's
 *   "make_file.edit.slide" a nested object's parameter
 *   "place_on_canvas.columns[].id"   a parameter of an array's items
 */
import type { ToolSpec } from "./llm.js";

type Schema = {
  description?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  [k: string]: unknown;
};

function walk(schema: Schema, path: string, visit: (path: string, s: Schema) => void): void {
  for (const [k, child] of Object.entries(schema.properties ?? {})) {
    const p = `${path}.${k}`;
    visit(p, child);
    walk(child, p, visit);
  }
  if (schema.items) walk(schema.items, `${path}[]`, visit);
}

/** The spec's descriptions as a table: the tool's under its name, each parameter's under its path. */
export function specTexts(spec: ToolSpec, withTool = true): Record<string, string> {
  const out: Record<string, string> = {};
  const name = spec.function.name;
  if (withTool) out[name] = spec.function.description;
  walk(spec.function.parameters as Schema, name, (p, s) => {
    if (typeof s.description === "string") out[p] = s.description;
  });
  return out;
}

/**
 * The spec with the table's descriptions in place (a copy; the spec is not changed). A path the table does not hold
 * keeps the spec's own. `withTool` false leaves the tool's own description as given (a caller that composes it).
 */
export function withSpecTexts(
  spec: ToolSpec,
  texts: Readonly<Record<string, string>>,
  withTool = true
): ToolSpec {
  const copy = JSON.parse(JSON.stringify(spec)) as ToolSpec;
  const name = copy.function.name;
  if (withTool && typeof texts[name] === "string") copy.function.description = texts[name];
  walk(copy.function.parameters as Schema, name, (p, s) => {
    if (typeof s.description === "string" && typeof texts[p] === "string") s.description = texts[p];
  });
  return copy;
}
