/**
 * Wires (`$input.items`, `$outline.sections`) and value references (a number or a setting key; a text or a content
 * key). Resolved against what has run so far: a wire to a step below, a skipped step or nothing fails the step that
 * reads it, with a plain reason, which is how a broken definition shows in its draft run.
 */
import { contentKeyMeta, type NumRef, type WorkflowStepResult } from "@simplesurface/shared";
import { content, dynamicValue } from "../moe-content/store.js";

export class WireError extends Error {}

export type WireScope = {
  input: unknown;
  /** Steps that have run, by id (in list order). */
  steps: Readonly<Record<string, WorkflowStepResult>>;
};

/** The value a step leaves for later wires: its output, or its items' values (done and partial items, in order). */
export function stepValue(r: WorkflowStepResult): unknown {
  if (r.items)
    return r.items.filter((i) => i.status === "done" || i.status === "partial").map((i) => i.value);
  return r.output;
}

export function resolveWire(wire: string, scope: WireScope): unknown {
  const [head, ...path] = wire.slice(1).split(".");
  let v: unknown;
  if (head === "input") v = scope.input;
  else {
    const r = scope.steps[head!];
    if (!r) throw new WireError(`${wire} names no step above this one`);
    if (r.status === "skipped") throw new WireError(`${wire} names a step that was skipped`);
    v = stepValue(r);
  }
  for (const p of path) {
    if (v === null || v === undefined) throw new WireError(`${wire}: nothing at "${p}"`);
    if (Array.isArray(v) && /^\d+$/.test(p)) v = v[Number(p)];
    else if (typeof v === "object") v = (v as Record<string, unknown>)[p];
    else throw new WireError(`${wire}: nothing at "${p}"`);
  }
  if (v === undefined) throw new WireError(`${wire} is empty`);
  return v;
}

/** A NumRef's value: the number, or the setting's value in the run's content scope. */
export function num(ref: NumRef | undefined, fallback: number | (() => number)): number {
  if (ref === undefined) return typeof fallback === "function" ? fallback() : fallback;
  if (typeof ref === "number") return ref;
  if (!contentKeyMeta(ref)) throw new WireError(`${ref} is not a setting`);
  const v = content.get<number>(ref);
  if (typeof v !== "number") throw new WireError(`${ref} is not a number`);
  return v;
}

const KEY_RE = /^(skill|prompt|copy|library):[A-Za-z0-9_./-]+$/;

/** A TextRef's text: a content key's value (a library entry's body), or the text itself. */
export function text(ref: string): string {
  if (!KEY_RE.test(ref)) return ref;
  if (ref.startsWith("library:")) {
    const e = dynamicValue(ref) as { body?: unknown } | null;
    if (!e || typeof e.body !== "string") throw new WireError(`${ref} is not in the library`);
    return e.body;
  }
  if (!contentKeyMeta(ref)) throw new WireError(`${ref} is not a content key`);
  const v = content.get(ref);
  if (typeof v !== "string") throw new WireError(`${ref} is not text`);
  return v;
}

/** An item's key: its `id`, else its `name`, else its index. */
export function itemKey(item: unknown, index: number): string {
  if (item && typeof item === "object") {
    const o = item as Record<string, unknown>;
    for (const f of ["id", "name", "key"])
      if (typeof o[f] === "string" && o[f]) return o[f] as string;
  }
  if (typeof item === "string" && item.length <= 80) return item;
  return String(index);
}
