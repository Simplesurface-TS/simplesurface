"use client";

/**
 * Web URL source renderer.
 *
 * Raw body_text remains the canonical provenance. The default view is a
 * cleaned reader projection so analysts can read the source without scraper
 * noise; Raw is always available for exact evidence/debugging.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Copy, Highlighter, Minimize2 } from "lucide-react";
import { toast } from "@simplesurface/ui";

import { safeHostname } from "@simplesurface/shared";
import { MoeIcon } from "@/components/icons/moe-icon";
import { moeMarkdownComponents } from "@/components/markdown/moe-markdown-overrides";
import {
  SelectionActionButton,
  SelectionActionDivider,
  SelectionActionToolbar,
} from "@/components/ui/selection-action-toolbar";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { passageNeedles, sameAddress, useCitationFocusStore } from "@/lib/citation-focus";
import { looksLikePdfUrl, maybeInterceptPdfLink } from "@/lib/pdf-link-intercept";
import type { SourceData } from "../hooks/useSourceById";
import { useBackfillSnapshotMutation } from "../hooks/useBackfillSnapshotMutation";
import { cleanWebSourceMarkdown } from "./web-source-cleanup";
import { decodeHtmlEntities } from "@/lib/html-entities";

interface WebUrlSourceRendererProps {
  source: SourceData;
}

interface WebUrlRef {
  url: string;
  snapshotKey?: string;
}

interface LocalSnapshot {
  body: string;
  fetchedAt: string | null;
}

interface SelectionToolbar {
  text: string;
  x: number;
  y: number;
}

const FONT_SIZE_KEY = "blitz:source-reader-font-size-v1";
const MIN_READER_FONT_SIZE = 13;
const MAX_READER_FONT_SIZE = 18;
const DEFAULT_READER_FONT_SIZE = 15;

function isWebUrlRef(ref: unknown): ref is WebUrlRef {
  if (typeof ref !== "object" || ref === null) return false;
  const r = ref as Record<string, unknown>;
  return typeof r.url === "string";
}

function loadReaderFontSize(): number {
  if (typeof window === "undefined") return DEFAULT_READER_FONT_SIZE;
  const raw = window.localStorage.getItem(FONT_SIZE_KEY);
  const parsed = raw ? Number(raw) : NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_READER_FONT_SIZE;
  return Math.max(MIN_READER_FONT_SIZE, Math.min(MAX_READER_FONT_SIZE, Math.round(parsed)));
}

function persistReaderFontSize(size: number): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(FONT_SIZE_KEY, String(size));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function unwrapMarks(root: HTMLElement, attr: string): void {
  root.querySelectorAll(`mark[${attr}]`).forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  });
}

function applyTextMarks(
  root: HTMLElement,
  query: string,
  attr: string,
  className: string,
  activeIndex?: number
): HTMLElement[] {
  const needle = query.trim();
  if (!needle) return [];

  const matches: HTMLElement[] = [];
  const regex = new RegExp(escapeRegExp(needle), "gi");
  const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    const text = current as Text;
    const parent = text.parentElement;
    if (text.nodeValue && parent && !parent.closest(`mark[${attr}]`)) {
      textNodes.push(text);
    }
    current = walker.nextNode();
  }

  for (const textNode of textNodes) {
    const value = textNode.nodeValue ?? "";
    regex.lastIndex = 0;
    if (!regex.test(value)) continue;
    regex.lastIndex = 0;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(value)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (start > lastIndex)
        fragment.appendChild(document.createTextNode(value.slice(lastIndex, start)));
      const mark = document.createElement("mark");
      mark.setAttribute(attr, "true");
      mark.className = className;
      mark.textContent = value.slice(start, end);
      const index = matches.length;
      if (activeIndex !== undefined && index === activeIndex) {
        mark.setAttribute("data-active", "true");
        mark.className += " ring-1 ring-accent-amber";
      }
      matches.push(mark);
      fragment.appendChild(mark);
      lastIndex = end;
    }
    if (lastIndex < value.length)
      fragment.appendChild(document.createTextNode(value.slice(lastIndex)));
    textNode.parentNode?.replaceChild(fragment, textNode);
  }

  return matches;
}

function truncateQuote(text: string, max = 900): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > max ? `${compact.slice(0, max)}...` : compact;
}

export function WebUrlSourceRenderer({ source }: WebUrlSourceRendererProps) {
  const ref: WebUrlRef | null = isWebUrlRef(source.reference) ? source.reference : null;
  const { fetch: backfill, pending } = useBackfillSnapshotMutation();
  const openMoeWithContext = useWorkspaceStore((s) => s.openMoeWithContext);

  const [localSnapshot, setLocalSnapshot] = useState<LocalSnapshot | null>(null);
  const [backfillError, setBackfillError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"clean" | "raw">("clean");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [matchCount, setMatchCount] = useState(0);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [fontSize, setFontSize] = useState(loadReaderFontSize);
  const [selectionToolbar, setSelectionToolbar] = useState<SelectionToolbar | null>(null);
  const [sessionHighlights, setSessionHighlights] = useState<string[]>([]);
  // The passage a citation opened this source for: marked, and scrolled to, once the page is drawn.
  const [focusExcerpt, setFocusExcerpt] = useState<string | null>(null);
  const passageFocus = useCitationFocusStore((s) => s.passageFocus);
  const clearPassage = useCitationFocusStore((s) => s.clearPassage);
  const firedRef = useRef(false);
  const readerRef = useRef<HTMLDivElement | HTMLPreElement | null>(null);

  useEffect(() => {
    firedRef.current = false;
    setLocalSnapshot(null);
    setBackfillError(null);
    setSearchQuery("");
    setMatchCount(0);
    setActiveMatchIndex(0);
    setSelectionToolbar(null);
    setSessionHighlights([]);
    setFocusExcerpt(null);
  }, [source.id]);

  useEffect(() => {
    if (!passageFocus || !ref || !sameAddress(passageFocus.url, ref.url)) return;
    setFocusExcerpt(passageFocus.excerpt);
    clearPassage(passageFocus.nonce);
  }, [passageFocus, ref, clearPassage]);

  useEffect(() => {
    if (firedRef.current) return;
    if (!ref) return;
    if (source.body_text !== null && source.body_text.length > 0) return;
    firedRef.current = true;
    backfill(source.workspace_id, source.id)
      .then((row) => {
        if (row.body_text) {
          setLocalSnapshot({
            body: row.body_text,
            fetchedAt: row.body_text_fetched_at,
          });
        }
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        setBackfillError(message);
      });
  }, [ref, source.body_text, source.workspace_id, source.id, backfill]);

  const rawBody: string | null =
    typeof source.body_text === "string" && source.body_text.trim().length > 0
      ? source.body_text
      : (localSnapshot?.body ?? null);

  const cleanBody = useMemo(() => (rawBody ? cleanWebSourceMarkdown(rawBody) : ""), [rawBody]);

  const fetchedAt: string | null =
    typeof source.body_text === "string" && source.body_text.trim().length > 0
      ? source.body_text_fetched_at
      : (localSnapshot?.fetchedAt ?? null);

  const setReaderFontSize = useCallback((next: number) => {
    const clamped = Math.max(MIN_READER_FONT_SIZE, Math.min(MAX_READER_FONT_SIZE, next));
    setFontSize(clamped);
    persistReaderFontSize(clamped);
  }, []);

  useEffect(() => {
    const root = readerRef.current;
    if (!root || !rawBody) return;
    unwrapMarks(root, "data-source-search-mark");
    unwrapMarks(root, "data-source-highlight-mark");

    for (const highlight of sessionHighlights) {
      applyTextMarks(
        root,
        highlight,
        "data-source-highlight-mark",
        "rounded-sm bg-accent-amber/20 px-0.5"
      );
    }

    // The cited passage: the first piece of it the page still holds, marked and brought into view.
    if (focusExcerpt && !searchQuery.trim()) {
      for (const needle of passageNeedles(focusExcerpt)) {
        const found = applyTextMarks(
          root,
          needle,
          "data-source-highlight-mark",
          "rounded-sm bg-accent-amber/30 px-0.5"
        );
        if (found.length > 0) {
          if (typeof found[0]!.scrollIntoView === "function") {
            found[0]!.scrollIntoView({ block: "center", behavior: "smooth" });
          }
          break;
        }
      }
    }

    const marks = applyTextMarks(
      root,
      searchQuery,
      "data-source-search-mark",
      "rounded-sm bg-accent-amber/35 px-0.5",
      matchCount > 0 ? Math.min(activeMatchIndex, matchCount - 1) : 0
    );
    if (marks.length !== matchCount) setMatchCount(marks.length);
    if (marks.length > 0 && activeMatchIndex >= marks.length) setActiveMatchIndex(0);
    const active = marks[Math.min(activeMatchIndex, Math.max(marks.length - 1, 0))];
    if (typeof active?.scrollIntoView === "function") {
      active.scrollIntoView({ block: "center", behavior: "smooth" });
    }

    return () => {
      if (!root.isConnected) return;
      unwrapMarks(root, "data-source-search-mark");
      unwrapMarks(root, "data-source-highlight-mark");
    };
  }, [
    rawBody,
    cleanBody,
    viewMode,
    searchQuery,
    activeMatchIndex,
    sessionHighlights,
    matchCount,
    focusExcerpt,
  ]);

  useEffect(() => {
    const onSelectionChange = () => {
      const root = readerRef.current;
      const selection = window.getSelection();
      if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        setSelectionToolbar(null);
        return;
      }
      const range = selection.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) {
        setSelectionToolbar(null);
        return;
      }
      const text = selection.toString().trim();
      if (text.length < 3) {
        setSelectionToolbar(null);
        return;
      }
      const rect =
        typeof range.getBoundingClientRect === "function"
          ? range.getBoundingClientRect()
          : ({ left: 0, top: 16, width: 0 } as DOMRect);
      setSelectionToolbar({
        text,
        x: rect.left + rect.width / 2,
        y: Math.max(rect.top - 8, 8),
      });
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  if (!ref) {
    return (
      <div data-testid="source-renderer-web-url" className="text-ink-medium text-sm">
        Malformed web URL reference.
      </div>
    );
  }

  const sourceUrl = ref.url;
  const domain = safeHostname(sourceUrl);
  const sourceTitle = decodeHtmlEntities(source.title?.trim() ?? "") || domain;

  function retryBackfill(): void {
    setBackfillError(null);
    firedRef.current = true;
    void backfill(source.workspace_id, source.id)
      .then((row) => {
        if (row.body_text) {
          setLocalSnapshot({
            body: row.body_text,
            fetchedAt: row.body_text_fetched_at,
          });
        }
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        setBackfillError(message);
      });
  }

  async function copyBody(): Promise<void> {
    if (!rawBody) return;
    await navigator.clipboard.writeText(viewMode === "clean" ? cleanBody : rawBody);
    toast.success("Source text copied");
  }

  async function copySelectedText(): Promise<void> {
    if (!selectionToolbar) return;
    await navigator.clipboard.writeText(selectionToolbar.text);
    toast.success("Selection copied");
  }

  function stageSelectedTextPrompt(kind: "ask" | "summarize"): void {
    if (!selectionToolbar) return;
    const quote = truncateQuote(selectionToolbar.text);
    const instruction =
      kind === "summarize"
        ? "Summarize this selected source excerpt."
        : "Help me analyze this selected source excerpt.";
    const prompt = `${instruction}\n\nSource: ${sourceTitle}\nURL: ${sourceUrl}\n\n> ${quote}`;
    openMoeWithContext(
      {
        source: "workspace",
        label: `Source - ${domain}`,
      },
      prompt
    );
    setSelectionToolbar(null);
  }

  function addSessionHighlight(): void {
    if (!selectionToolbar) return;
    const text = truncateQuote(selectionToolbar.text, 240);
    setSessionHighlights((prev) => (prev.includes(text) ? prev : [...prev, text]));
    setSelectionToolbar(null);
  }

  function moveSearch(delta: number): void {
    if (matchCount === 0) return;
    setActiveMatchIndex((idx) => (idx + delta + matchCount) % matchCount);
  }

  return (
    <div data-testid="source-renderer-web-url" className="flex flex-col gap-3">
      <div className="space-y-1">
        <div className="text-[10px] font-mono uppercase text-ink-light">Web source</div>
        {source.title && (
          <div className="text-sm font-semibold text-ink-black">
            {decodeHtmlEntities(source.title)}
          </div>
        )}
        <div className="text-xs text-ink-medium font-mono break-all">{domain}</div>
        <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-ink-light">
          <span>Retrieved {new Date(source.retrieved_at).toLocaleDateString()}</span>
          {source.published_at && (
            <span data-testid="source-published-at">
              Published {new Date(source.published_at).toLocaleDateString()}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-y border-paper-parchment py-1.5">
        <ToolbarButton active={searchOpen} onClick={() => setSearchOpen((v) => !v)}>
          Search
        </ToolbarButton>
        <ToolbarButton onClick={() => void copyBody()} disabled={!rawBody}>
          Copy
        </ToolbarButton>
        <ToolbarButton onClick={() => setViewMode((v) => (v === "clean" ? "raw" : "clean"))}>
          {viewMode === "clean" ? "Raw" : "Clean"}
        </ToolbarButton>
        <ToolbarButton
          asLink
          href={sourceUrl}
          data-testid="source-open-original"
          ariaLabel="Open live URL"
        >
          Open live URL
        </ToolbarButton>
        <div className="ml-auto flex items-center gap-1">
          <ToolbarButton
            onClick={() => setReaderFontSize(fontSize - 1)}
            disabled={fontSize <= MIN_READER_FONT_SIZE}
          >
            A-
          </ToolbarButton>
          <span
            data-testid="source-reader-font-size"
            className="text-[10px] font-mono text-ink-light"
          >
            {fontSize}px
          </span>
          <ToolbarButton
            onClick={() => setReaderFontSize(fontSize + 1)}
            disabled={fontSize >= MAX_READER_FONT_SIZE}
          >
            A+
          </ToolbarButton>
        </div>
      </div>

      {searchOpen && (
        <div className="flex items-center gap-1 rounded border border-paper-parchment bg-paper-sand/50 px-2 py-1">
          <input
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setActiveMatchIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                moveSearch(e.shiftKey ? -1 : 1);
              }
            }}
            placeholder="Find in source..."
            data-testid="source-find-input"
            className="min-w-0 flex-1 bg-paper-white border border-paper-parchment rounded px-2 py-1 text-xs outline-none focus:border-accent-amber"
          />
          <span
            data-testid="source-find-count"
            className="text-[10px] font-mono text-ink-light w-12 text-center"
          >
            {matchCount > 0 ? activeMatchIndex + 1 : 0}/{matchCount}
          </span>
          <ToolbarButton onClick={() => moveSearch(-1)} disabled={matchCount === 0}>
            Prev
          </ToolbarButton>
          <ToolbarButton onClick={() => moveSearch(1)} disabled={matchCount === 0}>
            Next
          </ToolbarButton>
        </div>
      )}

      {rawBody ? (
        <div className="border-t border-paper-parchment pt-2">
          <div
            data-testid="source-snapshot-marker"
            data-snapshot-origin={fetchedAt ? "backfill" : "scrape"}
            className="text-[10px] font-mono uppercase text-ink-light mb-2"
          >
            Snapshot
            {fetchedAt ? (
              <span className="normal-case lowercase">
                {" - fetched "}
                {new Date(fetchedAt).toLocaleDateString()}
              </span>
            ) : (
              <span className="normal-case lowercase">{" - captured at scrape time"}</span>
            )}
          </div>
          {viewMode === "clean" ? (
            <div
              ref={readerRef as React.RefObject<HTMLDivElement>}
              data-testid="source-snapshot-body"
              data-view-mode="clean"
              className="source-reader-clean prose prose-sm max-w-none text-ink-dark [&_p]:my-2 [&_li]:my-1 [&_a]:text-accent-amber-dark [&_a]:underline"
              style={{ fontSize, lineHeight: 1.62 }}
            >
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={moeMarkdownComponents}>
                {cleanBody}
              </ReactMarkdown>
            </div>
          ) : (
            <pre
              ref={readerRef as React.RefObject<HTMLPreElement>}
              data-testid="source-snapshot-body"
              data-view-mode="raw"
              className="text-ink-dark whitespace-pre-wrap break-words font-mono rounded bg-paper-sand/30 p-2"
              style={{ fontSize: Math.max(12, fontSize - 1), lineHeight: 1.5 }}
            >
              {rawBody}
            </pre>
          )}
        </div>
      ) : backfillError ? (
        <div className="mt-2 border-t border-paper-parchment pt-2">
          <div
            data-testid="source-snapshot-error"
            className="text-[11px] text-accent-red-dark mb-1"
          >
            Couldn&rsquo;t fetch the snapshot: {backfillError}
          </div>
          <button
            type="button"
            onClick={retryBackfill}
            disabled={pending}
            data-testid="source-snapshot-retry"
            className="text-xs px-2 py-1 rounded border border-paper-parchment hover:bg-paper-parchment/40 disabled:opacity-50 disabled:cursor-wait"
          >
            Try again
          </button>
        </div>
      ) : pending ? (
        <div
          data-testid="source-snapshot-loading"
          className="text-[10px] italic text-ink-light mt-1"
        >
          Fetching snapshot...
        </div>
      ) : (
        <div data-testid="source-snapshot-empty" className="text-[10px] italic text-ink-light mt-1">
          No snapshot yet.
        </div>
      )}

      {selectionToolbar && (
        <SelectionActionToolbar
          testId="source-selection-toolbar"
          ariaLabel="Selected source text actions"
          zIndexClass="z-[70]"
          style={{
            left: selectionToolbar.x,
            top: selectionToolbar.y,
            transform: "translate(-50%, -100%)",
          }}
        >
          <SelectionActionButton
            icon={<MoeIcon size={12} className="text-accent-amber" />}
            label="Ask Moe"
            onClick={() => stageSelectedTextPrompt("ask")}
          />
          <SelectionActionButton
            icon={<Minimize2 size={12} />}
            label="Summarize"
            onClick={() => stageSelectedTextPrompt("summarize")}
          />
          <SelectionActionDivider />
          <SelectionActionButton
            icon={<Copy size={12} />}
            label="Copy"
            onClick={() => void copySelectedText()}
          />
          <SelectionActionButton
            icon={<Highlighter size={12} />}
            label="Highlight"
            onClick={addSessionHighlight}
          />
        </SelectionActionToolbar>
      )}
    </div>
  );
}

function ToolbarButton({
  children,
  onClick,
  disabled,
  active,
  asLink,
  href,
  ariaLabel,
  ...rest
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  asLink?: boolean;
  href?: string;
  ariaLabel?: string;
} & Record<string, unknown>) {
  const className =
    "inline-flex items-center justify-center rounded border border-paper-parchment px-2 py-1 text-[11px] text-ink-medium transition-colors hover:bg-paper-parchment/50 disabled:cursor-not-allowed disabled:opacity-45 " +
    (active
      ? "bg-accent-amber/10 text-accent-amber-dark border-accent-amber/30"
      : "bg-paper-white");
  if (asLink && href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={ariaLabel}
        className={className}
        // Sprint 3 (Work Item A) — a PDF-suffixed "Open live URL" link
        // gets fetched-and-stored-then-opened-in-PdfViewer instead of a
        // plain new-tab navigation to the external file. Any other URL
        // is unaffected (maybeInterceptPdfLink returns false and the
        // anchor navigates normally).
        onClick={(e) => {
          if (looksLikePdfUrl(href)) {
            e.preventDefault();
            void maybeInterceptPdfLink(href);
          }
        }}
        {...rest}
      >
        {children}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={className} {...rest}>
      {children}
    </button>
  );
}
