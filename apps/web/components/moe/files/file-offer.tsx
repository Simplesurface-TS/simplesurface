"use client";

/**
 * Release #73 — a file in the chat (contract §2): the Offer under Moe's line, the running line in the lead-line slot,
 * the Card when it is done, and the stopped/failed line. Each reads its offer or job from the files store by id, so
 * a reloaded chat shows the same thing a live one does, and a job that is still running is followed again.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  deckSplit,
  splitPages,
  MONEY_LINES_DEFAULT,
  STORYLINE_FROM,
  type FileFormat,
} from "@simplesurface/shared";
import { OfficeIcon } from "@/components/icons/office-icon";
import { apiDownloadDocumentAsFile } from "@/lib/api";
import { apiDownloadFileVersion, apiDownloadPdf } from "@/lib/api-files";
import {
  apiDownloadDeck,
  DECK_EXPORT_FAILED,
  deckFileName,
  type DeckExport,
} from "@/lib/api-simpleslides";
import { useDocumentStore } from "@/lib/document-store";
import {
  countShown,
  limitShown,
  outlineShown,
  signOffShown,
  thesisShown,
  deckTypeShown,
  readerShown,
  lookShown,
  useFileJobsStore,
} from "@/lib/file-jobs-store";
import { DEFAULT_LOOK, offerLookSuggested, offerLooks } from "@/lib/looks";
import { DeckLookLine } from "./deck-look-line";
import { ChangeUndo } from "./change-undo";
import { CardName } from "./card-name";
import { formatUsd } from "@/lib/money-format";
import { Choices, Dot } from "@/components/moe/lead/parts";
import { LINK, QUIET } from "@/components/moe/lead/styles";
import { fileWords, offerQuestionLine, titleFromFileName } from "./file-words";
import { SlidesPreview } from "./slides-preview";
import { SimplePagesPreview } from "@/components/simpleslides/pages-preview";
import {
  capLine,
  buildingLine,
  costNotice,
  countsLine,
  endedWhy,
  expectedDoneAt,
  type DoneAt,
  paceLine,
  POLISHING_WORDS,
  staleLine,
  stoppedText,
} from "./card-words";
import { EndedLine, RunningLine, StartOffer } from "./start-card";
import { OutlineCard, outlineHeld } from "./outline-card";
import { CAP_SIGN_OFF, heldWhy, MAKE_AT_TOP_FROM, SIGN_OFF } from "./outline-words";
import { useStorylineStore } from "@/lib/storyline-store";
import { ChangeOffer } from "./change-offer";
import { HELP_SLUGS, HelpLink } from "@/components/help/help-link";

const BILLING_PATH = "/settings/billing";

function FormatIcon({ format }: { format: FileFormat }) {
  if (format === "pptx") return <OfficeIcon kind="ppt" size={14} />;
  if (format === "docx") return <OfficeIcon kind="word" size={14} />;
  return <OfficeIcon kind="excel" size={14} />;
}

/* ───────────────────────── The offer ───────────────────────── */

/**
 * True when something was made in another chat than the one shown: copied in when this chat was branched from that
 * one. Its buttons would act on the other chat (Start would put the file's card there), so it shows read-only, and Moe
 * makes it again here on request. Without a chat id (an older caller), nothing is read-only.
 */
export function isFromAnotherChat(threadId: string | undefined, chatId: string | null): boolean {
  return Boolean(chatId && threadId && threadId !== chatId);
}

/** The line under a file from the chat this one was branched from. */
const FROM_OTHER_CHAT = "From the chat this one was branched from. Ask Moe here to make it again.";

export function FileOfferView({
  offerId,
  onOpen,
  superseded = false,
  reportEmptied = false,
  chatId = null,
  onSend,
}: {
  offerId: string;
  /** Open a finished file as a tab. */
  onOpen: (documentId: string) => void;
  /**
   * Send a message in this chat as the analyst (moe-prompt's send): a first outline's sign-off link is the analyst's
   * go (S6). Absent (a file card shown outside a chat): the link waits.
   */
  onSend?: (text: string) => boolean;
  /** The chat this card is shown in: an offer made in another chat is read-only (isFromAnotherChat). */
  chatId?: string | null;
  /** A newer turn started after this offer. An offer not yet answered then shows nothing. */
  superseded?: boolean;
  /**
   * Undo emptied the report. An unanswered offer made from the report then shows nothing (one made from the chat
   * alone has no report to lose). A file already being made, an answered offer and a finished card always stay.
   */
  reportEmptied?: boolean;
}) {
  const entry = useFileJobsStore((s) => s.offers[offerId]);
  const loadOffer = useFileJobsStore((s) => s.loadOffer);
  const pick = useFileJobsStore((s) => s.pick);
  const setTitle = useFileJobsStore((s) => s.setTitle);
  const setRowTitle = useFileJobsStore((s) => s.setRowTitle);
  const removeRow = useFileJobsStore((s) => s.removeRow);
  const moveRow = useFileJobsStore((s) => s.moveRow);
  const setThesis = useFileJobsStore((s) => s.setThesis);
  const setDeckType = useFileJobsStore((s) => s.setDeckType);
  const setReader = useFileJobsStore((s) => s.setReader);
  const setLook = useFileJobsStore((s) => s.setLook);
  const [signedOff, setSignedOff] = useState(false);
  // 3.5.16: the cap a deck of 40 slides or more was signed off at, on this card (another cap is not signed).
  const [capSigned, setCapSigned] = useState<number | null>(null);
  const storyline = useStorylineStore((s) => s.open);
  const showStoryline = useStorylineStore((s) => s.show);
  const followStoryline = useStorylineStore((s) => s.follow);
  const storylineStatus = useFileJobsStore((s) =>
    storyline ? s.offers[storyline.offerId]?.offer?.status : undefined
  );
  const storylineApart = useFileJobsStore((s) =>
    storyline ? !!s.offers[storyline.offerId]?.offer?.apart : false
  );
  const start = useFileJobsStore((s) => s.start);
  const dismiss = useFileJobsStore((s) => s.dismiss);
  const markFundsOpened = useFileJobsStore((s) => s.markFundsOpened);

  useEffect(() => {
    void loadOffer(offerId);
  }, [offerId, loadOffer]);

  // 3.5.16: Moe changed the storyline open beside the chat (a newer card of this chat replaced it): the pane follows.
  // A chat holds one open card per deck (a newer one replaces it), unless a deck was asked apart (`apart`): then only
  // a card marked replaced is followed. Only the newest turn's card (not superseded) takes the pane, so two cards never
  // hand it back and forth.
  const openDeck = entry?.offer?.outline && entry.offer.status === "open" ? entry.offer : null;
  useEffect(() => {
    if (!storyline || !openDeck || storyline.offerId === offerId) return;
    if (openDeck.threadId !== storyline.threadId) return;
    if (superseded) return;
    if (
      storylineStatus === "replaced" ||
      (storylineStatus !== "started" && !openDeck.apart && !storylineApart)
    )
      followStoryline(offerId);
  }, [storyline, openDeck, offerId, superseded, storylineStatus, storylineApart, followStoryline]);

  if (!entry?.offer) {
    if (!entry?.loadError) return null;
    return (
      <p data-testid="moe-file-offer-error" className={QUIET}>
        {entry.loadError}{" "}
        <button
          type="button"
          className={LINK}
          onClick={() => void loadOffer(offerId, { force: true })}
        >
          Try again
        </button>
      </p>
    );
  }

  const offer = entry.offer;
  if (offer.jobId) {
    return (
      <FileJobView
        jobId={offer.jobId}
        title={offer.documentTitle}
        onOpen={onOpen}
        chatId={chatId}
      />
    );
  }
  const w = fileWords(offer.format);
  const signOff = signOffShown(entry);
  const limit = limitShown(entry);
  // Copied in from the chat this one was branched from: what it was, with no Start, whatever became of it there.
  if (isFromAnotherChat(offer.threadId, chatId)) {
    return (
      <div data-testid="moe-file-offer-readonly" className="mt-2 grid gap-1 text-[13px]">
        <p className="font-medium text-ink-dark">
          {offer.format === "pptx" && offer.documentId === null ? "Slides from the chat" : w.of} (
          {offer.documentTitle})
        </p>
        <p className={QUIET}>{FROM_OTHER_CHAT}</p>
      </div>
    );
  }
  // "Not now": the offer goes; nothing is said about it (the analyst pressed the button).
  if (entry.dismissed || offer.status === "declined") return null;

  // A card a newer, different one replaced (C4b) is an older card: it shows as one does, never as a declined one. A
  // deck card kept apart (walk 26 Nov: a second deck asked for in the same chat) stays while open: the newer answer's
  // card is for another deck.
  const older = (superseded && !offer.apart) || offer.status === "replaced";
  if (older || (reportEmptied && offer.documentId !== null)) return null;

  // A change to slides made earlier (decks S4): its own card, the changes listed.
  if (offer.edit) return <ChangeOffer offerId={offerId} />;

  // A deck with a title field: slides from the chat need no name in brackets (the field below is the name).
  const chatDeck = offer.format === "pptx" && offer.documentId === null;
  // Slides leave out parts that still say "To come" (the server's skipsEmptyParts); DOCX and XLSX keep the whole document.
  const leavesOut =
    offer.format === "pptx" &&
    offer.partsWithMaterial > 0 &&
    offer.partsWithMaterial < offer.partsTotal;
  // A new deck: its outline, as the analyst has kept it on the card.
  const rows = offer.outline ? outlineShown(entry) : null;
  // A first outline awaiting sign-off (S6): its link is the analyst's go, and there is no Make slides yet.
  const awaiting = !!rows && !!offer.firstOutline;
  // 3.5.16: a long deck's storyline is the analyst's and Moe's to edit: a colleague sees it as it stands.
  const theirStoryline =
    !!rows &&
    offer.viewerOwns === false &&
    deckSplit(rows, offer.deckMax ?? rows.length + 1, !!offer.sectionsAsked).total >=
      STORYLINE_FROM;
  // 3.5.16: a deck of 40 slides or more starts only once the analyst signs its cap off here, apart from Make.
  const capAsked = !!rows && !awaiting && !!signOff?.required;
  const capOk = !capAsked || capSigned === signOff?.capUsd;
  const held = (rows ? outlineHeld(rows) : false) || !capOk;
  const make = () => void start(offerId, leavesOut ? { onlyPartsWithMaterial: true } : undefined);
  // Comms: the "?" opens the help page on making a file.
  const headingText = (
    <div className="flex items-center gap-1">
      <p data-testid="moe-file-offer-title" className="font-medium text-ink-dark">
        {rows ? "Slides" : chatDeck ? "Slides from the chat" : w.of}
        {rows || (chatDeck && offer.title !== undefined) ? "" : ` (${offer.documentTitle})`}
      </p>
      <HelpLink slug={HELP_SLUGS.files} topic="Files made from the simpledoc" />
    </div>
  );
  // A long researched outline repeats Make slides at the top, so it is in reach before the rows (S6).
  const heading =
    rows && !awaiting && rows.length >= MAKE_AT_TOP_FROM ? (
      <div className="flex items-baseline justify-between gap-2.5">
        {headingText}
        <button
          type="button"
          data-testid="moe-file-offer-make-top"
          className={`${LINK} text-[12.5px]`}
          disabled={held || entry.starting}
          onClick={make}
        >
          {w.make}
        </button>
      </div>
    ) : (
      headingText
    );
  // Why Start did not go, else why the last change to the card was not saved (S6: changed elsewhere, or not sent yet).
  const startError = entry.startError ? (
    <p data-testid="moe-file-offer-start-error" role="status" className="text-ink-medium">
      {entry.startError}
    </p>
  ) : entry.cardNote ? (
    <p data-testid="moe-file-offer-card-note" role="status" className="text-ink-medium">
      {entry.cardNote}
    </p>
  ) : null;

  if (offer.blocked) {
    const { reason, text } = offer.blocked;
    const n = offer.partsWithMaterial;
    const someParts = n > 0 && n < offer.partsTotal;
    let actions: ReactNode = null;
    if (reason === "balance_low") {
      actions = entry.fundsOpened ? (
        <p data-testid="moe-file-offer-funds-opened">
          Billing opens in a new tab. When you&rsquo;re back,{" "}
          <button
            type="button"
            data-testid="moe-file-offer-check-again"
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
      );
    } else if (reason === "too_short" || reason === "no_report") {
      actions = (
        <Choices
          label="What to do"
          testId="moe-file-offer"
          disabled={entry.starting}
          choices={[
            ...(reason === "too_short" && someParts
              ? [
                  {
                    id: "from-parts",
                    text: `${w.make} from ${n} ${n === 1 ? "part" : "parts"}`,
                    onPick: () => void start(offerId, { onlyPartsWithMaterial: true }),
                  },
                ]
              : []),
            { id: "keep-working", text: "Keep working", onPick: () => dismiss(offerId) },
          ]}
        />
      );
    }
    return (
      <div
        data-testid="moe-file-offer"
        data-blocked={reason}
        className="mt-2 grid gap-2 text-[13px]"
      >
        {heading}
        <p className="text-ink-dark">{text}</p>
        {actions}
        {startError}
      </div>
    );
  }

  // The sign-off: the analyst's go. What they changed on the card is saved on it (S6), and the message waits for a
  // save still on its way, so Moe reads the card as they left it: the message is the go alone.
  const signOffNow = () => {
    if (!onSend || !rows) return;
    if (onSend(`${SIGN_OFF}.`)) setSignedOff(true);
  };
  // 3.5.16: numbered as the deck will be, after its section openers.
  const why =
    rows && !awaiting && rows.length
      ? heldWhy(
          rows,
          offer.deckMax
            ? splitPages(deckSplit(rows, offer.deckMax, !!offer.sectionsAsked)).rows
            : undefined
        )
      : null;
  return (
    <StartOffer
      testId="moe-file-offer"
      heading={heading}
      // The cap Make holds the build to, said before it starts (every deck: pressing Make accepts it). The count is the
      // card's (the cover and a slide a row), the one the build's counter reads; the Sources page comes on top of it.
      signOff={signOff && !awaiting ? capLine(signOff, !!rows) : null}
      // deck-progress: about how long it takes, for the slides the card stands for now.
      estimate={
        rows && !awaiting && offer.pace ? paceLine(offer.pace, { slides: countShown(entry) }) : null
      }
      start={
        awaiting
          ? {
              id: "research",
              text: SIGN_OFF,
              onPick: signOffNow,
              // Sent once; a card shown outside a chat has no send, and no row left has nothing to research.
              disabled: !onSend || signedOff || !rows?.length,
            }
          : {
              id: "make",
              text: w.make,
              // Slides are made from the parts with material (the line above says so); DOCX and XLSX take the whole
              // document.
              onPick: make,
              // A deck waits while a row of its outline has nothing to draw on, or no row is left.
              disabled: held,
            }
      }
      {...(awaiting ? { label: "Sign off the outline" } : {})}
      {...(why
        ? {
            aside: (
              <span
                data-testid="moe-file-offer-outline-held"
                className="text-[12.5px] text-ink-medium"
              >
                {why}
              </span>
            ),
          }
        : {})}
      onNotNow={() => dismiss(offerId)}
      starting={entry.starting}
      error={startError}
    >
      {offer.title !== undefined ? (
        <TitleField
          value={entry.title ?? offer.title}
          disabled={entry.starting}
          onChange={(t) => setTitle(offerId, t)}
        />
      ) : null}
      {rows ? (
        <OutlineCard
          rows={rows}
          // The one sentence's line shows when Moe gave one (blank at Start keeps his, as the title field does).
          {...(offer.thesis ? { thesis: thesisShown(entry) } : {})}
          awaiting={awaiting}
          onTitle={(rowId, t) => setRowTitle(offerId, rowId, t)}
          onRemove={(rowId) => removeRow(offerId, rowId)}
          onMove={(rowId, to) => moveRow(offerId, rowId, to)}
          onThesis={(t) => setThesis(offerId, t)}
          // G2: the deck type line, when the server offers the choice (simpleslides decks).
          {...(offer.deckType && offer.deckTypes?.length && offer.deckTypeWords
            ? {
                deckType: {
                  id: deckTypeShown(entry),
                  choices: offer.deckTypes,
                  words: offer.deckTypeWords,
                  suggested: offer.deckTypeSuggested,
                  onPick: (id: string) => setDeckType(offerId, id),
                },
              }
            : {})}
          // Looks (S5): the look line, when the card offers more than one look (simpleslides decks).
          {...(offerLooks(offer).length > 1
            ? {
                look: {
                  id: lookShown(entry) || DEFAULT_LOOK,
                  looks: offerLooks(offer),
                  suggested: offerLookSuggested(offer),
                  why: offer.lookWhy,
                  onPick: (id: string) => setLook(offerId, id),
                },
              }
            : {})}
          {...(onSend ? { onAsk: onSend } : {})}
          // 3.5.16: a deck made as HTML pages counts its openers and summary; from 13 slides it opens beside the chat.
          deckMax={offer.deckMax}
          sectionsAsked={!!offer.sectionsAsked}
          onOpenStoryline={() => showStoryline(offerId, offer.threadId)}
          disabled={entry.starting || signedOff || theirStoryline}
          // 3.5.5: the reader, changed on the card; Make slides plans the deck for it.
          reader={{
            value: readerShown(entry),
            own: offer.questions.find((q) => q.id === "reader")?.picked ?? "",
            onReader: (r: string) => setReader(offerId, r),
          }}
        />
      ) : null}
      {capAsked && signOff ? (
        <label
          data-testid="moe-file-offer-cap-sign-off"
          className="flex items-baseline gap-2 text-[12.5px] text-ink-dark"
        >
          <input
            type="checkbox"
            data-testid="moe-file-offer-cap-sign-off-box"
            checked={capSigned === signOff.capUsd}
            disabled={entry.starting || theirStoryline}
            onChange={(e) => setCapSigned(e.target.checked ? signOff.capUsd : null)}
          />
          <span>{CAP_SIGN_OFF(formatUsd(signOff.capUsd), signOff.slides)}</span>
        </label>
      ) : null}
      {limit ? (
        <p data-testid="moe-file-offer-limit" className="text-[12.5px] text-ink-medium">
          {limit}
        </p>
      ) : null}
      {offer.note ? (
        <p data-testid="moe-file-offer-note" className="text-[12.5px] text-ink-medium">
          {offer.note}
        </p>
      ) : null}
      {leavesOut ? (
        <p data-testid="moe-file-offer-to-come" className="text-[12.5px] text-ink-medium">
          {offer.partsTotal - offer.partsWithMaterial} of {offer.partsTotal} parts still{" "}
          {offer.partsTotal - offer.partsWithMaterial === 1 ? "says" : "say"} &ldquo;To come&rdquo;;
          the slides leave {offer.partsTotal - offer.partsWithMaterial === 1 ? "it" : "them"} out.
        </p>
      ) : null}
      {offer.questions.map((q) => {
        // A deck's reader is the outline card's own line, with Change (3.5.5).
        if (rows && q.id === "reader") return null;
        // One option is no choice: a plain line ("For partners"), never a link to click. Start still sends it.
        const line = offerQuestionLine(q);
        return line !== null ? (
          <p
            key={q.id}
            data-testid={`moe-file-offer-q-${q.id}`}
            className="text-[12.5px] text-ink-medium"
          >
            {line}
          </p>
        ) : (
          <div key={q.id} className="grid gap-1.5">
            <p className="text-[12px] text-ink-light">{q.label}</p>
            <Choices
              label={q.label}
              testId={`moe-file-offer-q-${q.id}`}
              chosen={String(q.options.indexOf(entry.answers[q.id] ?? q.picked))}
              disabled={entry.starting}
              choices={q.options.map((o, i) => ({
                id: String(i),
                text: o,
                onPick: () => pick(offerId, q.id, o),
              }))}
            />
          </div>
        );
      })}
    </StartOffer>
  );
}

/**
 * A deck's title, which the analyst can change before Start: it is the cover, the eyebrow and footer of every slide,
 * and the file's name. Blank at Start keeps the offer's own title.
 */
function TitleField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  onChange: (title: string) => void;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-[12px] text-ink-light">
        Title
      </label>
      <input
        id={id}
        data-testid="moe-file-offer-title-input"
        type="text"
        value={value}
        maxLength={200}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full min-w-0 rounded-sm border-b border-paper-parchment bg-transparent py-1 text-[13px] text-ink-dark outline-none focus-visible:border-accent-amber disabled:opacity-60"
      />
    </div>
  );
}

/* ───────────────────────── The job: running, card, stopped ───────────────────────── */

async function downloadFile(
  documentId: string,
  fileName: string,
  /** An earlier version of the file (file_versions), not the file as it is now. */
  version?: number
): Promise<void> {
  const workspaceId = useDocumentStore.getState().workspaceId;
  if (!workspaceId) throw new Error("No workspace is open.");
  const bytes = version
    ? await apiDownloadFileVersion(workspaceId, documentId, version)
    : await apiDownloadDocumentAsFile(workspaceId, documentId);
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The stopped or failed line with what it cost: "The slides stopped before they finished · 5¢ · not charged", or
 * "… finished. The charge didn't save. It cost 5¢." A job that cost nothing says so with the same words an account
 * never charged gets ("… finished · not charged"), so every ending states its figure.
 */
/** A change to slides whose every part was declined: the file is as it was. */
const UNCHANGED_LINE = "Nothing changed in the slides.";

export function endedText(line: string, job: Parameters<typeof costNotice>[0]): string {
  const notice = costNotice(job);
  // A charge that could not be written, with no amount to name, is not "not charged": the line stays alone.
  if (!notice)
    return job.settlementFailed
      ? line
      : `${line.replace(/\.$/, "")} · ${MONEY_LINES_DEFAULT.not_charged}`;
  return notice.kind === "cost"
    ? `${line.replace(/\.$/, "")} · ${notice.text}`
    : `${line} The charge didn't save. It cost ${formatUsd(notice.usd)}.`;
}

/** The time now, refreshed every `everyMs` while `active`: the running line's "about a minute left" moves on. */
export function useNow(active: boolean, everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [active, everyMs]);
  return now;
}

/** A file made on request (a PDF, or a deck's PPTX): not asked yet, being made, or ready to save from its own link. */
type MadeState =
  | { status: "idle" }
  | { status: "making" }
  | { status: "ready"; url: string; fileName: string };

/** The card's Download items: the file's own format ("file") and its PDF. */
type MadeKey = "file" | "pdf";
const NOT_MADE: Record<MadeKey, MadeState> = { file: { status: "idle" }, pdf: { status: "idle" } };

/** Save a file the card has made through a link, as the browser saves a link the analyst presses. */
function saveFrom(url: string, fileName: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function FileJobView({
  jobId,
  title,
  onOpen,
  chatId = null,
}: {
  jobId: string;
  /** The report's title, when the offer is known; else the file's own name. */
  title?: string;
  onOpen: (documentId: string) => void;
  /**
   * The chat this card is shown in. A file made in another chat (copied in by a branch) keeps Open and Download, but
   * not Stop or Try again: those act on the other chat. (The card offers no other format: Moe never suggests a
   * file unasked, C12.)
   */
  chatId?: string | null;
}) {
  const entry = useFileJobsStore((s) => s.jobs[jobId]);
  // 3.5.11: the made file's name as the files list has it now (renamed in the list, on its tab, here or by Moe).
  const listedTitle = useDocumentStore((s) => {
    const id = entry?.job?.documentId;
    return id ? s.docsById[id]?.title : undefined;
  });
  const watchJob = useFileJobsStore((s) => s.watchJob);
  const stop = useFileJobsStore((s) => s.stop);
  const createOffer = useFileJobsStore((s) => s.createOffer);
  const start = useFileJobsStore((s) => s.start);
  const [retryOfferId, setRetryOfferId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [made, setMade] = useState<Record<MadeKey, MadeState>>(NOT_MADE);
  const [earlierMaking, setEarlierMaking] = useState(false);
  // Looks changed from this card: its pages are then the deck's as it is now (27 Nov walk).
  const [lookChanges, setLookChanges] = useState(0);
  const now = useNow(entry?.job?.status === "running");
  // The moment the running line expects the file done: it only ever moves earlier, so the time left never rises.
  const doneAt = useRef<{ jobId: string; at: DoneAt | undefined } | null>(null);

  useEffect(() => {
    watchJob(jobId);
  }, [jobId, watchJob]);

  // A made file's address lives as long as the card does.
  const fileUrl = made.file.status === "ready" ? made.file.url : null;
  const pdfUrl = made.pdf.status === "ready" ? made.pdf.url : null;
  useEffect(() => {
    return () => {
      if (fileUrl) URL.revokeObjectURL(fileUrl);
    };
  }, [fileUrl]);
  useEffect(() => {
    return () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    };
  }, [pdfUrl]);

  if (retryOfferId) return <FileOfferView offerId={retryOfferId} onOpen={onOpen} />;
  const job = entry?.job;
  if (!job) {
    return entry?.loadError ? (
      <p data-testid="moe-file-job-error" className={QUIET}>
        {entry.loadError}
      </p>
    ) : null;
  }
  const w = fileWords(job.format);
  const readOnly = isFromAnotherChat(job.threadId, chatId);

  if (job.status === "running") {
    const before = doneAt.current?.jobId === jobId ? doneAt.current.at : undefined;
    const doneAtMs = expectedDoneAt(job, before);
    doneAt.current = { jobId, at: doneAtMs };
    // One line: the stage the file is at, how long is left (or that it is taking longer than usual), and Stop (F1 timer:
    // card-words buildingLine, from the server's running line).
    const openable = job.openable?.documentId;
    return (
      <RunningLine
        testId="moe-file-job"
        line={
          openable ? (
            <>
              <span data-testid="moe-file-job-polishing">{POLISHING_WORDS.line}</span>
              <Dot />
              <button
                type="button"
                data-testid="moe-file-job-open"
                className={LINK}
                onClick={() => onOpen(openable)}
              >
                {POLISHING_WORDS.open}
              </button>
            </>
          ) : (
            buildingLine(job, now, doneAtMs)
          )
        }
        // A deck being saved shows no Stop: its maker is done and the server keeps the deck (CTO, 8 Dec).
        {...(readOnly || job.saving ? {} : { onStop: () => void stop(jobId) })}
        stopping={entry?.stopping}
        stopError={entry?.stopError}
      >
        {job.deck === "simpleslides" ? (
          <div className="mt-2">
            <SimplePagesPreview jobId={jobId} made={job.progress?.done ?? 0} />
          </div>
        ) : job.format === "pptx" && job.preview ? (
          <div className="mt-2">
            <SlidesPreview jobId={jobId} fileReady={false} />
          </div>
        ) : null}
      </RunningLine>
    );
  }

  const tryAgain = async () => {
    setRetrying(true);
    setNote(null);
    try {
      // A new offer. A new deck's carries the outline, title and reader the analyst agreed (copied from this job's
      // offer), a workbook's its exact title and assumptions, and shows its price and balance again before anything
      // runs. A change to a deck is the same change the
      // analyst already pressed Change for (walk 10 Nov: Try again only brought the card back), so it starts at once,
      // at the new offer's price; a refusal (a low balance, a slide that waits) shows on its card.
      const offerId = await createOffer({
        threadId: job.threadId,
        format: job.format,
        againOf: job.id,
      });
      setRetryOfferId(offerId);
      if (useFileJobsStore.getState().offers[offerId]?.offer?.edit) void start(offerId);
    } catch {
      setNote("Couldn't get a new price for it. Try again.");
    } finally {
      setRetrying(false);
    }
  };
  const retryAction = (on: boolean) =>
    on && !readOnly
      ? [{ id: "retry", text: "Try again", disabled: retrying, onClick: () => void tryAgain() }]
      : [];

  if (job.status === "failed" || job.status === "stopped") {
    return (
      // What it metered up to the stop or failure is charged (the one billing rule), and said here when it is.
      <EndedLine
        testId="moe-file-job"
        status={job.status}
        // A simpleslides deck says who stopped it and what was charged (deck-progress); any other file as before.
        text={
          job.status === "failed"
            ? endedText(w.failed, job)
            : job.deck === "simpleslides"
              ? stoppedText(job)
              : endedText(w.stopped, job)
        }
        // A failure the same material would repeat offers no Try again; its line says what would help instead.
        actions={retryAction(!job.repeats)}
        {...(job.repeats
          ? { note: job.endedNote }
          : { why: endedWhy(job.status, job.endedNote, job.deck === "simpleslides"), note })}
      />
    );
  }

  // A change to slides that changed nothing (every part declined, tester 10 Nov): never a finished file. One line says
  // so with what it cost, and the reasons under it; the file is as it was, so no Download and no earlier version. One
  // stopped by the change's cost limit offers Try again: a retry may get past it.
  if (job.status === "done" && job.edited?.unchanged)
    return (
      <EndedLine
        testId="moe-file-job"
        status="unchanged"
        text={endedText(UNCHANGED_LINE, job)}
        actions={retryAction(!!job.edited.retry)}
        note={note ?? job.edited.line}
      />
    );

  // Done: the card. The file's name (it opens the file), the count only when it differs from the ask, the charge (the
  // one billing rule), and Download. Nothing else: what is worth saying about the file, Moe says in its reply (CEO,
  // 22 Oct).
  // The file's name as the files list has it now, else the job's own. `title` is the simpledoc title and can be a
  // correction message. A deck's name is all its own (no extension to drop).
  const listedName = listedTitle
    ? job.deck === "simpleslides"
      ? listedTitle
      : titleFromFileName(listedTitle)
    : "";
  const name =
    listedName ||
    (job.fileName ? titleFromFileName(job.fileName) : "") ||
    title ||
    titleFromFileName(null);
  // What it cost, once (the job has ended): "19¢", or "19¢ · not charged" on an unmetered account.
  const notice = costNotice(job);
  const money = !notice
    ? null
    : notice.kind === "cost"
      ? notice.text
      : `The charge didn't save. It cost ${formatUsd(notice.usd)}`;
  const counts = countsLine(job);
  const fileName =
    (job.deck !== "simpleslides" && listedTitle) || job.fileName || `${name}.${job.format}`;
  const documentId = job.documentId;
  // A simpleslides deck, new or changed: its stored file is the deck's JSON, never a file to hand out. Its PPTX and PDF
  // are made by the deck's own exporter, as the deck's Download in the documents list makes them.
  const isDeck = job.deck === "simpleslides";
  const download = async () => {
    if (!documentId) return;
    setNote(null);
    try {
      await downloadFile(documentId, fileName);
    } catch {
      setNote("Couldn't download it. Try again.");
    }
  };
  // A file made on request (a deck's PPTX, any PDF) can take a while, so its menu item says it is working. A file's PDF
  // is then saved from the item itself (a real link the analyst presses), because a download started long after the
  // click can be blocked; a deck's file is made again on every press (below).
  const makeOnRequest = async (key: MadeKey) => {
    if (made[key].status === "making" || !documentId) return;
    setNote(null);
    setMade((m) => ({ ...m, [key]: { status: "making" } }));
    const format: DeckExport = key === "pdf" ? "pdf" : "pptx";
    try {
      let blob: Blob;
      let saveAs: string;
      if (isDeck) {
        blob = await apiDownloadDeck(documentId, format);
        saveAs = deckFileName(name, format);
      } else {
        blob = new Blob([await apiDownloadPdf(documentId)], { type: "application/pdf" });
        saveAs = `${fileName.replace(/\.(pptx|docx|xlsx)$/i, "")}.pdf`;
      }
      const url = URL.createObjectURL(blob);
      if (isDeck) {
        // A deck changes where it is (its look, its words; from this card, the viewer or Moe), so each press makes its
        // file from the deck as it is now: no link to a file made before is kept (27 Nov walk: a PPTX downloaded after a
        // look change was the one made before it, byte for byte). As the documents list and Earlier version save it.
        setMade((m) => ({ ...m, [key]: { status: "idle" } }));
        saveFrom(url, saveAs);
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        return;
      }
      setMade((m) => ({ ...m, [key]: { status: "ready", url, fileName: saveAs } }));
      saveFrom(url, saveAs);
    } catch (err) {
      setMade((m) => ({ ...m, [key]: { status: "idle" } }));
      setNote(
        isDeck
          ? err instanceof Error && err.message
            ? err.message
            : DECK_EXPORT_FAILED[format]
          : "Couldn't make the PDF. Try again, or download the file."
      );
    }
  };
  const meta = [counts, staleLine(job), money].filter((m): m is string => m !== null);
  // A change to slides made earlier (decks S4): what changed, from the server's code, and the version before it.
  const edited = job.edited ?? null;
  const earlier = async () => {
    if (!edited?.earlier || earlierMaking) return;
    setNote(null);
    try {
      if (isDeck) {
        // A deck's earlier version is its PPTX, made from that version by the deck's exporter: never its stored JSON.
        setEarlierMaking(true);
        const blob = await apiDownloadDeck(edited.fileId, "pptx", edited.earlier);
        const url = URL.createObjectURL(blob);
        const base = deckFileName(name, "pptx").replace(/\.pptx$/, "");
        saveFrom(url, `${base} (earlier version).pptx`);
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else {
        await downloadFile(
          edited.fileId,
          `${fileName.replace(/\.pptx$/i, "")} (earlier version).pptx`,
          edited.earlier
        );
      }
    } catch {
      setNote("Couldn't download the earlier version. Try again.");
    } finally {
      setEarlierMaking(false);
    }
  };
  return (
    <div
      data-testid="moe-file-card"
      className="mt-2 grid gap-1 border-y border-paper-parchment py-2.5 text-[13px]"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex-shrink-0">
          {job.deck === "simpleslides" ? (
            <OfficeIcon kind="simpleslides" size={14} />
          ) : (
            <FormatIcon format={job.format} />
          )}
        </span>
        <CardName
          documentId={documentId ?? null}
          name={name}
          // 3.5.11: a deck is renamed from its card too (other files from the files list).
          canRename={isDeck && !readOnly}
          onOpen={onOpen}
          onError={setNote}
        />
        {meta.length ? (
          <span data-testid="moe-file-card-meta" className="text-[12.5px] text-ink-medium">
            {meta.join(" · ")}
          </span>
        ) : null}
        {/* A simpleslides deck downloads as PPTX and PDF, both made by the deck's exporter. */}
        {documentId ? (
          <DownloadMenu
            format={job.format}
            deck={isDeck}
            made={made}
            onFile={() => void (isDeck ? makeOnRequest("file") : download())}
            onPdf={() => void makeOnRequest("pdf")}
          />
        ) : null}
      </div>
      {edited ? (
        <p data-testid="moe-file-card-edited" className="text-[12.5px] text-ink-dark">
          {edited.line}
          {edited.earlier ? (
            <>
              {" "}
              <button
                type="button"
                data-testid="moe-file-card-earlier"
                className={LINK}
                disabled={earlierMaking}
                onClick={() => void earlier()}
              >
                {earlierMaking ? "Making the earlier version…" : "Earlier version"}
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {/* 3.5.12: Moe's change to a deck is kept, or undone here; the earlier version stays in Versions either way. */}
      {isDeck && edited?.earlier && edited.now && !readOnly ? (
        <ChangeUndo
          fileId={edited.fileId}
          earlier={edited.earlier}
          now={edited.now}
          onChanged={() => setLookChanges((n) => n + 1)}
        />
      ) : null}
      {/* Looks (S5): a simpleslides deck's look, changed here as in the editor (a code-only change, a version). */}
      {documentId && job.deck === "simpleslides" && !readOnly ? (
        <DeckLookLine documentId={documentId} onChanged={() => setLookChanges((n) => n + 1)} />
      ) : null}
      {job.madeLine ? (
        <p data-testid="moe-file-card-made" className="text-[12.5px] text-ink-dark">
          {job.madeLine}
        </p>
      ) : null}
      {job.titlesLine ? (
        <p data-testid="moe-file-card-titles" className="text-[12.5px] text-ink-dark">
          {job.titlesLine}
        </p>
      ) : null}
      {job.leftOutLine ? (
        <p data-testid="moe-file-card-left-out" className="text-[12.5px] text-ink-dark">
          {job.leftOutLine}
        </p>
      ) : null}
      {job.deck === "simpleslides" ? (
        <SimplePagesPreview
          jobId={jobId}
          made={-1}
          changed={documentId ? { documentId, n: lookChanges } : undefined}
        />
      ) : job.format === "pptx" && job.preview ? (
        <SlidesPreview jobId={jobId} fileReady={!!documentId} />
      ) : null}
      {note ? (
        <p role="status" data-testid="moe-file-card-note" className="text-[12.5px] text-ink-medium">
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** The formats a file downloads as: its own, and a PDF where the server renders one (DOCX and PPTX). */
const PDF_FORMATS: ReadonlySet<FileFormat> = new Set<FileFormat>(["docx", "pptx"]);

/**
 * One Download control. A file with a PDF rendition opens a small menu of its formats ("PPTX", "PDF"); an XLSX file has
 * one format, so Download saves it straight away. A simpleslides deck's menu is "PPTX" and "PDF", each made on request
 * by the deck's exporter on every press, so each says it is working and the file is then saved.
 */
function DownloadMenu({
  format,
  deck = false,
  made,
  onFile,
  onPdf,
}: {
  format: FileFormat;
  deck?: boolean;
  made: Record<MadeKey, MadeState>;
  onFile: () => void;
  onPdf: () => void;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  if (!deck && !PDF_FORMATS.has(format)) {
    return (
      <button
        type="button"
        data-testid="moe-file-card-download"
        className={`${LINK} ml-auto text-[12.5px]`}
        onClick={onFile}
      >
        Download
      </button>
    );
  }
  const item = "text-left text-[12.5px] " + LINK;
  return (
    <span className="relative ml-auto inline-flex items-center gap-2 text-[12.5px]">
      <button
        type="button"
        data-testid="moe-file-card-download"
        className={LINK}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((v) => !v)}
      >
        Download
      </button>
      {open ? (
        <span
          id={menuId}
          data-testid="moe-file-card-formats"
          className="inline-flex items-center gap-2"
        >
          <MadeItem
            testId="moe-file-card-format-file"
            className={item}
            label={deck ? "PPTX" : format.toUpperCase()}
            // A file's own format saves at once; a deck's PPTX is made on request.
            state={deck ? made.file : { status: "idle" }}
            onPick={onFile}
          />
          <MadeItem
            testId="moe-file-card-format-pdf"
            className={item}
            label="PDF"
            state={made.pdf}
            onPick={onPdf}
          />
        </span>
      ) : null}
    </span>
  );
}

/** One Download item: a button, "Making the PDF…" while it is made, then a link that saves what was made. */
function MadeItem({
  testId,
  className,
  label,
  state,
  onPick,
}: {
  testId: string;
  className: string;
  label: string;
  state: MadeState;
  onPick: () => void;
}) {
  if (state.status === "ready")
    return (
      <a data-testid={testId} className={className} href={state.url} download={state.fileName}>
        {label}
      </a>
    );
  return (
    <button
      type="button"
      data-testid={testId}
      className={className}
      disabled={state.status === "making"}
      onClick={onPick}
    >
      {state.status === "making" ? `Making the ${label}…` : label}
    </button>
  );
}
