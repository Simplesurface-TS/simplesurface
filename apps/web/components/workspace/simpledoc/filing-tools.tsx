"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { toast } from "@simplesurface/ui";
import { apiUndoFiling, getFiling, type FilingDetail } from "@/lib/api-filing";
import { announceFilingUndone } from "@/components/moe/filing/show-filing";
import { openSourceInPane } from "@/components/citation/open-source";
import { clearFilingAt, filingBlockAtSelection, filingBlocks, removeBlockAt } from "./filing-marks";
import { hoverBarTop } from "./hover-bar";

/**
 * Smart update (filing): what the analyst can do with a block Moe filed. Hovering it, or putting the caret in it,
 * shows Keep, Remove and Sources just above its top-right corner. Plain text on a thin line, no loud buttons.
 * Sources opens a small popover: "From your chat answer at 10:42 · 21 sources", then the first five, one per line, and
 * "and N more".
 *
 * One bar, on one block at a time, and it stays put: it is placed before the first paint (no jump from the corner),
 * it stays on its block while the pointer travels to it, while the Sources popover is open and while focus is in it,
 * and it goes when the pointer has left the block for good. Remove takes the block out; when it was the last block of
 * its filing, the filing is taken back as the chat's Undo takes it back, so the report is as it was before (a part
 * the filing filled gets its "To come" back, the sources it added go).
 *
 * Render inside a `position: relative` wrapper around the editor; the overlay fills it and passes clicks through.
 */

/** A block Moe edited in place (edit_simpledoc) carries the edit's id: its hover says so and offers Undo, not Remove. */
const isEditId = (id: string) => id.startsWith("edit-");

/** The hover's words on an edit, until the bench's arrive (GET /moe/file/:id `hover`). */
const EDIT_WORDS = { label: "Edited by Moe", keep: "Keep", undo: "Undo" };
const editWordsCache = new Map<string, typeof EDIT_WORDS>();

/** The bench's words for the hover on an edit, fetched once per edit; the defaults meanwhile and on a failed fetch. */
function useEditWords(filingId: string): typeof EDIT_WORDS {
  const edit = isEditId(filingId);
  const [words, setWords] = useState(() => editWordsCache.get(filingId) ?? EDIT_WORDS);
  useEffect(() => {
    if (!edit) return;
    const hit = editWordsCache.get(filingId);
    if (hit) {
      setWords(hit);
      return;
    }
    let live = true;
    getFiling(filingId).then(
      (d) => {
        const w = d.hover ?? EDIT_WORDS;
        editWordsCache.set(filingId, w);
        if (live) setWords(w);
      },
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [filingId, edit]);
  return words;
}

/** How long the bar waits, after the pointer leaves its block, before it goes (long enough to reach it). */
const HIDE_DELAY_MS = 350;
/** The bar's height above its block, and the invisible bridge between the two. */
const BAR_OFFSET_PX = 26;

type SourcesState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; detail: FilingDetail };

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The marked top-level block under `target`, as its position, or -1. */
function markedPosAt(editor: Editor, target: EventTarget | null): number {
  const view = editor.view;
  let el = target instanceof Node ? target : null;
  while (el && el.parentNode !== view.dom) el = el.parentNode;
  if (!el) return -1;
  const hit = filingBlocks(editor.state.doc).find((b) => view.nodeDOM(b.pos) === el);
  return hit ? hit.pos : -1;
}

/** The block the bar last sat on: where it was, which filing, and the start of its words (to find it again). */
interface Anchor {
  pos: number;
  filingId: string;
  text: string;
}

function anchorAt(editor: Editor, pos: number): Anchor | null {
  const node = pos >= 0 ? editor.state.doc.nodeAt(pos) : null;
  const id = node && typeof node.attrs.moeFiling === "string" ? node.attrs.moeFiling : "";
  return node && id ? { pos, filingId: id, text: node.textContent.slice(0, 60) } : null;
}

/** Where an anchor's block is now (the document may have moved under it), or -1 when it is gone. */
function anchorPos(editor: Editor, a: Anchor | null): number {
  if (!a) return -1;
  const same = (b: { pos: number; node: { textContent: string }; filingId: string }) =>
    b.filingId === a.filingId && b.node.textContent.slice(0, 60) === a.text;
  const blocks = filingBlocks(editor.state.doc);
  const here = blocks.find((b) => b.pos === a.pos);
  if (here && same(here)) return here.pos;
  return blocks.find(same)?.pos ?? -1;
}

export function FilingTools({ editor }: { editor: Editor }) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchor = useRef<Anchor | null>(null);
  const [hoverPos, setHoverPos] = useState(-1);
  const [held, setHeld] = useState(false);
  const [sources, setSources] = useState<SourcesState | null>(null);
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);
  /** Whether the bar is on a block now (set each render). */
  const showing = useRef(false);

  const selPos = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e.view.hasFocus() ? (filingBlockAtSelection(e.state)?.pos ?? -1) : -1,
  });
  // Re-draw when the document changes under the bar, so it follows its block. Only while it shows: with no bar there
  // is nothing to move, and a re-draw (and the layout it measures) on every key slowed typing in a long simpledoc.
  useEditorState({
    editor,
    selector: ({ editor: e }) => (showing.current ? e.state.doc : null),
    equalityFn: Object.is,
  });

  const cancelHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = null;
  }, []);
  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimer.current = setTimeout(() => setHoverPos(-1), HIDE_DELAY_MS);
  }, [cancelHide]);

  useEffect(() => {
    const dom = editor.view.dom;
    const onOver = (e: MouseEvent) => {
      const pos = markedPosAt(editor, e.target);
      if (pos >= 0) {
        cancelHide();
        setHoverPos(pos);
      } else {
        // Off the marked block, onto the rest of the page: the bar goes after a moment unless the pointer is on its way to it.
        scheduleHide();
      }
    };
    dom.addEventListener("mouseover", onOver);
    dom.addEventListener("mouseleave", scheduleHide);
    return () => {
      dom.removeEventListener("mouseover", onOver);
      dom.removeEventListener("mouseleave", scheduleHide);
      cancelHide();
    };
  }, [editor, scheduleHide, cancelHide]);

  // Where the bar sits: the pointer's block, else the caret's, else (while the bar is held by the pointer on it, the
  // popover or focus in it) the block it last sat on, found again by what it holds if the document has moved.
  const live = hoverPos >= 0 ? hoverPos : selPos;
  if (live >= 0) anchor.current = anchorAt(editor, live) ?? anchor.current;
  const heldPos = held || sources ? anchorPos(editor, anchor.current) : -1;
  const wanted = live >= 0 ? live : heldPos;
  const node = wanted >= 0 ? editor.state.doc.nodeAt(wanted) : null;
  const filingId = node && typeof node.attrs.moeFiling === "string" ? node.attrs.moeFiling : "";
  const blockDom = filingId ? editor.view.nodeDOM(wanted) : null;
  showing.current = !!filingId;
  const edit = isEditId(filingId);
  const editWords = useEditWords(filingId);

  // The bar is placed before the first paint, so it never shows in the corner and then jumps. It measures on every
  // render (the page moves under it); setPlace bails out when the place is unchanged.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || !(blockDom instanceof HTMLElement)) return;
    const o = overlay.getBoundingClientRect();
    const r = blockDom.getBoundingClientRect();
    const next = {
      top: hoverBarTop(r.top - o.top, r.height),
      right: Math.max(0, o.right - r.right),
    };
    setPlace((prev) => (prev && prev.top === next.top && prev.right === next.right ? prev : next));
  });

  // The popover belongs to one filing; leaving it behind once the block is gone would show stale sources.
  useEffect(() => {
    if (!filingId) {
      setSources(null);
      setPlace(null);
    }
  }, [filingId]);

  // The popover closes on Escape (and Escape stops there) and on a press anywhere outside the bar and the popover.
  useEffect(() => {
    if (!sources) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setSources(null);
      editor.view.focus();
    };
    const onDown = (e: Event) => {
      const t = e.target;
      if (t instanceof Node && (toolsRef.current?.contains(t) || popoverRef.current?.contains(t)))
        return;
      setSources(null);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [sources, editor]);

  if (!filingId || !(blockDom instanceof HTMLElement)) return null;
  const pos = wanted;

  const openSources = () => {
    if (sources) {
      setSources(null);
      return;
    }
    setSources({ kind: "loading" });
    getFiling(filingId).then(
      (detail) => setSources({ kind: "ready", detail }),
      () => setSources({ kind: "error" })
    );
  };

  const keep = () => {
    clearFilingAt(editor, pos);
    setHoverPos(-1);
    setHeld(false);
    setSources(null);
    editor.view.focus();
  };

  // An edit's Undo puts back what Moe changed (all of that edit), checked against Moe's text: when the analyst has
  // changed it since, nothing is written and the reason says to use the version list.
  const undoEdit = () => {
    setHoverPos(-1);
    setHeld(false);
    setSources(null);
    apiUndoFiling(filingId).then(
      (r) => {
        if (r.ok) announceFilingUndone(r.filing);
        else toast(r.reason);
      },
      () => toast.error("Moe's edit could not be undone.")
    );
  };

  const remove = () => {
    // The last block of its filing: the filing is taken back as the chat's Undo takes it back.
    const lastOfFiling =
      filingBlocks(editor.state.doc).filter((b) => b.filingId === filingId).length === 1;
    removeBlockAt(editor, pos);
    setHoverPos(-1);
    setHeld(false);
    setSources(null);
    editor.view.focus();
    if (!lastOfFiling) {
      toast("Removed from the simpledoc", {
        action: { label: "Undo", onClick: () => void editor.commands.undo() },
      });
      return;
    }
    apiUndoFiling(filingId).then(
      (r) => {
        if (r.ok) announceFilingUndone(r.filing);
        else toast(r.reason);
      },
      () => toast.error("Removed, but the simpledoc could not be put fully back as it was.")
    );
  };

  return (
    <div
      ref={overlayRef}
      className="pointer-events-none absolute inset-0 z-10"
      data-testid="filing-tools-overlay"
    >
      <div
        ref={toolsRef}
        role="toolbar"
        aria-label="New material from Moe"
        data-testid="filing-tools"
        // Padding below the bar bridges the gap to its block, so the pointer can travel to it.
        className="pointer-events-auto absolute pb-1.5"
        style={{
          top: place?.top ?? 0,
          right: place?.right ?? 0,
          visibility: place ? "visible" : "hidden",
        }}
        onMouseEnter={() => {
          cancelHide();
          setHeld(true);
        }}
        onMouseLeave={() => {
          setHeld(false);
          scheduleHide();
        }}
        onFocus={() => setHeld(true)}
        onBlur={(e) => {
          if (!toolsRef.current?.contains(e.relatedTarget as Node | null)) setHeld(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setSources(null);
            editor.view.focus();
          }
        }}
      >
        <div
          data-testid="filing-tools-bar"
          className="flex items-center gap-3 rounded-md border border-paper-parchment bg-paper-white px-2 py-0.5 text-[11px] text-ink-medium shadow-sm"
        >
          {edit ? (
            <>
              <span data-testid="filing-tools-edit-label">{editWords.label}</span>
              <button type="button" onClick={keep} className="hover:text-ink-dark hover:underline">
                {editWords.keep}
              </button>
              <button
                type="button"
                data-testid="filing-tools-undo"
                onClick={undoEdit}
                className="hover:text-ink-dark hover:underline"
              >
                {editWords.undo}
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={keep} className="hover:text-ink-dark hover:underline">
                Keep
              </button>
              <button
                type="button"
                onClick={remove}
                className="hover:text-ink-dark hover:underline"
              >
                Remove
              </button>
              <button
                type="button"
                onClick={openSources}
                aria-expanded={!!sources}
                aria-haspopup="dialog"
                className="hover:text-ink-dark hover:underline"
              >
                Sources
              </button>
            </>
          )}
        </div>
      </div>
      {sources && place && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Where this came from"
          data-testid="filing-sources"
          className="pointer-events-auto absolute w-[320px] max-w-[calc(100vw-32px)] max-h-[60vh] overflow-y-auto rounded-md border border-paper-parchment bg-paper-white px-3 py-2 text-[12px] leading-snug text-ink-medium shadow-md"
          style={{ top: place.top + BAR_OFFSET_PX, right: place.right }}
        >
          <SourcesBody state={sources} />
        </div>
      )}
    </div>
  );
}

/** How many of the answer's sources the popover lists before "and N more". */
const SOURCES_SHOWN = 5;

function SourcesBody({ state }: { state: SourcesState }) {
  const [all, setAll] = useState(false);
  if (state.kind === "loading") return <span>Loading…</span>;
  if (state.kind === "error") return <span>Couldn&rsquo;t load where this came from.</span>;
  const { detail } = state;
  const cited = detail.sources.filter((s) => detail.sourceNs.includes(s.n));
  const at = timeOf(detail.answerAt);
  const shown = all ? cited : cited.slice(0, SOURCES_SHOWN);
  const more = cited.length - shown.length;
  return (
    <div>
      <p>
        From your chat answer{at ? ` at ${at}` : ""}
        {cited.length > 0 ? ` · ${cited.length} ${cited.length === 1 ? "source" : "sources"}` : ""}
      </p>
      {cited.length > 0 && (
        <ul className="mt-1.5 flex max-h-[40vh] flex-col gap-0.5 overflow-y-auto">
          {shown.map((s) => (
            <li key={s.n} className="min-w-0">
              {/* The same opener a citation chip uses, so the source opens in the reader. */}
              <button
                type="button"
                title={s.title}
                onClick={() => void openSourceInPane(s.url)}
                className="block w-full truncate text-left hover:text-ink-dark hover:underline"
              >
                [{s.n}] {s.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="mt-1 text-ink-light hover:text-ink-dark hover:underline"
        >
          and {more} more
        </button>
      )}
    </div>
  );
}
