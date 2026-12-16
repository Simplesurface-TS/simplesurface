"use client";

/**
 * The Styles gallery (S5, the looks engine; a look is a Style in every word users see): every Style a deck can be drawn
 * in, as a grid of cards (W1-E: the Style drawn on three sample slides, else its colour strip; then its name and its one
 * line on when to use it), with a search box and tag chips. Pressing a card's pictures shows them larger, with "Use this
 * style"; pressing the rest of the card picks the Style. Moe's pick is pinned first and marked; the
 * deck's current look is marked and ticked. Picking a card calls `onPick` and closes the gallery.
 *
 * It is the one picker for every surface: the offer card's Style line, the editor's Style menu ("More styles…"), the file
 * card after building, and the workspace's default look. Built for a long list (100+ looks): the grid shows a page of
 * PAGE looks at a time with "Show n more", so the dialog never mounts hundreds of cards at once.
 *
 * Opened from a deck (`workspaceDefault`), it also marks the workspace's default look for new decks and, for the
 * workspace's owner and editors, offers "Use as workspace default" for the deck's look (look-workspace-default.tsx).
 *
 * Keyboard: the grid is a radio group, so Tab lands on the current card (or the first) and the arrow keys move between
 * cards (Up and Down by a row); Enter or Space picks; V shows the focused card's pictures larger (once they are in; a
 * line under the grid says so, and each such card's radio points to it). Typing in the search box filters as you type;
 * Escape closes.
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Check } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@simplesurface/ui";
import { CloseButton } from "@/components/ui/close-button";
import { useLookPictures, useSlidesLines } from "@/lib/api-simpleslides";
import { filterLooks, isTemplateLook, lookTags, orderLooks, type LookSummary } from "@/lib/looks";
import { useReadLooks, useReadLooksStore, withReadLooks } from "@/lib/read-looks-store";
import { returnFocusOnClose } from "@/lib/return-focus";
import { UseMyTemplate } from "./use-my-template";
import { useWorkspaceDefaultLookState, WorkspaceDefaultBar } from "./look-workspace-default";

/** How many cards the grid shows before "Show n more". */
export const LOOK_PAGE = 24;
/** The grid's columns at its widest (sm and up); one row is this many cards for Up and Down. */
const COLS = 3;
/** The key that shows the focused card's pictures larger. */
const LARGER_KEY = "v";

export function LookSwatches({
  look,
  className = "h-2 w-12",
}: {
  look: Pick<LookSummary, "swatches">;
  className?: string;
}) {
  const colours = look.swatches?.length ? look.swatches : null;
  return (
    <span
      aria-hidden
      data-testid="look-swatches"
      className={`flex flex-none overflow-hidden rounded-sm border border-paper-parchment ${className}`}
    >
      {colours ? (
        colours.map((c, i) => <span key={i} className="flex-1" style={{ backgroundColor: c }} />)
      ) : (
        <span className="flex-1 bg-paper-cream" />
      )}
    </span>
  );
}

/**
 * W1-E: a Style's three pictures (cover above, a chart and a table page below), or its colour strip until they are in
 * and wherever they can't be had (no renderer, a failed render). `urls`: useLookPictures. `big`: the larger view, one
 * above the other.
 */
function LookPictures({
  look,
  urls,
  big = false,
  testId,
}: {
  look: LookSummary;
  urls: string[] | "none" | null;
  big?: boolean;
  testId: string;
}) {
  const t = useSlidesLines();
  if (urls === "none") return null;
  const alt = (n: number) => t("look_picture", { name: look.name, n });
  if (!urls)
    return (
      <span
        aria-hidden
        data-testid={`${testId}-pictures-loading`}
        className="block aspect-video w-full rounded-sm border border-paper-parchment bg-paper-cream"
      />
    );
  return (
    <span
      data-testid={`${testId}-pictures`}
      className={big ? "mx-auto grid w-full max-w-[720px] gap-2" : "grid grid-cols-2 gap-1"}
    >
      {urls.map((src, i) => (
        // eslint-disable-next-line @next/next/no-img-element -- a blob URL of the API's picture, not a static asset
        <img
          key={src}
          src={src}
          alt={alt(i + 1)}
          data-testid={`${testId}-picture`}
          className={`block aspect-video w-full rounded-sm border border-paper-parchment object-cover ${
            !big && i === 0 ? "col-span-2" : ""
          }`}
        />
      ))}
    </span>
  );
}

/**
 * One Style's card: its pictures (pressed, or V on its radio: shown larger), then the radio that picks it (its strip,
 * name, line, marks). `largerHint`: the id of the line saying V shows a card larger.
 */
function LookCard({
  look: l,
  open,
  on,
  moe,
  wsDefault,
  tabStop,
  busy,
  testId,
  largerHint,
  onPick,
  onLarger,
  onPictures,
}: {
  look: LookSummary;
  open: boolean;
  on: boolean;
  moe: boolean;
  wsDefault: boolean;
  tabStop: boolean;
  busy: boolean;
  testId: string;
  largerHint: string;
  onPick: () => void;
  onLarger: () => void;
  /** Its pictures are in (the gallery widens for them). */
  onPictures: () => void;
}) {
  const t = useSlidesLines();
  const urls = useLookPictures(l.pictures, open);
  const pictured = Array.isArray(urls);
  useEffect(() => {
    if (pictured) onPictures();
  }, [pictured, onPictures]);
  return (
    // 27 Nov rewalk: a card keeps its column's width (a grid item's min width is its content's by default, so a long
    // template name or description drew over the next card and the grid scrolled sideways). Its one column may shrink
    // too, and long words break.
    <div
      className={`grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-1.5 rounded-md border p-2.5 transition-colors ${
        on
          ? "border-ink-dark bg-paper-cream"
          : "border-paper-parchment hover:border-ink-light hover:bg-paper-cream"
      }`}
    >
      {l.pictures?.length ? (
        <button
          type="button"
          aria-label={t("look_see_larger", { name: l.name })}
          // A pointer's way in: the grid stays one Tab stop (its radios, arrow keys between them), as before.
          tabIndex={-1}
          data-testid={`${testId}-larger`}
          onClick={onLarger}
          className="block min-w-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber empty:hidden"
        >
          <LookPictures look={l} urls={urls} testId={testId} />
        </button>
      ) : null}
      <button
        type="button"
        role="radio"
        aria-checked={on}
        tabIndex={tabStop ? 0 : -1}
        disabled={busy}
        data-testid={`${testId}-item`}
        data-look={l.id}
        aria-describedby={pictured ? largerHint : undefined}
        aria-keyshortcuts={pictured ? LARGER_KEY.toUpperCase() : undefined}
        onClick={onPick}
        onKeyDown={(e) => {
          if (!pictured || e.key.toLowerCase() !== LARGER_KEY) return;
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          e.preventDefault();
          onLarger();
        }}
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber disabled:opacity-60"
      >
        <LookSwatches look={l} className="h-3 w-full" />
        <span className="flex min-w-0 items-start gap-1.5 text-[13px] font-medium text-ink-dark">
          {on ? <Check size={12} aria-hidden className="mt-[3px] flex-none" /> : null}
          {/* Two lines at most, then an ellipsis; the whole name on hover. */}
          <span
            data-testid={`${testId}-name`}
            title={l.name}
            className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]"
          >
            {l.name}
          </span>
        </span>
        {l.when ? (
          <span
            data-testid={`${testId}-when`}
            title={l.when}
            className="line-clamp-2 min-w-0 text-[12px] text-ink-light [overflow-wrap:anywhere]"
          >
            {l.when}
          </span>
        ) : null}
        {moe || on || wsDefault || l.draft ? (
          <span className="flex flex-wrap gap-1 text-[11px]">
            {moe ? (
              <span
                data-testid={`${testId}-moe`}
                className="rounded-sm bg-accent-amber/15 px-1 text-ink-dark"
              >
                {t("look_moe_pick")}
              </span>
            ) : null}
            {on ? (
              <span
                data-testid={`${testId}-current`}
                className="rounded-sm bg-paper-parchment px-1 text-ink-dark"
              >
                {t("look_current")}
              </span>
            ) : null}
            {wsDefault ? (
              <span
                data-testid={`${testId}-workspace-default`}
                className="rounded-sm border border-paper-parchment px-1 text-ink-dark"
              >
                {t("look_workspace_default")}
              </span>
            ) : null}
            {l.draft ? (
              <span className="rounded-sm border border-dashed border-ink-light px-1 text-ink-medium">
                {t("look_draft")}
              </span>
            ) : null}
          </span>
        ) : null}
      </button>
    </div>
  );
}

/** W1-E: one Style's pictures larger, with its name and line, "Use this style" and the way back to the grid. */
function LookLarger({
  look,
  open,
  busy,
  testId,
  onBack,
  onPick,
}: {
  look: LookSummary;
  open: boolean;
  busy: boolean;
  testId: string;
  onBack: () => void;
  onPick: () => void;
}) {
  const t = useSlidesLines();
  const urls = useLookPictures(look.pictures, open);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus(), []);
  return (
    <div
      data-testid={`${testId}-larger-view`}
      className="-mx-1 grid min-h-0 flex-1 content-start gap-3 overflow-y-auto px-1 pb-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          ref={back}
          type="button"
          data-testid={`${testId}-back`}
          onClick={onBack}
          className="rounded px-1 py-0.5 text-[12.5px] text-ink-medium underline-offset-2 hover:text-ink-dark hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber"
        >
          {t("look_back")}
        </button>
        <button
          type="button"
          disabled={busy}
          data-testid={`${testId}-use`}
          onClick={onPick}
          className="rounded bg-ink-dark px-3 py-1 text-[13px] text-paper-white hover:bg-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber disabled:opacity-60"
        >
          {t("look_use_style")}
        </button>
      </div>
      <div className="grid gap-0.5">
        <h3 className="text-[14px] font-medium text-ink-dark">{look.name}</h3>
        {look.when ? <p className="text-[12.5px] text-ink-medium">{look.when}</p> : null}
      </div>
      <LookPictures look={look} urls={urls} big testId={testId} />
      <LookSwatches look={look} className="h-3 w-full" />
    </div>
  );
}

export function LookGallery({
  open,
  onOpenChange,
  looks: given,
  current,
  suggested,
  onPick,
  title,
  busy = false,
  returnFocusTo,
  template,
  workspaceDefault,
  testId = "look-gallery",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  looks: LookSummary[];
  /** The look the deck (or card, or workspace) has now: marked "Current" and ticked. */
  current?: string | undefined;
  /** Moe's pick: pinned first and marked. */
  suggested?: string | undefined;
  onPick: (id: string) => void;
  /** The dialog's title (default: "Choose a style"). */
  title?: string | undefined;
  busy?: boolean;
  /** The element that opened it, focused again on close. */
  returnFocusTo?: () => HTMLElement | null | undefined;
  /**
   * Looks S7, "Use my template" (help: Your own template): where the look picked can be one of the workspace's own,
   * the gallery offers to read one from a template (.pptx or .potx) in the workspace or uploaded. The look read is
   * handed to `onLook` (to list it) as soon as it is read, and again when it is picked; `onLook` lists a look once. Absent where a workspace's look can't be taken.
   */
  template?: { workspaceId: string; onLook: (look: LookSummary) => void } | undefined;
  /**
   * The workspace whose default look for new decks the gallery shows: its card is marked "Workspace default", and the
   * owner and editors can make `current` (the deck's look) the default ("Use as workspace default", help: Styles).
   */
  workspaceDefault?: { workspaceId: string } | undefined;
  testId?: string;
}) {
  const t = useSlidesLines();
  const [wsDefault, setWsDefault] = useWorkspaceDefaultLookState(
    workspaceDefault?.workspaceId ?? null,
    open
  );
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [shown, setShown] = useState(LOOK_PAGE);
  // W1-E: the Style whose pictures are shown larger, in place of the grid; null shows the grid.
  const [larger, setLarger] = useState<string | null>(null);
  // W1-E: some Style's pictures are in, so the cards need the room (none in: no renderer, or every render failed; the
  // gallery stays as before). Kept for the gallery's life: a picture had once is shown at once when it opens again.
  const [pictured, setPictured] = useState(false);
  const notePictured = useCallback(() => setPictured(true), []);
  const largerHint = useId();
  const grid = useRef<HTMLDivElement>(null);
  // Looks S7: where a workspace's look can be taken, the looks read from its templates in this session (in any picker:
  // 27 Nov rewalk, "Use this style" in one gallery left the others without it until a reload) are listed too.
  const templateWs = template?.workspaceId ?? null;
  const readHere = useReadLooks(templateWs);
  const noteRead = useReadLooksStore((s) => s.noteRead);
  const looks = useMemo(
    () => (templateWs ? withReadLooks(given, readHere) : given),
    [templateWs, given, readHere]
  );

  // Each opening starts afresh: no search, every tag, the first page.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setTag(null);
    setShown(LOOK_PAGE);
    setLarger(null);
  }, [open]);

  const tags = useMemo(() => lookTags(looks), [looks]);
  const ordered = useMemo(
    () => orderLooks(looks, { current, suggested }),
    [looks, current, suggested]
  );
  // Looks S7: the workspace's own looks (its templates) come first, under "Your templates"; the rest after them.
  const matches = useMemo(() => {
    const hit = filterLooks(ordered, query, tag);
    return [...hit.filter(isTemplateLook), ...hit.filter((l) => !isTemplateLook(l))];
  }, [ordered, query, tag]);
  const page = matches.slice(0, shown);
  const mine = page.filter(isTemplateLook);
  const groups: { id: string; heading: string | null; looks: LookSummary[] }[] = mine.length
    ? [
        { id: "mine", heading: t("look_your_templates"), looks: mine },
        {
          id: "rest",
          heading: t("look_other_looks"),
          looks: page.filter((l) => !isTemplateLook(l)),
        },
      ].filter((g) => g.looks.length)
    : [{ id: "all", heading: null, looks: page }];
  const more = matches.length - page.length;
  const largerLook = larger ? looks.find((l) => l.id === larger) : undefined;
  // The card Tab lands on: the current look when it is on the page, else the first.
  const tabStop = page.some((l) => l.id === current) ? current : page[0]?.id;

  const pick = (id: string) => {
    if (busy) return;
    // A look this gallery lists only from the looks read elsewhere: its host is handed it first, so the card or deck
    // that takes it names it (else it would show the look's id).
    const fromRead =
      template && !given.some((l) => l.id === id) ? readHere.find((l) => l.id === id) : undefined;
    if (fromRead) template?.onLook(fromRead);
    onPick(id);
    onOpenChange(false);
  };

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const cards = [...(grid.current?.querySelectorAll<HTMLButtonElement>("[role=radio]") ?? [])];
    const at = cards.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const by =
      e.key === "ArrowRight"
        ? 1
        : e.key === "ArrowLeft"
          ? -1
          : e.key === "ArrowDown"
            ? COLS
            : e.key === "ArrowUp"
              ? -COLS
              : e.key === "Home"
                ? -at
                : e.key === "End"
                  ? cards.length - 1 - at
                  : 0;
    if (!by) return;
    e.preventDefault();
    cards[Math.max(0, Math.min(cards.length - 1, at + by))]?.focus();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size={pictured ? "lg" : "md"}
        data-testid={testId}
        className="flex max-h-[85vh] flex-col gap-3 p-5"
        onCloseAutoFocus={returnFocusOnClose(returnFocusTo)}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="grid gap-1">
            <DialogTitle className="text-lg">{title ?? t("look_gallery_title")}</DialogTitle>
            <DialogDescription className="text-[12.5px]">
              {t("look_gallery_body")}
            </DialogDescription>
          </div>
          <CloseButton onClick={() => onOpenChange(false)} />
        </div>
        {template ? (
          <UseMyTemplate
            workspaceId={template.workspaceId}
            onRead={(look) => {
              const listed = { ...look, when: look.when ?? "", tags: look.tags ?? [] };
              noteRead(template.workspaceId, listed);
              template.onLook(listed);
            }}
            onPick={(look) => {
              const listed = { ...look, when: look.when ?? "", tags: look.tags ?? [] };
              noteRead(template.workspaceId, listed);
              template.onLook(listed);
              pick(look.id);
            }}
          />
        ) : null}
        {largerLook ? (
          <LookLarger
            look={largerLook}
            open={open}
            busy={busy}
            testId={testId}
            onBack={() => {
              const was = larger;
              setLarger(null);
              // Back to the card looked at.
              requestAnimationFrame(() =>
                [...(grid.current?.querySelectorAll<HTMLButtonElement>("[role=radio]") ?? [])]
                  .find((b) => b.dataset.look === was)
                  ?.focus()
              );
            }}
            onPick={() => pick(largerLook.id)}
          />
        ) : (
          <>
            <input
              type="search"
              value={query}
              aria-label={t("look_search")}
              placeholder={t("look_search")}
              data-testid={`${testId}-search`}
              onChange={(e) => {
                setQuery(e.target.value);
                setShown(LOOK_PAGE);
              }}
              className="w-full rounded border border-paper-parchment bg-paper-white px-3 py-1.5 text-[13px] text-ink-black placeholder:text-ink-light focus:border-accent-amber focus:outline-none"
            />
            {tags.length ? (
              <div
                role="group"
                aria-label="Tags"
                data-testid={`${testId}-tags`}
                className="flex flex-wrap gap-1.5"
              >
                {[null, ...tags].map((g) => (
                  <button
                    key={g ?? ""}
                    type="button"
                    aria-pressed={tag === g}
                    data-testid={`${testId}-tag`}
                    onClick={() => {
                      setTag(g);
                      setShown(LOOK_PAGE);
                    }}
                    className={`rounded-full border px-2.5 py-0.5 text-[12px] ${
                      tag === g
                        ? "border-ink-dark bg-ink-dark text-paper-white"
                        : "border-paper-parchment text-ink-medium hover:border-ink-light hover:text-ink-dark"
                    }`}
                  >
                    {g ?? t("look_all")}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1">
              {page.length ? (
                // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- its cards take focus, one at a time
                <div
                  ref={grid}
                  role="radiogroup"
                  aria-label={title ?? t("look_gallery_title")}
                  data-testid={`${testId}-grid`}
                  className="grid gap-3"
                  onKeyDown={onGridKey}
                >
                  {groups.map((g) => (
                    <div
                      key={g.id}
                      role={g.heading ? "group" : undefined}
                      aria-label={g.heading ?? undefined}
                      data-testid={g.heading ? `${testId}-group` : undefined}
                      className="grid gap-1.5"
                    >
                      {g.heading ? (
                        <h3
                          data-testid={`${testId}-group-heading`}
                          className="text-[11.5px] font-medium uppercase tracking-wide text-ink-light"
                        >
                          {g.heading}
                        </h3>
                      ) : null}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        {g.looks.map((l) => (
                          <LookCard
                            key={l.id}
                            look={l}
                            open={open}
                            on={l.id === current}
                            moe={l.id === suggested}
                            wsDefault={wsDefault?.look === l.id}
                            tabStop={l.id === tabStop}
                            busy={busy}
                            testId={testId}
                            largerHint={largerHint}
                            onPick={() => pick(l.id)}
                            onLarger={() => setLarger(l.id)}
                            onPictures={notePictured}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p
                  data-testid={`${testId}-none`}
                  className="py-6 text-center text-[13px] text-ink-medium"
                >
                  {t("look_none")}
                </p>
              )}
              {pictured && page.length ? (
                <p
                  id={largerHint}
                  data-testid={`${testId}-larger-hint`}
                  className="mt-2 text-[11.5px] text-ink-light"
                >
                  {t("look_see_larger_key")}
                </p>
              ) : null}
              {more > 0 ? (
                <div className="mt-2 flex justify-center">
                  <button
                    type="button"
                    data-testid={`${testId}-more`}
                    onClick={() => setShown((n) => n + LOOK_PAGE)}
                    className="rounded px-2 py-1 text-[12.5px] text-ink-medium underline-offset-2 hover:text-ink-dark hover:underline"
                  >
                    {t("look_show_more", { n: Math.min(more, LOOK_PAGE) })}
                  </button>
                </div>
              ) : null}
            </div>
          </>
        )}
        {workspaceDefault && wsDefault ? (
          <WorkspaceDefaultBar
            workspaceId={workspaceDefault.workspaceId}
            looks={looks}
            current={current}
            state={wsDefault}
            onSaved={(look) => setWsDefault((d) => (d ? { ...d, look } : d))}
            testId={testId}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
