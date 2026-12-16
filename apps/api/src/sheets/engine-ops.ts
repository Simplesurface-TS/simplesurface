/**
 * Where Moe's changes to a simplesheet run: the sheets engine, in the file box. The API cannot load the engine (its
 * Alpine image has no musl binary of IronCalc 0.9.1), and the engine can crash the process that loads it on a
 * malformed file, so a change is one box request (apps/file-box/box/sheet_ops.mjs): the workbook in (the engine's
 * private, normalised copy), one batch of ops, the engine evaluates, the changed workbook back with every formula's
 * value. On Cloud Run each request is a fresh instance. Reads never come here: the stored file carries its values.
 */
import { normaliseForEngine } from "@simplesurface/sheets-engine";
import type { BoxDriver } from "../file-maker/types.js";

export type SheetOp =
  | { op: "write"; sheet: string; cell: string; input: string }
  | { op: "insert_rows"; sheet: string; before: number; count: number };

export type SheetOpsResult =
  | { ok: true; bytes: Buffer; names: { name: string; from: string; to: string }[]; ms: number }
  | { ok: false; why: string; at?: number };

/** Applies one batch of ops to a workbook and returns the changed one. */
export type SheetRunner = (
  bytes: Uint8Array,
  ops: SheetOp[],
  signal?: AbortSignal
) => Promise<SheetOpsResult>;

/** What sheet_ops.mjs answered, read as a result (anything else is a failure, said plainly). */
export function readOpsAnswer(raw: unknown): SheetOpsResult {
  const r = (raw ?? {}) as {
    ok?: unknown;
    base64?: unknown;
    names?: unknown;
    ms?: unknown;
    why?: unknown;
    at?: unknown;
  };
  if (r.ok === true && typeof r.base64 === "string")
    return {
      ok: true,
      bytes: Buffer.from(r.base64, "base64"),
      names: Array.isArray(r.names)
        ? (r.names as { name: string; from: string; to: string }[])
        : [],
      ms: typeof r.ms === "number" ? r.ms : 0,
    };
  return {
    ok: false,
    why: typeof r.why === "string" ? r.why : "the engine gave no answer",
    ...(typeof r.at === "number" ? { at: r.at } : {}),
  };
}

/** The box's engine: one fresh box per change, closed after it. */
export function boxSheetRunner(box: BoxDriver): SheetRunner {
  return async (bytes, ops, signal) => {
    const copy = normaliseForEngine(bytes);
    const session = await box.open([{ name: "book.xlsx", bytes: Buffer.from(copy.bytes) }], signal);
    try {
      if (!session.sheet) return { ok: false, why: "this box cannot change a simplesheet" };
      return readOpsAnswer(await session.sheet(ops, signal));
    } finally {
      await session.close().catch(() => undefined);
    }
  };
}
