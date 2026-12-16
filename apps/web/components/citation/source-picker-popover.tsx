"use client";

/**
 * SourcePickerPopover — Citation-Parity M2 (2026-05-21).
 *
 * Lets the analyst pick a workspace_sources row for a citation cell.
 * Two paths surfaced in the same UI:
 *
 *   1. **Pick existing** — list every source already in the workspace
 *      (skill-scraped, Moe-minted, or analyst-pasted). Filter by title
 *      / URL substring as the analyst types. Click → select.
 *
 *   2. **Paste new** — paste a URL the analyst found elsewhere. The
 *      input is the SAME search input — typing a `https?://` URL
 *      switches the action button from "Pick" to "Add"; clicking
 *      mints (idempotent on URL via the existing find-or-create path)
 *      and treats the resulting row as the selection.
 *
 * The popover is a fixed-position panel anchored at (x, y) given by
 * the caller. Closes on Escape, click outside, or successful pick.
 * Mirrors `BlockContextMenu`'s positioning idiom (top-right of a DOM
 * anchor with a small gutter; falls back to cursor coords).
 *
 * Why not `<dialog>` / a portal modal? The picker should feel
 * lightweight and stay near the cell it's editing — a heavyweight
 * modal would lose that spatial connection. Same call as the existing
 * `BlockContextMenu`.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { safeHostname } from "@simplesurface/shared";
import { useAllWorkspaceSources } from "./hooks/useAllWorkspaceSources";
import { useCreateSourceFromUrl } from "./hooks/useCreateSourceFromUrl";
import type { SourceData } from "./hooks/useSourceById";
import { decodeHtmlEntities } from "@/lib/html-entities";

interface SourcePickerPopoverProps {
  workspaceId: string;
  /** Viewport X — anchor to the cell that triggered the open. */
  x: number;
  /** Viewport Y — anchor to the cell that triggered the open. */
  y: number;
  onSelect: (source: SourceData) => void;
  onClose: () => void;
}

const URL_RE = /^https?:\/\/\S+$/i;

function shortDomain(ref: unknown): string {
  if (typeof ref !== "object" || ref === null) return "";
  const r = ref as { url?: unknown };
  if (typeof r.url !== "string") return "";
  return safeHostname(r.url);
}

function refUrl(ref: unknown): string | null {
  if (typeof ref !== "object" || ref === null) return null;
  const r = ref as { url?: unknown };
  return typeof r.url === "string" ? r.url : null;
}

export function SourcePickerPopover({
  workspaceId,
  x,
  y,
  onSelect,
  onClose,
}: SourcePickerPopoverProps) {
  const [query, setQuery] = useState("");
  const [mintError, setMintError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const { rows, loading, error: listError } = useAllWorkspaceSources(workspaceId);
  const { create, pending: minting } = useCreateSourceFromUrl();

  // Esc + click-outside dismiss. Matches BlockContextMenu's pattern.
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    function handleClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    document.addEventListener("keydown", handleKey);
    document.addEventListener("mousedown", handleClick);
    return () => {
      document.removeEventListener("keydown", handleKey);
      document.removeEventListener("mousedown", handleClick);
    };
  }, [onClose]);

  // Focus the input on mount so typing starts immediately.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const trimmedQuery = query.trim();
  const isUrl = URL_RE.test(trimmedQuery);

  // Filter the workspace's full source list against the (non-URL)
  // query. When the query IS a URL we suppress the list — the
  // primary action is "Add this URL", not "find a substring match".
  const filtered = useMemo(() => {
    if (isUrl || trimmedQuery.length === 0) {
      return isUrl ? [] : rows.slice(0, 30);
    }
    const needle = trimmedQuery.toLowerCase();
    return rows
      .filter((r) => {
        const title = r.title?.toLowerCase() ?? "";
        const url = refUrl(r.reference)?.toLowerCase() ?? "";
        return title.includes(needle) || url.includes(needle);
      })
      .slice(0, 30);
  }, [rows, trimmedQuery, isUrl]);

  async function handleAddUrl() {
    if (!isUrl) return;
    setMintError(null);
    try {
      const row = await create(workspaceId, { url: trimmedQuery });
      onSelect(row);
    } catch (err) {
      setMintError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Pick a source"
      data-testid="source-picker-popover"
      style={{
        position: "fixed",
        top: y,
        left: x,
        zIndex: 1000,
        width: 360,
        maxHeight: 400,
        background: "var(--color-paper-white, #fff)",
        border: "1px solid var(--color-paper-parchment, #e6e1d6)",
        borderRadius: 4,
        boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          padding: "8px 10px",
          borderBottom: "1px solid var(--color-paper-parchment, #e6e1d6)",
        }}
      >
        <input
          ref={inputRef}
          type="text"
          placeholder="Search sources or paste a URL…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              if (isUrl) {
                void handleAddUrl();
              } else if (filtered.length > 0) {
                onSelect(filtered[0]!);
              }
            }
          }}
          data-testid="source-picker-input"
          style={{
            width: "100%",
            border: "1px solid var(--color-paper-parchment, #e6e1d6)",
            borderRadius: 2,
            padding: "4px 6px",
            fontSize: 13,
            outline: "none",
          }}
        />
        {isUrl && (
          <button
            type="button"
            onClick={() => void handleAddUrl()}
            disabled={minting}
            data-testid="source-picker-add"
            style={{
              marginTop: 6,
              width: "100%",
              padding: "4px 6px",
              fontSize: 12,
              border: "1px solid var(--color-paper-parchment, #e6e1d6)",
              borderRadius: 2,
              background: minting
                ? "var(--color-paper-parchment, #e6e1d6)"
                : "var(--color-accent-amber, #d9a441)",
              color: minting ? "var(--color-ink-light)" : "var(--color-paper-white, #fff)",
              cursor: minting ? "wait" : "pointer",
            }}
          >
            {minting ? "Adding source…" : "Add this URL as a source"}
          </button>
        )}
        {mintError && (
          <div
            data-testid="source-picker-error"
            style={{
              marginTop: 6,
              fontSize: 11,
              color: "var(--color-accent-red-dark, #b03030)",
            }}
          >
            Couldn&rsquo;t add: {mintError}
          </div>
        )}
      </div>

      <div
        style={{
          overflowY: "auto",
          flex: 1,
        }}
      >
        {loading && (
          <div
            data-testid="source-picker-loading"
            style={{ padding: "10px", fontSize: 11, color: "var(--color-ink-light)" }}
          >
            Loading sources…
          </div>
        )}
        {!loading && listError && (
          <div
            data-testid="source-picker-list-error"
            style={{ padding: "10px", fontSize: 11, color: "var(--color-accent-red-dark)" }}
          >
            Couldn&rsquo;t load sources: {listError.message}
          </div>
        )}
        {!loading && !listError && filtered.length === 0 && !isUrl && (
          <div
            data-testid="source-picker-empty"
            style={{ padding: "10px", fontSize: 11, color: "var(--color-ink-light)" }}
          >
            {trimmedQuery.length === 0
              ? "No sources in this workspace yet. Paste a URL above to add one."
              : "No matching sources. Paste a URL above to add a new one."}
          </div>
        )}
        {!loading &&
          !listError &&
          filtered.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => onSelect(r)}
              data-testid="source-picker-row"
              data-source-id={r.id}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                gap: 2,
                width: "100%",
                padding: "8px 10px",
                border: "none",
                background: "transparent",
                cursor: "pointer",
                textAlign: "left",
                borderBottom: "1px solid var(--color-paper-parchment, #e6e1d6)",
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.background =
                  "var(--color-paper-parchment, #f3eee5)";
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.background = "transparent";
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--color-ink-black, #111)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  maxWidth: 320,
                }}
              >
                {r.title
                  ? decodeHtmlEntities(r.title)
                  : (shortDomain(r.reference) ?? "Untitled source")}
              </span>
              <span
                style={{
                  fontFamily: "var(--font-mono, monospace)",
                  fontSize: 10,
                  color: "var(--color-ink-light)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  maxWidth: 320,
                }}
              >
                {shortDomain(r.reference)}
              </span>
            </button>
          ))}
      </div>
    </div>
  );
}
