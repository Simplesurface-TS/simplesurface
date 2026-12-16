"use client";

/**
 * Reply to passages of Moe's answers (PRD f-ch14). Selecting words inside an answer shows a "Reply" chip (the shared
 * selection toolbar); pressing it opens a small comment box at the highlight (Enter adds, Esc cancels, the comment is
 * optional). Adding puts one card in the message box: the quoted words, the comment, and an ×. The words stay marked
 * on the answer while the card waits. The box holds any number of cards, from any answers. They are sent beside the
 * message as `quotes` (never inside its text), stored on the analyst's message as `quote` segments, and shown as the
 * same cards on the sent message, live and after a reload.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { FileText, Reply, X } from "lucide-react";
import {
  MOE_QUOTE_MAX_CHARS,
  MOE_QUOTES_TOTAL_CHARS,
  capQuotes,
  cutQuote,
  cutQuoteComment,
  moeQuotePlaceSchema,
  type MoeQuotePlace,
} from "@simplesurface/shared";
import { slidePlaceLabel } from "@/components/simpleslides/slide-place";
import {
  SelectionActionButton,
  SelectionActionToolbar,
} from "@/components/ui/selection-action-toolbar";

/**
 * A passage the analyst replied to: its words and the answer it came from, or, for a passage selected in a file open
 * in the editor ("Ask Moe" in the DOCX editor), the file and the paragraphs it sits in. `comment` is what they wrote
 * about it in the box at the highlight.
 */
export type QuotedPassage = {
  text: string;
  messageId?: string;
  place?: MoeQuotePlace;
  comment?: string;
};

/** Where a passage sits in the answer it was selected in, so its mark can be drawn again after a re-render. */
export type PassageMark = {
  messageId?: string;
  /** The answer's place among the chat's answers, when it has no id yet. */
  answerIndex: number;
  /** Character offsets of the passage in the answer's text. */
  start: number;
  end: number;
};

/** A card in the message box, with a key of its own so one can be removed. */
export type ComposerQuote = QuotedPassage & {
  key: string;
  /** The words were longer than MOE_QUOTE_MAX_CHARS and were cut. */
  cut?: boolean;
  mark?: PassageMark;
  /** The chat the mark was made in: drawn only while that chat is open. */
  markRunId?: string | null;
};

/** The quote segments of a stored message, taken out before the rest is read as text and citations. */
export function splitQuoteSegments(segments: unknown): {
  rest: unknown[];
  quotes: QuotedPassage[];
} {
  const all = Array.isArray(segments) ? (segments as unknown[]) : [];
  const quotes: QuotedPassage[] = [];
  const rest = all.filter((s) => {
    const seg = s as {
      type?: unknown;
      text?: unknown;
      messageId?: unknown;
      place?: unknown;
      comment?: unknown;
    } | null;
    if (seg?.type !== "quote") return true;
    const place = seg.place ? moeQuotePlaceSchema.safeParse(seg.place) : null;
    if (typeof seg.text === "string" && seg.text.trim())
      quotes.push({
        text: seg.text,
        ...(typeof seg.messageId === "string" ? { messageId: seg.messageId } : {}),
        ...(place?.success ? { place: place.data } : {}),
        ...(typeof seg.comment === "string" && seg.comment.trim()
          ? { comment: seg.comment.trim() }
          : {}),
      });
    return false;
  });
  return { rest, quotes };
}

/**
 * The cards as they will be sent and stored: within MOE_QUOTES_TOTAL_CHARS of quoted text, the same cut the server
 * makes (shared capQuotes). Each card's note says when its words were cut or left out.
 */
export function quotesAsSent(quotes: ComposerQuote[]): {
  sent: QuotedPassage[];
  notes: (string | null)[];
} {
  const capped = capQuotes(quotes);
  const sent = capped.map(({ text, messageId, place, comment }) => ({
    text,
    ...(messageId ? { messageId } : {}),
    ...(place ? { place } : {}),
    ...(comment ? { comment } : {}),
  }));
  const total = MOE_QUOTES_TOTAL_CHARS.toLocaleString("en-US");
  const notes = quotes.map((q, i) => {
    if (i >= capped.length)
      return `Left out: the quoted words in this message are over ${total} characters.`;
    if (capped[i]!.text !== q.text)
      return `Cut: the quoted words in this message are over ${total} characters.`;
    if (q.cut) return `Cut to the first ${MOE_QUOTE_MAX_CHARS.toLocaleString("en-US")} characters.`;
    return null;
  });
  return { sent, notes };
}

/**
 * One card: a left rule, the passage (three lines, then "More"), the analyst's comment under it, a small label
 * ("Reply", or the file it was selected in), a note when the words were cut, and × when removable.
 */
function QuoteCard({
  text,
  comment,
  fileName,
  note,
  onRemove,
  lines = 3,
  testId = "moe-quote-card",
  removeLabel = "Remove this quote",
}: {
  text: string;
  comment?: string;
  fileName?: string;
  note?: string | null;
  onRemove?: () => void;
  /** Lines of the passage shown before "More". */
  lines?: 1 | 3;
  testId?: string;
  removeLabel?: string;
}) {
  const textRef = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || open) return;
    setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <div
      data-testid={testId}
      className="relative flex min-w-0 max-w-full flex-1 basis-[180px] gap-2 rounded-md border border-paper-parchment bg-paper-white/80 py-1.5 pl-2 pr-6 text-[12px] text-ink-medium sm:max-w-[280px]"
    >
      <span aria-hidden className="w-[2px] flex-shrink-0 rounded-full bg-accent-amber/60" />
      <div className="min-w-0">
        <div className="mb-0.5 flex min-w-0 items-center gap-1 text-[10.5px] font-medium text-ink-light">
          {fileName ? (
            <>
              <FileText size={10} aria-hidden className="flex-shrink-0" />
              <span data-testid="moe-quote-file" className="truncate">
                {fileName}
              </span>
            </>
          ) : (
            <>
              <Reply size={10} aria-hidden />
              Reply
            </>
          )}
        </div>
        <p
          ref={textRef}
          data-testid="moe-quote-text"
          className={`whitespace-pre-wrap break-words ${open ? "" : lines === 1 ? "line-clamp-1" : "line-clamp-3"}`}
        >
          {text}
        </p>
        {clamped || open ? (
          <button
            type="button"
            data-testid="moe-quote-expand"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="mt-0.5 text-[11px] text-ink-light underline-offset-2 hover:text-ink-dark hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
          >
            {open ? "Less" : "More"}
          </button>
        ) : null}
        {comment ? (
          <p
            data-testid="moe-quote-comment"
            className="mt-1 whitespace-pre-wrap break-words text-ink-dark"
          >
            {comment}
          </p>
        ) : null}
        {note ? (
          <p data-testid="moe-quote-note" className="mt-1 text-[10.5px] text-ink-light">
            {note}
          </p>
        ) : null}
      </div>
      {onRemove ? (
        <button
          type="button"
          data-testid="moe-quote-remove"
          aria-label={removeLabel}
          title="Remove"
          onClick={onRemove}
          className="absolute right-1 top-1 rounded p-0.5 text-ink-light hover:bg-paper-sand hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
        >
          <X size={11} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/**
 * The cards in a row that wraps, and scrolls inside itself when there are many: never wider than the box it sits in,
 * at any width.
 */
export function QuoteCards({
  quotes,
  onRemove,
  notes,
  testId,
}: {
  quotes: (QuotedPassage & { key?: string })[];
  /** The message box's cards are removable; a sent message's are not. */
  onRemove?: (index: number) => void;
  /** A note per card (the words were cut or left out), by index. */
  notes?: (string | null)[];
  testId: string;
}) {
  if (!quotes.length) return null;
  return (
    <div
      data-testid={testId}
      className="flex max-h-[40vh] min-w-0 max-w-full flex-wrap gap-1.5 overflow-y-auto overflow-x-hidden"
    >
      {quotes.map((q, i) => (
        <QuoteCard
          key={q.key ?? `${i}-${q.text.slice(0, 24)}`}
          text={q.text}
          {...(q.comment ? { comment: q.comment } : {})}
          {...(q.place ? { fileName: slidePlaceLabel(q.place) } : {})}
          {...(notes?.[i] ? { note: notes[i] } : {})}
          {...(onRemove ? { onRemove: () => onRemove(i) } : {})}
        />
      ))}
    </div>
  );
}

/**
 * Point Moe at a passage: the words selected in the open simpledoc, which go with the next message. The same card,
 * quieter (one line, "Selected in …"); × drops it. On the sent message it is an ordinary card (the file's name).
 */
export function SelectedPassageChip({
  name,
  text,
  onRemove,
}: {
  name: string;
  text: string;
  onRemove: () => void;
}) {
  return (
    <div className="flex min-w-0 max-w-full">
      <QuoteCard
        text={`“${text}”`}
        fileName={`Selected in ${name}`}
        lines={1}
        testId="moe-selection-chip"
        removeLabel="Don't send the selection"
        onRemove={onRemove}
      />
    </div>
  );
}

/* ───────────────────── Marks: the words of a pending card stay marked on the answer ───────────────────── */

const ANSWER = '[data-testid="moe-answer"]';

/** Characters of `root`'s text before (node, offset). */
function offsetIn(root: Node, node: Node, offset: number): number {
  const r = document.createRange();
  r.selectNodeContents(root);
  r.setEnd(node, offset);
  return r.toString().length;
}

/** The text node and offset at character `at` of `root`'s text. */
function pointAt(root: Node, at: number, end: boolean): { node: Node; offset: number } | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = at;
  let last: Text | null = null;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const len = n.data.length;
    // An end that falls exactly on a node's end stays in that node; a start there moves to the next one.
    if (left < len || (end && left === len)) return { node: n, offset: left };
    left -= len;
    last = n;
  }
  return last && left === 0 ? { node: last, offset: last.data.length } : null;
}

/** The answers in the chat, in order. */
function answersIn(container: HTMLElement): Element[] {
  return Array.from(container.querySelectorAll(ANSWER));
}

/** Where a selection's range sits in its answer, to mark it again later. */
export function markOf(container: HTMLElement, range: Range): PassageMark | null {
  const elementOf = (n: Node | null) =>
    n ? (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement) : null;
  const answer = elementOf(range.commonAncestorContainer)?.closest(ANSWER);
  if (!answer || !container.contains(answer)) return null;
  const messageId =
    answer.closest("[data-message-id]")?.getAttribute("data-message-id") ?? undefined;
  return {
    ...(messageId ? { messageId } : {}),
    answerIndex: answersIn(container).indexOf(answer),
    start: offsetIn(answer, range.startContainer, range.startOffset),
    end: offsetIn(answer, range.endContainer, range.endOffset),
  };
}

/** The ranges of these marks in the chat as it is now; a mark whose answer or words are gone is skipped. */
export function passageRanges(container: HTMLElement, marks: PassageMark[]): Range[] {
  const answers = answersIn(container);
  return marks.flatMap((m) => {
    const byId = m.messageId
      ? (Array.from(container.querySelectorAll("[data-message-id]"))
          .find((el) => el.getAttribute("data-message-id") === m.messageId)
          ?.querySelector(ANSWER) ?? null)
      : null;
    const answer = byId ?? (m.messageId ? null : answers[m.answerIndex]);
    if (!answer || m.end <= m.start) return [];
    const a = pointAt(answer, m.start, false);
    const b = pointAt(answer, m.end, true);
    if (!a || !b) return [];
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
    return [r];
  });
}

const HIGHLIGHT = "moe-reply-passage";
type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

/**
 * Marks these passages on the answers (the CSS Custom Highlight API: no change to the answers' DOM). Drawn again
 * whenever `version` changes (the chat re-rendered); nothing where the browser lacks the API.
 */
export function usePassageMarks(
  containerRef: RefObject<HTMLElement | null>,
  marks: PassageMark[],
  version: unknown
) {
  useEffect(() => {
    const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)
      ?.highlights;
    const Ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
    const container = containerRef.current;
    if (!registry || !Ctor || !container) return;
    const ranges = passageRanges(container, marks);
    if (ranges.length) registry.set(HIGHLIGHT, new Ctor(...ranges));
    else registry.delete(HIGHLIGHT);
    return () => registry.delete(HIGHLIGHT);
  }, [containerRef, marks, version]);
}

/* ───────────────────── The Reply chip and the comment box at the highlight ───────────────────── */

/** The selection inside one of Moe's answers, if there is one: its words, its range, and where to show the chip. */
function answerSelection(container: HTMLElement | null): {
  text: string;
  range: Range;
  x: number;
  y: number;
} | null {
  const selection = typeof window !== "undefined" ? window.getSelection() : null;
  if (!container || !selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const elementOf = (n: Node | null) =>
    n ? (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement) : null;
  const answer = elementOf(range.commonAncestorContainer)?.closest(ANSWER);
  if (!answer || !container.contains(answer)) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const rect = range.getBoundingClientRect();
  return {
    text,
    range: range.cloneRange(),
    x: rect.left + rect.width / 2,
    y: Math.max(rect.top - 8, 8),
  };
}

/** The gutter the comment box keeps from the window's edges. */
const EDGE = 16;
const BOX_WIDTH = 320;

/**
 * Where the comment box goes: under the selection, centred on it and kept inside the window; above it only when there
 * is no room under it and there is room above.
 */
export function commentBoxPlace(
  anchor: { left: number; top: number; bottom: number; width: number },
  box: { width: number; height: number },
  view: { width: number; height: number }
): { left: number; top: number } {
  const width = Math.min(box.width, view.width - EDGE * 2);
  const left = Math.min(
    Math.max(anchor.left + anchor.width / 2 - width / 2, EDGE),
    Math.max(view.width - EDGE - width, EDGE)
  );
  const below = anchor.bottom + 8;
  const above = anchor.top - 8 - box.height;
  const top =
    below + box.height <= view.height - EDGE
      ? below
      : above >= EDGE
        ? above
        : Math.max(EDGE, Math.min(below, view.height - EDGE - box.height));
  return { left, top };
}

type PendingReply = { text: string; cut: boolean; range: Range; mark: PassageMark | null };

/** The small box at the highlight: an optional comment, Enter adds, Esc cancels. */
function ReplyCommentBox({
  pending,
  onAdd,
  onCancel,
}: {
  pending: PendingReply;
  onAdd: (comment: string) => void;
  onCancel: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [comment, setComment] = useState("");
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  const measure = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    const r = pending.range.getBoundingClientRect();
    const view = window.visualViewport
      ? { width: window.visualViewport.width, height: window.visualViewport.height }
      : { width: window.innerWidth, height: window.innerHeight };
    setPlace(
      commentBoxPlace(
        { left: r.left, top: r.top, bottom: r.bottom, width: r.width },
        { width: box.offsetWidth || BOX_WIDTH, height: box.offsetHeight || 120 },
        view
      )
    );
  }, [pending.range]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);
  // The comment takes the focus once the box is placed (a browser refuses focus inside a hidden box).
  const placed = place !== null;
  useEffect(() => {
    if (placed) inputRef.current?.focus({ preventScroll: true });
  }, [placed]);
  // The box follows the highlight when the chat scrolls or the window changes size (a phone's keyboard opening).
  useEffect(() => {
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [measure]);

  // Esc anywhere in the box (the comment, Add, Cancel) closes it. The panel reads Esc as "stop Moe" or "close":
  // this one only closes the box.
  const onBoxKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      onAdd(comment);
    }
  };

  return (
    // A dialog with Esc to close is the standard ARIA pattern (as the Moe panel itself).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={boxRef}
      role="dialog"
      aria-label="Comment on this passage"
      data-testid="moe-reply-comment-box"
      onKeyDown={onBoxKeyDown}
      className="fixed z-40 flex flex-col gap-1.5 rounded-lg border border-paper-parchment bg-paper-white p-2 shadow-elevation-2"
      style={{
        width: `min(${BOX_WIDTH}px, calc(100vw - ${EDGE * 2}px))`,
        left: place?.left ?? EDGE,
        top: place?.top ?? EDGE,
        // Measured before it shows: transparent, not hidden, so the comment can take the focus.
        opacity: place ? 1 : 0,
      }}
    >
      <p className="line-clamp-2 border-l-2 border-accent-amber/60 pl-1.5 text-[11.5px] text-ink-medium">
        {pending.text}
      </p>
      <textarea
        ref={inputRef}
        data-testid="moe-reply-comment-input"
        aria-label="Your comment (optional)"
        placeholder="Add a comment (optional)"
        rows={2}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        onKeyDown={onKeyDown}
        className="w-full resize-none rounded-md border border-paper-parchment bg-paper-cream px-2 py-1 text-[12.5px] text-ink-dark placeholder:text-ink-light focus:border-accent-amber focus:outline-none"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] text-ink-light">Enter to add · Esc to cancel</span>
        <div className="flex gap-1">
          <button
            type="button"
            data-testid="moe-reply-comment-cancel"
            onClick={onCancel}
            className="rounded-md px-2 py-1 text-[11.5px] text-ink-medium hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="moe-reply-comment-add"
            onClick={() => onAdd(comment)}
            className="rounded-md bg-accent-amber px-2 py-1 text-[11.5px] text-on-accent hover:bg-accent-amber-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
          >
            Add
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The "Reply" chip over a selection inside one of Moe's answers (one answer; a selection across two shows nothing),
 * and the comment box it opens at the highlight. Tab from a keyboard selection moves to the chip. Hidden while
 * `disabled` (Moe is answering). `onPending` reports the passage the box is open on, to mark it.
 */
export function ReplySelectionChip({
  containerRef,
  disabled,
  onReply,
  onPending,
  onDone,
}: {
  containerRef: RefObject<HTMLElement | null>;
  disabled: boolean;
  onReply: (quote: QuotedPassage & { cut?: boolean; mark?: PassageMark }) => void;
  onPending?: (mark: PassageMark | null) => void;
  /** The box closed (added or cancelled): the message box takes the focus. */
  onDone?: () => void;
}) {
  const [shown, setShown] = useState<ReturnType<typeof answerSelection>>(null);
  const [pending, setPending] = useState<PendingReply | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const read = useCallback(() => setShown(answerSelection(containerRef.current)), [containerRef]);
  useEffect(() => {
    document.addEventListener("selectionchange", read);
    return () => document.removeEventListener("selectionchange", read);
  }, [read]);

  // Keyboard: with words selected in an answer and the focus outside a field, Tab goes to the chip.
  const chipUp = !!shown && !disabled && !pending;
  useEffect(() => {
    if (!chipUp) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (toolbarRef.current?.contains(active)) return;
      const button = toolbarRef.current?.querySelector("button");
      if (!button) return;
      e.preventDefault();
      button.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [chipUp]);

  const close = useCallback(() => {
    setPending(null);
    onPending?.(null);
    onDone?.();
  }, [onPending, onDone]);

  const open = () => {
    if (!shown) return;
    const container = containerRef.current;
    const mark = container ? markOf(container, shown.range) : null;
    const text = cutQuote(shown.text);
    // The words, range and place are taken now: focusing the box clears the selection.
    setPending({ text, cut: text !== shown.text.trim(), range: shown.range, mark });
    onPending?.(mark);
    window.getSelection()?.removeAllRanges();
    setShown(null);
  };

  return (
    <>
      {chipUp && shown ? (
        <SelectionActionToolbar
          testId="moe-reply-chip"
          ariaLabel="Reply to this passage"
          toolbarRef={toolbarRef}
          style={{ left: shown.x, top: shown.y, transform: "translate(-50%, -100%)" }}
        >
          <SelectionActionButton icon={<Reply size={12} />} label="Reply" onClick={open} />
        </SelectionActionToolbar>
      ) : null}
      {pending ? (
        <ReplyCommentBox
          pending={pending}
          onCancel={close}
          onAdd={(comment) => {
            const messageId = pending.mark?.messageId;
            const c = cutQuoteComment(comment);
            onReply({
              text: pending.text,
              ...(messageId ? { messageId } : {}),
              ...(c ? { comment: c } : {}),
              ...(pending.cut ? { cut: true } : {}),
              ...(pending.mark ? { mark: pending.mark } : {}),
            });
            close();
          }}
        />
      ) : null}
    </>
  );
}
