"use client";

/**
 * A deck's outline on its offer card (decks S2; reworked in Phase 1 S6, CEO mock-up 6 Nov): a plan to sign off, not a
 * list of errors.
 *   - The deck's one sentence sits above the rows when Moe has one (editable; it becomes the cover's subtitle).
 *   - Each row is one slide, numbered as the deck numbers them (the cover is 1). Its title wraps in full; Edit opens the
 *     whole title in place. Rows drag into a new order by their handle (web only), or move with the arrow keys on it.
 *   - A first outline, awaiting sign-off: its rows are empty because the research comes after the sign-off, so a row
 *     shows its title alone and one line says what happens next (the sign-off link is the offer's, file-offer.tsx).
 *   - A researched row shows what stands behind it ("2.0 GW (2024) · 4 figures · a table"), a quiet note
 *     when its material has figures and its title names none, and what it draws on (several places collapse to a count
 *     that opens). A note never holds Make slides; a row with nothing to draw on says so once, on its row, and holds it.
 * Adding a slide or changing what a slide draws on goes through Moe, who posts a new outline card.
 * 3.5.16: up to 12 slides the card shows every row; from 13 (cardMode) the card in the chat shows the outline section by
 * section and "Open the storyline" opens the whole outline beside the chat (storyline-pane.tsx), where it is this same
 * card drawn in full. A deck made as HTML pages counts its section openers and summary (deckSplit, `deckMax`), and its
 * rows are numbered as the deck will number them.
 */

import { Fragment, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  askWriteText,
  deckSplit,
  readerPhrase,
  splitLine,
  splitPages,
  type DeckOutlineRow,
} from "@simplesurface/shared";
import { LINK } from "@/components/moe/lead/styles";
import { Dot } from "@/components/moe/lead/parts";
import { LookGallery, LookSwatches } from "@/components/simpleslides/look-gallery";
import { useSlidesLines } from "@/lib/api-simpleslides";
import { useDocumentStore } from "@/lib/document-store";
import { lookName, withWorkspaceLooks, type LookSummary } from "@/lib/looks";
import {
  cardMode,
  fromCount,
  materialLine,
  NEXT_LINE,
  READER_CHARS,
  READER_WORDS,
  STORYLINE_WORDS,
  THESIS_LABEL,
  TITLE_CHARS,
} from "./outline-words";

/**
 * A row with nothing to draw on has one way on from the card besides Remove (walk 10 Nov, offer d33ee65d): one press
 * asks Moe, in this chat, to write what the slide needs and bring the card back (the words are shared, `askWriteText`,
 * so the server knows the message).
 */
export const ASK_WRITE = "Ask Moe to write it";

/** True while the outline cannot be made: no rows left, or a row with nothing to draw on. A note never holds it. */
export function outlineHeld(rows: DeckOutlineRow[]): boolean {
  return rows.length === 0 || rows.some((r) => !!r.flag);
}

export function OutlineCard({
  rows,
  thesis,
  awaiting = false,
  disabled,
  onTitle,
  onRemove,
  onMove,
  onThesis,
  onAsk,
  deckType,
  look,
  reader,
  deckMax,
  sectionsAsked = false,
  full = false,
  onOpenStoryline,
}: {
  rows: DeckOutlineRow[];
  /** The deck's one sentence as the card shows it (maybe edited to blank); absent: no line. */
  thesis?: string;
  /** A first outline awaiting sign-off (FileOffer.firstOutline). */
  awaiting?: boolean;
  disabled?: boolean;
  onTitle: (rowId: string, title: string) => void;
  onRemove: (rowId: string) => void;
  /** Move a row to place `to` (0 = the first after the cover). Absent: no handles. */
  onMove?: (rowId: string, to: number) => void;
  onThesis?: (thesis: string) => void;
  /** Ask Moe to write what a flagged row needs (sends a message as the analyst); true when sent. Absent: no link. */
  onAsk?: (text: string) => boolean;
  /** G2: the deck type line ("Deck type: Board paper · Change"), when the server offers the choice. */
  deckType?: DeckTypeProps;
  /** Looks (S5): the deck's look line ("Look: Classic · Change"), when the card offers more than one look. */
  look?: LookProps;
  /**
   * 3.5.5: the deck's reader line ("For the board · Change"): who the deck is planned for, changed on the card. Absent:
   * no line (the reader shows as the offer's plain question line).
   */
  reader?: { value: string; own: string; onReader: (reader: string) => void };
  /** 3.5.16: a deck made as HTML pages: the most slides it holds, so the count says its split (FileOffer.deckMax). */
  deckMax?: number | undefined;
  /** CTO 5 Dec: the analyst asked for sections, so its openers and summary come at any length (FileOffer.sectionsAsked). */
  sectionsAsked?: boolean | undefined;
  /** 3.5.16: draw every row whatever the deck's size (the storyline beside the chat). */
  full?: boolean;
  /** 3.5.16: open the whole outline beside the chat; shown on the summary card. Absent: no button. */
  onOpenStoryline?: (() => void) | undefined;
}) {
  const id = useId();
  const split = deckSplit(rows, deckMax ?? rows.length + 1, sectionsAsked);
  // The older .pptx path has no openers or summary: rows plus the cover.
  const shownSplit = deckMax ? split : { ...split, openers: 0, summary: false };
  const pages = splitPages(shownSplit);
  const opens = new Map(pages.sections.map((s) => [s.first, s]));
  const mode = full ? "full" : cardMode(shownSplit.total);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const drop = (to: number) => {
    if (dragging && onMove) onMove(dragging, to);
    setDragging(null);
    setOver(null);
  };
  return (
    <div data-testid="moe-file-offer-outline" data-card={mode} className="grid gap-1.5">
      {thesis !== undefined ? (
        <ThesisLine thesis={thesis} disabled={disabled} {...(onThesis ? { onThesis } : {})} />
      ) : null}
      {deckType ? <DeckTypeLine {...deckType} disabled={disabled} /> : null}
      {look ? <LookLine {...look} disabled={disabled} /> : null}
      {reader ? <ReaderLine {...reader} disabled={disabled} /> : null}
      <p id={id} data-testid="moe-file-offer-outline-count" className="text-[12px] text-ink-light">
        Slides · {splitLine(shownSplit)}
      </p>
      {mode === "summary" ? (
        <SectionsSummary
          rows={rows}
          pages={pages}
          {...(onOpenStoryline ? { onOpen: onOpenStoryline } : {})}
        />
      ) : null}
      <ol aria-labelledby={id} className={mode === "summary" ? "hidden" : "grid gap-2.5"}>
        {mode === "summary"
          ? null
          : rows.map((r, i) => (
              <Fragment key={r.id}>
                {opens.has(i) ? <SectionHead section={opens.get(i)!} /> : null}
                <OutlineRow
                  row={r}
                  n={pages.rows[i] ?? i + 2}
                  awaiting={awaiting}
                  disabled={disabled}
                  dropHere={over === i && dragging !== null && dragging !== r.id}
                  onTitle={(t) => onTitle(r.id, t)}
                  onRemove={() => onRemove(r.id)}
                  {...(onAsk
                    ? { onAsk: () => onAsk(askWriteText(pages.rows[i] ?? i + 2, r.title)) }
                    : {})}
                  {...(onMove && !disabled
                    ? {
                        drag: {
                          active: dragging === r.id,
                          start: () => setDragging(r.id),
                          end: () => {
                            setDragging(null);
                            setOver(null);
                          },
                          over: () => setOver(i),
                          drop: () => drop(i),
                          step: (by: number) => onMove(r.id, i + by),
                        },
                      }
                    : {})}
                />
              </Fragment>
            ))}
      </ol>
      {mode === "full" && pages.summary !== null ? (
        <p data-testid="moe-file-offer-outline-summary" className="text-[12.5px] text-ink-medium">
          {pages.summary} · {STORYLINE_WORDS.summary}
        </p>
      ) : null}
      {awaiting && rows.length ? (
        <p data-testid="moe-file-offer-outline-next" className="text-[12.5px] text-ink-medium">
          {NEXT_LINE}
        </p>
      ) : null}
    </div>
  );
}

type PageSection = ReturnType<typeof splitPages>["sections"][number];

/** 3.5.16: a section's heading above its first row: its name, its pages, and its opener's page when it has one. */
function SectionHead({ section }: { section: PageSection }) {
  return (
    <li
      data-testid="moe-file-offer-outline-section"
      className="mt-1 grid gap-0.5 border-t border-paper-parchment pt-1.5"
    >
      <p className="text-[12.5px] font-medium text-ink-dark">
        {STORYLINE_WORDS.section(section.name, section.from, section.to)}
      </p>
      {section.opener !== null ? (
        <p data-testid="moe-file-offer-outline-opener" className="text-[12px] text-ink-light">
          {section.opener} · {STORYLINE_WORDS.opener}
        </p>
      ) : null}
    </li>
  );
}

/**
 * 3.5.16: the chat card of a deck of 13 slides or more: the outline section by section (each section's name, its pages
 * and how many of its slides still have nothing to draw on), and the button that opens the whole outline beside the
 * chat. An outline with no sections is one group.
 */
function SectionsSummary({
  rows,
  pages,
  onOpen,
}: {
  rows: DeckOutlineRow[];
  pages: ReturnType<typeof splitPages>;
  onOpen?: () => void;
}) {
  const groups = pages.sections.length
    ? pages.sections.map((s, k) => ({
        ...s,
        rows: rows.slice(s.first, pages.sections[k + 1]?.first ?? rows.length),
      }))
    : [
        {
          name: STORYLINE_WORDS.title,
          opener: null,
          from: pages.rows[0] ?? 2,
          to: pages.rows[pages.rows.length - 1] ?? 2,
          first: 0,
          rows,
        },
      ];
  return (
    <div data-testid="moe-file-offer-outline-sections" className="grid gap-1">
      <ol className="grid gap-0.5">
        {groups.map((g) => {
          const waiting = g.rows.filter((r) => !!r.flag).length;
          return (
            <li
              key={`${g.first}-${g.name}`}
              data-testid="moe-file-offer-outline-section"
              className="text-[12.5px] text-ink-medium"
            >
              <span className="text-ink-dark">{STORYLINE_WORDS.section(g.name, g.from, g.to)}</span>
              {g.opener !== null ? ` · ${STORYLINE_WORDS.opener.toLowerCase()} ${g.opener}` : null}
              {waiting ? ` · ${waiting} ${waiting === 1 ? "waits" : "wait"} for material` : null}
            </li>
          );
        })}
        {pages.summary !== null ? (
          <li className="text-[12.5px] text-ink-medium">
            <span className="text-ink-dark">
              {STORYLINE_WORDS.summary} · slide {pages.summary}
            </span>
          </li>
        ) : null}
      </ol>
      {onOpen ? (
        <p>
          <button
            type="button"
            data-testid="moe-file-offer-storyline-open"
            className={LINK}
            onClick={onOpen}
          >
            {STORYLINE_WORDS.open}
          </button>
        </p>
      ) : null}
    </div>
  );
}

type DeckTypeProps = {
  /** The type the deck is made as now. */
  id: string;
  /** The types Change lists, each with its one line on when to use it. */
  choices: { id: string; name: string; when: string }[];
  /** The line's words (Bench copy: copy:slides.DECK_TYPE_LINES). */
  words: {
    label: string;
    change: string;
    close: string;
    suggests?: string | undefined;
    use?: string | undefined;
    /** Said once the analyst changes the type here: the rows stay; the type changes how each slide is made. */
    keeps?: string | undefined;
  };
  /**
   * A type Moe named after the card had one (one of `choices`): shown as a suggestion with a button, never applied
   * until the analyst takes it. Absent, or the card's own type: no suggestion.
   */
  suggested?: string | undefined;
  onPick: (id: string) => void;
};

/**
 * G2: the deck's type, under the top line: "Deck type: Board paper · Change". Change opens the list of types, each with
 * its one line on when to use it; picking one closes it. Moe proposes the type; the analyst decides. The type stays
 * as the card shows it: a different one Moe names later is a second line ("Moe suggests Board paper · Use it") that
 * changes nothing until the analyst presses it.
 */
function DeckTypeLine({
  id,
  choices,
  words,
  suggested,
  onPick,
  disabled,
}: DeckTypeProps & { disabled?: boolean | undefined }) {
  const [open, setOpen] = useState(false);
  // The analyst changed the type here: the card says what that does (and does not do) to the rows.
  const [changed, setChanged] = useState(false);
  const listId = useId();
  const now = choices.find((c) => c.id === id) ?? choices[0];
  if (!now) return null;
  const offered =
    words.suggests && words.use ? choices.find((c) => c.id === suggested && c.id !== now.id) : null;
  return (
    <div data-testid="moe-file-offer-deck-type" className="grid gap-1">
      <p className="flex items-baseline gap-1.5 text-[12.5px] text-ink-medium">
        <span>
          {words.label}:{" "}
          <span data-testid="moe-file-offer-deck-type-name" className="text-ink-dark">
            {now.name}
          </span>
        </span>
        {choices.length > 1 ? (
          <>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              data-testid="moe-file-offer-deck-type-change"
              className={LINK}
              disabled={disabled}
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? words.close : words.change}
            </button>
          </>
        ) : null}
      </p>
      {offered ? (
        <p
          data-testid="moe-file-offer-deck-type-suggested"
          className="flex items-baseline gap-1.5 text-[12.5px] text-ink-medium"
          title={offered.when}
        >
          <span>{words.suggests!.replace("{{name}}", offered.name)}</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            data-testid="moe-file-offer-deck-type-use"
            className={LINK}
            disabled={disabled}
            onClick={() => {
              setChanged(true);
              onPick(offered.id);
            }}
          >
            {words.use}
          </button>
        </p>
      ) : null}
      {open ? (
        <ul
          id={listId}
          data-testid="moe-file-offer-deck-type-list"
          className="grid gap-1 border-l-[3px] border-paper-parchment pl-2"
        >
          {choices.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                data-testid={`moe-file-offer-deck-type-${c.id}`}
                aria-pressed={c.id === now.id}
                disabled={disabled}
                className="grid w-full gap-px rounded px-1 py-0.5 text-left hover:bg-paper-parchment disabled:opacity-60"
                onClick={() => {
                  if (c.id !== now.id) setChanged(true);
                  onPick(c.id);
                  setOpen(false);
                }}
              >
                <span
                  className={`text-[13px] ${c.id === now.id ? "font-semibold text-ink-dark" : "text-ink-dark"}`}
                >
                  {c.name}
                </span>
                <span className="text-[12px] text-ink-light">{c.when}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {changed && words.keeps ? (
        <p data-testid="moe-file-offer-deck-type-keeps" className="text-[12.5px] text-ink-medium">
          {words.keeps.replace("{{name}}", now.name)}
        </p>
      ) : null}
    </div>
  );
}

type LookProps = {
  /** The look the deck is made in now. */
  id: string;
  /** The looks Change offers (the gallery). */
  looks: LookSummary[];
  /**
   * A look Moe suggests (one of `looks`): shown as a suggestion with a button, never applied until the analyst takes
   * it. Absent, or the card's own look: no suggestion.
   */
  suggested?: string | undefined;
  /**
   * 3.5.5: Moe's reason for his look ("for a LinkedIn audience") and the look it is for: shown after that look's name,
   * on the look line or the suggestion's, and gone once the analyst picks another.
   */
  why?: { look: string; why: string } | undefined;
  onPick: (id: string) => void;
};

/**
 * Looks (S5): the deck's look, in the deck type line's style: "Look: Classic · Change". Change opens the look gallery
 * (look-gallery.tsx; looks can run to a hundred, so never an inline list). Moe's pick, when it is not the card's look,
 * is a second line ("Moe suggests Ledger · Use it") that changes nothing until pressed. Once the analyst changes the
 * look, one line says what that does: the outline stays, the look changes how the slides are drawn.
 */
function LookLine({
  id,
  looks: cardLooks,
  suggested,
  why,
  onPick,
  disabled,
}: LookProps & { disabled?: boolean | undefined }) {
  const t = useSlidesLines();
  // The gallery offers "Use as workspace default" here too, as it does from the deck's Look menu (staging walk, 26 Nov).
  const workspaceId = useDocumentStore((s) => s.workspaceId);
  // Looks S7: a template read here ("Use my template", staging walk 26 Nov) is listed with the offer's looks at once.
  const [own, setOwn] = useState<LookSummary[]>([]);
  const fresh = own.filter((l) => !cardLooks.some((x) => x.id === l.id));
  // A template read again here replaces its look where the card lists it (27 Nov rewalk).
  const listed = own.length ? cardLooks.map((l) => own.find((x) => x.id === l.id) ?? l) : cardLooks;
  const looks = fresh.length ? withWorkspaceLooks(listed, fresh) : listed;
  const [open, setOpen] = useState(false);
  const [changed, setChanged] = useState(false);
  const change = useRef<HTMLButtonElement>(null);
  const now = looks.find((l) => l.id === id);
  const name = lookName(looks, id);
  const offered = looks.find((l) => l.id === suggested && l.id !== id) ?? null;
  // Moe's reason, after the name of the look it is for ("Editorial, for a LinkedIn audience").
  const reason = (look: string) => (why && why.look === look && why.why ? why.why : null);
  const nowWhy = reason(id);
  const offeredWhy = offered ? reason(offered.id) : null;
  const choose = (next: string) => {
    if (next !== id) setChanged(true);
    onPick(next);
  };
  return (
    <div data-testid="moe-file-offer-look" className="grid gap-1">
      <p className="flex items-center gap-1.5 text-[12.5px] text-ink-medium">
        <span className="flex items-center gap-1.5">
          {t("look")}: {now ? <LookSwatches look={now} className="h-2 w-6" /> : null}
          <span data-testid="moe-file-offer-look-name" className="text-ink-dark">
            {name}
            {nowWhy ? <span data-testid="moe-file-offer-look-why">, {nowWhy}</span> : null}
          </span>
        </span>
        {looks.length > 1 ? (
          <>
            <span aria-hidden="true">·</span>
            <button
              ref={change}
              type="button"
              data-testid="moe-file-offer-look-change"
              className={LINK}
              disabled={disabled}
              aria-haspopup="dialog"
              onClick={() => setOpen(true)}
            >
              {t("look_change")}
            </button>
          </>
        ) : null}
      </p>
      {offered ? (
        <p
          data-testid="moe-file-offer-look-suggested"
          className="flex items-baseline gap-1.5 text-[12.5px] text-ink-medium"
          title={offered.when || undefined}
        >
          <span>
            {t("look_suggests", {
              name: offeredWhy ? `${offered.name}, ${offeredWhy}` : offered.name,
            })}
          </span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            data-testid="moe-file-offer-look-use"
            className={LINK}
            disabled={disabled}
            onClick={() => choose(offered.id)}
          >
            {t("look_use")}
          </button>
        </p>
      ) : null}
      {changed ? (
        <p data-testid="moe-file-offer-look-keeps" className="text-[12.5px] text-ink-medium">
          {t("look_keeps", { name })}
        </p>
      ) : null}
      <LookGallery
        open={open}
        onOpenChange={setOpen}
        looks={looks}
        current={id}
        suggested={suggested}
        onPick={choose}
        busy={!!disabled}
        returnFocusTo={() => change.current}
        {...(workspaceId
          ? {
              workspaceDefault: { workspaceId },
              template: {
                workspaceId,
                onLook: (l: LookSummary) =>
                  setOwn((was) =>
                    was.some((x) => x.id === l.id)
                      ? was.map((x) => (x.id === l.id ? l : x))
                      : [...was, l]
                  ),
              },
            }
          : {})}
        testId="moe-file-offer-look-gallery"
      />
    </div>
  );
}

/**
 * 3.5.5: the deck's reader, under the top line in the deck type line's style: "For the board · Change". Change opens it
 * in place; the card saves it as typed, and Make slides plans the deck for it. A card with no reader offers to name one.
 * 3.5.6: the line reads the reader mid-sentence as the cover's kicker does (readerPhrase): "The board" reads "For the
 * board" here and on the cover, never "For The board"; a name keeps its casing. The box still holds the words as typed.
 */
function ReaderLine({
  value,
  own,
  onReader,
  disabled,
}: {
  /** The reader as the card holds it (maybe edited to blank while typing). */
  value: string;
  /** The offer's own reader: what a blank change keeps, as Start keeps it. */
  own: string;
  onReader: (reader: string) => void;
  disabled?: boolean | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const id = useId();
  const w = READER_WORDS;
  const now = value.trim() || own.trim();
  return (
    <div data-testid="moe-file-offer-reader" className="grid gap-1">
      {editing ? (
        <>
          <WrapEdit
            id={id}
            label={w.label}
            testId="moe-file-offer-reader-input"
            value={value}
            max={READER_CHARS}
            disabled={disabled}
            onChange={onReader}
            onDone={() => setEditing(false)}
          />
          <p className="text-[12px] text-ink-light">{w.replans}</p>
        </>
      ) : (
        <p className="flex items-baseline gap-1.5 text-[12.5px] text-ink-medium">
          <span>
            {now ? (
              <>
                {w.for}{" "}
                <span data-testid="moe-file-offer-reader-name" className="text-ink-dark">
                  {readerPhrase(now)}
                </span>
              </>
            ) : (
              w.none
            )}
          </span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            data-testid="moe-file-offer-reader-change"
            className={LINK}
            disabled={disabled}
            onClick={() => setEditing(true)}
          >
            {now ? w.change : w.name}
          </button>
        </p>
      )}
    </div>
  );
}

/** The deck's one sentence: shown in full, with Edit. It is not a row. */
function ThesisLine({
  thesis,
  disabled,
  onThesis,
}: {
  thesis: string;
  disabled?: boolean;
  onThesis?: (thesis: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const id = useId();
  return (
    <div
      data-testid="moe-file-offer-thesis"
      className="grid gap-px border-l-[3px] border-accent-amber pl-2"
    >
      <div className="flex items-baseline gap-2 text-[12px] text-ink-light">
        <label htmlFor={id}>{THESIS_LABEL}</label>
        {onThesis && !editing ? (
          <button
            type="button"
            data-testid="moe-file-offer-thesis-edit"
            className={LINK}
            disabled={disabled}
            onClick={() => setEditing(true)}
          >
            Edit
          </button>
        ) : null}
      </div>
      {editing && onThesis ? (
        <WrapEdit
          id={id}
          testId="moe-file-offer-thesis-input"
          value={thesis}
          disabled={disabled}
          onChange={onThesis}
          onDone={() => setEditing(false)}
        />
      ) : (
        <p
          data-testid="moe-file-offer-thesis-text"
          className="break-words text-[13.5px] text-ink-dark [text-wrap:pretty]"
        >
          {thesis}
        </p>
      )}
    </div>
  );
}

type Drag = {
  active: boolean;
  start: () => void;
  end: () => void;
  over: () => void;
  drop: () => void;
  /** Move by one place up (-1) or down (+1): the handle's arrow keys. */
  step: (by: number) => void;
};

function OutlineRow({
  row,
  n,
  awaiting,
  disabled,
  dropHere,
  onTitle,
  onRemove,
  onAsk,
  drag,
}: {
  row: DeckOutlineRow;
  n: number;
  awaiting: boolean;
  disabled?: boolean;
  dropHere: boolean;
  onTitle: (title: string) => void;
  onRemove: () => void;
  onAsk?: () => boolean;
  drag?: Drag;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [asked, setAsked] = useState(false);
  const [fromOpen, setFromOpen] = useState(false);
  const places = fromCount(row.from);
  const meta = row.flag || awaiting ? null : materialLine(row);
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!drag) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      drag.step(e.key === "ArrowUp" ? -1 : 1);
    }
  };
  return (
    // The row is a drop target for a dragged row; its handle (a button, with arrow keys) is the keyboard's way.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <li
      data-testid="moe-file-offer-outline-row"
      data-row={row.id}
      data-flagged={row.flag ? "true" : undefined}
      data-drop={dropHere ? "true" : undefined}
      draggable={drag?.active ?? false}
      onDragStart={(e) => {
        if (!drag?.active) return;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", row.id);
      }}
      onDragEnd={() => drag?.end()}
      onDragOver={(e) => {
        if (!drag) return;
        e.preventDefault();
        drag.over();
      }}
      onDrop={(e) => {
        if (!drag) return;
        e.preventDefault();
        drag.drop();
      }}
      className={`grid grid-cols-[12px_1.5rem_minmax(0,1fr)_auto] items-baseline gap-x-1.5 gap-y-0.5 ${
        dropHere ? "border-t-2 border-dashed border-accent-amber pt-1" : ""
      } ${drag?.active ? "opacity-60" : ""}`}
    >
      {drag ? (
        <button
          type="button"
          data-testid="moe-file-offer-outline-grip"
          aria-label={`Move slide ${n}: drag, or use the arrow keys`}
          title="Drag to reorder"
          className="cursor-grab select-none text-[11px] tracking-[-2px] text-ink-light opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
          onMouseDown={drag.start}
          onTouchStart={drag.start}
          onMouseUp={() => {
            if (drag.active) drag.end();
          }}
          onKeyDown={onKey}
        >
          ⋮⋮
        </button>
      ) : (
        <span aria-hidden />
      )}
      <span className="text-[12px] tabular-nums text-ink-light">{n}</span>
      {editing ? (
        <div className="col-start-3 col-end-5">
          <WrapEdit
            id={id}
            label={`Slide ${n}'s title`}
            testId="moe-file-offer-outline-title"
            value={row.title}
            disabled={disabled}
            onChange={onTitle}
            onDone={() => setEditing(false)}
          />
        </div>
      ) : (
        <>
          <span
            id={id}
            data-testid="moe-file-offer-outline-text"
            className="min-w-0 break-words text-[13px] text-ink-dark [text-wrap:pretty]"
          >
            {row.title}
          </span>
          <span className="whitespace-nowrap text-[12px]">
            <button
              type="button"
              data-testid="moe-file-offer-outline-edit"
              aria-label={`Edit slide ${n}'s title`}
              className={LINK}
              disabled={disabled}
              onClick={() => setEditing(true)}
            >
              Edit
            </button>
            <Dot />
            <button
              type="button"
              data-testid="moe-file-offer-outline-remove"
              aria-label={`Remove slide ${n}`}
              className={LINK}
              disabled={disabled}
              onClick={onRemove}
            >
              Remove
            </button>
          </span>
        </>
      )}
      {meta ? (
        <p
          data-testid="moe-file-offer-outline-material"
          className="col-start-3 col-end-5 text-[12px] text-ink-light"
        >
          {meta.key ? (
            <>
              <span
                data-testid="moe-file-offer-outline-key"
                className="font-semibold text-ink-dark"
              >
                {meta.key.figure}
              </span>
              {meta.key.period ? ` (${meta.key.period})` : null}
              {meta.rest.length ? " · " : null}
            </>
          ) : null}
          {meta.rest.join(" · ")}
        </p>
      ) : null}
      {row.note && !row.flag && !awaiting ? (
        <p
          data-testid="moe-file-offer-outline-note"
          className="col-start-3 col-end-5 text-[12px] text-ink-medium"
        >
          <span aria-hidden className="text-ink-light">
            ◦{" "}
          </span>
          {row.note}
        </p>
      ) : null}
      {!row.flag && !awaiting ? (
        places > 1 && !fromOpen ? (
          <p className="col-start-3 col-end-5 text-[12px] text-ink-light">
            <button
              type="button"
              data-testid="moe-file-offer-outline-from-more"
              aria-expanded={false}
              className={LINK}
              onClick={() => setFromOpen(true)}
            >
              From {places} sources ▸
            </button>
          </p>
        ) : (
          <p
            data-testid="moe-file-offer-outline-from"
            className="col-start-3 col-end-5 text-[12px] text-ink-light"
          >
            {row.fromLabel}
          </p>
        )
      ) : null}
      {row.flag ? (
        <p
          data-testid="moe-file-offer-outline-flag"
          role="status"
          className="col-start-3 col-end-5 text-[12.5px] text-ink-medium"
        >
          {row.flag}
          {onAsk ? (
            <>
              {" "}
              <button
                type="button"
                data-testid="moe-file-offer-outline-ask"
                className={LINK}
                disabled={disabled || asked}
                onClick={() => {
                  if (onAsk()) setAsked(true);
                }}
              >
                {ASK_WRITE}
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}

/** A title or the one sentence, edited in place: the whole text wraps, the box grows with it, and a count shows. */
function WrapEdit({
  id,
  label,
  testId,
  value,
  max = TITLE_CHARS,
  disabled,
  onChange,
  onDone,
}: {
  id: string;
  /** The box's name when no label points at it. */
  label?: string;
  testId: string;
  value: string;
  /** The most characters (a title's and the one sentence's by default). */
  max?: number;
  disabled?: boolean | undefined;
  onChange: (value: string) => void;
  onDone: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  useLayoutEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div className="grid gap-0.5">
      <textarea
        ref={ref}
        id={id}
        {...(label ? { "aria-label": label } : {})}
        data-testid={testId}
        rows={1}
        value={value}
        maxLength={max}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            onDone();
          }
        }}
        className="w-full min-w-0 resize-none overflow-hidden rounded-sm border-b border-accent-amber bg-transparent py-0.5 text-[13px] text-ink-dark outline-none disabled:opacity-60"
      />
      <p className="text-right text-[11px] text-ink-light">
        {value.length} / {max}
        <Dot />
        <button type="button" data-testid={`${testId}-done`} className={LINK} onClick={onDone}>
          Done
        </button>
      </p>
    </div>
  );
}
