"use client";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { Search, X, ChevronUp, ChevronDown } from "lucide-react";
import { useCanvasStore } from "@/lib/canvas-store";

interface CanvasSearchProps {
  open: boolean;
  onClose: () => void;
}

/**
 * The words a block can be found by: its title (any kind), plus what the kind shows: a text or note's body, a table's
 * columns and cells, a chart's axis labels and series names, a picture's alt text and caption, code and its file name,
 * a file's name.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getBlockText(block: { type: string; data: any }): string {
  const d = block.data ?? {};
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const parts: string[] = [str(d.title)];
  switch (block.type) {
    case "text":
      parts.push(str(d.content).replace(/<[^>]*>/g, ""));
      break;
    case "note":
      parts.push(str(d.content));
      break;
    case "table": {
      const cols = (d.columns as Array<{ name: string }>) || [];
      const rows = (d.rows as Array<{ cells: Record<string, string> }>) || [];
      parts.push(cols.map((c) => c.name).join(" "));
      parts.push(rows.map((r) => Object.values(r.cells).join(" ")).join(" "));
      break;
    }
    case "chart": {
      const series = (d.series as Array<{ name?: string }>) || [];
      parts.push(str(d.xAxisLabel), str(d.yAxisLabel), series.map((s) => str(s.name)).join(" "));
      break;
    }
    case "image":
      parts.push(str(d.alt), str(d.caption));
      break;
    case "code":
      parts.push(str(d.content), str(d.filename));
      break;
    case "file":
      parts.push(str(d.fileName));
      break;
    default:
      break;
  }
  return parts.filter(Boolean).join(" ");
}

export function CanvasSearch({ open, onClose }: CanvasSearchProps) {
  const blocks = useCanvasStore((s) => s.blocks);
  const focusBlock = useCanvasStore((s) => s.focusBlock);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 100);
    } else {
      setQuery("");
      setMatchIndex(0);
    }
  }, [open]);

  const matches = useMemo(
    () =>
      query.trim()
        ? blocks.filter((b) => {
            const text = getBlockText(b).toLowerCase();
            return text.includes(query.toLowerCase());
          })
        : [],
    [query, blocks]
  );

  const navigateToMatch = useCallback(
    (idx: number) => {
      if (matches.length === 0) return;
      const safeIdx = ((idx % matches.length) + matches.length) % matches.length;
      setMatchIndex(safeIdx);
      const block = matches[safeIdx];
      // Selects the block and centres the view on it, as the other "show me this block" paths do.
      focusBlock(block.id);
    },
    [matches, focusBlock]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (e.shiftKey) {
          navigateToMatch(matchIndex - 1);
        } else {
          navigateToMatch(matchIndex + 1);
        }
      }
    },
    [onClose, navigateToMatch, matchIndex]
  );

  if (!open) return null;

  return (
    <div className="absolute top-14 right-4 z-30 flex items-center gap-1.5 bg-paper-white border border-paper-parchment rounded-md px-2.5 py-1.5 shadow-elevation-2">
      <Search size={13} className="text-ink-light flex-shrink-0" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setMatchIndex(0);
        }}
        onKeyDown={handleKeyDown}
        placeholder="Search blocks..."
        className="w-[180px] h-[26px] bg-transparent text-[13px] text-ink-dark placeholder:text-ink-light outline-none"
        style={{ fontFamily: '"Inter", sans-serif' }}
      />
      {query && (
        <span className="text-[11px] text-ink-light font-mono min-w-[36px] text-center">
          {matches.length > 0 ? `${matchIndex + 1}/${matches.length}` : "0/0"}
        </span>
      )}
      <button
        onClick={() => navigateToMatch(matchIndex - 1)}
        disabled={matches.length === 0}
        className="w-5 h-5 flex items-center justify-center rounded-sm text-ink-medium hover:bg-paper-sand disabled:opacity-30 transition-all duration-fast"
      >
        <ChevronUp size={13} />
      </button>
      <button
        onClick={() => navigateToMatch(matchIndex + 1)}
        disabled={matches.length === 0}
        className="w-5 h-5 flex items-center justify-center rounded-sm text-ink-medium hover:bg-paper-sand disabled:opacity-30 transition-all duration-fast"
      >
        <ChevronDown size={13} />
      </button>
      <button
        onClick={onClose}
        className="w-5 h-5 flex items-center justify-center rounded-sm text-ink-light hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast"
      >
        <X size={13} />
      </button>
    </div>
  );
}
