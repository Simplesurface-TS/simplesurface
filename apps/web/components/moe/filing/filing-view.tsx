"use client";

/**
 * The lead line under an answer (release #73, contract §2): the filed line ("Added to 2 · Suppliers · table · Show ·
 * Undo"), or "Not added: fits no part · Add it as a part" when nothing went in, and at most one nudge. The 0–3 next
 * questions sit directly under the answer (`NextQuestions`, §8.1): links in body size that send the question on click
 * (B3, c045770c: a next question is a reply, not a draft). Moe writes them, or its "Reply with" chips, with its answer.
 * When Moe asks (a figure clash, an off-plan detour) the question and its answers (links) take the turn, under the filed
 * line of whatever that filing did put in.
 * Quiet by design: plain text with a thin rule, no boxes. Words are the approved mock-up's (moe-lead-flow.html).
 */

import type { ReactNode } from "react";
import {
  costText,
  fillReceipt,
  RECEIPT_FILED,
  type Filing,
  type FilingEntry,
  type MakeChip,
  type MakeChipKind,
  type Nudge,
} from "@simplesurface/shared";
import { OfficeIcon } from "@/components/icons/office-icon";
import { SheetChanges, type SheetChangeHandlers } from "./sheet-change";
import { useDocumentStore } from "@/lib/document-store";
import { isFromAnotherChat } from "@/components/moe/files/file-offer";
import { Dot, Choices } from "@/components/moe/lead/parts";
import { ASK, LEAD, LINK, QUIET } from "@/components/moe/lead/styles";
import { filingAsks, type AnswerNext, type FilingState } from "./types";
import {
  addedWhat,
  filedSummary,
  partName,
  type FiledWords,
  partialUndoLine,
  takenBackLine,
  turnHasLiveEntries,
  turnPartlyTakenBack,
  turnSheetChanges,
  turnTakenBack,
  withoutSheetChanges,
} from "./turn";

export interface FilingHandlers {
  onShow: (filing: Filing, sid: string | null) => void;
  onUndo: (key: string) => void;
  onRetry: (key: string) => void;
  onAnswerQuestion: (key: string, choice: "incoming" | "existing" | "both") => void;
  onAnswerOffPlan: (key: string, choice: "add" | "chat" | "back") => void;
  /** "Add it as a part" on a "Not added" line. */
  onAddAsPart: (key: string) => void;
  /** A next question: sent as the analyst's next message. */
  onPickNext: (question: string) => void;
  /** The link of a nudge: fills the message box (with an @-mention) or shows the report. */
  onNudgeLink: (key: string) => void;
  /** Moe's changes to a simplesheet: Open, and Undo through the API's undo (Keep is the line's own). */
  sheet?: SheetChangeHandlers;
}

type Filed = Extract<FilingState, { kind: "filed" }>;

/**
 * What the turn's filings cost (money M1), the house way: "3¢", or "3¢ · not charged" on an account never charged.
 * Every filing of the turn, since the turn has one line. Null when it cost nothing, or on filings stored before the
 * amount was kept.
 */
function filingCost(state: Filed): string | null {
  const all = [state.filing, ...(state.earlier ?? [])];
  const usd = all.reduce((sum, f) => sum + (f.priceUsd ?? 0), 0);
  if (!(usd > 0)) return null;
  return costText(usd, !all.some((f) => f.charged === false));
}

/** The cost after a line's words, with its dot; nothing when there is none. */
function CostPart({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <>
      <Dot />
      <span data-testid="moe-filing-cost">{text}</span>
    </>
  );
}

/** Nudge kinds Moe no longer sends. They stay in the schema so older stored threads still parse. */
const LEGACY_NUDGE_KINDS: ReadonlySet<Nudge["kind"]> = new Set(["make_file", "report_reoffer"]);

/**
 * The turn's one filed line (wave 1, point 65), written from all of the turn's filings: one new part keeps its own
 * wording ("Added retailer margin to 4 · Economics", the part named once); several are counted and the first three named. Show opens the report at
 * the turn's first part; Undo takes back every filing of the turn. When part of it could not be taken back, the line
 * says exactly which, and the button tries the rest again; a turn partly taken back on purpose (one change undone from
 * a roll back's strip) shows what is still in, with Undo, and what was taken back.
 */
/** A receipt line with its part in bold: the template's `{{where}}` becomes <b>where</b>. */
function withBoldWhere(template: string, vars: Record<string, string>): ReactNode {
  const parts = template.split("{{where}}");
  return parts.map((part, i) => (
    <span key={i}>
      {fillReceipt(part, vars)}
      {i < parts.length - 1 ? <b>{vars.where}</b> : null}
    </span>
  ));
}

function EntryLine({
  state,
  handlers,
  readOnly = false,
  words = RECEIPT_FILED,
}: {
  state: Filed;
  handlers: FilingHandlers;
  readOnly?: boolean;
  /** H5: the filed line's words, from the turn's receipt. */
  words?: FiledWords;
}) {
  const { busy } = state;
  const partly = turnPartlyTakenBack(state);
  const summary = filedSummary(state, words);
  // 5 Dec walk (run 2): a filing into a simpledoc other than the one in front of the analyst says which one it went
  // into. With none in front, Show opens it.
  const activeDocumentId = useDocumentStore((s) => s.activeDocumentId);
  const into = summary?.show.filing;
  const inDoc =
    into?.documentTitle && activeDocumentId && into.documentId !== activeDocumentId
      ? fillReceipt(words.in_doc, { title: `“${into.documentTitle}”` })
      : "";
  // A new part with nothing under it says so; one that mostly restates the simpledoc says where that is. (That it is a
  // new part is not said: the analyst asked for it, and the line names it.)
  const detail = (e: FilingEntry) =>
    [
      e.empty ? words.nothing_yet : "",
      e.repeats ? fillReceipt(words.repeats, { where: e.repeats }) : "",
      // Added to a part: what it already said, word for word, was not written again.
      e.repeated
        ? e.repeated === 1
          ? words.repeated_one
          : fillReceipt(words.repeated_many, { count: String(e.repeated) })
        : "",
    ]
      .filter(Boolean)
      .join(", ");
  const single = summary?.kind === "single" ? summary.entry : null;
  const undoButton = (label: string) =>
    readOnly ? null : (
      <button
        type="button"
        data-testid="moe-filed-undo"
        disabled={busy}
        onClick={() => handlers.onUndo(state.key)}
        className={LINK}
      >
        {label}
      </button>
    );
  // An Undo of the turn that went through for part of it only (its reason is the notice): say exactly which, and try
  // the rest again. Otherwise a turn partly in the report is shown as it stands: what is still in, with Undo, and
  // what was taken back.
  if ((partly && state.notice) || !summary) {
    return (
      <div data-testid="moe-filed-line">
        <span data-testid="moe-filed-partial">{partialUndoLine(state)}</span>
        {readOnly ? null : <Dot />}
        {undoButton("Try again")}
      </div>
    );
  }
  const takenBack = partly ? takenBackLine(state) : "";
  return (
    <div data-testid="moe-filed-line">
      <span>
        {summary.kind === "single"
          ? addedWhat(summary.entry)
            ? withBoldWhere(words.added, {
                what: addedWhat(summary.entry),
                where: partName(summary.entry.where),
              })
            : withBoldWhere(words.added_to, { where: partName(summary.entry.where) })
          : summary.text}
      </span>
      {single && detail(single) ? (
        <>
          <Dot />
          <span>{detail(single)}</span>
        </>
      ) : null}
      {inDoc ? (
        <>
          <Dot />
          <span data-testid="moe-filed-doc">{inDoc}</span>
        </>
      ) : null}
      <CostPart text={filingCost(state)} />
      <Dot />
      <button
        type="button"
        data-testid="moe-filed-show"
        onClick={() => handlers.onShow(summary.show.filing, summary.show.sid)}
        className={LINK}
      >
        Show
      </button>
      {readOnly ? null : <Dot />}
      {undoButton("Undo")}
      {takenBack ? (
        <>
          <Dot />
          <span data-testid="moe-filed-taken-back">{takenBack}</span>
        </>
      ) : null}
    </div>
  );
}

function answeredQuestionLine(filing: Filing): ReactNode {
  const q = filing.question;
  if (!q || !q.answer) return null;
  if (q.answer === "incoming") {
    return (
      <>
        Used {q.incoming.value} in <b>{q.where}</b>.
      </>
    );
  }
  if (q.answer === "existing") {
    return (
      <>
        Kept {q.existing.value} in <b>{q.where}</b>.
      </>
    );
  }
  return (
    <>
      Gave both figures in <b>{q.where}</b>, with dates.
    </>
  );
}

function offPlanNote(filing: Filing): string | null {
  const off = filing.offPlan;
  if (!off || !off.answer) return null;
  if (off.answer === "chat") return 'Kept in the chat only. Say "add this" any time.';
  if (off.answer === "back") {
    // Without a next part there is nothing to add to the click: no line.
    return off.nextPart
      ? `${off.nextPart.where} has nothing yet. I've put a question in the box to start it.`
      : null;
  }
  return null;
}

/** The link text of a nudge. */
function useNudgeLinkLabel(nudge: Nudge): string {
  const mentioned = useDocumentStore((s) =>
    nudge.composer?.mentionDocumentId
      ? s.docsById[nudge.composer.mentionDocumentId]?.title
      : undefined
  );
  if (nudge.kind === "use_file") return mentioned ? `Use ${mentioned}` : "Use that file";
  if (nudge.kind === "unseen") return "Show";
  return nudge.composer?.text || "Start that part";
}

/** A nudge with one link. Once answered (here, or before a reload) it is its sentence alone. */
function LinkNudge({
  nudge,
  answered,
  onLink,
}: {
  nudge: Nudge;
  answered: boolean;
  onLink: () => void;
}) {
  const label = useNudgeLinkLabel(nudge);
  return (
    <>
      <div data-testid="moe-nudge-text">{nudge.text}</div>
      {answered ? null : (
        <div>
          <button
            type="button"
            data-testid="moe-nudge-link"
            className={LINK}
            title={
              nudge.kind === "unseen" || !nudge.composer?.text ? undefined : "Puts this in the box"
            }
            onClick={onLink}
          >
            {label}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Moe asks: the question in plain words and its answers. What the same filing put in still shows above it ("Added
 * to …"): nothing goes in unseen.
 */
function Asking({
  state,
  handlers,
  readOnly,
  words,
}: {
  state: Filed;
  handlers: FilingHandlers;
  readOnly: boolean;
  words?: FiledWords;
}) {
  return (
    <>
      {turnHasLiveEntries(state) || turnPartlyTakenBack(state) ? (
        <div data-testid="moe-filing" className={LEAD}>
          <EntryLine state={state} handlers={handlers} readOnly={readOnly} words={words} />
        </div>
      ) : null}
      <Question state={state} handlers={handlers} readOnly={readOnly} />
    </>
  );
}

function Question({
  state,
  handlers,
  readOnly,
}: {
  state: Filed;
  handlers: FilingHandlers;
  readOnly: boolean;
}) {
  const { filing, busy } = state;
  const q = filing.question;
  // A question copied into a branch: its words only. Its answers act on the chat it was asked in.
  if (readOnly)
    return (
      <div data-testid="moe-filing-readonly-question" className={ASK}>
        <p>{q && q.answer === null ? q.text : filing.offPlan?.text}</p>
      </div>
    );
  if (q && q.answer === null) {
    return (
      <div data-testid="moe-filing-question" className={ASK}>
        <p>{q.text}</p>
        <Choices
          label="Which figure should the simpledoc use?"
          testId="moe-filing-question"
          disabled={busy}
          choices={[
            {
              id: "incoming",
              text: `${q.incoming.value}, the newer figure`,
              onPick: () => handlers.onAnswerQuestion(state.key, "incoming"),
            },
            {
              id: "existing",
              text: `Keep ${q.existing.value}`,
              onPick: () => handlers.onAnswerQuestion(state.key, "existing"),
            },
            {
              id: "both",
              text: "Give both, with dates",
              onPick: () => handlers.onAnswerQuestion(state.key, "both"),
            },
          ]}
        />
        {state.notice ? (
          <p data-testid="moe-filing-notice" role="status" className="text-[12px] text-ink-medium">
            {state.notice}
          </p>
        ) : null}
      </div>
    );
  }
  const off = filing.offPlan!;
  return (
    <div data-testid="moe-filing-offplan" className={ASK}>
      <p>{off.text}</p>
      <Choices
        label="What to do with it"
        testId="moe-filing-offplan"
        disabled={busy}
        choices={[
          {
            id: "add",
            text: "Add it as a part",
            onPick: () => handlers.onAnswerOffPlan(state.key, "add"),
          },
          {
            id: "chat",
            text: "Keep it in the chat",
            onPick: () => handlers.onAnswerOffPlan(state.key, "chat"),
          },
          {
            id: "back",
            text: "Back to the simpledoc",
            onPick: () => handlers.onAnswerOffPlan(state.key, "back"),
          },
        ]}
      />
      {state.notice ? (
        <p data-testid="moe-filing-notice" role="status" className="text-[12px] text-ink-medium">
          {state.notice}
        </p>
      ) : null}
    </div>
  );
}

export function FilingView({
  state,
  handlers,
  holding = false,
  chatId = null,
  words,
}: {
  state: FilingState | undefined;
  handlers: FilingHandlers;
  /** H5: the filed line's words, from the turn's receipt (the defaults for an answer saved before receipts). */
  words?: FiledWords;
  /**
   * The chat this view is in. A filing made in another chat (copied in when this chat was branched from it) shows
   * what was added, with no Undo, answer or retry, since those act on the other chat. Moe files again here on request.
   */
  chatId?: string | null;
  /** The turn's answer is still streaming: its filed line waits for the final set of filings (a question never does). */
  holding?: boolean;
}) {
  if (!state || state.kind === "pending") return null;
  if (holding && state.kind === "filed" && !filingAsks(state)) return null;
  if (state.kind === "filing") {
    return (
      <p data-testid="moe-filing-adding" role="status" className={QUIET}>
        Adding to the simpledoc…
      </p>
    );
  }
  if (state.kind === "note") {
    return (
      <p data-testid="moe-filing-note" className={QUIET}>
        {state.text}
      </p>
    );
  }
  if (state.kind === "failed") {
    return (
      <div data-testid="moe-filing-failed" className={LEAD}>
        <div>
          <span>{state.reason}</span>
          <Dot />
          <button
            type="button"
            data-testid="moe-filing-retry"
            onClick={() => handlers.onRetry(state.key)}
            className={LINK}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  // Moe's changes to a simplesheet have their own line each, with Keep and Undo, under the report's line (if any).
  const sheets = turnSheetChanges(state);
  if (sheets.length > 0) {
    const rest = withoutSheetChanges(state);
    return (
      <>
        {rest ? (
          <FilingView state={rest} handlers={handlers} chatId={chatId} words={words} />
        ) : null}
        <SheetChanges
          filings={sheets}
          handlers={handlers.sheet}
          readOnly={isFromAnotherChat(state.filing.threadId, chatId)}
        />
      </>
    );
  }

  const { filing, busy } = state;
  const readOnly = isFromAnotherChat(filing.threadId, chatId);
  if (turnTakenBack(state)) {
    return (
      <div data-testid="moe-filing" className={LEAD}>
        <div data-testid="moe-filing-undone">Taken back out of the simpledoc.</div>
      </div>
    );
  }
  if (filingAsks(state))
    return <Asking state={state} handlers={handlers} readOnly={readOnly} words={words} />;

  // Nothing was added this turn: the one "not added" line below says so. Otherwise the turn's one filed line.
  const putIn = turnHasLiveEntries(state) || turnPartlyTakenBack(state);
  // An answered figure question is not said again when the filed line already names its part ("Used $3.20 in 2 ·
  // Prices." beside "Added $3.20 in place of $3.90 to 2 · Prices" named it twice, M-4).
  const questionLine =
    putIn &&
    [filing, ...(state.earlier ?? [])].some((f) =>
      f.entries.some((e) => e.where === filing.question?.where)
    )
      ? null
      : answeredQuestionLine(filing);
  const note = offPlanNote(filing);
  // Older stored threads may carry a make_file or report_reoffer nudge; Moe no longer sends them and they show nothing.
  const nudge = filing.nudge && !LEGACY_NUDGE_KINDS.has(filing.nudge.kind) ? filing.nudge : null;
  const rows: ReactNode[] = [];
  if (questionLine) {
    rows.push(
      <div key="q" data-testid="moe-filing-question-done">
        {questionLine}
      </div>
    );
  }
  if (putIn) {
    rows.push(
      <EntryLine key="filed" state={state} handlers={handlers} readOnly={readOnly} words={words} />
    );
  }
  // What the filing left out or could not do, one plain line each ("I left out 1 sentence: its figure had no source.").
  (filing.notes ?? []).forEach((line, i) => {
    rows.push(
      <div key={`note-${i}`} data-testid="moe-filing-note">
        {line}
      </div>
    );
  });
  if (note) {
    rows.push(
      <div key="off" data-testid="moe-filing-offplan-done">
        {note}
      </div>
    );
  }
  if (!putIn && filing.notAdded && !filing.notAdded.answer && !readOnly) {
    rows.push(
      <div key="na" data-testid="moe-filing-notadded">
        <span>{filing.notAdded.text}</span>
        <CostPart text={filingCost(state)} />
        <Dot />
        <button
          type="button"
          data-testid="moe-filing-add-as-part"
          disabled={busy}
          onClick={() => handlers.onAddAsPart(state.key)}
          className={LINK}
        >
          Add it as a part
        </button>
      </div>
    );
  }
  if (!putIn && filing.notFiled && !readOnly) {
    rows.push(
      <div key="nf" data-testid="moe-filing-notfiled">
        <span>{filing.notFiled}</span>
        <CostPart text={filingCost(state)} />
        <Dot />
        <button
          type="button"
          data-testid="moe-filing-retry"
          disabled={busy}
          onClick={() => handlers.onRetry(state.key)}
          className={LINK}
        >
          Try again
        </button>
      </div>
    );
  }
  if (state.notice) {
    rows.push(
      <div key="notice" data-testid="moe-filing-notice" role="status">
        {state.notice}
      </div>
    );
  }
  if (nudge && !readOnly) {
    rows.push(
      <div key="nudge" data-testid="moe-nudge" data-kind={nudge.kind} className="grid gap-1.5">
        <LinkNudge
          nudge={nudge}
          answered={Boolean(state.nudgeChoice)}
          onLink={() => handlers.onNudgeLink(state.key)}
        />
      </div>
    );
  }
  if (rows.length === 0) return null;
  return (
    <div data-testid="moe-filing" className={LEAD}>
      {rows}
    </div>
  );
}

/** A chip under an answer: a bordered line of words that wraps inside its row and never wider than it (a phone). */
const CHIP =
  "inline-flex max-w-full items-start gap-1.5 rounded-sm border border-paper-parchment px-2 py-0.5 text-left leading-snug text-ink-dark [overflow-wrap:anywhere] hover:bg-paper-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30";

/** What a make step's click does, said on hover and to a screen reader. */
const MAKE_TITLE: Record<MakeChipKind, string> = {
  simpledoc: "Add this answer to the simpledoc",
  deck: "Ask Moe for this deck",
  spreadsheet: "Ask Moe for this spreadsheet",
};
const MAKE_ICON: Record<MakeChipKind, "simpledoc" | "ppt" | "excel"> = {
  simpledoc: "simpledoc",
  deck: "ppt",
  spreadsheet: "excel",
};

/** One next step as drawn: a question, or the make step. */
export type NextStep = { text: string; make?: MakeChipKind };

/**
 * The order the steps are shown in: the first question (go deeper), then the make step, then the rest (the check
 * last). The add-to-simpledoc step is left out when this answer can't be added now (`canAdd` false: it is in already,
 * or is being added).
 */
export function nextSteps(
  next: readonly string[],
  make: MakeChip | null | undefined,
  canAdd: boolean
): NextStep[] {
  const questions: NextStep[] = next.map((text) => ({ text }));
  if (!make || (make.kind === "simpledoc" && !canAdd)) return questions;
  return [...questions.slice(0, 1), { text: make.text, make: make.kind }, ...questions.slice(1)];
}

/**
 * The next steps, directly under the answer's last paragraph (contract §8.1; chips in one wrapping row, 20 Nov). A
 * question sends itself on click (B3, c045770c; it goes through sendReply like a typed message), and so does a deck
 * or spreadsheet step: Moe answers with that file's card. The add-to-simpledoc step does what the answer's own
 * "Add to simpledoc" does. The questions come from the filing when it gave some, else from the ones Moe wrote with
 * its answer (`answerNext`, an answer no filing gave any for); the make step is Moe's. Nothing while Moe asks
 * (`hidden`: a clash, an off-plan detour), or after the filing was taken back out.
 */
export function NextQuestions({
  state,
  answerNext,
  hidden = false,
  handlers,
  onAddToSimpledoc = null,
}: {
  state: FilingState | undefined;
  answerNext?: AnswerNext | undefined;
  /** Moe is asking something under this answer. */
  hidden?: boolean;
  handlers: Pick<FilingHandlers, "onPickNext">;
  /** Adds this answer to the simpledoc; null when it can't be added now (already in, or on its way). */
  onAddToSimpledoc?: (() => void) | null;
}) {
  if (hidden || filingAsks(state)) return null;
  const takenBack = state?.kind === "filed" && turnTakenBack(state);
  const fromFiling = state?.kind === "filed" && !takenBack ? state.filing.next : [];
  const next = fromFiling.length > 0 ? fromFiling : !takenBack && answerNext ? answerNext.next : [];
  const steps = nextSteps(next, takenBack ? null : answerNext?.make, Boolean(onAddToSimpledoc));
  if (steps.length === 0) return null;
  return (
    <div
      data-testid="moe-filing-next"
      role="group"
      aria-label="Next steps"
      className="moe-chips-in mt-2 grid justify-items-start gap-1 text-[13px]"
    >
      <p data-testid="moe-filing-next-heading" className="text-[12px] text-ink-light">
        Next steps
      </p>
      <div className="flex max-w-full flex-wrap gap-1.5">
        {steps.map((step, i) => (
          <button
            key={`${step.text}-${i}`}
            type="button"
            data-testid={`moe-filing-next-${i}`}
            {...(step.make ? { "data-make": step.make } : {})}
            title={step.make ? MAKE_TITLE[step.make] : "Ask this"}
            onClick={() =>
              step.make === "simpledoc" ? onAddToSimpledoc?.() : handlers.onPickNext(step.text)
            }
            className={CHIP}
          >
            {step.make ? (
              <span aria-hidden className="mt-[3px] flex-shrink-0">
                <OfficeIcon kind={MAKE_ICON[step.make]} size={12} />
              </span>
            ) : null}
            <span>{step.text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * "Reply with" (Joshua, 14 Oct): under a message where Moe asks the analyst questions, two or three ready replies,
 * written by Moe with that message. One click sends that reply (Joshua, 15 Oct); the chips then go.
 * Shown instead of "Next steps", never with it.
 */
export function ReplyChips({
  replies,
  onPick,
}: {
  replies: string[] | undefined;
  /** Sends the reply. */
  onPick: (text: string) => void;
}) {
  if (!replies?.length) return null;
  return (
    <div data-testid="moe-reply-chips" className="mt-2 grid justify-items-start gap-1 text-[13px]">
      <p data-testid="moe-reply-chips-heading" className="text-[12px] text-ink-light">
        Reply with
      </p>
      <div className="flex flex-wrap gap-1.5">
        {replies.map((r, i) => (
          <button
            key={`${r}-${i}`}
            type="button"
            data-testid={`moe-reply-chip-${i}`}
            title="Send this reply"
            onClick={() => onPick(r)}
            className={CHIP}
          >
            {r}
          </button>
        ))}
      </div>
    </div>
  );
}
