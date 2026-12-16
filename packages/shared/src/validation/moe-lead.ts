import { z } from "zod";
import { ContentModeSchema } from "../moe/content.js";
import { messageKindSchema } from "../moe/deck-measures.js";
import type { LookSummary } from "../moe/slides-bench.js";

/*
 * Release #73: Moe as research lead + the Document Engine. Decided by Joshua, 8 Oct.
 * Contract: apps/api/src/moe-next/LEAD-CONTRACT.md. These shapes are shared by the API and the web; change them only
 * through the contract.
 */

/* ───────────────────── The briefing: facts only the web knows ───────────────────── */

/** Sent with every Moe turn (`workspace` on the run request). The server builds the rest of the briefing itself. */
export const moeWorkspaceFactsSchema = z.object({
  /** Open tabs, most recently active first. */
  openTabs: z.array(z.object({ documentId: z.string().uuid(), lastActiveAt: z.string() })).max(20),
  docPanelOpen: z.boolean(),
  canvasOpen: z.boolean(),
});
export type MoeWorkspaceFacts = z.infer<typeof moeWorkspaceFactsSchema>;

/* ───────────────────── Reply to a passage: the selected words of an earlier answer ───────────────────── */

/**
 * Longest passage kept per quote, to protect the prompt: a longer one is cut there with an ellipsis (by the composer,
 * and again by the server), never refused. There is no limit on how many quotes one message carries.
 */
export const MOE_QUOTE_MAX_CHARS = 2000;

/** A passage cut to MOE_QUOTE_MAX_CHARS, the cut marked with "…". */
export function cutQuote(text: string): string {
  const t = text.trim();
  return t.length > MOE_QUOTE_MAX_CHARS ? `${t.slice(0, MOE_QUOTE_MAX_CHARS - 1).trimEnd()}…` : t;
}

/**
 * One passage of one of Moe's answers the analyst selected and pressed Reply on. A message carries any number of
 * them (`quotes` on the run request), from any answers in the chat. Sent beside the message, never inside it: the
 * message alone is what the analyst asked. Stored on the analyst's message as `quote` segments, shown as cards on the
 * sent message and kept in Moe's later context.
 */
/** The parts of a slide the analyst can select and ask Moe about (a quote place of kind "simpleslides"). */
export const MOE_SLIDE_PART_KINDS = ["title", "words", "figure", "chart"] as const;
export type MoeSlidePartKind = (typeof MOE_SLIDE_PART_KINDS)[number];

/** Most paragraphs, and most characters of them all together, one file passage carries. */
export const MOE_QUOTE_PLACE_PARAGRAPHS = 40;
export const MOE_QUOTE_PLACE_CHARS = 12_000;

/**
 * Where a passage selected in a file open in the editor sits ("Ask Moe" in the DOCX editor): the file, and each
 * paragraph the selection touches, whole, with its place among the file's paragraphs (table cells included). Moe
 * rewrites a paragraph from its whole text; the editor finds it again by that text (the place only tells identical
 * paragraphs apart). Paragraphs past the caps are left out.
 */
export const moeQuotePlaceSchema = z.object({
  documentId: z.string().uuid(),
  // simpledoc: "Ask Moe" in the simpledoc, or the words selected in the open simpledoc when the message was sent (Point
  // Moe at a passage); its place is the blocks the words span (`blockIds`), not paragraphs.
  // simpleslides (3.5.12): "Ask Moe" on a slide of a deck, or on a part of it, or the slide shown in the open deck when
  // the message was sent (point Moe at a slide); its place is the slide (`slide`), not paragraphs.
  kind: z.enum(["docx", "simpledoc", "simpleslides"]),
  name: z.string().trim().min(1).max(300),
  paragraphs: z
    .array(
      z.object({
        index: z.number().int().min(0),
        text: z.string().max(MOE_QUOTE_PLACE_CHARS),
        /**
         * What else the paragraph holds, as the editor saw it ("image", "link", "footnote", "field", "comment",
         * "other"): rewriting it whole would drop those, so Moe's edit_file refuses a replace on it.
         */
        rich: z
          .array(z.enum(["image", "link", "footnote", "field", "comment", "other"]))
          .max(8)
          .optional(),
      })
    )
    .max(MOE_QUOTE_PLACE_PARAGRAPHS)
    .transform((ps) => {
      const out: typeof ps = [];
      let left = MOE_QUOTE_PLACE_CHARS;
      for (const p of ps) {
        if (p.text.length > left) break;
        out.push(p);
        left -= p.text.length;
      }
      return out;
    }),
  /** simpledoc: the stable ids of the top-level blocks the selection spans (bid, sid, tid or cid), in order. */
  blockIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  /**
   * simpleslides: the slide, by its number as the deck shows it (1 is the cover) and its stable id, and the part of it
   * the analyst selected, when they selected one: its title, a stretch of its words, a figure (by its ref) or a chart.
   */
  slide: z
    .object({
      n: z.number().int().min(1).max(200),
      id: z.string().min(1).max(64),
      part: z
        .object({
          kind: z.enum(MOE_SLIDE_PART_KINDS),
          /** A figure as the slide draws it ("40%"); absent for the title, words and a chart. */
          ref: z.string().min(1).max(80).optional(),
        })
        .optional(),
    })
    .optional(),
});
export type MoeQuotePlace = z.infer<typeof moeQuotePlaceSchema>;

/**
 * What happened to one of Moe's `edit_file` calls in the analyst's editor, as the page reports it once the bridge has
 * applied (or refused) the change. Stored on the call's message (routes/moe/edit-outcome.ts), so the line under the
 * answer comes back after a reload and Moe's next turn knows whether the file changed. Closed words only: the
 * reasons reach Moe's prompt, so no text from the browser does.
 *
 *   applied: the editor wrote the change (`count` paragraphs: rewritten, added, deleted; `off` of them did not read
 *            back as Moe wrote them);
 *   refused: the editor wrote nothing, for these reasons (the bridge's `why`: a paragraph changed or repeated, two
 *            changes aimed at one paragraph, a paragraph that holds a picture or link, an incomplete change);
 *   failed:  the editor could not be reached (the file did not open, did not answer, did not take the change).
 */
export const MOE_EDIT_REASONS = [
  "changed",
  "ambiguous",
  "twice",
  "rich",
  "incomplete",
  "not_opened",
  "no_answer",
  "not_taken",
] as const;
export const moeEditOutcomeSchema = z
  .object({
    status: z.enum(["applied", "refused", "failed"]),
    /** Paragraphs the editor changed (rewritten + added + deleted); 0 unless applied. */
    count: z.number().int().min(0).max(10_000),
    rewritten: z.number().int().min(0).max(10_000).optional(),
    added: z.number().int().min(0).max(10_000).optional(),
    deleted: z.number().int().min(0).max(10_000).optional(),
    /** Applied changes that did not read back as Moe wrote them. */
    off: z.number().int().min(0).max(10_000).optional(),
    /** Why nothing was changed (refused, failed). */
    reasons: z.array(z.enum(MOE_EDIT_REASONS)).max(MOE_EDIT_REASONS.length).optional(),
    /** What a refused paragraph also held: the same six words as a quote's `rich`. */
    kinds: z
      .array(z.enum(["image", "link", "footnote", "field", "comment", "other"]))
      .max(6)
      .optional(),
  })
  .strict();
export type MoeEditOutcome = z.infer<typeof moeEditOutcomeSchema>;

/**
 * Longest comment kept on one passage (the analyst's own words about it, typed in the box that opens at the highlight):
 * a longer one is cut there with an ellipsis, never refused.
 */
export const MOE_QUOTE_COMMENT_MAX_CHARS = 2000;

/** A comment cut to MOE_QUOTE_COMMENT_MAX_CHARS, the cut marked with "…"; blank is no comment. */
export function cutQuoteComment(text: string | undefined): string | undefined {
  const t = (text ?? "").trim();
  if (!t) return undefined;
  return t.length > MOE_QUOTE_COMMENT_MAX_CHARS
    ? `${t.slice(0, MOE_QUOTE_COMMENT_MAX_CHARS - 1).trimEnd()}…`
    : t;
}

export const moeQuoteSchema = z
  .object({
    text: z.string().trim().min(1).transform(cutQuote),
    /** The answer the passage was selected in. */
    messageId: z.string().uuid().optional(),
    /** The file the passage was selected in, when it came from the editor rather than an answer. */
    place: moeQuotePlaceSchema.optional(),
    /** What the analyst wrote about this passage (optional): their words, never Moe's. */
    comment: z.string().max(20_000).optional(),
  })
  .transform(({ comment, ...q }): typeof q & { comment?: string } => {
    const c = cutQuoteComment(comment);
    return c ? { ...q, comment: c } : q;
  });
export type MoeQuote = z.infer<typeof moeQuoteSchema>;

/**
 * Most quoted text one message carries, all passages together, to protect the prompt. There is no limit on how many
 * passages: once the total is reached, the passage that crosses it is cut with a marker and the rest are left out.
 */
export const MOE_QUOTES_TOTAL_CHARS = 8000;

/** The passages within MOE_QUOTES_TOTAL_CHARS, the cut marked. */
export function capQuotes<Q extends { text: string }>(quotes: Q[]): Q[] {
  const out: Q[] = [];
  let left = MOE_QUOTES_TOTAL_CHARS;
  for (const [i, q] of quotes.entries()) {
    if (q.text.length <= left) {
      out.push(q);
      left -= q.text.length;
      continue;
    }
    const more = i < quotes.length - 1 ? " (the rest of the quoted passages were left out)" : "";
    if (left > 1) out.push({ ...q, text: `${q.text.slice(0, left - 1).trimEnd()}…${more}` });
    else if (out.length && more) {
      const last = out[out.length - 1]!;
      out[out.length - 1] = { ...last, text: `${last.text}${more}` };
    }
    break;
  }
  return out;
}

export const moeQuotesSchema = z.array(moeQuoteSchema).transform(capQuotes);

/**
 * The analyst's own words in a message: what they typed, else the comments they wrote on the passages they replied to
 * (a message may be cards only). Never the quoted words, which are Moe's. One derivation for the server's code checks
 * and the chat.
 */
export function analystOwnWords(
  typed: string,
  quotes: readonly { comment?: string | undefined }[]
): string {
  if (typed.trim()) return typed.trim();
  return quotes.flatMap((q) => (q.comment?.trim() ? [q.comment.trim()] : [])).join("\n");
}

/* ───────────────────── The lead line: the one nudge ───────────────────── */

export const nudgeKindSchema = z.enum([
  /** A part is "To come" and the last answers went elsewhere. */
  "thin_part",
  /** Several filed blocks the analyst hasn't looked at. */
  "unseen",
  /** A workspace file likely holds what the analyst is after. */
  "use_file",
  /** Legacy: Moe no longer sends it. Kept so older stored threads still parse; the chat shows nothing for it. */
  "make_file",
  /** Legacy: Moe no longer sends it. Kept so older stored threads still parse; the chat shows nothing for it. */
  "report_reoffer",
]);
export type NudgeKind = z.infer<typeof nudgeKindSchema>;

/** At most one per answer, shown in the lead line under the filed line. Next questions are not nudges. */
export const nudgeSchema = z.object({
  kind: nudgeKindSchema,
  /** One plain sentence: "Your Euromonitor sheet has pod prices by brand for 2023–2025; want me to use it for part 3?" */
  text: z.string().min(1).max(300),
  /** What the subject is, for "never repeat a declined nudge": a part sid, a document id, a format. */
  subject: z.string().max(128),
  /** use_file / thin_part: text the link puts in the composer (never sent for the analyst). */
  composer: z
    .object({ mentionDocumentId: z.string().uuid().nullable(), text: z.string().max(500) })
    .nullable(),
  /** make_file: the offer to open when the analyst says yes. */
  format: z.enum(["docx", "pptx", "xlsx"]).nullable(),
});
export type Nudge = z.infer<typeof nudgeSchema>;

/** Kept on the thread state so code can apply the nudge budget. */
export const nudgeRecordSchema = z.object({
  kind: nudgeKindSchema,
  subject: z.string().max(128),
  /** The answer count when it was shown. */
  atAnswer: z.number().int().min(0),
  outcome: z.enum(["shown", "accepted", "declined"]),
});
export type NudgeRecord = z.infer<typeof nudgeRecordSchema>;

/* ───────────────────── The rapid first response ───────────────────── */

/** SSE event `run:ack`, sent within about a second of the question: what Moe is about to do. Not saved as an answer. */
export const runAckSchema = z.object({ text: z.string().min(1).max(200) });
export type RunAck = z.infer<typeof runAckSchema>;

/** The running line's time words (copy:jobs.RUNNING_LINE): a file card's and a chat turn's alike. */
export const runningWordsSchema = z.object({
  under: z.string().max(300),
  one: z.string().max(300),
  many: z.string().max(300),
  hours: z.string().max(300),
  over: z.string().max(300),
  /** Past the usual time with no stage to name yet (no Ack, no step): the line on its own. */
  over_plain: z.string().max(300),
});
export type RunningWords = z.infer<typeof runningWordsSchema>;

export const MOE_RUN_ESTIMATE_EVENT = "run:estimate" as const;

/**
 * SSE event `run:estimate` (F1 rule for the chat): how long the turn has left, from the analyst's recent turns of the
 * same depth (apps/api lib/turn-timing.ts), worked out at `at`. Sent once the turn is sized, and only when there are
 * enough recent turns to go on; with none the strip shows no time at all. `leftSeconds` null: already past the usual
 * time. `overSeconds`: from `at` until the turn is past its usual time ("Taking longer than usual · <stage>"). The
 * strip counts down from it, never lets the time rise, and never counts up.
 */
export const runEstimateSchema = z.object({
  leftSeconds: z.number().int().min(0).nullable(),
  overSeconds: z.number().int().min(0),
  at: z.string(),
  words: runningWordsSchema,
});
export type RunEstimate = z.infer<typeof runEstimateSchema>;

/* ───────────────────── Reply with ───────────────────── */

/**
 * "Reply with" under Moe's newest answer: the replies Moe wrote with it (apps/api moe-next/chips.ts `reply_with`).
 * A click sends one as the analyst's next message. The thread keeps the newest, so a reload shows them.
 */
export const answerRepliesSchema = z.object({
  messageId: z.string().uuid(),
  /** At most setting:voice.max_replies (0–5). */
  replies: z.array(z.string().max(200)).max(5),
});
export type AnswerReplies = z.infer<typeof answerRepliesSchema>;

/* ───────────────────── The Document Engine ───────────────────── */

/** No PDF: the document server converts only stored documents (LEAD-CONTRACT.md §4). */
export const fileFormatSchema = z.enum(["docx", "pptx", "xlsx"]);
export type FileFormat = z.infer<typeof fileFormatSchema>;

/** One of at most two questions on an offer, with an answer already picked. */
export const offerQuestionSchema = z.object({
  id: z.string().min(1).max(40),
  /** "Who reads it" */
  label: z.string().max(80),
  options: z.array(z.string().max(120)).min(1).max(4),
  picked: z.string().max(120),
  /** Legacy: option → 3–4 colours (`#RRGGBB`). Nothing sets it and the chat no longer draws it; kept so older stored offers parse. */
  swatches: z
    .record(
      z.string().max(120),
      z
        .array(z.string().regex(/^#[0-9A-F]{6}$/i))
        .min(3)
        .max(4)
    )
    .optional(),
});
export type OfferQuestion = z.infer<typeof offerQuestionSchema>;

/**
 * A big slide set (40 slides or more) needs the analyst's OK on a spend cap before it runs. Present on an offer only
 * then; under 40 slides no price field is sent at all (the "no price before a run" rule stands). `capUsd` is the most
 * the analyst can be charged, billing margin included (1.5 x the estimate, rounded up to the nearest $0.50);
 * `estimateUsd` is the estimate it was set from, also with the margin; `slides` is the count the cap is for.
 */
export const fileSignOffSchema = z.object({
  capUsd: z.number().positive(),
  estimateUsd: z.number().positive(),
  slides: z.number().int().positive(),
  /**
   * (3.5.16) A deck of setting:jobs.sign_off_slides (40) or more: Start is refused until the analyst signs this cap off,
   * so the card asks for it in its own words, apart from Make. Absent: a smaller deck, whose Make accepts the cap.
   */
  required: z.literal(true).optional(),
});
export type FileSignOff = z.infer<typeof fileSignOffSchema>;

/**
 * One slide of a deck's outline, as the card shows it (decks S2). The analyst agrees the outline before anything is
 * made: each row is one slide, in order, after the cover.
 *   id        the row's own id ("r3"): Start names the rows it keeps by it, so the card can retitle or remove a row but
 *             never add one or change what it draws on.
 *   title     the slide's point as a sentence (its headline).
 *   from      what it draws on: answers of this chat by number (1 = the first answer), simpledoc parts by title, and
 *             parts of answers by the answer's number and the part's heading.
 *   fromLabel the same in the analyst's words ("From: the answer How enterprises buy · simpledoc part Contract terms").
 *   flag      set when nothing usable is behind the row: Make slides waits until it is removed or Moe writes it.
 *   message   (Phase 1) the kind of point the row makes; Moe's intent, shown on the card, kept by the planner (S5, S6).
 *   from.files  (Phase 1) the analyst's files the row draws on, by the name the chat lists them (S3).
 *   material, note  (Phase 1) the card row only, computed by code and never sent by Moe: what stands behind the row
 *             (S6) and a quiet storyline remark that never holds Make slides, unlike `flag` (S6).
 */
export const deckOutlineRowSchema = z.object({
  id: z.string().min(1).max(16),
  title: z.string().min(1).max(300),
  from: z.object({
    answers: z.array(z.number().int().positive()).max(20).optional(),
    parts: z.array(z.string().min(1).max(200)).max(20).optional(),
    /** Parts of answers: the answer's number and the heading Moe wrote over the part; only that part is drawn on. */
    answerParts: z
      .array(z.object({ answer: z.number().int().positive(), part: z.string().min(1).max(200) }))
      .max(20)
      .optional(),
    /** The analyst's files the row draws on, by file name (Phase 1, S3). */
    files: z.array(z.string().min(1).max(200)).max(20).optional(),
  }),
  fromLabel: z.string().max(600),
  flag: z.string().max(300).optional(),
  message: messageKindSchema.optional(),
  material: z
    .object({
      figures: z.number().int().min(0),
      tables: z.number().int().min(0),
      series: z.number().int().min(0),
      /**
       * The row's key figure (S6, CEO 6 Nov), read by code from the facts already read: of the measure most of its
       * figures share, the one with the latest year, else the first stated. As its source wrote it, with its unit and
       * period. Absent: no figure behind the row.
       */
      key: z
        .object({
          written: z.string().min(1).max(60),
          unit: z.string().max(16).nullable(),
          period: z.string().max(40).nullable(),
        })
        .optional(),
    })
    .optional(),
  note: z.string().max(300).optional(),
  /**
   * (23 Nov) The title Moe wrote for this row after the analyst signed the storyline off, when it differs from the
   * title they signed off: the row keeps theirs, and the card's note shows this as a suggestion only they can take
   * (by retitling the row). Code only, never sent by Moe.
   */
  retitled: z.string().max(300).optional(),
  /**
   * (28 Nov) The analyst wrote this row's title themselves on a card (retyped it), and it is carried word for word to
   * every later card of the deck, research included: Moe is told it is theirs, and Make keeps their words and names
   * any change. Code only, never sent by Moe (lib/card-kept.ts analystTitles).
   */
  typed: z.literal(true).optional(),
  /**
   * (3.5.16) The section of the deck the row sits in, as Moe named it (make_file outline `section`): rows in a run share
   * one. A long deck shows its card section by section, and from 20 slides its maker adds an opener before each section
   * and a summary at the end when they fit under the ceiling (deck-split.ts LONG_DECK_FROM). Absent: no sections.
   */
  section: z.string().max(80).optional(),
});
export type DeckOutlineRow = z.infer<typeof deckOutlineRowSchema>;

/**
 * The sign-off link on a first deck outline (CEO 6 Nov): pressing it sends these words as the analyst's own message
 * (with a full stop). One string for the web's link and the server's check of a sign-off turn (28 Nov, live walk C4).
 */
export const OUTLINE_SIGN_OFF = "Looks right, research it";

/**
 * True when a message is the sign-off of a first outline, as the link sends it or as typed: the whole message, any case,
 * its punctuation and quotes ignored. Never a search inside a longer message.
 */
export function isOutlineSignOff(message: string): boolean {
  const flat = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  return flat(message) === flat(OUTLINE_SIGN_OFF);
}

/**
 * What "Ask Moe to write it" sends, on a card row with nothing to draw on (walk 10 Nov, offer d33ee65d): the analyst's
 * message for slide `n`. Walk 5 Dec (N-B1): it no longer says "write what it needs and offer the card again", an order
 * the turn cannot keep (writing the answer ends it), which Moe echoed and then offered no card. When the card comes back
 * is the briefing's (prompt:briefing.WAITING_CARD).
 */
export const askWriteText = (n: number, title: string): string =>
  `Slide ${n} ("${title.trim()}") has nothing to draw on yet: write what it needs, and bring the card back with it.`;

/**
 * The slide and title an "Ask Moe to write it" message names, as the button sends it (this wording or the one before
 * 5 Dec); null for any other message. Never a search inside a longer message.
 */
export function askWriteOf(message: string): { slide: number; title: string } | null {
  const m =
    /^Slide (\d{1,3}) \("(.*)"\) has nothing to draw on yet: write what it needs,? and (?:bring the card back with it|offer the card again)\.$/s.exec(
      message.trim()
    );
  return m ? { slide: Number(m[1]), title: m[2]! } : null;
}

/** The outline as Start sends it: the rows the analyst kept, by id, in order, each with its title as left on the card. */
export const deckOutlineKeptSchema = z
  .array(z.object({ id: z.string().min(1).max(16), title: z.string().max(300) }))
  .max(200);
export type DeckOutlineKept = z.infer<typeof deckOutlineKeptSchema>;

/** `POST /moe/files/offer`: what a file would be, before anything runs. Shown under Moe's line. */
export const fileOfferRequestSchema = z.object({
  threadId: z.string().min(1).max(128),
  /** Omitted: the engine picks the format from the report's aim and shape. */
  format: fileFormatSchema.optional(),
  /**
   * "Try again" under a deck that failed or stopped: the job whose offer is copied (its outline, title and reader), so
   * the new offer is the deck the analyst agreed, not a fresh guess.
   */
  againOf: z.string().min(1).max(128).optional(),
  /** Sent only from a bench workspace: the Moe bench may record this request (on the live service, nothing else is). */
  bench: z.boolean().optional(),
  /** With `bench`, from a platform admin: run on that admin's content-store drafts (moe-content/scope.ts). */
  content: ContentModeSchema,
});
export type FileOfferRequest = z.infer<typeof fileOfferRequestSchema>;

/** A change to slides made earlier: the file, the changes by slide, and maybe a new title (make_file `edit`). */
export const deckEditSchema = z.object({
  fileId: z.string().min(1).max(128),
  changes: z
    .array(
      z.object({
        /** change slide N (the default), add a new slide after slide N, remove slide N, or move slide N to `to`. */
        kind: z.enum(["change", "add", "remove", "move"]).optional(),
        slide: z.number().int().min(0),
        /** A move: the slide's number once moved (2 is the first after the cover). */
        to: z.number().int().min(1).optional(),
        change: z.string().max(500),
        /** A new slide's point, as Moe wrote it. */
        headline: z.string().max(300).optional(),
        /**
         * What a new slide, or a changed slide's new words, is made from, as an outline row's `from` (C3b; a change
         * since 4 Nov). Its `fromLabel` and `flag` are the card's, read by code at the offer: a flagged new slide holds
         * Start until Moe writes what it draws on. A change's `flag` may also be a line that does not hold Start (only
         * its words can change); `waits` marks a change's flag that holds it.
         */
        from: deckOutlineRowSchema.shape.from.optional(),
        fromLabel: z.string().max(600).optional(),
        flag: z.string().max(600).optional(),
        waits: z.boolean().optional(),
        /**
         * The slide it names as the deck's newest saved file shows it, read by code each time the card is shown (walk
         * 5 Nov): "Slide 3 · “Snowman Logistics leads a fragmented market…”". Absent: the file couldn't be read.
         */
        seen: z.string().max(300).optional(),
      })
    )
    .max(40),
  title: z.string().max(200).optional(),
});
export type DeckEdit = z.infer<typeof deckEditSchema>;

/**
 * Looks (S4): a Style as the card's picker and Moe are offered it (moe/slides-bench.ts LookSummary, which this checks
 * against): its id, name, one line on when to use it, its tags, a few colours that show it and the URLs of its pictures.
 */
export const lookSummarySchema = z.object({
  id: z.string().max(40),
  name: z.string().max(80),
  when: z.string().max(300),
  tags: z.array(z.string().max(40)).max(20),
  swatches: z.array(z.string().max(40)).max(12),
  pictures: z.array(z.string().max(200)).max(3).optional(),
  draft: z.boolean().optional(),
}) satisfies z.ZodType<LookSummary>;
export type LookSummaryShown = z.infer<typeof lookSummarySchema>;

export const fileOfferSchema = z.object({
  offerId: z.string().min(1).max(128),
  threadId: z.string(),
  format: fileFormatSchema,
  /** The report the file is made from; null for a file made from the chat (an Excel workbook from an answer). */
  documentId: z.string().uuid().nullable(),
  /** The report's title, or the file's own title when it is made from the chat. */
  documentTitle: z.string(),
  /** "about 12 slides", "14 figures, 3 tables" */
  units: z.string().max(80),
  /**
   * No price: an offer is before the run (Joshua, 14 Oct), so what a file costs is said after it is made (the job's
   * chargedUsd). The stored offer keeps its quote, which the start charges.
   */
  balanceUsd: z.number().nullable(),
  questions: z.array(offerQuestionSchema).max(2),
  /** One plain line when the material is thinner than the ask ("The report is thin: …, so the offer is for 5 slides, not 8."). */
  note: z.string().max(300).optional(),
  /**
   * A new deck asked for more slides than one set holds: the line that says the offer is for the most a set holds, and
   * that count (the cover included). The card shows the line only while it shows that many slides (a row removed: the
   * line is no longer true), as it shows the sign-off.
   */
  limit: z.object({ text: z.string().max(300), slides: z.number().int().min(1) }).optional(),
  partsWithMaterial: z.number().int().min(0),
  partsTotal: z.number().int().min(0),
  /** Other formats for the "Word or Excel instead" link. */
  alternatives: z.array(fileFormatSchema).max(3),
  /** Set when it can't start: plain words ("The report is empty, so there is nothing to make slides from."). */
  blocked: z
    .object({
      reason: z.enum(["too_short", "balance_low", "no_report", "running"]),
      text: z.string().max(300),
    })
    .nullable(),
  /**
   * replaced: a newer, different card was offered in the same chat (C4b); it is shown as an older card is and starts
   * nothing. An identical call makes no new card at all.
   */
  status: z.enum(["open", "started", "declined", "replaced"]),
  /** Set once started. */
  jobId: z.string().nullable(),
  /**
   * A deck card of a chat where a deck was asked apart from another (walk 26 Nov): while open it stays under its own
   * answer whatever card a later answer holds, since that card is for another deck.
   */
  apart: z.literal(true).optional(),
  /** Only a deck of 40 slides or more: the spend cap to sign off before it starts (see fileSignOffSchema). */
  signOff: fileSignOffSchema.optional(),
  /**
   * deck-progress (8 Dec): about how long a simpleslides deck, new or changed, takes, so the card says it before Start
   * ("About 6-8 minutes for 14 new slides"). A line through recent finished jobs of the kind (lib/file-job-timing.ts
   * paceOf): `baseSeconds + perSlideSeconds × slides`, and the spread of what those jobs took around it (`low` and
   * `high`, factors of it). The card works it out for the slides it shows (rows removed lower it).
   */
  pace: z
    .object({
      baseSeconds: z.number().min(0).max(36_000),
      perSlideSeconds: z.number().min(0).max(3_600),
      low: z.number().min(0).max(10),
      high: z.number().min(0).max(10),
    })
    .optional(),
  /**
   * Slides: the deck's title, which the analyst can edit on the card before Start. It is the cover, the eyebrow and the
   * footer of every slide, and the file's name. Moe's `title`, else the simpledoc's name, else the first answer's heading.
   * Absent on other files and on a change to slides made earlier.
   */
  title: z.string().max(200).optional(),
  /**
   * A new deck: the look it is drawn in, carried to the job and the deck's plan (there is one, "classic"; an id nothing
   * knows is drawn as classic). No picker shows while there is one look.
   */
  look: z.string().max(40).optional(),
  /**
   * Looks (S4), a new simpleslides deck: the looks the card's picker offers (published, classic first). `look` above is
   * the one the card shows: the analyst's pick, else Moe's, else the workspace's default, else the deck type's, else
   * classic.
   */
  looks: z.array(lookSummarySchema).max(200).optional(),
  /**
   * A look Moe named that the card did not take (the analyst picked one, the workspace has a default, or the card already
   * had Moe's first): the card keeps its own and shows this as a suggestion the analyst can accept. Absent when Moe named
   * none or the card's own.
   */
  lookSuggested: z.string().max(40).optional(),
  /**
   * 3.5.5: Moe's reason for his look ("for a LinkedIn audience") and the look it is for: the card's own look when that is
   * Moe's, else `lookSuggested`. The card shows it after that look's name; absent when Moe gave none.
   */
  lookWhy: z.object({ look: z.string().max(40), why: z.string().max(80) }).optional(),
  /** A new deck: the deck's one answer, the governing thought (Phase 1; read by S6, which sends it at Start). */
  thesis: z.string().max(300).optional(),
  /**
   * G2, a new simpleslides deck: its deck type (a slides:deck id) as the card shows it, Moe's pick or the analyst's, the
   * list the card's Change offers (each with its one line on when to use it), and the line's words (Bench copy).
   */
  deckType: z.string().max(64).optional(),
  deckTypes: z
    .array(
      z.object({ id: z.string().max(64), name: z.string().max(80), when: z.string().max(300) })
    )
    .max(40)
    .optional(),
  deckTypeWords: z
    .object({
      label: z.string().max(240),
      change: z.string().max(240),
      close: z.string().max(240),
      /** The suggestion line ("Moe suggests {{name}}") and its button. */
      suggests: z.string().max(240).optional(),
      use: z.string().max(240).optional(),
      /** What a change of type does to the card: said once the analyst picks one (its rows stay as they are). */
      keeps: z.string().max(300).optional(),
    })
    .optional(),
  /**
   * A deck type Moe named after the card had one (20 Nov: the type flipped after research with no word). The card keeps
   * its own and shows this as a suggestion the analyst can accept; absent when Moe named none or the card's own.
   */
  deckTypeSuggested: z.string().max(64).optional(),
  /**
   * A new deck: the first outline, awaiting the analyst's sign-off (S6, CEO 6 Nov). Moe says so on make_file: its rows
   * are empty because the research comes after the sign-off, so the card flags none and offers "Looks right, research
   * it" instead of Make slides. Absent: a researched card (empty rows alone can't tell the two apart).
   */
  firstOutline: z.literal(true).optional(),
  /**
   * A new deck: its outline, one row per slide after the cover (deckOutlineRowSchema), as the analyst last left it on
   * the card (kept, ordered and retitled; their edits are saved as they make them). The count is the rows plus the
   * cover, never more than a set holds. Absent on other files and on a change to slides made earlier.
   */
  outline: z.array(deckOutlineRowSchema).max(200).optional(),
  /**
   * (3.5.16) A new deck made as HTML pages: the most slides it can have (setting:slides.max_slides), so the card works
   * out the split of the rows it keeps with the server's rule (deckSplit: the cover, the content, the section openers
   * and the summary). Absent: a deck made the older way, which has no openers or summary (its count is rows + cover).
   */
  deckMax: z.number().int().min(2).max(200).optional(),
  /**
   * A new HTML deck whose analyst asked for sections (make_file `sections`, CTO 5 Dec): its openers and summary come
   * at any length, not only from LONG_DECK_FROM (deck-split.ts). Absent: not asked.
   */
  sectionsAsked: z.literal(true).optional(),
  /**
   * (3.5.16) Whether the one reading the card is the analyst whose chat made it. A long deck's storyline (STORYLINE_FROM
   * slides or more) is edited by the analyst and Moe only: a colleague sees it as it stands and cannot change it, so
   * the card is drawn read-only for them and a save of theirs is refused (`storyline_theirs`). Absent: unknown (drawn
   * as before).
   */
  viewerOwns: z.boolean().optional(),
  /**
   * A new deck: the version of the card's saved edits (0 until the analyst first changes it). Each save moves it on by
   * one. A save or a Start that names another version is refused (`card_changed`), and the card is read again, so two
   * quick edits or two people never overwrite each other unseen.
   */
  cardVersion: z.number().int().min(0).optional(),
  /**
   * A change to slides made earlier (decks S4): the file, each slide's change in the analyst's words (slide 1 is the
   * cover), and a new title when one was asked for. The card lists them; the file is changed in place.
   */
  edit: deckEditSchema.optional(),
});
export type FileOffer = z.infer<typeof fileOfferSchema>;

/** `POST /moe/files/jobs`: start the job from an offer with the analyst's answers. 402 balance, 409 running, 422 short. */
export const fileJobRequestSchema = z.object({
  offerId: z.string().min(1).max(128),
  /** question id → chosen option (or the analyst's own words, max 300). */
  answers: z.record(z.string().max(40), z.string().max(300)),
  /** Make it from only the parts that have material ("Make slides from 3 parts"). */
  onlyPartsWithMaterial: z.boolean().default(false),
  /**
   * The cap the analyst signed off (USD), for a deck of 40 slides or more: must equal the offer's `signOff.capUsd`
   * for the count answered, which the server works out again. Without it such a start is refused 422 `sign_off_required`.
   */
  acceptCapUsd: z.number().positive().optional(),
  /** Slides: the deck's title as the card shows it at Start (the offer's `title`, maybe edited). Blank: the offer's. */
  title: z.string().max(200).optional(),
  /** A new deck: the look the offer showed (absent: the offer's own; an id nothing knows is drawn as classic). */
  look: z.string().max(40).optional(),
  /** A new deck: the outline rows the analyst kept, in order, with their titles as left (absent: the offer's own). */
  outline: deckOutlineKeptSchema.optional(),
  /** A new deck: the deck's one answer as the card shows it at Start, maybe edited (Phase 1; absent: the offer's own). */
  thesis: z.string().max(300).optional(),
  /** G2, a new deck: the deck type the card shows at Start (absent: the card's saved one, else Moe's, else the default). */
  deckType: z.string().max(64).optional(),
  /**
   * A new deck: the card's version the analyst saw (FileOffer.cardVersion). Another version is refused `card_changed`.
   * With it, the rows, title and one sentence are the card's saved ones unless sent here too.
   */
  cardVersion: z.number().int().min(0).optional(),
  /** Sent only from a bench workspace: the Moe bench may record this job (on the live service, nothing else is). */
  bench: z.boolean().optional(),
  /** With `bench`, from a platform admin: run on that admin's content-store drafts (moe-content/scope.ts). */
  content: ContentModeSchema,
});
export type FileJobRequest = z.infer<typeof fileJobRequestSchema>;

/**
 * `PUT /moe/files/offers/:offerId/card`: the analyst's edits to a new deck's card, saved as they make them (a card edit
 * is saved like an edit in any editor), so a typed message, the sign-off, Make, a reload, another device and a
 * collaborator all see the card as they left it. The whole card each time (the rows kept, by id, in order, with their
 * titles; the deck's title; the one sentence), never a delta, so a repeated save is harmless. `cardVersion` is the
 * version the edit was made on: another is refused 409 `card_changed`. Blank title or sentence: the offer's own.
 */
export const fileCardSaveSchema = z.object({
  cardVersion: z.number().int().min(0),
  outline: deckOutlineKeptSchema,
  title: z.string().max(200).optional(),
  thesis: z.string().max(300).optional(),
  /** G2: the deck type the analyst picked on the card (absent: Moe's). */
  deckType: z.string().max(64).optional(),
  /** Looks (S4): the look the analyst picked on the card (absent: Moe's, else the workspace's, the deck type's, classic). */
  look: z.string().max(40).optional(),
  /** The deck's reader as changed on the card (walk 23 Nov, 3.5.5; absent: the offer's). Start plans the deck for it. */
  reader: z.string().max(120).optional(),
});
export type FileCardSave = z.infer<typeof fileCardSaveSchema>;

/** `GET /moe/files/jobs/:jobId` (polled); `POST /moe/files/jobs/:jobId/stop`. */
export const fileJobSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  format: fileFormatSchema,
  status: z.enum(["running", "done", "failed", "stopped"]),
  /** Steps as the analyst reads them; `stepIndex` points at the current one. */
  steps: z.array(z.string().max(80)).max(8),
  stepIndex: z.number().int().min(0),
  /**
   * How far the current step has got, while running: "Drawing charts · 2 of 5". `label` names the item in hand when
   * the agent knows it. Absent when the step has no count.
   */
  progress: z
    .object({
      done: z.number().int().min(0),
      total: z.number().int().min(1),
      label: z.string().max(120).optional(),
    })
    .optional(),
  quoteUsd: z.number().min(0),
  /** What was charged, however it ended (done, stopped or failed); 0 on an unmetered account. */
  chargedUsd: z.number().min(0),
  /**
   * What the build cost at our prices (cost plus the margin), however it ended: set once it has ended, never while it
   * runs, and never grows after. On an unmetered account it is what it would have cost (`charged` false). Absent on
   * jobs that ended before it was kept.
   */
  costUsd: z.number().min(0).optional(),
  /** False on an unmetered account: the card says "38¢ · not charged". */
  charged: z.boolean().optional(),
  /** True when the file was made but what it cost could not be recorded: the card must not say "nothing charged". */
  settlementFailed: z.boolean().optional(),
  /** Cost plus the margin, when the charge could not be written. The card says the amount and that it didn't save. */
  owedUsd: z.number().min(0).optional(),
  /** The finished file in the workspace. */
  documentId: z.string().uuid().nullable(),
  /**
   * Deck latency PR 2 (setting:slides.early_open): a new deck that is written and saved while the job still polishes it
   * (the editor, the look and its fix rounds). The card's Open opens it and the card reads "Polishing" until the job
   * ends; `documentId` stays null until then. Absent with the setting off.
   */
  openable: z.object({ documentId: z.string().uuid() }).optional(),
  fileName: z.string().nullable(),
  /** "12 slides", "14 figures, 3 tables" */
  units: z.string().max(80).nullable(),
  /** The maker's own notes, for the bench (admin job view, eval runner). The analyst's card never shows them. */
  flags: z.array(z.string().max(200)).max(5),
  /** When the copy of the simpledoc was taken; the card says "older than the simpledoc" if it changed after. */
  snapshotAt: z.string(),
  reportChangedSince: z.boolean(),
  /** Plain words when failed or stopped ("Stopped while drawing charts."). */
  endedNote: z.string().max(300).nullable(),
  /** A failure the same material would repeat: no Try again; the card shows `endedNote`, which says what would help. */
  repeats: z.boolean().optional(),
  /**
   * What happened to the file, written by code from the result, for the bench (admin job view, eval runner). The
   * analyst's card never shows it: the card is the file's name, `counts` when they differ, the charge and Download.
   */
  resultLine: z.string().max(600).nullable().optional(),
  /**
   * A done workbook that leaves something out: the count and the names, in code's words (copy:maker.LEFT_OUT). The card
   * shows it under the file's name (walk 18 Nov: the price and every revenue row left out, and the card said nothing).
   */
  leftOutLine: z.string().max(600).optional(),
  /**
   * A done deck that changed a title the analyst wrote themselves: what changed and why, in code's words (28 Nov, live
   * walk C5: their 23% was drawn as the sources' 22% and nothing said so). The card shows it under the file's name.
   */
  titlesLine: z.string().max(600).optional(),
  /**
   * A done simplesheet: whose its inputs are, by count, in code's words (copy:simplesheet.MADE): "Made. Of its 6 inputs,
   * 1 is from your sources and 5 are Moe's assumptions." The card shows it under the file's name (walk 18 Nov r3).
   */
  madeLine: z.string().max(600).optional(),
  /** A done deck: the slide count asked (or agreed) and the count made. The card says "8 agreed · 5 made" when they differ. */
  counts: z.object({ asked: z.number().int().min(0), made: z.number().int().min(0) }).optional(),
  /** Slides: the preview's pages are ready (GET /moe/files/jobs/:jobId/preview), before the file itself. */
  preview: z.boolean().optional(),
  /**
   * simpleslides (slice 1): the deck is made as HTML pages, not a .pptx. Its pages so far are at
   * GET /moe/files/jobs/:jobId/pages (never the `preview` above, which is drawn as laid-out .pptx pages), and the made
   * file opens in the workspace (no Download, no PDF).
   */
  deck: z.literal("simpleslides").optional(),
  /**
   * simpleslides: about how long the deck takes in all, in seconds, set when it starts (switch.ts, from its slide count):
   * the running line's time left reads it (17 Nov: a guess made for a .pptx said a minute for an 8-minute deck).
   */
  expectedSeconds: z.number().int().min(1).max(36_000).optional(),
  /**
   * A simpleslides deck whose maker is done, being saved (CTO, 8 Dec): the card shows no Stop, and the server ignores
   * one (the finished deck is kept). Only while the job runs.
   */
  saving: z.literal(true).optional(),
  /**
   * F1 timer (18 Nov): the running card's line, as the server worked it out at `at` (lib/file-job-timing.ts): the stage
   * ("Building the slides · 3 of 6"), the time left in seconds (null: past the usual time, the card says so and never
   * counts up), and the words the card puts the time in (copy:jobs.RUNNING_LINE). Only while the job runs.
   */
  running: z
    .object({
      stage: z.string().max(160),
      leftSeconds: z.number().int().min(0).nullable(),
      at: z.string(),
      words: runningWordsSchema,
    })
    .optional(),
  /**
   * A done change to slides made earlier (decks S4): the same file, changed in place. `line` is code's, from what was
   * done ("Slides 2 and 7 changed; the other 13 are as they were."); `earlier` the version kept before the change
   * (GET /documents/:fileId/versions/:n/download), null when none could be kept.
   */
  /** A change to slides made earlier (decks S4): the file and what it changes, while it runs and after. */
  editing: z
    .object({
      fileId: z.string().min(1).max(128),
      slides: z.array(z.number().int().min(1)).max(40),
      title: z.boolean(),
      /** New slides being added. */
      adds: z.number().int().min(1).optional(),
    })
    .optional(),
  edited: z
    .object({
      fileId: z.string().min(1).max(128),
      line: z.string().max(600),
      earlier: z.number().int().min(1).nullable(),
      /** 3.5.12: the version this change saved (a simpleslides deck): Undo restores `earlier`; Redo restores this. */
      now: z.number().int().min(1).optional(),
      /** Every change was declined: the file is as it was, and `line` says why (no Download, no earlier version). */
      unchanged: z.literal(true).optional(),
      /** Nothing changed because the change reached its cost or time limit: the card offers Try again. */
      retry: z.literal(true).optional(),
    })
    .optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FileJob = z.infer<typeof fileJobSchema>;

/**
 * The one format Moe suggests for a report (contract §4). A recommendation or decision → slides; figures, data or
 * three or more tables → a spreadsheet; anything else → Word. Used by the make-file nudge and by the offer's default.
 */
export function suggestFileFormat(input: { aim: string | null; tableCount: number }): FileFormat {
  const aim = (input.aim ?? "").toLowerCase();
  if (/recommend|decid|decision|should|launch|choose|pitch|proposal|invest|board/.test(aim))
    return "pptx";
  if (
    /\b(figures?|numbers|data|spreadsheet|excel|model|tracker)\b/.test(aim) ||
    input.tableCount >= 3
  )
    return "xlsx";
  return "docx";
}
