"use client";

/**
 * The "Ask Moe" box beside the selected blocks (C3). The analyst types a question about what they selected; Moe reads
 * every selected block and answers beside them: a new block lands as a draft (Keep / Edit / Discard on the block), a
 * change to one block is made with the Keep / Undo line, and a change to more than one is shown as a plan first.
 * Works with the chat closed; the ask is saved in the workspace's chat.
 *
 * Live, 17 Nov — the box no longer opens under every block the analyst clicks. A selected block shows a small Moe chip;
 * the chip, "/" on the canvas, or the multi-select toolbar's Moe button opens the box. A running ask, a plan waiting
 * for its go and a finished reply still show in full, as before.
 *
 * Collaboration S3: a shared block carries a footer under it (its actions, notes and the note box,
 * components/collab/own-block-mark.tsx). The box measures it and sits below it, so it never covers the footer.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NodeToolbar, Position, useStore } from "@xyflow/react";
import { ArrowUp, X } from "lucide-react";
import { MoeIcon } from "@/components/icons/moe-icon";
import { MoeCanvasChangesLine } from "@/components/workspace/moe-canvas-changes-line";
import {
  approveCanvasPlan,
  askMoeInPlace,
  cancelCanvasPlan,
  closeCanvasAsk,
  useCanvasAsk,
} from "@/lib/canvas-ask";
import { useCanvasStore } from "@/lib/canvas-store";
import { useSharedStore } from "@/lib/collab/shared";
import { useMoeCanvasChanges } from "@/lib/moe-canvas-changes";

/** Fired by the multi-select toolbar's Moe button and by "/" on the canvas: the box opens and takes the focus. */
export const FOCUS_CANVAS_ASK_EVENT = "blitz:canvas-ask-focus";

const blocksWord = (n: number) => (n === 1 ? "1 block" : `${n} blocks`);

/** A block's node on the canvas (block ids are ours: letters, digits and dashes; quotes are escaped all the same). */
const nodeOf = (id: string) =>
  document.querySelector(`.react-flow__node[data-id="${id.replace(/["\\]/g, "\\$&")}"]`);

/**
 * S3 — how far the lowest collaboration footer among these blocks reaches below them, in screen pixels (0: none).
 * Measured again when the zoom, the notes or the note box change, and when a footer changes size.
 */
function useFooterClearance(anchor: readonly string[]): number {
  const [px, setPx] = useState(0);
  const key = anchor.join(",");
  const zoom = useStore((s) => s.transform[2]);
  const noting = useSharedStore((s) => s.noting);
  const notes = useSharedStore((s) => s.notes.length);
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const ids = key ? key.split(",") : [];
    const measure = () => {
      let bottom = Number.NEGATIVE_INFINITY;
      let footer = Number.NEGATIVE_INFINITY;
      for (const id of ids) {
        const node = nodeOf(id);
        if (!node) continue;
        bottom = Math.max(bottom, node.getBoundingClientRect().bottom);
        const f = node.querySelector("[data-collab-footer]");
        if (f) footer = Math.max(footer, f.getBoundingClientRect().bottom);
      }
      const next = footer > bottom ? Math.ceil(footer - bottom) : 0;
      setPx((was) => (was === next ? was : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    for (const id of ids) {
      const f = nodeOf(id)?.querySelector("[data-collab-footer]");
      if (f) ro.observe(f);
    }
    return () => ro.disconnect();
  }, [key, zoom, noting, notes]);
  return px;
}

export function CanvasAskBox({
  workspaceId,
  selectedIds,
}: {
  workspaceId: string;
  selectedIds: string[];
}) {
  const ask = useCanvasAsk((s) => s.ask);
  const blocks = useCanvasStore((s) => s.blocks);
  const [text, setText] = useState("");
  /** The box is open (the chip was clicked, or "/"); a new selection starts with the chip again. */
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // A finished ask gives way when the analyst selects something else to ask about. Selecting what the ask was about,
  // its drafts or the blocks it changed (the canvas does that when it shows them) keeps it.
  const selectionKey = selectedIds.join(",");
  useEffect(() => {
    const current = useCanvasAsk.getState().ask;
    if (!current || current.state === "running" || current.state === "plan") return;
    const changed = current.batchKey
      ? (useMoeCanvasChanges.getState().batches[current.batchKey]?.before ?? []).map((b) => b.id)
      : [];
    const ours = new Set([...current.blockIds, ...current.drafts, ...changed]);
    const ids = selectionKey ? selectionKey.split(",") : [];
    if (ids.length && ids.some((id) => !ours.has(id))) closeCanvasAsk();
  }, [selectionKey]);

  // Another selection: back to the chip, unless something is half typed.
  useEffect(() => {
    setOpen((was) => (was && inputRef.current?.value ? was : false));
  }, [selectionKey]);

  useEffect(() => {
    const openBox = () => setOpen(true);
    window.addEventListener(FOCUS_CANVAS_ASK_EVENT, openBox);
    return () => window.removeEventListener(FOCUS_CANVAS_ASK_EVENT, openBox);
  }, []);

  // Opened: the box takes the focus (also when it was already open and "/" is pressed again).
  useEffect(() => {
    if (!open) return;
    const focus = () => inputRef.current?.focus();
    focus();
    window.addEventListener(FOCUS_CANVAS_ASK_EVENT, focus);
    return () => window.removeEventListener(FOCUS_CANVAS_ASK_EVENT, focus);
  }, [open]);

  const onCanvas = new Set(blocks.map((b) => b.id));
  const anchor = (ask ? ask.blockIds : selectedIds).filter((id) => onCanvas.has(id));
  const clearance = useFooterClearance(anchor);
  if (anchor.length === 0) return null;
  // A draft's own Keep / Edit / Discard line sits under it: the box goes below that. So does a shared block's footer.
  const underDraft = blocks.some((b) => anchor.includes(b.id) && b.ask?.draft);
  const offset = Math.max(underDraft ? 44 : 12, clearance + 12);

  const send = () => {
    const prompt = text.trim();
    if (!prompt) return;
    setText("");
    setOpen(false);
    void askMoeInPlace({ workspaceId, blockIds: selectedIds, prompt });
  };

  // The chip: small, on the selected block's lower edge, in the canvas's own block-chrome look.
  if (!ask && !open)
    return (
      <NodeToolbar nodeId={anchor} isVisible position={Position.Bottom} align="end" offset={offset}>
        <button
          type="button"
          data-testid="canvas-ask-chip"
          onClick={() => setOpen(true)}
          aria-label={`Ask Moe about ${blocksWord(selectedIds.length)}`}
          title={`Ask Moe about ${blocksWord(selectedIds.length)} (/)`}
          className="nodrag nopan flex items-center gap-1 rounded-full border border-paper-parchment bg-paper-white py-0.5 pl-1.5 pr-2 text-[11.5px] font-medium text-ink-medium shadow-sm transition-colors hover:border-accent-amber hover:text-ink-dark"
        >
          <MoeIcon size={12} />
          Ask Moe
        </button>
      </NodeToolbar>
    );

  return (
    <NodeToolbar nodeId={anchor} isVisible position={Position.Bottom} offset={offset}>
      <div
        data-testid="canvas-ask-box"
        className="nodrag nopan nowheel w-[min(420px,80vw)] rounded-md border border-paper-parchment bg-paper-white p-1.5 text-[12.5px] text-ink-medium shadow-md"
      >
        {!ask ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <MoeIcon size={14} />
            <input
              ref={inputRef}
              data-testid="canvas-ask-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                // Empty: back to the chip. Half typed: kept, the canvas gets the keys back.
                if (!text.trim()) setOpen(false);
                else inputRef.current?.blur();
              }}
              placeholder={`Ask Moe about ${blocksWord(selectedIds.length)}`}
              aria-label={`Ask Moe about ${blocksWord(selectedIds.length)}`}
              className="min-w-0 flex-1 bg-transparent px-1 py-1 text-[13px] text-ink-dark outline-none placeholder:text-ink-light"
            />
            <button
              type="submit"
              data-testid="canvas-ask-send"
              aria-label="Ask"
              disabled={!text.trim()}
              className="flex h-6 w-6 items-center justify-center rounded-sm bg-accent-amber text-paper-white disabled:opacity-40"
            >
              <ArrowUp size={14} />
            </button>
          </form>
        ) : (
          <div className="flex items-start gap-1.5 px-1 py-0.5">
            <MoeIcon size={14} className="mt-0.5 flex-shrink-0" />
            <div className="min-w-0 flex-1" role="status" data-testid="canvas-ask-status">
              <AskBody />
            </div>
            <button
              type="button"
              data-testid="canvas-ask-close"
              aria-label={ask.state === "running" ? "Stop" : "Close"}
              title={ask.state === "running" ? "Stop" : "Close"}
              onClick={closeCanvasAsk}
              className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-sm text-ink-light hover:bg-paper-parchment"
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>
    </NodeToolbar>
  );
}

/** Moe's reply as plain words: its citation marks ([S3.1]) mean nothing outside the chat. */
const readable = (reply: string) =>
  reply.replace(/\s*\[\s*[SFCI]\d+(?:\.\d+)?(?:\s*[,;]\s*[SFCI]\d+(?:\.\d+)?)*\s*\]/g, "").trim();

function AskBody() {
  const ask = useCanvasAsk((s) => s.ask);
  if (!ask) return null;
  if (ask.state === "running") return <p className="text-ink-medium">Moe is working on it…</p>;
  if (ask.state === "error") return <p className="text-semantic-error">{ask.error}</p>;
  if (ask.state === "plan")
    return (
      <div data-testid="canvas-ask-plan">
        <p className="text-ink-dark">Moe will: {ask.plan.join(", ")}.</p>
        <div className="mt-1.5 flex gap-1.5">
          <button
            type="button"
            data-testid="canvas-ask-plan-approve"
            onClick={approveCanvasPlan}
            className="rounded-sm bg-accent-amber px-2 py-0.5 font-medium text-paper-white"
          >
            Go ahead
          </button>
          <button
            type="button"
            data-testid="canvas-ask-plan-cancel"
            onClick={cancelCanvasPlan}
            className="rounded-sm px-2 py-0.5 font-medium text-ink-dark hover:bg-paper-parchment"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  return (
    <>
      {ask.drafts.length > 0 ? (
        <p>
          {ask.drafts.length === 1
            ? "Moe's answer is beside them, as a draft."
            : `Moe's answer is beside them, as ${ask.drafts.length} drafts.`}
        </p>
      ) : null}
      {ask.batchKey ? (
        <div className="[&>p]:mt-0">
          <MoeCanvasChangesLine batchKey={ask.batchKey} words={ask.words} />
        </div>
      ) : null}
      {!ask.drafts.length && !ask.batchKey ? (
        <p className="line-clamp-4 whitespace-pre-line text-ink-dark">
          {ask.declined ? "Nothing changed." : readable(ask.reply) || "Nothing changed."}
        </p>
      ) : null}
    </>
  );
}
