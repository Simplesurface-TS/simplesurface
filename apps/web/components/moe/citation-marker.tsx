"use client";

/**
 * The inline citation chip in Moe's prose (LEAD-CONTRACT §8.1). Numbers stay: they map to the report's sources.
 * Adjacent markers group into ONE chip that shows the count (`[2 +2]`), so a run of citations reads as one mark.
 *
 * Hover or focus shows a card floating above the chat: the sentence being checked, once; the check's words once for
 * all its sources together (supported / partly supported / Moe's reasoning); then each source with its publisher
 * (site) · year, title, its own passage and Open. Every source in a group is reachable from the card, so no id is
 * ever non-navigable (the reason the old marker split `[2, 5]` into chips).
 * Clicking a one-source chip opens it in the SourcePane, as before; clicking a group chip pins its card open, and
 * clicking it again closes it. Keyboard: Tab focuses the chip (the card shows), Tab again walks the card's Open
 * links, Escape closes it and puts focus back on the chip. A click outside the chip and card closes it too.
 *
 * Quiet by design: amber-dark superscript numbers, no tinted boxes.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { safeHostname, type MoeCitationLabel } from "@simplesurface/shared";
import { toast } from "@simplesurface/ui";
import { selectSessionEntry, useSourcesStore } from "../../lib/sources-store";
import type { SessionSource } from "../../lib/sources-api";
import { siteOf } from "../../lib/chat-shapes";
import { openSourceInPane } from "../citation/open-source";
import { decodeHtmlEntities } from "@/lib/html-entities";

/**
 * The passage one citation points at: its own words, and its page when the source is a document with pages. The card
 * quotes THIS passage (never the source's first) and Open goes to it.
 */
export interface CitedPassage {
  sourceId: string;
  page?: number;
  excerpt?: string;
}

/** One citation: a source id, the claim it was cited for, the check's verdict, and the passage it points at. */
export interface CiteItem {
  sourceId: string;
  claim?: string;
  label?: MoeCitationLabel;
  passage?: CitedPassage;
}

export interface CitationMarkerProps {
  /** Session-scoped source IDs this marker covers (e.g. `["s1"]`, `["s2","s5"]`). */
  sourceIds: string[];
  /** Short text echoing the claim — surfaces in the accessible label and the card. */
  claim?: string;
  /**
   * Per-response source-id → display-number map (Sprint 12.5b). When provided
   * the marker renders the response-local number; else it falls back to the
   * session-global `s\d+ → digit` derivation.
   */
  displayMap?: Map<string, number>;
  /** The check's verdict (grounded | partial | inferred), judged after the answer. Absent → no verdict line. */
  label?: MoeCitationLabel;
  /** Optional callback fired after a click opens a source. Tests spy here. */
  onClick?: (sourceIds: string[]) => void;
}

/**
 * Convert a session source id like `s3` into its visible display number `3`.
 * Non-matching ids fall back to the raw string. FALLBACK when no per-response
 * displayMap is supplied.
 */
export function citationDisplayNumber(sid: string): string {
  const m = /^s(\d+)$/.exec(sid);
  return m ? m[1] : sid;
}

/**
 * Resolve a source id's display number. Map wins when present; else the
 * session-global digit derivation. Exported so the per-response strip + tests
 * share the same logic.
 */
export function resolveDisplay(sid: string, displayMap: Map<string, number> | undefined): string {
  if (displayMap?.has(sid)) {
    return String(displayMap.get(sid)!);
  }
  return citationDisplayNumber(sid);
}

/** The check's words on the card (contract §8.1). Plain and literally true. */
export const CHECK_WORDS: Record<MoeCitationLabel, string> = {
  grounded: "Supported by this source",
  partial: "Partly supported by this source",
  inferred: "Moe's reasoning; the source does not say it directly",
};

/** Honest, neutral-voice provenance phrasing folded into the accessible label + title. */
const CITATION_LABEL_PHRASE: Record<MoeCitationLabel, string> = {
  grounded: "Grounded — the cited source supports this claim",
  partial: "Partial — the cited source partly supports this claim",
  inferred: "Inferred — not directly supported by the cited source",
};

/**
 * U+2060 WORD JOINER — zero width, and prohibits a line break at its own
 * position (UAX #14 class WJ). One in front of each chip keeps the chip with
 * the word it cites, so it never begins the next line.
 */
export const CITATION_WORD_JOINER = "⁠";

/** "statista.com · 2024": the publisher (the source's site, else its host) and the year it was published. */
export function sourceByline(source: SessionSource): string {
  const site = siteOf(source) ?? safeHostname(source.url);
  const t = source.published_at ? Date.parse(source.published_at) : Number.NaN;
  return Number.isNaN(t) ? site : `${site} · ${new Date(t).getUTCFullYear()}`;
}

/**
 * A source's stored passage as plain words: pages arrive as markdown, so heading marks ("##### "), list and quote
 * marks at line starts, and inline marks are taken off before the card shows it.
 */
export function plainExcerpt(excerpt: string): string {
  return plainClaim(excerpt.replace(/^[ \t]*(?:#{1,6}|[-*+>]|\d+\.)[ \t]+/gm, "")).trim();
}

/**
 * The claim as plain words for the card and the chip's accessible label. The claim is copied from the answer's
 * markdown (`**€1.3 billion**`), so its inline marks (bold, italic, strike, code, links) are taken off here; the
 * stored claim stays as it was, so saved answers read right too.
 */
export function plainClaim(claim: string): string {
  return claim
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w_])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Keeps the first citation of each source. */
function uniqueBySource(items: CiteItem[]): CiteItem[] {
  const seen = new Set<string>();
  return items.filter((it) => (seen.has(it.sourceId) ? false : (seen.add(it.sourceId), true)));
}

/**
 * The check's words when several sources back one sentence. The check is one verdict on the sources together, so the
 * card says it once for the group, never once per source.
 */
export const GROUP_CHECK_WORDS: Record<MoeCitationLabel, (n: number) => string> = {
  grounded: (n) => `Supported by these ${n} sources together`,
  partial: (n) => `Partly supported by these ${n} sources together`,
  inferred: () => "Moe's reasoning; the sources don't say it directly",
};

/**
 * Marks the box the card stays inside: Moe's thread (moe-prompt.tsx). The thread ends where the chat input begins,
 * so staying inside it also keeps the card off the input. Without one, the card stays inside the window.
 */
export const CITATION_BOUNDS_ATTR = "data-citation-bounds";

/** The card's widest size, its distance from the chip, and the margin it keeps from the panel's edges. */
const CARD_MAX_WIDTH = 300;
const CARD_OFFSET = 4;
/** Room below the chip that is enough for the card (it scrolls inside past that). */
const MIN_ROOM_BELOW = 140;
const PANEL_MARGIN = 8;
/** Narrower windows (phones) get the card as a bottom sheet. */
const SHEET_BELOW_WIDTH = 640;
/** How long the card stays after the mouse leaves the chip or card, so the mouse can travel between them. */
const LEAVE_DELAY_MS = 120;

interface Box {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

export interface FloatPlacement {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  /** The chip has scrolled out of the panel; the card waits, hidden, until it is back. */
  hidden: boolean;
}

type CardPlacement = { kind: "sheet" } | ({ kind: "float" } & FloatPlacement);

/**
 * Where the floating card goes: below the chip, or above it when its content fits better there; left-aligned with
 * the chip and clamped inside the panel; as tall as its content or the space it has, whichever is less (the card
 * scrolls inside past that). Pure, so tests can check it without a layout engine.
 */
export function placeCard(
  chip: Box,
  panel: Box,
  contentHeight: number,
  /** Top of the block (paragraph, list item, cell) holding the sentence; above, the card clears it when it can. */
  blockTop: number = chip.top
): FloatPlacement {
  const width = Math.max(0, Math.min(CARD_MAX_WIDTH, panel.right - panel.left - 2 * PANEL_MARGIN));
  const minLeft = panel.left + PANEL_MARGIN;
  const left = Math.max(minLeft, Math.min(chip.left, panel.right - PANEL_MARGIN - width));
  const below = panel.bottom - PANEL_MARGIN - (chip.bottom + CARD_OFFSET);
  const above = chip.top - CARD_OFFSET - (panel.top + PANEL_MARGIN);
  // Above the whole sentence when there is room for the card there, else just above the chip's line.
  const aboveBlock = blockTop - CARD_OFFSET - (panel.top + PANEL_MARGIN);
  const anchor = Math.min(blockTop, chip.top);
  const clearsBlock = aboveBlock >= Math.min(contentHeight, MIN_ROOM_BELOW);
  // Below keeps the sentence being checked in view (it runs up from the chip); above only when below is cramped.
  const goBelow = below >= Math.min(contentHeight, MIN_ROOM_BELOW) || below >= above;
  const maxHeight = Math.max(0, goBelow ? below : clearsBlock ? aboveBlock : above);
  const top = goBelow
    ? chip.bottom + CARD_OFFSET
    : (clearsBlock ? anchor : chip.top) - CARD_OFFSET - Math.min(contentHeight, maxHeight);
  return {
    top,
    left,
    width,
    maxHeight,
    hidden: chip.bottom < panel.top || chip.top > panel.bottom,
  };
}

function samePlacement(a: CardPlacement | null, b: CardPlacement): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "sheet" || b.kind === "sheet") return true;
  return (
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.maxHeight === b.maxHeight &&
    a.hidden === b.hidden
  );
}

/**
 * One chip for a run of adjacent citations. A single source reads `[3]`; several read `[3 +2]` (the first number
 * and how many more).
 *
 * The card floats above the chat: it renders into document.body (a portal) at a fixed position worked out from the
 * chip, so opening it never moves the answer, never adds a scrollbar to the thread, and is never clipped by the
 * panel or a table. On a phone it is a bottom sheet instead.
 */
export function CitationGroup({
  items,
  displayMap,
  onClick,
}: {
  items: CiteItem[];
  displayMap?: Map<string, number>;
  onClick?: (sourceIds: string[]) => void;
}) {
  const cites = uniqueBySource(items).map((c) =>
    c.claim ? { ...c, claim: plainClaim(c.claim) } : c
  );
  // Only this chip's own sources: a chat holds hundreds of chips, and a source arriving for another answer (a search
  // while Moe writes, a re-read of the chat) must not re-render every one of them.
  const sources = useSourcesStore(
    useShallow((s) => {
      const list = selectSessionEntry(s, s.activeSessionId).sources;
      return cites.map((c) => list.find((x) => x.source_id === c.sourceId));
    })
  );
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  // Escape, a click outside, or a second click on a pinned chip shut the card while the chip may still be hovered or
  // focused; it stays shut until the mouse or focus arrives afresh.
  const [dismissed, setDismissed] = useState(false);
  const [placement, setPlacement] = useState<CardPlacement | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cardId = useId();
  const open = !dismissed && (hovered || focused || pinned);

  useEffect(
    () => () => {
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
    },
    []
  );

  /** The chip and the card count as one place: the card lives in a portal, outside the chip's DOM. */
  const isInside = useCallback(
    (node: EventTarget | null) =>
      node instanceof Node &&
      Boolean(wrapRef.current?.contains(node) || cardRef.current?.contains(node)),
    []
  );

  const close = useCallback(() => {
    setPinned(false);
    setDismissed(true);
  }, []);

  const place = useCallback(() => {
    const chip = chipRef.current;
    const card = cardRef.current;
    if (!chip || !card) return;
    let next: CardPlacement;
    if (window.innerWidth < SHEET_BELOW_WIDTH) {
      next = { kind: "sheet" };
    } else {
      const box = chip.closest(`[${CITATION_BOUNDS_ATTR}]`)?.getBoundingClientRect();
      const panel = {
        top: Math.max(0, box?.top ?? 0),
        left: Math.max(0, box?.left ?? 0),
        right: Math.min(window.innerWidth, box?.right ?? Number.POSITIVE_INFINITY),
        bottom: Math.min(window.innerHeight, box?.bottom ?? Number.POSITIVE_INFINITY),
      };
      // scrollHeight is the content's full height whatever the card's max-height; the border is added on.
      const contentHeight = card.scrollHeight + (card.offsetHeight - card.clientHeight);
      const chipBox = chip.getBoundingClientRect();
      const blockTop = chip.closest("p, li, td, th")?.getBoundingClientRect().top ?? chipBox.top;
      next = { kind: "float", ...placeCard(chipBox, panel, contentHeight, blockTop) };
    }
    setPlacement((prev) => (samePlacement(prev, next) ? prev : next));
  }, []);

  // Placed before paint when it opens or its sources load. A new placement runs it once more, so the content is
  // measured again at the placed width; samePlacement then keeps the placement as is and it settles.
  useLayoutEffect(() => {
    if (open) place();
    else setPlacement(null);
  }, [open, place, placement, sources]);

  // While open: follow the chip as anything scrolls or the window resizes, and close on a click outside.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: Event) => {
      if (!isInside(e.target)) close();
    };
    // Escape closes an open card wherever the keyboard focus is (a hovered card is open while focus sits in the
    // message box), and stops there: the panel behind must not also close or stop a run (item 23).
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (isInside(document.activeElement)) chipRef.current?.focus();
      close();
    };
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [open, place, isInside, close]);

  if (cites.length === 0) return null;

  const resolved = cites.map((c, k) => ({
    ...c,
    source: sources[k],
    display: resolveDisplay(c.sourceId, displayMap),
  }));
  const first = resolved[0]!;
  const single = resolved.length === 1;
  const unresolved = resolved.every((r) => !r.source);
  const sameLabel = resolved.every((r) => r.label === first.label) ? first.label : undefined;

  // The card shows each sentence once, its check once, then the sources behind it. One cite is one sentence; a run
  // of adjacent cites can carry more than one, so sources are grouped by the sentence and verdict they came with.
  const sections: { claim?: string; label?: MoeCitationLabel; items: typeof resolved }[] = [];
  for (const r of resolved) {
    const same = sections.find((s) => s.claim === r.claim && s.label === r.label);
    if (same) same.items.push(r);
    else sections.push({ claim: r.claim, label: r.label, items: [r] });
  }

  const numbers = resolved.map((r) => r.display);
  const listed =
    numbers.length === 1
      ? numbers[0]
      : `${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;
  const provenance = single && first.label ? CITATION_LABEL_PHRASE[first.label] : null;
  const base = first.claim
    ? `Citation for "${first.claim}": ${single ? "source" : "sources"} ${listed}`
    : `Citation: ${single ? "source" : "sources"} ${listed}`;
  const ariaLabel = provenance ? `${base}. ${provenance}` : base;

  const openSource = async (item: (typeof resolved)[number]) => {
    if (item.source) {
      await openSourceInPane(item.source.url, {
        ...(item.passage?.page ? { page: item.passage.page } : {}),
        ...(item.passage?.excerpt ? { excerpt: item.passage.excerpt } : {}),
      });
    } else {
      // No resolvable source — give visible feedback instead of a dead click.
      toast.error("That source isn't available to open.");
    }
    onClick?.([item.sourceId]);
  };

  const onChipClick = () => {
    if (single) void openSource(first);
    else if (pinned && open) close();
    else {
      setDismissed(false);
      setPinned(true);
    }
  };

  // Keys pressed in the card reach here too: React events bubble out of a portal to the component that made it.
  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      chipRef.current?.focus();
      close();
    }
  };

  const tone = unresolved
    ? "cursor-help text-ink-light underline decoration-dotted"
    : sameLabel === "inferred"
      ? "cursor-pointer text-ink-medium hover:text-ink-dark"
      : "cursor-pointer text-accent-amber-dark hover:text-ink-dark";

  const float = placement?.kind === "float" ? placement : null;
  const sheet = placement?.kind === "sheet";
  const cardStyle: CSSProperties | undefined = sheet
    ? undefined
    : {
        top: float?.top ?? 0,
        left: float?.left ?? 0,
        width: float?.width ?? CARD_MAX_WIDTH,
        maxHeight: float?.maxHeight,
        // Hidden until placed, and while the chip is scrolled out of the panel.
        visibility: float && !float.hidden ? "visible" : "hidden",
      };

  return (
    <>
      {CITATION_WORD_JOINER}
      {/* The mouse and focus handlers here also hear the card: React treats a portal's content as this span's
          child, so moving between the chip and the card is not a leave. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- hover/focus container for the card */}
      <span
        ref={wrapRef}
        className="inline-block align-baseline"
        onMouseEnter={() => {
          // A fresh arrival reopens a dismissed card; a trip between chip and card (timer pending) does not.
          if (!leaveTimer.current && !hovered) setDismissed(false);
          if (leaveTimer.current) clearTimeout(leaveTimer.current);
          leaveTimer.current = null;
          setHovered(true);
        }}
        onMouseLeave={() => {
          if (leaveTimer.current) clearTimeout(leaveTimer.current);
          leaveTimer.current = setTimeout(() => {
            leaveTimer.current = null;
            setHovered(false);
          }, LEAVE_DELAY_MS);
        }}
        onFocus={(e) => {
          if (!isInside(e.relatedTarget)) setDismissed(false);
          setFocused(true);
        }}
        onBlur={(e) => {
          if (!isInside(e.relatedTarget)) {
            setFocused(false);
            setPinned(false);
          }
        }}
        onKeyDown={onKeyDown}
      >
        <button
          ref={chipRef}
          type="button"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={open ? cardId : undefined}
          title={unresolved ? `${ariaLabel} — source not available` : undefined}
          onClick={onChipClick}
          data-testid="citation-marker"
          data-source-ids={cites.map((c) => c.sourceId).join(",")}
          data-citation-count={cites.length}
          data-citation-label={sameLabel}
          data-citation-unresolved={unresolved ? "true" : undefined}
          className={`mx-[1px] rounded-sm px-[1px] align-super font-mono text-[10px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 ${tone}`}
        >
          [{first.display}
          {single ? "" : ` +${resolved.length - 1}`}]
        </button>
        {open
          ? createPortal(
              <div
                ref={cardRef}
                id={cardId}
                role="group"
                aria-label={single ? "Source" : `${resolved.length} sources`}
                // Focusable so a click on the card's text keeps focus (and a pin) with the card.
                tabIndex={-1}
                data-testid="citation-card"
                data-citation-placement={placement?.kind}
                style={cardStyle}
                className={`fixed z-50 overflow-y-auto overscroll-contain border border-paper-parchment bg-paper-white text-left font-sans text-[12px] font-normal leading-snug text-ink-medium shadow-elevation-2 focus:outline-none ${
                  sheet
                    ? "inset-x-0 bottom-0 max-h-[60vh] rounded-t-lg px-4 pb-4 pt-3"
                    : "rounded-md p-2.5"
                }`}
              >
                {sections.map((sec, si) => (
                  <div key={si} data-testid="citation-card-section">
                    {si > 0 ? <div aria-hidden className="my-2 h-px bg-paper-parchment" /> : null}
                    {sec.claim ? (
                      <p data-testid="citation-card-claim" className="text-ink-dark">
                        &ldquo;{sec.claim}&rdquo;
                      </p>
                    ) : null}
                    {sec.label ? (
                      <p
                        data-testid="citation-card-check"
                        data-citation-label={sec.label}
                        className="mt-1 text-[11.5px] text-ink-light"
                      >
                        {sec.items.length === 1
                          ? CHECK_WORDS[sec.label]
                          : GROUP_CHECK_WORDS[sec.label](sec.items.length)}
                      </p>
                    ) : null}
                    {sec.items.map((r) => {
                      // The passage THIS citation points at; the source's first passage only when it names none.
                      const excerpt = plainExcerpt(r.passage?.excerpt ?? r.source?.excerpt ?? "");
                      return (
                        <div key={r.sourceId} data-testid="citation-card-item" className="mt-2">
                          <div
                            data-testid="citation-card-byline"
                            className="text-[11px] text-ink-light"
                          >
                            [{r.display}]{" "}
                            {r.source ? sourceByline(r.source) : "Source not available"}
                            {r.passage?.page ? ` · page ${r.passage.page}` : ""}
                          </div>
                          {r.source ? (
                            <div
                              data-testid="citation-card-title"
                              className="mt-0.5 font-medium text-ink-dark"
                            >
                              {decodeHtmlEntities(r.source.title)}
                            </div>
                          ) : null}
                          {excerpt ? (
                            <blockquote
                              data-testid="citation-card-excerpt"
                              className="mt-1 border-l-2 border-paper-parchment pl-2 text-ink-medium"
                            >
                              {excerpt}
                            </blockquote>
                          ) : null}
                          {r.source ? (
                            <button
                              type="button"
                              data-testid="citation-card-open"
                              onClick={() => void openSource(r)}
                              className="mt-1 rounded-sm text-[12px] text-accent-amber-dark underline underline-offset-2 hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
                            >
                              Open
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>,
              document.body
            )
          : null}
      </span>
    </>
  );
}

/** One citation segment as a chip: its ids share its claim and verdict. */
export function CitationMarker({
  sourceIds,
  claim,
  displayMap,
  onClick,
  label,
}: CitationMarkerProps) {
  if (sourceIds.length === 0) return null;
  return (
    <CitationGroup
      items={sourceIds.map((sourceId) => ({ sourceId, claim, label }))}
      displayMap={displayMap}
      onClick={onClick}
    />
  );
}
