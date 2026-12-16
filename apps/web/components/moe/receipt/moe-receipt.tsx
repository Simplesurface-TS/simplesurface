"use client";

/**
 * The receipt under an answer (H5): what Moe did, in lines code wrote from the turn's record (apps/api
 * moe-next/receipt.ts), the same live and after a reload. Moe's own words do not restate them.
 *
 * Shown here: the canvas line (with Keep · Undo while the answer's canvas changes can still be undone), a line for
 * each block the analyst's page did not make, and a stopped turn's line (it already says what landed before the Stop,
 * so the canvas line is not said again). The filed line, the pictures and a file offer or workflow have their own
 * view under the answer, which reads its words from the receipt too.
 */
import { RECEIPT_CALL, receiptOf, type TurnReceipt } from "@simplesurface/shared";
import { QUIET } from "@/components/moe/lead/styles";
import { MoeCanvasChangesLine } from "@/components/workspace/moe-canvas-changes-line";

/** The receipt a message's tool calls keep (the saved record, or the live frame of the same name); null when none. */
export function receiptFromToolCalls(
  toolCalls: readonly { name: string; output?: unknown }[] | null | undefined
): TurnReceipt | null {
  const call = [...(toolCalls ?? [])].reverse().find((t) => t?.name === RECEIPT_CALL);
  return call ? receiptOf(call.output) : null;
}

type SavedThread = {
  messages?: readonly {
    role: string;
    sequence_num: number;
    tool_calls?: readonly { name: string; output?: unknown }[] | null;
  }[];
};

/**
 * H7: Stop closes the chat's stream at once, before the turn settles what landed and saves its stopped receipt, so the
 * receipt never arrives live. This reads the run's saved thread until its newest row is the stopped turn's answer with
 * that receipt (the same record a reload shows), or gives up: a turn stopped after it had answered keeps no stopped
 * receipt. `wanted` says the chat still shows that turn.
 */
export async function readStoppedReceipt(
  read: () => Promise<SavedThread>,
  opts: { wanted: () => boolean; tries?: number; everyMs?: number }
): Promise<TurnReceipt | null> {
  const { tries = 12, everyMs = 1500 } = opts;
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, everyMs));
    if (!opts.wanted()) return null;
    const thread = await read().catch(() => null);
    const tail = [...(thread?.messages ?? [])]
      .sort((a, b) => a.sequence_num - b.sequence_num)
      .at(-1);
    if (tail?.role !== "assistant") continue;
    const receipt = receiptFromToolCalls(tail.tool_calls);
    if (receipt?.ended === "stopped") return opts.wanted() ? receipt : null;
  }
  return null;
}

export function MoeReceipt({
  receipt,
  canvasChangeKey,
}: {
  receipt?: TurnReceipt | null;
  /** The answer's canvas changes on this page (C2), for Keep · Undo beside the canvas line. */
  canvasChangeKey?: string;
}) {
  if (!receipt) return null;
  const stopped = receipt.lines.find((l) => l.kind === "stopped");
  const canvas = receipt.lines.find((l) => l.kind === "canvas");
  const skipped = receipt.lines.filter((l) => l.kind === "canvas_skipped");
  const head = stopped ?? canvas;
  if (!head && !skipped.length) return null;
  return (
    <div data-testid="moe-receipt">
      {head && canvasChangeKey ? (
        <MoeCanvasChangesLine batchKey={canvasChangeKey} words={receipt.words} text={head.text} />
      ) : head ? (
        <p data-testid={`moe-receipt-${head.kind}`} role="status" className={QUIET}>
          {head.text}
        </p>
      ) : null}
      {skipped.map((l, i) => (
        <p key={i} data-testid="moe-receipt-canvas_skipped" role="status" className={QUIET}>
          {l.text}
        </p>
      ))}
    </div>
  );
}
