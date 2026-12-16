"use client";

/**
 * Decks S4 — the change card: "Change slides 2 and 7 of The Inference Market", each change in the analyst's words, and
 * the new title when one was asked for. Start changes the same file in place (the earlier version is kept); Moe never
 * says it is changed before the file holds it.
 *
 * chat-copy-1 (walk 8 Dec, "extend to 25 slides": 14 new slides, two lines each telling the analyst to ask Moe, and a
 * dead button): new slides are grouped by the slide they follow, one line each, under one line that names that slide;
 * one status line says what waits for the whole card (never the analyst's step: Moe's); and the button shows only when
 * it can act (Not now stays).
 *
 * A new slide, and a change that names what its new words are made from, says what it draws on, as an outline row does
 * (C3b; a change since 4 Nov); one with nothing to draw on says so, and the card's button waits until Moe has written it
 * and offered the change again. So does a slide drawn as figure tiles with too few figures in reach (`waits`). A slide
 * whose layout is the analyst's own (added by hand, or with pictures or charts they put on it) says before Start that
 * only its words can change; the button does not wait for that. Each row names its slide by number and by its headline as
 * the deck's newest saved file shows it (`seen`, the server's words), so a wrong slide is caught before Start.
 */

import type { FileOffer } from "@simplesurface/shared";
import { Choices } from "@/components/moe/lead/parts";
import { LINK } from "@/components/moe/lead/styles";
import { useFileJobsStore } from "@/lib/file-jobs-store";
import { changingWords, paceLine } from "./card-words";
import { StartOffer } from "./start-card";

const BILLING_PATH = "/settings/billing";

type Change = NonNullable<FileOffer["edit"]>["changes"][number];

/** A row that holds the card's button: a flagged new slide, or a change whose flag waits (as a flagged outline row). */
const waits = (c: Change): boolean => (c.kind === "add" ? !!c.flag : !!c.waits);

/** A new slide that names what it is made from (its own flag then says what is missing there: unread, unsourced…). */
const names = (c: Change): boolean =>
  !!(
    c.from?.answers?.length ||
    c.from?.answerParts?.length ||
    c.from?.parts?.length ||
    c.from?.files?.length
  );

/** A new slide that waits and names nothing: said for them all in the card's one line, not row by row. */
const bare = (c: Change): boolean => c.kind === "add" && waits(c) && !names(c);

/** The card's one line while a row waits: what waits, and that Moe does the next step (chat-copy-1). */
export function changeHeld(changes: readonly Change[]): string | null {
  const adds = changes.filter((c) => c.kind === "add");
  const addsWaiting = adds.filter(bare).length;
  // A waiting new slide that names its material carries its own note on its row (what is missing there).
  const addsNoted = adds.some((c) => waits(c) && names(c));
  const slides = [
    ...new Set(changes.filter((c) => c.kind !== "add" && waits(c)).map((c) => c.slide)),
  ].sort((a, z) => a - z);
  const parts: string[] = [];
  if (addsWaiting)
    parts.push(
      addsWaiting === 1
        ? adds.length === 1
          ? "The new slide has nothing to draw on yet: Moe writes what it shows before the deck can change."
          : "1 of the new slides has nothing to draw on yet: Moe writes what it shows before the deck can change."
        : `${addsWaiting === adds.length ? `The ${addsWaiting}` : `${addsWaiting} of the`} new slides have nothing to draw on yet: Moe writes what they show before the deck can change.`
    );
  if (addsNoted)
    parts.push("The change waits for the new slides whose notes say what they still need.");
  if (slides.length)
    parts.push(
      `The change waits for ${slides.length === 1 ? "slide" : "slides"} ${listed(slides)}, as ${slides.length === 1 ? "its note says" : "their notes say"}.`
    );
  return parts.length ? parts.join(" ") : null;
}

const listed = (ns: readonly number[]): string =>
  ns.length <= 1 ? ns.join("") : `${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}`;

/** The card's rows in order: a change on its own, or the new slides after one slide together, at the first one's place. */
type Row =
  | { add: false; c: Change; i: number }
  | { add: true; slide: number; items: { c: Change; i: number }[] };

function rowsOf(changes: readonly Change[]): Row[] {
  const rows: Row[] = [];
  const groups = new Map<number, Extract<Row, { add: true }>>();
  changes.forEach((c, i) => {
    if (c.kind !== "add") return void rows.push({ add: false, c, i });
    const g = groups.get(c.slide);
    if (g) return void g.items.push({ c, i });
    const row = { add: true as const, slide: c.slide, items: [{ c, i }] };
    groups.set(c.slide, row);
    rows.push(row);
  });
  return rows;
}

export function ChangeOffer({ offerId }: { offerId: string }) {
  const entry = useFileJobsStore((s) => s.offers[offerId]);
  const start = useFileJobsStore((s) => s.start);
  const dismiss = useFileJobsStore((s) => s.dismiss);
  const loadOffer = useFileJobsStore((s) => s.loadOffer);
  const markFundsOpened = useFileJobsStore((s) => s.markFundsOpened);
  const offer = entry?.offer;
  const edit = offer?.edit;
  if (!offer || !edit) return null;
  const kind = (c: (typeof edit.changes)[number]) => c.kind ?? "change";
  const onlyChanges = edit.changes.every((c) => kind(c) === "change");
  const slides = [...new Set(edit.changes.map((c) => c.slide))].sort((a, z) => a - z);
  const heading = (
    <p data-testid="moe-file-offer-title" className="font-medium text-ink-dark">
      {onlyChanges
        ? `Change ${changingWords({ slides, title: !!edit.title })} of ${offer.documentTitle}`
        : `Change ${offer.documentTitle}`}
    </p>
  );
  const rows = rowsOf(edit.changes);
  /** A new slide's one line: its point, and what it is made from when it has something (a waiting one is marked only
   * when some of the new slides have what they need, else the status line says it for all). */
  const someAddsReady = edit.changes.some((c) => c.kind === "add" && !waits(c));
  const addLine = ({ c, i }: { c: Change; i: number }) => (
    <li
      key={`add-${c.slide}-${i}`}
      data-testid="moe-file-offer-change"
      data-flagged={waits(c) ? "true" : undefined}
      className={waits(c) && someAddsReady ? "text-ink-medium" : undefined}
    >
      {c.headline || c.change}
      {waits(c) && names(c) && c.flag ? (
        <span className="text-[12px] text-ink-medium">
          {" · "}
          <span data-testid="moe-file-offer-change-flag" role="status">
            {c.flag}
          </span>
        </span>
      ) : null}
      {!waits(c) && c.fromLabel ? (
        <span className="text-[12px] text-ink-light">
          {" · "}
          <span data-testid="moe-file-offer-change-from">{c.fromLabel}</span>
        </span>
      ) : null}
    </li>
  );
  const list = (
    <ul data-testid="moe-file-offer-changes" className="grid gap-1 text-[12.5px] text-ink-dark">
      {rows.map((r) =>
        r.add ? (
          <li
            key={`adds-${r.slide}-${r.items[0]!.i}`}
            data-testid="moe-file-offer-change-adds"
            className="grid gap-0.5"
          >
            <span data-testid="moe-file-offer-change-slide" className="text-ink-medium">
              {r.items[0]!.c.seen ??
                (r.items.length === 1
                  ? `Add a slide after ${r.slide}`
                  : `Add ${r.items.length} slides after ${r.slide}`)}
              :
            </span>
            <ul className="grid gap-0.5 pl-3">{r.items.map(addLine)}</ul>
          </li>
        ) : (
          <li
            key={`${kind(r.c)}-${r.c.slide}-${r.i}`}
            data-testid="moe-file-offer-change"
            data-flagged={waits(r.c) ? "true" : undefined}
            className="grid gap-0.5"
          >
            {kind(r.c) === "remove" ? (
              <span data-testid="moe-file-offer-change-slide" className="text-ink-medium">
                {r.c.seen ?? `Remove slide ${r.c.slide}`}
              </span>
            ) : kind(r.c) === "move" ? (
              // 3.5.12: a move is code's; the slide keeps its words and figures.
              <span data-testid="moe-file-offer-change-slide" className="text-ink-medium">
                {r.c.seen ?? `Move slide ${r.c.slide} to ${r.c.to ?? ""}`}
              </span>
            ) : (
              <span>
                <span data-testid="moe-file-offer-change-slide" className="text-ink-medium">
                  {r.c.seen ?? `Slide ${r.c.slide}`}:
                </span>{" "}
                {r.c.change}
              </span>
            )}
            {kind(r.c) === "change" && r.c.fromLabel ? (
              <p data-testid="moe-file-offer-change-from" className="text-[12px] text-ink-light">
                {r.c.fromLabel}
              </p>
            ) : null}
            {r.c.flag ? (
              <p
                data-testid="moe-file-offer-change-flag"
                role="status"
                className="text-[12.5px] text-ink-medium"
              >
                {r.c.flag}
              </p>
            ) : null}
          </li>
        )
      )}
      {edit.title ? (
        <li>
          <span className="text-ink-medium">Title:</span> {edit.title}
        </li>
      ) : null}
    </ul>
  );
  // A row that waits holds the card's button, as a flagged outline row holds Make slides.
  const held = changeHeld(edit.changes);
  const heldLine = held ? (
    <p
      data-testid="moe-file-offer-change-held"
      role="status"
      className="text-[12.5px] text-ink-medium"
    >
      {held}
    </p>
  ) : null;
  // More changes asked than one card holds: the card says only the first are on it (copy:slides.CHANGES_CUT).
  const note = offer.note ? (
    <p data-testid="moe-file-offer-note" className="text-[12.5px] text-ink-medium">
      {offer.note}
    </p>
  ) : null;
  const startError = entry.startError ? (
    <p data-testid="moe-file-offer-start-error" role="status" className="text-ink-medium">
      {entry.startError}
    </p>
  ) : null;
  if (offer.blocked) {
    return (
      <div
        data-testid="moe-file-offer"
        data-blocked={offer.blocked.reason}
        className="mt-2 grid gap-2 text-[13px]"
      >
        {heading}
        {list}
        {heldLine}
        {note}
        <p className="text-ink-dark">{offer.blocked.text}</p>
        {offer.blocked.reason === "balance_low" ? (
          entry.fundsOpened ? (
            <p data-testid="moe-file-offer-funds-opened">
              Billing opens in a new tab. When you&rsquo;re back,{" "}
              <button
                type="button"
                className={LINK}
                onClick={() => void loadOffer(offerId, { force: true })}
              >
                check again
              </button>
              .
            </p>
          ) : (
            <Choices
              label="What to do"
              testId="moe-file-offer"
              choices={[
                {
                  id: "add-funds",
                  text: "Add funds",
                  onPick: () => {
                    window.open(BILLING_PATH, "_blank", "noopener");
                    markFundsOpened(offerId);
                  },
                },
                { id: "not-now", text: "Not now", onPick: () => dismiss(offerId) },
              ]}
            />
          )
        ) : null}
        {startError}
      </div>
    );
  }
  return (
    <StartOffer
      testId="moe-file-offer"
      heading={heading}
      // chat-copy-1: no button while a row waits (a button that can't act read as a dead link); Not now stays.
      start={
        held
          ? null
          : {
              id: "make",
              text:
                onlyChanges && !slides.length
                  ? "Change the title"
                  : onlyChanges
                    ? "Change slides"
                    : "Change the deck",
              onPick: () => void start(offerId),
            }
      }
      // deck-progress: about how long it takes, for the slides it writes (a new one, a changed one).
      estimate={
        offer.pace
          ? paceLine(offer.pace, {
              adds: edit.changes.filter((c) => kind(c) === "add").length,
              changed: edit.changes.filter((c) => kind(c) === "change").length,
            })
          : null
      }
      onNotNow={() => dismiss(offerId)}
      starting={entry.starting}
      error={startError}
      label="Change it"
    >
      {list}
      {heldLine}
      {note}
    </StartOffer>
  );
}
