"use client";

/**
 * PR-B2 — readable, copyable tool-result card for the Moe chat.
 *
 * When an Agent calls a connector tool in chat, its result is shown here as a
 * proper card: tool name + the inputs it was called with, the FULL output
 * (selectable, copyable, expand/collapse — never a truncated, uncopyable box),
 * and a one-click "Send to canvas". Built/Tested at module scope so it renders
 * in isolation.
 *
 * Scope: connectors are the tools that surface a card today (web_search →
 * sources panel, cite → inline markers, run_skill → canvas are unchanged). The
 * component is generic, so adding more tool types later is just a matter of
 * populating `toolCalls` for them.
 */

import { useState } from "react";
import { Wrench, Copy, Check, ChevronDown, ChevronUp, Plus } from "lucide-react";
import { connectorIdFromToolName } from "@simplesurface/shared";
import { useConnectors } from "@/lib/moe-studio/use-connectors";
import { sendToolOutputToCanvas } from "@/lib/tool-card-canvas";

/** Minimal tool-call shape the card renders (live SSE event or hydrated row). */
export interface ChatToolCall {
  tool_use_id: string;
  name: string;
  input?: unknown;
  output?: unknown;
  latency_ms?: number;
}

const COLLAPSE_LINES = 12;
const COLLAPSE_CHARS = 1200;

/** Compact one-line summary of the inputs the tool was called with. */
function inputSummary(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  return Object.entries(input as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && String(v).length > 0)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(" · ");
}

/** Normalize any tool output to displayable text (JSON pretty-printed). */
export function toolOutputText(output: unknown): string {
  if (output === null || output === undefined) return "";
  if (typeof output === "string") return output;
  try {
    return JSON.stringify(output, null, 2);
  } catch {
    return String(output);
  }
}

function ToolCard({ call, label }: { call: ChatToolCall; label: string }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);

  const text = toolOutputText(call.output);
  const lineCount = text.split("\n").length;
  const isLong = lineCount > COLLAPSE_LINES || text.length > COLLAPSE_CHARS;
  const shown =
    expanded || !isLong ? text : `${text.split("\n").slice(0, COLLAPSE_LINES).join("\n")}\n…`;
  const summary = inputSummary(call.input);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can reject (permissions / insecure ctx) — silent; the text
      // is selectable in the <pre> as a fallback.
    }
  }

  function toCanvas() {
    sendToolOutputToCanvas(label, text);
    setSent(true);
  }

  return (
    <div
      data-testid="moe-tool-card"
      className="my-2 overflow-hidden rounded-md border border-paper-parchment bg-paper-white"
    >
      <div className="flex items-center gap-1.5 border-b border-paper-parchment bg-paper-cream/50 px-2.5 py-1.5">
        <Wrench size={12} className="flex-shrink-0 text-accent-amber" aria-hidden />
        <span className="truncate text-[12px] font-medium text-ink-dark">{label}</span>
        {summary && (
          <span className="truncate text-[11px] text-ink-light" title={summary}>
            · {summary}
          </span>
        )}
        <span className="flex-1" />
        {typeof call.latency_ms === "number" && (
          <span className="flex-shrink-0 text-[10px] text-ink-light">
            {(call.latency_ms / 1000).toFixed(1)}s
          </span>
        )}
      </div>

      {text ? (
        <>
          <pre
            data-testid="moe-tool-card-output"
            className="whitespace-pre-wrap break-words px-2.5 py-2 font-mono text-[12px] leading-snug text-ink-dark"
          >
            {shown}
          </pre>
          <div className="flex items-center gap-3 border-t border-paper-parchment px-2.5 py-1.5">
            {isLong && (
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                className="inline-flex items-center gap-1 text-[11px] text-ink-medium hover:text-ink-dark"
              >
                {expanded ? (
                  <>
                    <ChevronUp size={11} aria-hidden /> Show less
                  </>
                ) : (
                  <>
                    <ChevronDown size={11} aria-hidden /> Show more
                  </>
                )}
              </button>
            )}
            <span className="flex-1" />
            <button
              type="button"
              onClick={copy}
              className="inline-flex items-center gap-1 text-[11px] text-ink-medium hover:text-ink-dark"
              title="Copy output"
            >
              {copied ? (
                <>
                  <Check size={11} className="text-semantic-success" aria-hidden /> Copied
                </>
              ) : (
                <>
                  <Copy size={11} aria-hidden /> Copy
                </>
              )}
            </button>
            <button
              type="button"
              onClick={toCanvas}
              disabled={sent}
              className="inline-flex items-center gap-1 text-[11px] text-ink-medium hover:text-ink-dark disabled:cursor-default disabled:text-ink-light"
              title="Add this output to your canvas as a text block"
            >
              {sent ? (
                <>
                  <Check size={11} className="text-semantic-success" aria-hidden /> On canvas
                </>
              ) : (
                <>
                  <Plus size={11} aria-hidden /> Send to canvas
                </>
              )}
            </button>
          </div>
        </>
      ) : (
        <div className="px-2.5 py-2 text-[12px] text-ink-light">No output returned.</div>
      )}
    </div>
  );
}

/**
 * Render the readable cards for a message's tool calls. Owns the single
 * `useConnectors` fetch and resolves each connector tool's human name (falling
 * back to "Connector" if it was since deleted).
 */
export function MoeToolCards({ calls }: { calls: ChatToolCall[] }) {
  const { connectors } = useConnectors();
  if (!calls || calls.length === 0) return null;

  const nameFor = (toolName: string): string => {
    const id = connectorIdFromToolName(toolName);
    if (!id) return "Tool";
    return connectors.find((c) => c.id === id)?.name ?? "Connector";
  };

  return (
    <div className="mb-2" data-testid="moe-tool-cards">
      {calls.map((c) => (
        <ToolCard key={c.tool_use_id} call={c} label={nameFor(c.name)} />
      ))}
    </div>
  );
}
