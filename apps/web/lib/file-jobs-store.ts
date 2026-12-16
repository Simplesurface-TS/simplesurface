"use client";

/**
 * Release #73 — the files Moe offers and makes in the chat: offers (what a file would be, before anything runs) and
 * jobs (a file being made), keyed by id. Replaces deck-builds-store, which followed decks started from the old
 * "Create slides" window.
 *
 * A job outlives the message it was started from and the page it was started on, so the page holds it here, not
 * the chat row. Polling is a timeout chain, every POLL_MS while the tab is in view. A hidden tab parks the chain (no
 * reads) and picks it up when it is in view again; a tab that comes back after a while away (lib/use-came-back.ts)
 * reads each job at once. After a reload the chat reads its `file_offer` / `file_job` segments and
 * calls `loadOffer` / `watchJob`, so a job that is still running is followed again and a finished one shows its card.
 *
 * S6: a new deck's card edits (rows removed, moved or retitled, the title, the one sentence) are saved on the server as
 * they are made, as in any editor, so a typed message, the sign-off, Make, a reload, another device and a collaborator
 * all see the card as the analyst left it. Each save is the whole card, on the version it was made on; a card changed
 * elsewhere refuses it, and the card is read again with a line that says so. A message waits for a save on its way
 * (flushCardSaves), so Moe never reads the card from before the edit.
 */

import { create } from "zustand";
import {
  apiCreateFileOffer,
  apiDeclineFileOffer,
  apiGetFileJob,
  apiGetFileOffer,
  apiSaveFileCard,
  apiStartFileJob,
  apiStopFileJob,
  type FileJob,
  type FileOffer,
  type FileOfferRequest,
  type FileSignOff,
} from "@/lib/api-files";
import { deckSplit, type DeckOutlineRow } from "@simplesurface/shared";
import { addCreatedDocument, useDocumentStore } from "@/lib/document-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { onCameBack } from "@/lib/use-came-back";
import { broadcastCreditsRefresh } from "@/lib/credits-events";

export const POLL_MS = 5000;
/** Reads that fail in a row before the line says so (a dropped request is not a failed file). */
const MAX_MISSES = 5;

export interface OfferEntry {
  offer: FileOffer | null;
  /** The offer could not be read. */
  loadError?: string;
  /** Question id → the answer picked (starts as the offer's own pick). */
  answers: Record<string, string>;
  /** Slides: the title field as the analyst has edited it (absent: the offer's own title). */
  title?: string;
  starting?: boolean;
  /** Why the file did not start, in plain words (balance, one already running, too short). */
  startError?: string;
  /** Said no in this tab: "Not now" or "Keep working". */
  dismissed?: boolean;
  /** "Add funds" opened billing in another tab. */
  fundsOpened?: boolean;
  /** A sign-off the server asked for at a count the offer did not carry one for (the analyst changed the count). */
  signOff?: FileSignOff;
  /**
   * A deck: the outline rows the analyst kept, by id and in order, each with its title as edited (absent: the offer's
   * own rows). The card can retitle, remove or reorder a row (drag, S6); anything else goes through Moe.
   */
  outline?: { id: string; title: string }[];
  /** A new deck: the one sentence as the analyst has edited it (absent: the offer's own `thesis`; S6). */
  thesis?: string;
  /** G2, a new deck: the deck type the analyst picked (absent: the offer's own `deckType`). */
  deckType?: string;
  /** 3.5.5, a new deck: the reader as the analyst changed it on the card (absent: the offer's own reader). */
  reader?: string;
  /** Looks (S5), a new deck: the look the analyst picked on the card (absent: the offer's own `look`). */
  look?: string;
  /**
   * A new deck: why the analyst's last change to the card was not saved (changed elsewhere, so the card now shows the
   * latest; or the save did not reach the server), in plain words. Cleared by the next save that lands.
   */
  cardNote?: string;
}

/** A deck's rows as the card shows them now: the offer's rows the analyst kept, each with its title as edited. */
export function outlineShown(entry: OfferEntry | undefined): DeckOutlineRow[] {
  const rows = entry?.offer?.outline ?? [];
  if (!entry?.outline) return rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return entry.outline.flatMap((k) => {
    const row = byId.get(k.id);
    return row ? [{ ...row, title: k.title }] : [];
  });
}

/** G2: a deck's type as the card shows it now: the analyst's pick, else the offer's. Empty when the card has none. */
export function deckTypeShown(entry: OfferEntry | undefined): string {
  return entry?.deckType ?? entry?.offer?.deckType ?? "";
}

/** Looks (S5): a deck's look as the card shows it now: the analyst's pick, else the offer's. Empty when it has none. */
export function lookShown(entry: OfferEntry | undefined): string {
  return entry?.look ?? entry?.offer?.look ?? "";
}

/**
 * 3.5.5: a deck's reader as the card shows it now: the analyst's change, else the offer's reader question (one option:
 * the analyst's or Moe's words). Empty when there is none.
 */
export function readerShown(entry: OfferEntry | undefined): string {
  return entry?.reader ?? entry?.offer?.questions.find((q) => q.id === "reader")?.picked ?? "";
}

/** A deck's one sentence as the card shows it now: the analyst's edit, else Moe's (S6). Empty when there is none. */
export function thesisShown(entry: OfferEntry | undefined): string {
  return entry?.thesis ?? entry?.offer?.thesis ?? "";
}

/**
 * The slide count the card stands for: a deck's kept rows plus the cover; an older offer's count answer. NaN when the
 * offer has neither.
 */
export function countShown(entry: OfferEntry): number {
  // 3.5.16: a deck made as HTML pages counts its section openers and summary, as the server's cap does (deckSplit).
  if (entry.offer?.outline && entry.offer.deckMax)
    return deckSplit(outlineShown(entry), entry.offer.deckMax, !!entry.offer.sectionsAsked).total;
  if (entry.offer?.outline) return outlineShown(entry).length + 1;
  return Number(entry.answers.slides);
}

/**
 * The spend cap to put in front of the analyst, or null: a deck's cap (every new deck's card carries one; a deck of 40+
 * must have it accepted at Start), only when it is for the count the card stands for now (a cap for 40 slides says
 * nothing about 39 once a row is removed; the card's save brings the new one).
 */
export function signOffShown(entry: OfferEntry | undefined): FileSignOff | null {
  const offer = entry?.offer;
  if (!offer || offer.format !== "pptx") return null;
  const count = countShown(entry);
  for (const s of [entry.signOff, offer.signOff]) if (s && s.slides === count) return s;
  return null;
}

/**
 * The offer's "40 is the most in one set" line, or null: only while the card stands for that many slides (a row
 * removed makes it untrue), as the sign-off.
 */
export function limitShown(entry: OfferEntry | undefined): string | null {
  const limit = entry?.offer?.limit;
  return limit && countShown(entry) === limit.slides ? limit.text : null;
}

/**
 * A deck's title field as it stands: the analyst's edit, else the offer's own title, trimmed and cut to the field's
 * size. Null for an offer with no title field (another format, or a change to slides made earlier).
 */
function offerTitle(entry: OfferEntry | undefined): string | null {
  const own = entry?.offer?.title;
  if (own === undefined) return null;
  return (entry?.title ?? own).replace(/\s+/g, " ").trim().slice(0, 200);
}

export interface JobEntry {
  job: FileJob | null;
  /** The job could not be read, several times in a row. */
  loadError?: string;
  stopping?: boolean;
  stopError?: string;
}

interface FilesState {
  offers: Record<string, OfferEntry>;
  jobs: Record<string, JobEntry>;
  /**
   * What each charge seen ending on this page was (a file job running, then made, stopped or failed; a workflow job;
   * a filing), by id, with the chat (thread) it belongs to. The "this chat" footer adds these to the chat's saved
   * total, which was read before they ended. A charge that had already ended when the chat was read is in that total
   * and is not here.
   */
  endedCharges: Record<string, { threadId: string; usd: number }>;
  /** Ask for an offer (Moe's nudge said yes, "DOCX or XLSX instead", "Try again"). Resolves to its id. */
  createOffer: (body: FileOfferRequest) => Promise<string>;
  /** Read an offer saved on the chat. Once per offer unless `force` ("Check again" after adding funds). */
  loadOffer: (offerId: string, opts?: { force?: boolean }) => Promise<void>;
  /** The analyst picked another answer to one of the offer's questions. */
  pick: (offerId: string, questionId: string, option: string) => void;
  /** The analyst edited a deck's title field. */
  setTitle: (offerId: string, title: string) => void;
  /** The analyst retitled one row of a deck's outline. */
  setRowTitle: (offerId: string, rowId: string, title: string) => void;
  /** The analyst removed one row of a deck's outline. */
  removeRow: (offerId: string, rowId: string) => void;
  /** The analyst moved one row of a deck's outline to place `to` (0 = first after the cover): drag, web only (S6). */
  moveRow: (offerId: string, rowId: string, to: number) => void;
  /** The analyst edited a deck's one sentence (S6). */
  setThesis: (offerId: string, thesis: string) => void;
  /** G2: the analyst picked a deck's type on the card. */
  setDeckType: (offerId: string, deckType: string) => void;
  /** 3.5.5: the analyst changed a deck's reader on the card (Make slides plans the deck for it). */
  setReader: (offerId: string, reader: string) => void;
  /** Looks (S5): the analyst picked a deck's look on the card (or took Moe's suggestion). */
  setLook: (offerId: string, look: string) => void;
  /** "Make …": start the job from the offer with the answers picked. */
  start: (offerId: string, opts?: { onlyPartsWithMaterial?: boolean }) => Promise<void>;
  dismiss: (offerId: string) => void;
  markFundsOpened: (offerId: string) => void;
  /** Follow a job: read it now, and keep reading while it runs. Safe to call on every render. */
  watchJob: (jobId: string) => void;
  /** Stop: what it metered up to the stop is charged (the card says how much). */
  stop: (jobId: string) => Promise<void>;
  /**
   * 3.5.7: the new deck the document panel shows being built (components/simpleslides/deck-build-view.tsx): its job,
   * the workspace and chat it was started in, and the document that was beside the chat then. The view shows only in
   * that workspace, while that document is still the one on screen (the analyst opening another takes it away), or,
   * with none, while that chat is on screen with no document open; and the deck's own once it is made. Live, 10 Dec:
   * with no workspace, a deck started with no document open showed in every other workspace with none. Null: none.
   */
  building: { jobId: string; workspace: string; thread: string; doc: string | null } | null;
  /** The analyst closed the build view (the job runs on; its card in the chat still follows it). */
  closeBuilding: () => void;
  /**
   * Deck latency PR 2: decks whose polish landed while this page was open, by document id, a count that goes up each
   * time. A viewer open on one reads it again in place (simpleslides-viewer.tsx): never mounted again, so words typed
   * and not yet saved stay, and save at the polished version.
   */
  polished: Record<string, number>;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const misses = new Map<string, number>();
const inFlight = new Set<string>();
/** Running jobs whose next read came due while the tab was hidden: read again once it is in view. */
const parked = new Set<string>();

/**
 * A turn ended: every open deck card, a new deck's outline card or a change card, is read again (walk 5 Nov; #1035).
 * A card is first read while the turn that offers it is still writing; read again, its rows (or new and changed
 * slides) show what they draw on and the flags the turn stored once that answer is, without a reload. Code reads
 * only, no spend.
 */
export function refreshOpenDeckCards() {
  const { offers, loadOffer } = useFileJobsStore.getState();
  for (const [id, e] of Object.entries(offers))
    if (
      (e.offer?.outline || e.offer?.edit) &&
      e.offer.status === "open" &&
      !e.offer.jobId &&
      !e.starting
    )
      void loadOffer(id, { force: true });
}

/** Stops every poll and forgets every card save (tests). */
export function clearFilePolls() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  seenAt.clear();
  if (useFileJobsStore.getState().building) useFileJobsStore.setState({ building: null });
  misses.clear();
  timeouts.clear();
  inFlight.clear();
  parked.clear();
  for (const t of saveTimers.values()) clearTimeout(t);
  saveTimers.clear();
  saving.clear();
  editedSince.clear();
  unsaved.clear();
}

/* ───────────────────────── a new deck's card, saved as it is edited (S6) ───────────────────────── */

/** After typing stops in a title or the one sentence, the card is saved this long after the last key. */
const CARD_SAVE_TYPING_MS = 600;
/** The longest a message (or Start) waits for the card's saves before it goes anyway. */
const CARD_FLUSH_MAX_MS = 5000;
/** Per card: the save waiting to go, the save on its way, an edit made after it was sent, a save that did not land. */
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const saving = new Map<string, Promise<void>>();
const editedSince = new Set<string>();
const unsaved = new Set<string>();

let watchingUnload = false;
/** A save still waiting when the page goes away is sent then, kept alive past the unload. */
function watchUnload() {
  if (watchingUnload || typeof window === "undefined") return;
  watchingUnload = true;
  const flush = () => {
    if (saveTimers.size) void flushCardSaves({ keepalive: true });
  };
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (hidden()) flush();
  });
}

/** An edit was made on a new deck's card: it is saved `ms` from now (a removal or a move at once, typing after a pause). */
function queueCardSave(offerId: string, ms: number) {
  if (!useFileJobsStore.getState().offers[offerId]?.offer?.outline) return;
  watchUnload();
  // A save on its way: this edit goes with the next one, sent when that one lands.
  if (saving.has(offerId)) {
    editedSince.add(offerId);
    return;
  }
  const t = saveTimers.get(offerId);
  if (t) clearTimeout(t);
  saveTimers.set(
    offerId,
    setTimeout(() => void runCardSave(offerId), ms)
  );
}

/** Sends the card as it is shown now, on the version it was read at. */
function runCardSave(offerId: string, keepalive = false): Promise<void> {
  const t = saveTimers.get(offerId);
  if (t) clearTimeout(t);
  saveTimers.delete(offerId);
  unsaved.delete(offerId);
  const now = saving.get(offerId);
  if (now) {
    editedSince.add(offerId);
    return now;
  }
  const entry = useFileJobsStore.getState().offers[offerId];
  const offer = entry?.offer;
  if (!entry || !offer?.outline || offer.status !== "open" || offer.jobId) return Promise.resolve();
  // The whole card as shown: a repeated save changes nothing, and nothing shown is left out.
  const title = entry.title ?? offer.title;
  const thesis = thesisShown(entry);
  const deckType = deckTypeShown(entry);
  // The look goes only once the analyst picked one on the card: otherwise the offer's own (Moe's) stands.
  const look = entry.look ?? "";
  // The reader goes only once the analyst changed it on the card: otherwise the offer's own stands.
  const reader = entry.reader !== undefined ? entry.reader.replace(/\s+/g, " ").trim() : "";
  let landed = false;
  const sent = apiSaveFileCard(
    offerId,
    {
      cardVersion: offer.cardVersion ?? 0,
      outline: outlineShown(entry).map((r) => ({ id: r.id, title: r.title.slice(0, 300) })),
      ...(title !== undefined ? { title: title.slice(0, 200) } : {}),
      ...(thesis ? { thesis: thesis.slice(0, 300) } : {}),
      ...(deckType ? { deckType } : {}),
      ...(look ? { look } : {}),
      ...(reader ? { reader: reader.slice(0, 120) } : {}),
    },
    { keepalive }
  )
    .then((res) => {
      landed = true;
      if (res.ok) {
        // The analyst's own fields stay as they are on screen: they are what was saved, or newer.
        patchOffer(offerId, { offer: res.offer, cardNote: undefined });
        return;
      }
      // Changed elsewhere, or no longer open: the card is read again and shows what is saved, with a line saying the
      // change was not kept. Nothing of it is sent again.
      editedSince.delete(offerId);
      patchOffer(offerId, {
        outline: undefined,
        title: undefined,
        thesis: undefined,
        deckType: undefined,
        reader: undefined,
        look: undefined,
        cardNote: res.message,
      });
      void useFileJobsStore.getState().loadOffer(offerId, { force: true });
    })
    .catch(() => {
      // It did not reach the server: the card still shows the change, and the next edit, a message or Start sends it.
      unsaved.add(offerId);
      patchOffer(offerId, {
        cardNote: "Your last change to the card isn't saved yet. It will be with your next change.",
      });
    })
    .finally(() => {
      saving.delete(offerId);
      // An edit made while this save was on its way goes now (after a save that did not land, with the next flush or
      // edit instead, so a dropped network never loops).
      if (editedSince.delete(offerId)) {
        if (landed) void runCardSave(offerId);
        else unsaved.add(offerId);
      }
    });
  saving.set(offerId, sent);
  return sent;
}

/** Whether a card edit is still to be saved or on its way: a message then waits for it (flushCardSaves). */
export function cardSavesPending(): boolean {
  return saveTimers.size > 0 || saving.size > 0 || unsaved.size > 0;
}

/**
 * Sends every card save still waiting (and once more, any that did not land) and waits for those on their way (one
 * card's, with `offerId`), up to CARD_FLUSH_MAX_MS: a message, the sign-off and Start go after it, so Moe and Start read
 * the card as the analyst left it. Never throws; a save that cannot land leaves its line on the card.
 */
export async function flushCardSaves(opts: { offerId?: string; keepalive?: boolean } = {}) {
  const mine = (id: string) => !opts.offerId || id === opts.offerId;
  const until = Date.now() + CARD_FLUSH_MAX_MS;
  for (const id of [...unsaved]) if (mine(id)) void runCardSave(id, opts.keepalive);
  for (;;) {
    for (const id of [...saveTimers.keys()]) if (mine(id)) void runCardSave(id, opts.keepalive);
    const left = [...saving.entries()].filter(([id]) => mine(id)).map(([, p]) => p);
    const wait = until - Date.now();
    if (!left.length || wait <= 0) return;
    await Promise.race([Promise.allSettled(left), new Promise((r) => setTimeout(r, wait))]);
  }
}

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

let watchingVisibility = false;
function watchVisibility() {
  if (watchingVisibility || typeof document === "undefined") return;
  watchingVisibility = true;
  // In view again: parked jobs go back on the chain (the read comes on its next step, not at once).
  document.addEventListener("visibilitychange", () => {
    if (hidden()) return;
    for (const jobId of [...parked]) {
      parked.delete(jobId);
      schedule(jobId);
    }
  });
  // Back after a while away: every followed job is read now.
  onCameBack(() => {
    for (const jobId of new Set([...timers.keys(), ...parked])) void readJob(jobId);
  });
}

function answersFrom(offer: FileOffer): Record<string, string> {
  return Object.fromEntries(offer.questions.map((q) => [q.id, q.picked]));
}

function reason(err: unknown, fallback: string): string {
  const m = err instanceof Error ? err.message.trim() : "";
  return m && /\s/.test(m) ? m : fallback;
}

export const useFileJobsStore = create<FilesState>((set, get) => ({
  offers: {},
  jobs: {},
  endedCharges: {},
  building: null,
  polished: {},

  closeBuilding: () => set({ building: null }),

  createOffer: async (body) => {
    const offer = await apiCreateFileOffer(body);
    putOffer(offer);
    return offer.offerId;
  },

  loadOffer: async (offerId, opts) => {
    const have = get().offers[offerId];
    if (have && !opts?.force && (have.offer || have.loadError === undefined)) {
      // Already read (or being read). A started offer's job is followed from here too.
      if (have.offer?.jobId) get().watchJob(have.offer.jobId);
      return;
    }
    if (!have) {
      set((s) => ({ offers: { ...s.offers, [offerId]: { offer: null, answers: {} } } }));
    }
    try {
      const offer = await apiGetFileOffer(offerId);
      putOffer(offer, { keepAnswers: true });
    } catch (err) {
      patchOffer(offerId, { loadError: reason(err, "Couldn't read this card.") });
    }
  },

  pick: (offerId, questionId, option) => {
    const entry = get().offers[offerId];
    if (!entry) return;
    patchOffer(offerId, { answers: { ...entry.answers, [questionId]: option } });
  },

  setTitle: (offerId, title) => {
    if (!get().offers[offerId]) return;
    patchOffer(offerId, { title });
    queueCardSave(offerId, CARD_SAVE_TYPING_MS);
  },

  setRowTitle: (offerId, rowId, title) => {
    const entry = get().offers[offerId];
    if (!entry?.offer?.outline) return;
    const rows = outlineShown(entry).map((r) => ({
      id: r.id,
      title: r.id === rowId ? title : r.title,
    }));
    patchOffer(offerId, { outline: rows });
    queueCardSave(offerId, CARD_SAVE_TYPING_MS);
  },

  removeRow: (offerId, rowId) => {
    const entry = get().offers[offerId];
    if (!entry?.offer?.outline) return;
    const rows = outlineShown(entry)
      .filter((r) => r.id !== rowId)
      .map((r) => ({ id: r.id, title: r.title }));
    patchOffer(offerId, { outline: rows });
    queueCardSave(offerId, 0);
  },

  moveRow: (offerId, rowId, to) => {
    const entry = get().offers[offerId];
    if (!entry?.offer?.outline) return;
    const rows = outlineShown(entry).map((r) => ({ id: r.id, title: r.title }));
    const from = rows.findIndex((r) => r.id === rowId);
    const at = Math.max(0, Math.min(rows.length - 1, to));
    if (from < 0 || from === at) return;
    const [row] = rows.splice(from, 1);
    rows.splice(at, 0, row!);
    patchOffer(offerId, { outline: rows });
    queueCardSave(offerId, 0);
  },

  setThesis: (offerId, thesis) => {
    if (!get().offers[offerId]?.offer?.outline) return;
    patchOffer(offerId, { thesis });
    queueCardSave(offerId, CARD_SAVE_TYPING_MS);
  },

  setDeckType: (offerId, deckType) => {
    if (!get().offers[offerId]?.offer?.outline) return;
    patchOffer(offerId, { deckType });
    queueCardSave(offerId, 0);
  },

  setLook: (offerId, look) => {
    if (!get().offers[offerId]?.offer?.outline) return;
    patchOffer(offerId, { look });
    queueCardSave(offerId, 0);
  },

  setReader: (offerId, reader) => {
    const entry = get().offers[offerId];
    if (!entry?.offer?.outline) return;
    // Start sends it as the `reader` answer, so the job and its plan are for this reader; the card saves it too.
    patchOffer(offerId, { reader, answers: { ...entry.answers, reader } });
    queueCardSave(offerId, CARD_SAVE_TYPING_MS);
  },

  start: async (offerId, opts) => {
    if (!get().offers[offerId]?.offer || get().offers[offerId]?.starting) return;
    patchOffer(offerId, { starting: true, startError: undefined });
    // The card's edits reach the server first: Start is checked against the version they made.
    await flushCardSaves({ offerId });
    const entry = get().offers[offerId];
    if (!entry?.offer) {
      patchOffer(offerId, { starting: false });
      return;
    }
    try {
      // The cap goes with the start only when the card showed it for this count; the server works its own out again.
      const signed = signOffShown(entry);
      // A deck's title field goes with the start as the analyst left it (blank: the server keeps the offer's).
      const title = offerTitle(entry);
      // A deck's outline goes as the card shows it: the rows kept, by id, each with its title (blank: the offer's).
      const outline = entry.offer.outline
        ? outlineShown(entry).map((r) => ({
            id: r.id,
            title: r.title.replace(/\s+/g, " ").trim().slice(0, 300),
          }))
        : null;
      // A deck's one sentence goes as the analyst edited it (blank: the server keeps Moe's; S6).
      const thesis =
        entry.offer.outline && entry.thesis !== undefined
          ? entry.thesis.replace(/\s+/g, " ").trim().slice(0, 300)
          : null;
      const res = await apiStartFileJob({
        offerId,
        answers: entry.answers,
        onlyPartsWithMaterial: opts?.onlyPartsWithMaterial ?? false,
        ...(signed ? { acceptCapUsd: signed.capUsd } : {}),
        ...(title !== null ? { title } : {}),
        ...(thesis ? { thesis } : {}),
        // G2: a deck's type as the card shows it (absent: the server keeps the card's saved one, else Moe's).
        ...(entry.offer.outline && deckTypeShown(entry) ? { deckType: deckTypeShown(entry) } : {}),
        // A deck's card version as this screen has it: a card changed elsewhere since is refused and read again.
        ...(entry.offer.outline ? { cardVersion: entry.offer.cardVersion ?? 0 } : {}),
        // Looks (S5): a deck carries the look its card shows (the analyst's pick, else the offer's own).
        ...(lookShown(entry) ? { look: lookShown(entry) } : {}),
        ...(outline ? { outline } : {}),
      });
      if (!res.ok) {
        // A sign-off the card did not show yet: it shows now, above the button, and the next press accepts it.
        patchOffer(offerId, {
          starting: false,
          startError: res.message,
          ...(res.signOff ? { signOff: res.signOff } : {}),
        });
        // The deck changed since the card was read (an editor's save at Start): the card is read again, so its lines
        // show what the refusal said, and the next press starts.
        if (res.error === "card_changed") void get().loadOffer(offerId, { force: true });
        return;
      }
      const offer = get().offers[offerId]?.offer ?? entry.offer;
      patchOffer(offerId, {
        starting: false,
        offer: { ...offer, status: "started", jobId: res.job.id },
      });
      putJob(res.job);
    } catch (err) {
      patchOffer(offerId, {
        starting: false,
        startError: reason(err, "Couldn't start it. Nothing was charged. Try again."),
      });
    }
  },

  dismiss: (offerId) => {
    patchOffer(offerId, { dismissed: true });
    // Saved on the server so the offer reads as answered after a reload; the tab already shows it answered.
    void apiDeclineFileOffer(offerId).catch(() => undefined);
  },
  markFundsOpened: (offerId) => patchOffer(offerId, { fundsOpened: true }),

  watchJob: (jobId) => {
    const entry = get().jobs[jobId];
    if (entry?.job && entry.job.status !== "running") return;
    if (timers.has(jobId) || inFlight.has(jobId) || parked.has(jobId)) return;
    if (!entry) set((s) => ({ jobs: { ...s.jobs, [jobId]: { job: null } } }));
    watchVisibility();
    void readJob(jobId);
  },

  stop: async (jobId) => {
    const entry = get().jobs[jobId];
    if (!entry?.job || entry.stopping || entry.job.status !== "running") return;
    patchJob(jobId, { stopping: true, stopError: undefined });
    try {
      const job = await apiStopFileJob(jobId);
      patchJob(jobId, { stopping: false });
      settle(job);
    } catch (err) {
      patchJob(jobId, { stopping: false, stopError: reason(err, "Couldn't stop it. Try again.") });
    }
  },
}));

function patchOffer(offerId: string, patch: Partial<OfferEntry>) {
  useFileJobsStore.setState((s) => {
    const cur = s.offers[offerId] ?? { offer: null, answers: {} };
    return { offers: { ...s.offers, [offerId]: { ...cur, ...patch } } };
  });
}

function patchJob(jobId: string, patch: Partial<JobEntry>) {
  useFileJobsStore.setState((s) => {
    const cur = s.jobs[jobId] ?? { job: null };
    return { jobs: { ...s.jobs, [jobId]: { ...cur, ...patch } } };
  });
}

function putOffer(offer: FileOffer, opts?: { keepAnswers?: boolean }) {
  const cur = useFileJobsStore.getState().offers[offer.offerId];
  const answers =
    opts?.keepAnswers && cur && Object.keys(cur.answers).length > 0
      ? cur.answers
      : answersFrom(offer);
  // A new deck's card read again with no edit of this screen still to save: it shows the card as saved (another tab's or
  // a collaborator's edits included), not this screen's older copy of it.
  const id = offer.offerId;
  const settled = !!offer.outline && !saveTimers.has(id) && !saving.has(id) && !unsaved.has(id);
  patchOffer(id, {
    offer,
    answers,
    loadError: undefined,
    ...(settled
      ? {
          outline: undefined,
          title: undefined,
          thesis: undefined,
          deckType: undefined,
          reader: undefined,
          look: undefined,
        }
      : {}),
  });
  if (offer.jobId) useFileJobsStore.getState().watchJob(offer.jobId);
}

/**
 * Decks S4: a change to slides made earlier holds its file view-only while it runs. An editor open on that file reopens
 * when the change starts (view-only, with Moe's line) and when it ends (the file as changed, editable again).
 */
function reopenEdited(before: FileJob | null | undefined, job: FileJob) {
  if (!job.editing) return;
  const was = before?.status === "running";
  const is = job.status === "running";
  // First seen: only a change that is running now; after that, only when it starts or ends.
  if (before ? was === is : !is) return;
  try {
    useWorkspaceStore.getState().bumpDocReloadKey(job.editing.fileId);
  } catch {
    // No workspace page: nothing open to reopen.
  }
}

/* ───────────────────────── a made file opens on its own (F1, 18 Nov) ───────────────────────── */

/**
 * Where the analyst was when a job was first seen running, by job: the chat on screen (of the workspace open) and the
 * document open beside it. A file the job makes opens on its own only if they are still there (openWhenMade).
 */
const seenAt = new Map<string, Where>();

type Where = { workspace: string | null; chat: string | null; doc: string | null };

function whereNow(): Where {
  const docs = useDocumentStore.getState();
  return {
    workspace: docs.workspaceId,
    chat: useSessionsStore.getState().currentRunIdIn(docs.workspaceId),
    doc: docs.activeDocumentId,
  };
}

function noteSeenRunning(job: FileJob) {
  // A deck already shown while it polishes (deck latency PR 2, `openable`) is past opening: it is not watched being
  // built again, so the build view never lies over the deck it opened.
  if (job.status !== "running" || job.openable || seenAt.has(job.id)) return;
  const where = whereNow();
  seenAt.set(job.id, where);
  watchBuild(job, where);
}

/**
 * 3.5.7: a new simpleslides deck first seen running in the chat on screen is watched being built in the document panel
 * (its slides as Moe makes them, the time left and Stop), unless the analyst is working in a document there: their
 * focus is never taken. A change to a deck made earlier, another format or another chat's job: the card alone.
 */
function watchBuild(job: FileJob, where: Where) {
  if (job.deck !== "simpleslides" || job.editing || where.chat !== job.threadId) return;
  if (!where.workspace || workingInDocument()) return;
  useFileJobsStore.setState({
    building: { jobId: job.id, workspace: where.workspace, thread: job.threadId, doc: where.doc },
  });
  try {
    useWorkspaceStore.getState().setDocPanelOpen(true);
  } catch {
    // No workspace page: the card shows the slides as they come.
  }
}

/**
 * The analyst is working in the document panel: its editor, or a control in it, has the keyboard. The build view's
 * own controls (a slide picked in it, its Stop) are not a document being worked in: the made deck still opens there.
 */
function workingInDocument(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.activeElement;
  return (
    !!el &&
    el !== document.body &&
    !!el.closest("[data-doc-panel]") &&
    !el.closest("[data-deck-build]")
  );
}

/** The formats that open in an ONLYOFFICE editor: a whole office suite on the page's main thread (doc-panel.tsx). */
const OFFICE_FORMATS = new Set(["docx", "xlsx", "pptx"]);

/**
 * A made DOCX, XLSX or PPTX while an ONLYOFFICE editor is on screen (staging walk, 26 Nov: "Make the DOCX file" with
 * a DOCX tab open froze the page for 45 s and more). Opening it switches the panel and boots a second editor while the
 * first is still running, both on the main thread. It joins the file list instead, and the card's Open opens it when
 * the analyst asks. A simpleslides deck opens in its own light viewer, as before.
 */
function officeBesideOffice(job: FileJob, onScreen: string | null): boolean {
  if (job.deck === "simpleslides" || !OFFICE_FORMATS.has(job.format)) return false;
  const format = onScreen ? useDocumentStore.getState().docsById[onScreen]?.format : null;
  return !!format && OFFICE_FORMATS.has(format);
}

/**
 * A file this chat made, just done, opens in the document panel (the deck "opens on its own") when the analyst is
 * still where they were when it was running: in the chat that started it, with the same document beside it, and not
 * working in that document. Anything else and it only joins the file list: their focus is never taken. A change to a
 * file made earlier reopens that file instead (reopenEdited). True when it was opened.
 */
function openWhenMade(job: FileJob): boolean {
  const was = seenAt.get(job.id);
  seenAt.delete(job.id);
  if (!was || job.editing || !job.documentId) return false;
  const now = whereNow();
  if (was.chat !== job.threadId || now.chat !== job.threadId) return false;
  if (now.doc !== was.doc || workingInDocument()) return false;
  if (officeBesideOffice(job, now.doc)) return false;
  void useDocumentStore
    .getState()
    .openCreatedDocument(job.documentId)
    .then((opened) => {
      if (opened) useWorkspaceStore.getState().setDocPanelOpen(true);
    });
  return true;
}

/**
 * 3.5.7: a change to a deck made earlier is first read again this soon after Start, not a whole interval: a one-title
 * change is done on the server in milliseconds (no model call), so the card and the deck show it within about a second
 * instead of five. One read more per change; a change still running then goes on at the usual interval.
 */
export const CHANGE_FIRST_READ_MS = 1000;

function putJob(job: FileJob) {
  noteSeenRunning(job);
  reopenEdited(useFileJobsStore.getState().jobs[job.id]?.job, job);
  patchJob(job.id, { job, loadError: undefined });
  watchVisibility();
  if (job.status === "running") schedule(job.id, job.editing ? CHANGE_FIRST_READ_MS : POLL_MS);
}

function schedule(jobId: string, ms = POLL_MS) {
  const t = timers.get(jobId);
  if (t) clearTimeout(t);
  timers.set(
    jobId,
    setTimeout(() => {
      if (hidden()) {
        timers.delete(jobId);
        parked.add(jobId);
        return;
      }
      void readJob(jobId);
    }, ms)
  );
}

/** A read that answered nothing (timed out) in a row: the next one is given longer, so a slow API is still heard. */
const timeouts = new Map<string, number>();

/** Thrown when a read is given up (no answer within its limit). */
class ReadTimedOut extends Error {}

/**
 * How long one read may take before it is given up: one interval, then READ_SLOW_LIMIT_MS while reads keep timing out
 * (an API slow to answer, not a stalled request). Deck latency PR 1: a read with no limit held the job "in flight" for
 * as long as the browser kept the request open (once 95 s), and nothing else could read it meanwhile.
 */
const READ_SLOW_LIMIT_MS = POLL_MS * 3;
function readLimitMs(jobId: string): number {
  return timeouts.has(jobId) ? READ_SLOW_LIMIT_MS : POLL_MS;
}

/** The job, or ReadTimedOut once `ms` pass with no answer; the request is then aborted, so it is not left open. */
async function readWithin(jobId: string, ms: number): Promise<FileJob> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ReadTimedOut());
    }, ms);
  });
  try {
    return await Promise.race([apiGetFileJob(jobId, { signal: controller.signal }), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

async function readJob(jobId: string) {
  if (inFlight.has(jobId)) return;
  inFlight.add(jobId);
  parked.delete(jobId);
  const t = timers.get(jobId);
  if (t) clearTimeout(t);
  timers.delete(jobId);
  let next: number | null = null;
  try {
    const job = await readWithin(jobId, readLimitMs(jobId));
    misses.delete(jobId);
    timeouts.delete(jobId);
    settle(job);
  } catch (err) {
    const n = (misses.get(jobId) ?? 0) + 1;
    misses.set(jobId, n);
    // After MAX_MISSES the card says so, but a running job is still followed (at the failure pace): before, the chain
    // stopped here for good while the card still said "running", and only a remount of the card read it again.
    if (n >= MAX_MISSES) {
      patchJob(jobId, {
        loadError: "Couldn't read how this file is doing. Reload to check again.",
      });
    }
    if (err instanceof ReadTimedOut) {
      // Given up after its limit, already a whole interval or more: read again now (one request per interval, as
      // when reads answer), on a longer limit.
      timeouts.set(jobId, (timeouts.get(jobId) ?? 0) + 1);
      next = 0;
    } else next = POLL_MS * 2;
  } finally {
    inFlight.delete(jobId);
  }
  if (next !== null) schedule(jobId, next);
}

/** A fresh reading: keep following a running job; a finished one stops here. */
function settle(job: FileJob) {
  const before = useFileJobsStore.getState().jobs[job.id]?.job;
  noteSeenRunning(job);
  reopenEdited(before, job);
  patchJob(job.id, { job, loadError: undefined });
  // Money M2: a job seen running has just ended (made, stopped or failed), and it is charged as it ends: the balance
  // is read again, once.
  if (before?.status === "running" && job.status !== "running") {
    noteEndedCharge(job.id, job.threadId, job.chargedUsd);
    broadcastCreditsRefresh();
  }
  if (job.status === "running") {
    // Deck latency PR 2: the deck is written and saved while the job still polishes it. It opens (or joins the file
    // list) now, by the rule a finished file opens by, not when the polish ends.
    if (job.openable && !before?.openable && before?.status === "running")
      shownEarly(job, job.openable.documentId);
    schedule(job.id);
    return;
  }
  const t = timers.get(job.id);
  if (t) clearTimeout(t);
  timers.delete(job.id);
  parked.delete(job.id);
  // The finished file opens beside the chat that made it (F1), else joins the workspace's file list now, not at the
  // next reload.
  if (job.status === "done" && job.documentId && before?.openable?.documentId === job.documentId) {
    // Polished: the deck was already shown when it was written. An open deck reads its finished slides again, in
    // place: mounting it again would drop words the analyst is typing (they save at the polished version instead).
    seenAt.delete(job.id);
    void addCreatedDocument(job.documentId);
    const documentId = job.documentId;
    useFileJobsStore.setState((s) => ({
      polished: { ...s.polished, [documentId]: (s.polished[documentId] ?? 0) + 1 },
    }));
  } else if (job.status === "done" && job.documentId) {
    if (!(before?.status === "running" && openWhenMade(job)))
      void addCreatedDocument(job.documentId);
  } else seenAt.delete(job.id);
}

/** A deck shown while it polishes (deck latency PR 2): opened as a made file is (openWhenMade), else listed. */
function shownEarly(job: FileJob, documentId: string) {
  const asMade = { ...job, documentId };
  if (!openWhenMade(asMade)) void addCreatedDocument(documentId);
  // openWhenMade forgets where the analyst was; the polish's end must not open it a second time.
  seenAt.delete(job.id);
}

/**
 * A charge seen ending on this page (a file job, a workflow job, a filing), under the id of what was charged: the
 * "this chat" footer adds it until the chat's saved total is read again. The same id replaces its earlier amount (a
 * filing answered again is re-priced), so a charge counts once. Nothing for a charge of zero.
 */
export function noteEndedCharge(id: string, threadId: string | null, usd: number) {
  if (!threadId || !(usd > 0)) return;
  useFileJobsStore.setState((s) => ({
    endedCharges: { ...s.endedCharges, [id]: { threadId, usd } },
  }));
}

/**
 * What the charges of one chat seen ending on this page: the part of "this chat" the saved total, read
 * earlier, does not hold yet.
 */
export function endedJobsUsd(endedCharges: FilesState["endedCharges"], threadId: string | null) {
  if (!threadId) return 0;
  let usd = 0;
  for (const c of Object.values(endedCharges)) if (c.threadId === threadId) usd += c.usd;
  return usd;
}

/** The chat's saved total was just read (it holds every charge ended so far): its seen-ending charges count once. */
export function forgetEndedJobs(threadId: string) {
  useFileJobsStore.setState((s) => {
    // Nothing of this chat to forget: the same state, so no subscriber renders again.
    if (!Object.values(s.endedCharges).some((c) => c.threadId === threadId)) return s;
    return {
      endedCharges: Object.fromEntries(
        Object.entries(s.endedCharges).filter(([, c]) => c.threadId !== threadId)
      ),
    };
  });
}
