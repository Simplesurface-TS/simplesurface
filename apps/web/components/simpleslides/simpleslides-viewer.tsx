"use client";

/**
 * A simpleslides deck opened from the documents list: a strip of its pages and the current page large, each in a frame
 * sandboxed with no permissions at all (slide-frame.tsx). Left and right arrow keys (and Up / Down, Home / End) move
 * between pages while the viewer has focus; the keys are the viewer's own, never the window's.
 *
 * Actions (24 Nov): the top bar has Present and the hero Open as PPTX (open-as-pptx.tsx: the deck converted into a
 * new .pptx file beside it, opened in the editor); Download PDF, Download PPTX and Share are the file's ⋯ menu in the
 * documents list; Versions sits on the bar under the deck, beside the slide count.
 *
 * Editing, phase 1 (PLAN.md 2.3–2.7), on by default (24 Nov: no Edit toggle):
 *   - Editing (a deck made since editing; anyone who can edit, holding the check-out when the workspace has two or more
 *     people: the first click into the deck takes it, never just opening it) shows the slide menu (Duplicate, Move up,
 *     Move down, Delete… in our own dialog) and drag
 *     to reorder, all code-only on the server; Add slide (the menu's "Add slide after", and one under the last page;
 *     with the words editor only, since a blank slide is there to be typed on); and (on since 28 Nov; handWordsOn below),
 *     the words typed by hand: on the slide, in an overlay laid over the sandboxed picture (slide-words.tsx, phase 1b),
 *     or as a list (hand-editor.tsx; the small "Edit as a list" link, and whenever the slide can't be measured). Each
 *     time editing starts, the words open on the slide (founder, 25 Nov). Words save as they are
 *     typed; the editing spell's version is cut when the deck is left (closed, its tab hidden), before Open as PPTX
 *     and a Preview, or after a while with no typing (the server's).
 *   - Hide a slide (3.5.12, the slide menu's Hide slide / Show slide): it stays in the strip, dimmed and marked; Present,
 *     the downloads and share links skip it (shared shownDeck). Style (3.5.12, in the header) draws the deck in another
 *     of the looks the API lists; its words and figures stay. Both are code-only changes, saved as a version each.
 *   - Move and resize (3.5.13, slide-arrange.tsx): a page's title and body blocks dragged and resized over the slide,
 *     snapping to the grid, the margins and the other parts; each placement a code-only change, a version.
 *   - Versions lists the deck's versions with Preview (read only, here) and Restore.
 *   - Someone else holding the deck: read only; the check-out bar above says who. A deck made before editing (v1) is
 *     read only, with the Bench's line.
 * The slide itself is never loosened: every frame stays `sandbox=""` (fallback (b) of PLAN.md 5.1, words.ts says why).
 */

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  Check,
  EyeOff,
  History,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Palette,
  Play,
  Plus,
  Undo2,
} from "lucide-react";
import {
  shownDeck,
  simpleDeckEditable,
  type SimpleDeck,
  type SimpleSlidesChangeReply,
  type SlideFigure,
} from "@simplesurface/shared";
import { Button } from "@simplesurface/ui";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  apiEndSpell,
  apiReadDeck,
  apiSlideBoxes,
  apiSlideFigures,
  apiSlideLooks,
  apiSlidesOp,
  apiVersionDeck,
  refusalOf,
  useSlidesLines,
} from "@/lib/api-simpleslides";
import { useMyCollab } from "@/lib/collab/people";
import { clockOf, leaseOf, useLeaseStore, useWorkspaceLeases } from "@/lib/collab/leases";
import { useCollab, useCollabEnabled } from "@/lib/collab/use-collab";
import { SlideFrame } from "./slide-frame";
import { LazyThumb } from "./lazy-thumb";
import type { HandEditorHandle } from "./hand-editor";
import { SlideWords, type WordsMode } from "./slide-words";
import { VersionsPanel } from "./versions-panel";
import { useUndo } from "./use-undo";
import { OpenAsPptx } from "./open-as-pptx";
import { PictureBar } from "./picture-bar";
import { SlideArrange } from "./slide-arrange";
import { PresentMode } from "./present-mode";
import { PageFigures, type FigureSource } from "./figure-spots";
import { useDocumentStore } from "@/lib/document-store";
import { DocHeaderActions } from "@/components/workspace/doc-header-actions";
import { readLooks, withLookListed, withWorkspaceLooks, type LookSummary } from "@/lib/looks";
import { apiWorkspaceLooks } from "@/lib/api-workspace-looks";
import { useReadLooks, withReadLooks } from "@/lib/read-looks-store";
import { LookGallery, LookSwatches } from "./look-gallery";
import { NUM_GAP, NUM_W, STRIP_PAD, slideWidth, stripThumbWidth, stripWidth } from "./layout";
import {
  askMoeAboutSlide,
  dropSlidePointer,
  pointedSlide,
  pointMoeAtSlide,
  type SlidePartAsk,
} from "./ask-moe";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useFileJobsStore } from "@/lib/file-jobs-store";

export interface SimpleSlidesViewerProps {
  fileId: string;
  fileName: string;
  workspaceId: string;
  /**
   * The deck's tab is open but not shown: no frame is mounted (the deck, its place and its edits stay), so many open
   * decks cost nothing until one is shown again (staging walk, 17 Nov: ~155 frames froze the page on every switch).
   */
  isHidden?: boolean;
}

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; deck: SimpleDeck; version: number };

/**
 * Whether words may be typed by hand (3.5.13, #1157): on (28 Nov, for the live walk). Typing is the overlay in the app's
 * own DOM over a frame that stays `sandbox=""` (slide-words.tsx), every save checked by the server (hand.ts), so it no
 * longer waits on the frame spike's switch (frame-edit.ts editFrameSpikeOn, which loosens a frame and stays off).
 * NEXT_PUBLIC_SIMPLESLIDES_HAND_WORDS=0 in the web build turns it off again, the one way back.
 */
const handWordsOn = (): boolean => process.env.NEXT_PUBLIC_SIMPLESLIDES_HAND_WORDS !== "0";

/** The size an element is laid out at, as it changes. */
function useSize(ref: React.RefObject<HTMLElement | null>, deps: unknown[]) {
  const [size, setSize] = useState({ w: 0, h: 0, inner: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize({ w: el.offsetWidth, h: el.clientHeight, inner: el.clientWidth });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-observe when the element appears
  }, deps);
  return size;
}

export function SimpleSlidesViewer({
  fileId,
  fileName,
  workspaceId,
  isHidden = false,
}: SimpleSlidesViewerProps) {
  const t = useSlidesLines();
  const [state, setState] = useState<Load>({ status: "loading" });
  const [at, setAt] = useState(0);
  const [maxSlides, setMaxSlides] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [saves, setSaves] = useState(0);
  const [preview, setPreview] = useState<{ n: number; deck: SimpleDeck } | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  // Where the open slide menu is drawn: fixed to the screen under its button, so the strip's edge never clips it.
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; n: number } | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [presenting, setPresenting] = useState(false);
  // Pictures may be placed by hand (the Bench's switch, as the deck's read says).
  const [picturesOn, setPicturesOn] = useState(false);
  // The deck's look (3.5.12): the looks the API lists, whether their menu is open, and the gallery behind "More styles…".
  const [listedLooks, setLooks] = useState<LookSummary[]>([]);
  // Looks S7: with the looks read from the workspace's templates since (in any picker: 27 Nov rewalk), once listed.
  const readHere = useReadLooks(workspaceId);
  const looks = useMemo(
    () => (listedLooks.length ? withReadLooks(listedLooks, readHere) : listedLooks),
    [listedLooks, readHere]
  );
  const [lookMenu, setLookMenu] = useState(false);
  const [lookGallery, setLookGallery] = useState(false);
  const lookToggle = useRef<HTMLButtonElement>(null);
  // Editing on the slide (phase 1b): the layer over the large slide, and whether words are typed there or in the list.
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [wordsMode, setWordsMode] = useState<WordsMode>("slide");
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLOListElement>(null);
  const hand = useRef<HandEditorHandle | null>(null);
  const versionRef = useRef(0);

  // Check-out: who may change the deck now.
  const collab = useCollab();
  const on = useCollabEnabled();
  const mine = useMyCollab(on);
  const leases = useWorkspaceLeases(mine.workspaceId, on && mine.team);
  const lease = leaseOf(leases, fileId);
  const held = !!lease && !!leases?.me && lease.holderId === leases.me;
  const store = useLeaseStore();

  /** The deck read again; `before` runs just before it is shown (the version read is what the next save sends). */
  const load = useCallback(
    (before?: (deck: SimpleDeck) => void) => {
      let live = true;
      apiReadDeck(fileId)
        .then((r) => {
          if (!live) return;
          if (!r) return setState({ status: "error" });
          before?.(r.deck);
          versionRef.current = r.version;
          setMaxSlides(r.max);
          setPicturesOn(r.pictures);
          setState({ status: "ready", deck: r.deck, version: r.version });
        })
        .catch(() => live && setState({ status: "error" }));
      return () => {
        live = false;
      };
    },
    [fileId]
  );
  useEffect(() => {
    setState({ status: "loading" });
    return load();
  }, [load]);
  // 3.5.11: the deck renamed (its tab, the files list, its file card, Moe): its cover was drawn again as a new
  // version, so it is read again, in place, once the server has the name (the row is no longer waiting on its save).
  // Words typed on a slide and not yet saved stay, and save at the renamed version (as after a polish, below).
  const listedTitle = useDocumentStore((s) => s.docsById[fileId]?.title);
  const listedWaiting = useDocumentStore((s) => !!s.docsById[fileId]?.isDirty);
  const namedAs = useRef(listedTitle);
  useEffect(() => {
    if (!listedTitle || listedWaiting || namedAs.current === listedTitle) return;
    const first = namedAs.current === undefined;
    namedAs.current = listedTitle;
    if (!first) load((deck) => hand.current?.rebase(deck));
  }, [listedTitle, listedWaiting, load]);
  // Deck latency PR 2: the job that made this deck polished it while it was open (file-jobs-store.ts `polished`). It is
  // read again in place: the words typed on a slide and not yet saved stay, and save at the polished version.
  const polished = useFileJobsStore((s) => s.polished[fileId] ?? 0);
  // The count last seen, by deck: a viewer that moves to another deck (no key) starts from that deck's count.
  const polishedSeen = useRef({ fileId, n: polished });
  useEffect(() => {
    const seen = polishedSeen.current;
    polishedSeen.current = { fileId, n: polished };
    if (seen.fileId !== fileId || seen.n === polished) return;
    return load((deck) => hand.current?.rebase(deck));
  }, [fileId, polished, load]);

  const ready = state.status === "ready";
  const deck = preview?.deck ?? (ready ? state.deck : null);
  const count = deck?.slides.length ?? 0;
  // The cover and the Sources slide code draws last (G1) stay where they are: no drag handle, no slide menu.
  const pinned = (k: number) => k === 0 || deck?.slides[k]?.end === "sources";
  // Add and Copy stop at the deck's ceiling (the API refuses past it with its own line).
  const atCeiling =
    maxSlides !== null &&
    deck !== null &&
    count - deck.slides.filter((s) => s.end === "sources").length + 1 > maxSlides;
  const lastPage = count - 1 - (deck?.slides.filter((s) => s.end === "sources").length ?? 0);
  const live = ready ? state.deck : null;
  // Click a figure to see the passage it comes from (3.5.14): the deck's figures, read again only when the figures its
  // pages show change (typing words never does), and each page's boxes as the server measured it.
  const figRefs = live
    ? [
        ...new Set(
          live.slides.flatMap((x) => [...x.html.matchAll(/data-fig="([^"]*)"/g)].map((m) => m[1]))
        ),
      ]
        .sort()
        .join(" ")
    : "";
  const [figures, setFigures] = useState<Record<string, SlideFigure> | null>(null);
  useEffect(() => {
    if (!ready) return;
    let on = true;
    apiSlideFigures(fileId)
      .then((r) => on && setFigures(r.figures ?? null))
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [fileId, ready, figRefs]);
  const pageBoxes = useCallback(
    (s: { id: string }) => apiSlideBoxes(fileId, s.id).then((r) => r.boxes),
    [fileId]
  );
  const figureSource = useMemo<FigureSource>(
    () => ({ figures, boxes: pageBoxes }),
    [figures, pageBoxes]
  );
  const editable = !!live && live.v === 2 && simpleDeckEditable(live) && mine.role !== "view";
  const someoneElse = mine.team && !!lease && !held;
  const canChange = editable && !preview && !someoneElse && (!mine.team || held);

  // A deck changed by someone else while I read it: read again when their check-out ends or changes hands.
  const holderKey = lease ? `${lease.holderId}:${lease.acquiredAt}` : "";
  const lastHolder = useRef(holderKey);
  useEffect(() => {
    if (lastHolder.current === holderKey) return;
    lastHolder.current = holderKey;
    if (!editing) load();
  }, [holderKey, editing, load]);
  // My check-out ended (checked in, released, ran out): editing ends with it.
  useEffect(() => {
    if (editing && mine.team && !held && leases) setEditing(false);
  }, [editing, mine.team, held, leases]);
  // Editing is on by default (24 Nov): whenever the deck may be changed now (alone, or holding its check-out), and
  // again after a Preview. In a team the check-out is taken by the first click into the deck (takeOnClick).
  useEffect(() => {
    if (canChange && !editing) setEditing(true);
  }, [canChange, editing]);
  // Each time editing starts, the words open on the slide (founder, 25 Nov); the list stays a choice within one spell.
  useEffect(() => {
    if (editing) setWordsMode("slide");
  }, [editing]);
  // The editing spell's version is cut when the deck is left: its tab hidden, or the viewer closed.
  const editingNow = useRef(false);
  useEffect(() => {
    editingNow.current = editing;
  }, [editing]);
  const endSpell = useCallback(async () => {
    await hand.current?.flush();
    if (!editingNow.current) return;
    await apiEndSpell(fileId).catch(() => undefined);
    setSaves((n) => n + 1);
  }, [fileId]);
  useEffect(() => {
    if (isHidden) void endSpell();
  }, [isHidden, endSpell]);
  useEffect(
    () => () => {
      if (editingNow.current) void apiEndSpell(fileId).catch(() => undefined);
    },
    [fileId]
  );

  // The looks are read once editing starts (the menu is an editor's), or for a deck made before editing, whose Style
  // button shows disabled with the reason when there is a choice it can't take.
  const v1 = live?.v === 1 && mine.role !== "view";
  useEffect(() => {
    if (!(editing || v1) || listedLooks.length) return;
    let live = true;
    // Looks S7: the workspace's own looks (its templates) are listed with the Bench's, as the switch takes them.
    void Promise.all([
      apiSlideLooks(),
      apiWorkspaceLooks(workspaceId).then(
        (r) => r.looks,
        () => []
      ),
    ]).then(([l, own]) => live && setLooks(withWorkspaceLooks(readLooks(l), own)));
    return () => {
      live = false;
    };
  }, [editing, v1, listedLooks.length, workspaceId]);

  // Sizes from the space the viewer has (layout.ts): the column, each thumbnail, the large slide.
  const rootSize = useSize(root, [ready, isHidden]);
  const stageSize = useSize(stage, [ready, editing, isHidden]);
  const colW = stripWidth(rootSize.w || 800);
  // From the column's width, never its measured inner width: a scrollbar coming and going must not resize the
  // thumbnails, or the strip loops (layout.ts, stripThumbWidth).
  const thumbW = stripThumbWidth(colW);
  // Not laid out (a test's DOM): a plain size. In a browser the stage is measured before the first paint.
  const bigW = stageSize.inner || stageSize.h ? slideWidth(stageSize.inner, stageSize.h) : 640;

  const go = useCallback((i: number) => setAt(() => Math.max(0, Math.min(count - 1, i))), [count]);
  useEffect(() => {
    strip.current
      ?.querySelector<HTMLElement>(`[data-page="${at}"]`)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [at]);

  /** A refusal in the analyst's words: the deck's line, or who holds it, or a plain one. */
  const refusalText = useCallback(
    (err: unknown) => {
      const r = refusalOf(err);
      if (r.line === "holder" || r.line === "check_out" || r.line === "can_view") {
        const l = (err as { body?: { lease?: { holderName: string; acquiredAt: string } } }).body
          ?.lease;
        const text =
          collab && l
            ? collab.t("holder", { name: l.holderName, time: clockOf(l.acquiredAt) })
            : (r.message ?? t("save_failed"));
        return { text, stale: false };
      }
      return { text: r.message ?? t("save_failed"), stale: r.line === "stale" };
    },
    [collab, t]
  );

  const applied = useCallback((reply: SimpleSlidesChangeReply) => {
    versionRef.current = reply.version;
    setSaves((n) => n + 1);
    setState((s) =>
      s.status === "ready" && reply.deck
        ? { status: "ready", deck: reply.deck, version: reply.version }
        : s.status === "ready"
          ? { ...s, version: reply.version }
          : s
    );
  }, []);

  const op = async (
    body: Parameters<typeof apiSlidesOp>[1],
    landAt?: (d: SimpleDeck) => number
  ) => {
    setMenu(null);
    setLookMenu(false);
    setBusy(true);
    setLine(null);
    try {
      await hand.current?.flush();
      const reply = await apiSlidesOp(fileId, { ...body, version: versionRef.current });
      applied(reply);
      setLine(reply.line);
      if (reply.deck && landAt) go(landAt(reply.deck));
    } catch (err) {
      setLine(refusalText(err).text);
    } finally {
      setBusy(false);
    }
  };

  // 3.5.13: Undo goes back a version (words typed are saved and their version cut first); the undo is a version too.
  const undoTo = useUndo({ fileId, beforeUndo: endSpell, version: () => versionRef.current });
  const undo = async () => {
    if (busy) return;
    setMenu(null);
    setBusy(true);
    setLine(null);
    try {
      const reply = await undoTo();
      if (reply === "nothing") setLine(t("nothing_to_undo"));
      else {
        applied(reply);
        load();
        setLine(reply.line);
      }
    } catch (err) {
      setLine(refusalText(err).text);
    } finally {
      setBusy(false);
    }
  };

  /** A blank slide after this one (the server writes its words), then the new slide shown to type on. */
  const addAfter = (id: string) =>
    op({ op: "add", slide: id }, (d) => d.slides.findIndex((x) => x.id === id) + 1);

  const startEditing = async () => {
    setLine(null);
    if (mine.team && !held) {
      const r = await store.checkOut(workspaceId, fileId);
      if (!r.ok) {
        setLine(
          collab && r.lease
            ? collab.t("holder", { name: r.lease.holderName, time: clockOf(r.lease.acquiredAt) })
            : t("save_failed")
        );
        return;
      }
    }
    setPreview(null);
    setEditing(true);
  };
  const taking = useRef(false);
  /** In a team, the first click into the deck takes its check-out (opening it alone never does: others may edit). */
  const takeOnClick = () => {
    if (mine.team && editable && !preview && !held && !someoneElse && !taking.current) {
      taking.current = true;
      void startEditing().finally(() => (taking.current = false));
    }
  };

  const openPreview = async (n: number) => {
    const d = await apiVersionDeck(workspaceId, fileId, n).catch(() => null);
    if (d) {
      await endSpell();
      setEditing(false);
      setPreview({ n, deck: d });
      setAt(0);
    } else setLine(t("no_version"));
  };

  // 3.5.12, point Moe at a slide: while this deck points Moe at a slide, the chip follows the slide shown (moving to
  // another slide points at that one; the part clicked before is dropped). Hidden or closed, the deck points at none.
  const shownId = deck?.slides[Math.min(at, Math.max(0, count - 1))]?.id ?? null;
  const shownN = Math.min(at, Math.max(0, count - 1)) + 1;
  const pointing = useWorkspaceStore(
    (s) =>
      s.moeDocSelection?.place?.kind === "simpleslides" &&
      s.moeDocSelection.place.documentId === fileId
  );
  useEffect(() => {
    const now = pointing ? pointedSlide(fileId) : null;
    const shown = deck?.slides.find((s) => s.id === shownId);
    if (!now || !shown || preview || (now.id === shownId && now.n === shownN)) return;
    pointMoeAtSlide({
      documentId: fileId,
      deckName: listedTitle || fileName,
      slide: shown,
      n: shownN,
    });
  }, [pointing, shownId, shownN, deck, preview, fileId, fileName, listedTitle]);
  useEffect(() => {
    if (isHidden) dropSlidePointer(fileId);
  }, [isHidden, fileId]);
  useEffect(() => () => dropSlidePointer(fileId), [fileId]);

  if (state.status === "loading")
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    );
  // A tab not shown mounts no frame at all.
  if (isHidden) return <div data-testid="simpleslides-viewer-hidden" className="flex-1" />;
  if (state.status === "error" || !deck)
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-ink-medium">
        <AlertCircle size={16} />
        <span>{fileName}</span>
      </div>
    );
  const i = Math.min(at, count - 1);
  // The deck's look now (an unnamed one is the first listed, the default).
  const deckLook = live?.theme ?? looks[0]?.id;
  const current = deck.slides[i];
  const showRail = editing && canChange;
  // Words are typed on every slide with words of its own: a page's written form, or the cover's title and sentence.
  const showWords =
    editing &&
    canChange &&
    handWordsOn() &&
    !!current &&
    (i > 0 ? !!current.env : !!current.cover) &&
    !current.hidden;
  // 3.5.12: the slide shown (or a part of it) as Moe is told of it: the deck's name as listed, the slide as numbered.
  const slideAsk = (part?: SlidePartAsk) =>
    current
      ? {
          documentId: fileId,
          deckName: listedTitle || fileName,
          slide: current,
          n: i + 1,
          ...(part ? { part: part.part, text: part.text } : {}),
        }
      : null;
  // Present shows the deck as shown (no hidden slide), from the page shown or the next one shown after it.
  const shown = shownDeck(deck);
  const after = shown.slides.findIndex((s) => deck.slides.indexOf(s) >= i);
  const presentFrom = after >= 0 ? after : Math.max(0, shown.slides.length - 1);
  // What an action said (a download that failed too) comes first; a deck made before editing says so otherwise.
  const statusText = preview
    ? t("previewing", { n: preview.n })
    : (line ?? (live?.v === 1 ? t("before_editing") : ""));

  return (
    // The viewer takes focus so its arrow keys move between slides (its own keys, never the window's).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={root}
      data-testid="simpleslides-viewer"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      role="region"
      aria-label={fileName}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-paper-cream focus:outline-none"
      onKeyDown={(e) => {
        // Typing in a box is the box's.
        if ((e.target as HTMLElement).closest?.("input, textarea, [role=menu], [role=dialog]"))
          return;
        if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown") go(at + 1);
        else if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp") go(at - 1);
        else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
          // Undo outside a text box (a box's own Ctrl+Z undoes its typing); only while the deck can be changed.
          if (!showRail) return;
          void undo();
        } else if (e.key === "Home") go(0);
        else if (e.key === "End") go(count - 1);
        else return;
        e.preventDefault();
      }}
    >
      {/* The line (a preview, an older deck, what an action did) gets a row only while it says something; Present
          and Open as PPTX sit in the document tab strip above (doc-header-actions.tsx), so the slides start a row
          higher. */}
      {statusText ? (
        <div
          data-testid="simpleslides-toolbar"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-paper-parchment px-3 py-1 text-[12.5px] text-ink-medium"
        >
          <span className="min-w-0 flex-1" data-testid="simpleslides-line" role="status">
            {statusText}
          </span>
          {preview ? (
            <Button type="button" size="xs" variant="secondary" onClick={() => setPreview(null)}>
              {t("back_to_latest")}
            </Button>
          ) : null}
        </div>
      ) : (
        <span className="sr-only" data-testid="simpleslides-line" role="status" />
      )}
      <DocHeaderActions active={!isHidden}>
        {/* Present: the deck on screen (a preview too), full screen from this page; Esc comes back to the page shown. */}
        <Button
          type="button"
          size="xs"
          variant="secondary"
          data-testid="simpleslides-present-open"
          disabled={count === 0}
          onClick={() => {
            void hand.current?.flush();
            setMenu(null);
            setPresenting(true);
          }}
        >
          <Play size={12} aria-hidden className="mr-1" />
          {t("present")}
        </Button>
        {/* The hero: the deck as it is now, converted into a new .pptx file opened in the editor. An earlier version
            being previewed is not what it converts; a member who can only view can't add files (Download is theirs). */}
        {mine.role !== "view" ? (
          <OpenAsPptx
            fileId={fileId}
            disabled={!!preview}
            beforeOpen={endSpell}
            onStart={() => setLine(null)}
            onError={setLine}
          />
        ) : null}
        {showRail && looks.length ? (
          <div className="relative">
            <Button
              ref={lookToggle}
              type="button"
              size="xs"
              variant="secondary"
              data-testid="simpleslides-look-toggle"
              aria-haspopup="menu"
              aria-expanded={lookMenu}
              aria-label={t("look_menu")}
              disabled={busy}
              onClick={() => setLookMenu((o) => !o)}
            >
              <Palette size={12} aria-hidden className="mr-1" />
              {t("look")}
            </Button>
            {lookMenu ? (
              <div
                role="menu"
                data-testid="simpleslides-look-menu"
                className="absolute right-0 z-30 mt-1 w-48 rounded-md border border-paper-parchment bg-paper-white py-1 text-[12.5px] text-ink-dark shadow-md"
              >
                {menuLooks(looks, deckLook).map((l) => {
                  const on = deckLook === l.id;
                  return (
                    <button
                      key={l.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={on}
                      data-testid="simpleslides-look-item"
                      title={l.when || undefined}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-paper-cream"
                      onClick={() =>
                        on ? setLookMenu(false) : void op({ op: "look", look: l.id }, () => i)
                      }
                    >
                      <span className="w-3 flex-none">
                        {on ? <Check size={12} aria-hidden /> : null}
                      </span>
                      {l.swatches?.length ? <LookSwatches look={l} className="h-2 w-6" /> : null}
                      <span className="min-w-0 truncate">{l.name}</span>
                    </button>
                  );
                })}
                <div className="my-1 border-t border-paper-parchment" />
                {looks.length > MENU_LOOKS ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="simpleslides-look-more"
                    className="block w-full px-3 py-1.5 text-left hover:bg-paper-cream"
                    onClick={() => {
                      setLookMenu(false);
                      setLookGallery(true);
                    }}
                  >
                    {t("look_more")}
                  </button>
                ) : null}
                {/* Looks S7: the gallery opens with "Use my template" at its top (help: Your own template). */}
                <button
                  type="button"
                  role="menuitem"
                  data-testid="simpleslides-look-template"
                  className="block w-full px-3 py-1.5 text-left hover:bg-paper-cream"
                  onClick={() => {
                    setLookMenu(false);
                    setLookGallery(true);
                  }}
                >
                  {t("look_template")}
                </button>
              </div>
            ) : null}
            <LookGallery
              open={lookGallery}
              onOpenChange={setLookGallery}
              looks={looks}
              current={deckLook}
              busy={busy}
              onPick={(id) => {
                if (id !== deckLook) void op({ op: "look", look: id }, () => i);
              }}
              returnFocusTo={() => lookToggle.current}
              template={{
                workspaceId,
                onLook: (l) => setLooks((was) => withLookListed(was, l)),
              }}
              workspaceDefault={{ workspaceId }}
              testId="simpleslides-look-gallery"
            />
          </div>
        ) : v1 && looks.length > 1 ? (
          // A deck made before editing can't change its look: the button says why rather than vanish.
          <span title={t("look_v1")} data-testid="simpleslides-look-v1">
            <Button
              type="button"
              size="xs"
              variant="secondary"
              data-testid="simpleslides-look-toggle"
              aria-label={`${t("look_menu")}. ${t("look_v1")}`}
              disabled
            >
              <Palette size={12} aria-hidden className="mr-1" />
              {t("look")}
            </Button>
          </span>
        ) : null}
      </DocHeaderActions>
      <div className="relative flex min-h-0 min-w-0 flex-1" onPointerDownCapture={takeOnClick}>
        <ol
          ref={strip}
          aria-label="Slides"
          data-testid="simpleslides-strip"
          // A slide menu is fixed to the screen: a scroll of the strip closes it rather than leave it behind.
          onScroll={() => setMenu(null)}
          className="flex flex-shrink-0 flex-col gap-3 overflow-y-auto overflow-x-hidden border-r border-paper-parchment [scrollbar-gutter:stable]"
          style={{ width: colW, padding: STRIP_PAD }}
        >
          {deck.slides.map((s, k) => (
            <Fragment key={s.id}>
              {/* Drag to reorder is the pointer's way; the slide menu's Move up / Move down is the keyboard's. */}
              {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
              <li
                data-page={k}
                data-testid="simpleslides-thumb-row"
                data-hidden={s.hidden ? "true" : undefined}
                className={`relative flex items-start ${drag === s.id ? "opacity-50" : ""}`}
                style={{ gap: NUM_GAP }}
                draggable={showRail && !pinned(k)}
                onDragStart={(e) => {
                  setDrag(s.id);
                  e.dataTransfer?.setData("text/plain", s.id);
                }}
                onDragEnd={() => setDrag(null)}
                onDragOver={(e) => {
                  if (drag && !pinned(k)) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = drag;
                  setDrag(null);
                  if (!id || id === s.id || pinned(k)) return;
                  void op({ op: "move", slide: id, to: k + 1 }, (d) =>
                    d.slides.findIndex((x) => x.id === id)
                  );
                }}
              >
                <span
                  className={`flex-none pt-0.5 text-right text-[11px] text-ink-light ${showRail && !pinned(k) ? "cursor-grab" : ""}`}
                  style={{ width: NUM_W }}
                  title={showRail && !pinned(k) ? "Drag to move" : undefined}
                >
                  {/* Every slide carries its number, the Sources pages too, as on the slide itself. Editing is on by
                      default, so the number stays (no grip in its place); the row drags. */}
                  {k + 1}
                  {s.hidden ? (
                    <EyeOff size={11} aria-label={t("hidden_mark")} className="ml-auto mt-1" />
                  ) : null}
                </span>
                <button
                  type="button"
                  aria-label={s.hidden ? `Slide ${k + 1}. ${t("hidden_mark")}` : `Slide ${k + 1}`}
                  title={s.hidden ? t("hidden_mark") : undefined}
                  aria-current={k === i ? "true" : undefined}
                  data-testid="simpleslides-thumb"
                  tabIndex={-1}
                  className={`rounded-sm ${s.hidden ? "opacity-40 grayscale" : ""} ${k === i ? "ring-2 ring-accent-amber" : "ring-1 ring-transparent hover:ring-paper-parchment"}`}
                  onClick={() => {
                    go(k);
                    // 3.5.12: a slide clicked is the one Moe is pointed at (the chip above the message box).
                    if (!preview)
                      pointMoeAtSlide({
                        documentId: fileId,
                        deckName: listedTitle || fileName,
                        slide: s,
                        n: k + 1,
                      });
                  }}
                >
                  <LazyThumb
                    deck={deck}
                    slide={s}
                    width={thumbW}
                    title={`Slide ${k + 1}`}
                    root={strip}
                  />
                </button>
                {showRail && !pinned(k) ? (
                  <div className="absolute right-0.5 top-0.5">
                    <button
                      type="button"
                      data-testid="simpleslides-slide-menu"
                      aria-label={t("slide_menu", { n: k + 1 })}
                      aria-haspopup="menu"
                      aria-expanded={menu === s.id}
                      disabled={busy}
                      onClick={(e) => {
                        setMenuAt(
                          menuPlace(
                            e.currentTarget.getBoundingClientRect(),
                            window.innerWidth,
                            window.innerHeight
                          )
                        );
                        setMenu((m) => (m === s.id ? null : s.id));
                      }}
                      className="rounded-sm bg-paper-white/90 p-0.5 text-ink-dark shadow-sm hover:text-ink-black"
                    >
                      <MoreHorizontal size={13} />
                    </button>
                    {menu === s.id ? (
                      <div
                        role="menu"
                        data-testid="simpleslides-slide-menu-list"
                        className="fixed z-50 w-36 rounded-md border border-paper-parchment bg-paper-white py-1 text-[12.5px] text-ink-dark shadow-md"
                        style={menuAt ?? undefined}
                      >
                        {atCeiling ? null : (
                          <MenuItem
                            label={t("duplicate")}
                            onClick={() =>
                              void op(
                                { op: "duplicate", slide: s.id },
                                (d) => d.slides.findIndex((x) => x.id === s.id) + 1
                              )
                            }
                          />
                        )}
                        {handWordsOn() && !atCeiling ? (
                          <MenuItem label={t("add_after")} onClick={() => void addAfter(s.id)} />
                        ) : null}
                        {k > 1 ? (
                          <MenuItem
                            label={t("move_up")}
                            onClick={() => void op({ op: "move", slide: s.id, to: k }, () => k - 1)}
                          />
                        ) : null}
                        {k < lastPage ? (
                          <MenuItem
                            label={t("move_down")}
                            onClick={() =>
                              void op({ op: "move", slide: s.id, to: k + 2 }, () => k + 1)
                            }
                          />
                        ) : null}
                        <MenuItem
                          label={s.hidden ? t("unhide") : t("hide")}
                          testId="simpleslides-hide"
                          onClick={() =>
                            void op({ op: "hide", slide: s.id, hidden: !s.hidden }, (d) =>
                              d.slides.findIndex((x) => x.id === s.id)
                            )
                          }
                        />
                        <div className="my-1 border-t border-paper-parchment" />
                        <MenuItem
                          label={t("delete")}
                          danger
                          onClick={() => {
                            setMenu(null);
                            setDeleting({ id: s.id, n: k + 1 });
                          }}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
              {/* Add slide: a blank slide after the last page (the Sources pages stay last); the menu adds after any. */}
              {showRail && handWordsOn() && k === lastPage ? (
                <li className="flex" style={{ paddingLeft: NUM_W + NUM_GAP }}>
                  <button
                    type="button"
                    data-testid="simpleslides-add-slide"
                    disabled={busy}
                    onClick={() => void addAfter(s.id)}
                    className="flex items-center justify-center gap-1 rounded-sm border border-dashed border-paper-parchment text-[12px] text-ink-medium hover:text-ink-black"
                    style={{ width: thumbW, height: Math.max(28, Math.round((thumbW * 9) / 32)) }}
                  >
                    <Plus size={12} aria-hidden />
                    {t("add_slide")}
                  </button>
                </li>
              ) : null}
            </Fragment>
          ))}
        </ol>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* The stage is measured, and the slide is laid over it, so the slide never sizes the stage. */}
          <div
            ref={stage}
            className="relative min-h-0 flex-1 overflow-hidden"
            data-testid="simpleslides-stage"
          >
            <div className="absolute inset-0 flex items-center justify-center">
              {current && bigW > 0 ? (
                <div
                  className={`relative shadow-sm ${current.hidden ? "opacity-50 grayscale" : ""}`}
                  data-testid="simpleslides-current"
                  data-page={i + 1}
                  data-hidden={current.hidden ? "true" : undefined}
                  // 3.5.12: a click on the slide points Moe at it; a click on a part of it names the part (onPart).
                  // The slide first (capture); a part's own click, after, names the part.
                  onClickCapture={() => {
                    const ask = slideAsk();
                    if (ask && !preview) pointMoeAtSlide(ask);
                  }}
                >
                  {current.hidden ? (
                    <span
                      data-testid="simpleslides-hidden-mark"
                      className="absolute left-2 top-2 z-10 flex items-center gap-1 rounded-sm bg-paper-white px-1.5 py-0.5 text-[11px] text-ink-dark shadow-sm"
                    >
                      <EyeOff size={11} aria-hidden />
                      {t("hidden_mark")}
                    </span>
                  ) : null}
                  <SlideFrame
                    // Another slide is shown at once; the same slide drawn again (a save, a look) keeps its picture
                    // until the new one has loaded (slide-frame.tsx).
                    key={current.id}
                    deck={deck}
                    slide={current}
                    width={bigW}
                    title={`Slide ${i + 1}`}
                    layer={showWords ? setLayer : undefined}
                  />
                  <PageFigures
                    key={`fig-${current.id}`}
                    source={figureSource}
                    slide={current}
                    width={bigW}
                    t={t}
                    note={showWords ? t("figure_ask") : undefined}
                  />
                </div>
              ) : null}
            </div>
          </div>
          {showRail && picturesOn && current && !preview ? (
            <PictureBar
              key={current.id}
              documentId={fileId}
              workspaceId={workspaceId}
              slide={current}
              version={() => versionRef.current}
              t={t}
              onSaved={applied}
              onLine={setLine}
              refusalText={refusalText}
              beforeChange={() => hand.current?.flush()}
            />
          ) : null}
          {/* 3.5.13: move and resize the slide's parts, with snapping (slide-arrange.tsx); a page only. */}
          {showWords && current && i > 0 && !preview ? (
            <SlideArrange
              key={`arrange-${current.id}`}
              documentId={fileId}
              slide={current}
              layer={layer}
              width={bigW}
              version={() => versionRef.current}
              t={t}
              onSaved={applied}
              onLine={setLine}
              refusalText={refusalText}
              beforeChange={() => hand.current?.flush()}
            />
          ) : null}
          {showWords && current ? (
            <div className="max-h-[45%] min-h-0 shrink-0 overflow-hidden">
              <SlideWords
                key={current.id}
                documentId={fileId}
                slide={current}
                version={() => versionRef.current}
                t={t}
                onSaved={applied}
                refusalText={refusalText}
                onOpenLatest={() => {
                  setEditing(false);
                  load();
                }}
                handle={hand}
                layer={layer}
                width={bigW}
                mode={wordsMode}
                onMode={setWordsMode}
                onPart={(part) => {
                  const ask = slideAsk(part);
                  if (ask) pointMoeAtSlide(ask);
                }}
              />
            </div>
          ) : null}
        </div>
        {versionsOpen && live?.v === 2 ? (
          <VersionsPanel
            documentId={fileId}
            t={t}
            canRestore={!someoneElse && (mine.role === "owner" || canChange || !mine.team)}
            version={() => versionRef.current}
            previewing={preview?.n ?? null}
            onPreview={(n) => void openPreview(n)}
            // Editing is always on: words typed and not yet saved are saved (and their version cut) before a restore,
            // which then goes at the version that save left.
            beforeRestore={endSpell}
            onRestored={(reply) => {
              setPreview(null);
              applied(reply);
              load();
            }}
            refusalText={refusalText}
            onClose={() => setVersionsOpen(false)}
            reloadKey={saves}
            docked={rootSize.w >= 900}
          />
        ) : null}
      </div>
      {/* The bar under the deck: where you are in it, and its Versions. */}
      <div
        data-testid="simpleslides-shortcut-bar"
        className="flex shrink-0 items-center gap-2 border-t border-paper-parchment px-3 py-1 text-[12px] text-ink-medium"
      >
        <span data-testid="simpleslides-slide-count">{`Slide ${i + 1} of ${count}`}</span>
        {showRail ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-testid="simpleslides-undo"
            title={t("undo_title")}
            disabled={busy}
            onClick={() => void undo()}
          >
            <Undo2 size={12} aria-hidden className="mr-1" />
            {t("undo")}
          </Button>
        ) : null}
        {/* 3.5.12: the slide shown, or the part of it last clicked, into Moe's message box as a card. */}
        {current && !preview ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-testid="simpleslides-ask-moe"
            aria-label={t("ask_moe_slide", { n: i + 1 })}
            title={t("ask_moe_slide", { n: i + 1 })}
            onClick={() => {
              const was = pointedSlide(fileId);
              const ask = slideAsk(
                was?.id === current.id && was.part
                  ? {
                      part: was.part,
                      text: useWorkspaceStore.getState().moeDocSelection?.text,
                    }
                  : undefined
              );
              if (ask) askMoeAboutSlide(ask);
            }}
          >
            <MessageSquare size={12} aria-hidden className="mr-1" />
            {t("ask_moe")}
          </Button>
        ) : null}
        {live?.v === 2 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-testid="simpleslides-versions-toggle"
            aria-pressed={versionsOpen}
            onClick={() => setVersionsOpen((o) => !o)}
          >
            <History size={12} aria-hidden className="mr-1" />
            {t("versions")}
          </Button>
        ) : null}
      </div>
      {presenting ? (
        <PresentMode
          deck={shown}
          start={presentFrom}
          t={t}
          figures={figureSource}
          onExit={(k) => {
            setPresenting(false);
            const s = shown.slides[k];
            go(s ? deck.slides.indexOf(s) : i);
            root.current?.focus();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={!!deleting}
        title={t("delete_title", { n: deleting?.n ?? "" })}
        description={t("delete_body")}
        confirmLabel={t("delete_confirm")}
        busy={busy}
        testId="simpleslides-delete-confirm"
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const d = deleting;
          setDeleting(null);
          if (d) void op({ op: "delete", slide: d.id }, () => Math.max(0, d.n - 2));
        }}
      />
    </div>
  );
}

/** How many looks the editor's Style menu lists before "More styles…" opens the gallery. */
export const MENU_LOOKS = 6;

/**
 * The looks the Style menu lists: all of them up to MENU_LOOKS; past that the first MENU_LOOKS as listed, the deck's own
 * always among them (in the last place when it is further down), and the rest in the gallery.
 */
export function menuLooks<L extends { id: string }>(looks: L[], current: string | undefined): L[] {
  if (looks.length <= MENU_LOOKS) return looks;
  const first = looks.slice(0, MENU_LOOKS);
  const own = looks.find((l) => l.id === current);
  return own && !first.includes(own) ? [...first.slice(0, MENU_LOOKS - 1), own] : first;
}

/** Where a slide menu is drawn on the screen. */
type MenuAt = { top: number; left: number };

/** The slide menu's width (w-36) and the margin it keeps from the screen's edges, in px. */
const MENU_W = 144;
const MENU_EDGE = 8;
/** The slide menu's height (four items and its padding), in px: what it needs below its button, or it opens upward. */
const MENU_H = 152;

/**
 * The slide menu's place (live 23 Nov: Move, Duplicate and Delete were cut off at the pane's left edge, the menu hung
 * left of its button out of the narrow strip that clips it): fixed under its button, its right edge on the button's,
 * moved right as far as it takes to stay whole on the screen. On the lowest thumbnails (staging 24 Nov: the menu ran
 * to y=938 in a 900px window, "Delete…" cut off) it opens upward from the button's top, or sits at the screen's edge
 * when neither side has room.
 */
export function menuPlace(
  button: Pick<DOMRect, "bottom" | "right"> & { top?: number },
  screenW: number,
  screenH: number = Number.POSITIVE_INFINITY
): MenuAt {
  const max = Math.max(MENU_EDGE, screenW - MENU_W - MENU_EDGE);
  const below = button.bottom + 4;
  const above = (button.top ?? button.bottom) - 4 - MENU_H;
  const room = screenH - MENU_EDGE;
  const top =
    below + MENU_H <= room
      ? below
      : above >= MENU_EDGE
        ? above
        : Math.max(MENU_EDGE, room - MENU_H);
  return {
    top: Math.round(top),
    left: Math.round(Math.min(max, Math.max(MENU_EDGE, button.right - MENU_W))),
  };
}

function MenuItem({
  label,
  onClick,
  danger,
  testId,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={onClick}
      className={`block w-full px-3 py-1.5 text-left hover:bg-paper-cream ${danger ? "text-red-700" : ""}`}
    >
      {label}
    </button>
  );
}
