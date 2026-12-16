/**
 * Report review — client side. Moe checks the open PPTX slide by slide (API: routes/documents/review.ts); this
 * module talks to that API and holds the pure logic the button uses to put findings on the slides as comments and to
 * spot the analyst's replies to them.
 */
import { apiFetch } from "@/lib/api";
import { formatSpentUsd } from "@/lib/money-format";

export type ReviewFinding = {
  id: string;
  /** 1-based slide number. */
  slide: number;
  kind: "slide" | "deck";
  label: string;
  comment: string;
};

export type ReviewState = {
  status: "running" | "done" | "failed";
  startedAt: string;
  updatedAt: string;
  slideCount: number;
  toReview: number[];
  reviewed: number[];
  failedSlides: number[];
  deckCheck: "running" | "done" | "failed";
  findings: ReviewFinding[];
  /** Ids of findings ever put on the deck as a comment — see markReviewPosted. */
  posted?: string[];
  credits?: number;
  error?: string;
};

export type ReviewEstimate = {
  slides: number;
  slidesToResearch: number;
  credits: number;
  minutes: number;
  available: boolean;
};

/**
 * The review's cost line, in US dollars (decision 7 Oct; the estimate's credits converted for display only):
 * "4 of 12 slides to check · about $1.20 · about 3 min".
 */
export function reviewEstimateLine(
  e: Pick<ReviewEstimate, "slides" | "slidesToResearch" | "credits" | "minutes">
): string {
  return `${e.slidesToResearch} of ${e.slides} slides to check · about ${formatSpentUsd(e.credits)} · about ${Math.max(1, Math.round(e.minutes))} min`;
}

export type ReviewReply = {
  action: "edit" | "reply";
  reply: string;
  edits: { find: string; replace: string }[];
};

export const getReviewEstimate = (documentId: string) =>
  apiFetch<ReviewEstimate>(`/documents/${documentId}/review/estimate`);

export const getReview = async (documentId: string) =>
  (await apiFetch<{ review: ReviewState | null }>(`/documents/${documentId}/review`)).review;

export const startReview = async (documentId: string) =>
  (await apiFetch<{ review: ReviewState }>(`/documents/${documentId}/review`, { method: "POST" }))
    .review;

export const replyToReviewComment = (
  documentId: string,
  body: { slide: number; comment: string; reply: string }
) =>
  apiFetch<ReviewReply>(`/documents/${documentId}/review/reply`, {
    method: "POST",
    body: JSON.stringify(body),
  });

/** Records that these findings are now on the deck, so a reload never re-posts one the analyst deleted. */
export const markReviewPosted = (documentId: string, ids: string[]) =>
  apiFetch<{ posted: string[] }>(`/documents/${documentId}/review/mark-posted`, {
    method: "POST",
    body: JSON.stringify({ ids }),
  });

/** Moe's author name on comments and replies. */
const MOE_AUTHOR = "Moe";

/** Comparable form of a comment: the editor may re-wrap text, so compare the first 80 characters, spaces squashed. */
export const commentKey = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 80);

/**
 * Findings that state something is wrong — only these go on the deck as comments (CEO decision, 2026-09-16: pure
 * "Checked" or "Could not verify" findings aren't actionable, so they stay noise-free off the slides). The engine
 * still produces them and they stay in the review record; this only decides what gets posted. Labels are free text
 * from the engine, so match loosely (case, punctuation, a leading dash) — a label this doesn't recognise is always
 * treated as actionable, never suppressed.
 */
const NON_ACTIONABLE_LABELS = new Set(["checked", "could not verify"]);
const normalizeLabel = (label: string) =>
  label
    .replace(/^[\s‐-―*•-]+/, "")
    .replace(/[.:]+$/, "")
    .trim()
    .toLowerCase();
export const isActionableFinding = (f: Pick<ReviewFinding, "label">) =>
  !NON_ACTIONABLE_LABELS.has(normalizeLabel(f.label));

/** How many of the review's findings are actionable (go on the deck) vs. not (checks with nothing to act on). */
export function findingsSummary(findings: ReviewFinding[]) {
  const suppressed = findings.filter((f) => !isActionableFinding(f)).length;
  return { actionable: findings.length - suppressed, suppressed };
}

/**
 * Findings not yet on the deck: skips non-actionable findings, ones already marked posted (server-side, so a
 * reload or a second tab doesn't bring back one the analyst deleted), and — belt and suspenders — ones whose text
 * is already there as a comment.
 */
export function findingsToPost(
  findings: ReviewFinding[],
  existingTexts: string[],
  postedIds: ReadonlySet<string> | string[] = []
) {
  const have = new Set(existingTexts.map(commentKey));
  const posted = postedIds instanceof Set ? postedIds : new Set(postedIds);
  return findings.filter(
    (f) => isActionableFinding(f) && !posted.has(f.id) && !have.has(commentKey(f.comment))
  );
}

/**
 * Findings the deck already shows (matched by text) that aren't yet recorded as posted. Recording them repairs
 * reviews saved before posting was tracked, so deleting one of their comments sticks too.
 */
export function findingsOnDeck(
  findings: ReviewFinding[],
  existingTexts: string[],
  postedIds: ReadonlySet<string> | string[] = []
) {
  const have = new Set(existingTexts.map(commentKey));
  const posted = postedIds instanceof Set ? postedIds : new Set(postedIds);
  return findings.filter((f) => !posted.has(f.id) && have.has(commentKey(f.comment)));
}

export type EditorComment = {
  id: string;
  text: string;
  author: string;
  userId?: string;
  replies: { text: string; author: string; userId?: string }[];
};

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/**
 * A comment as the editor reports it: `{ Id, Data: { Text, Time, UserName, QuoteText, Solved, Replies } }` or
 * flattened. The slide editor (DS 9.4) sends no user ids, on comments or replies.
 */
export function parseEditorComment(x: unknown): EditorComment | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const data = (o.Data && typeof o.Data === "object" ? o.Data : o) as Record<string, unknown>;
  const id = str(o.Id ?? o.id ?? data.Id);
  if (!id) return null;
  const replies = (Array.isArray(data.Replies) ? data.Replies : []).map((r) => {
    const rr = (r || {}) as Record<string, unknown>;
    return { text: str(rr.Text), author: str(rr.UserName), userId: str(rr.UserId) || undefined };
  });
  return {
    id,
    text: str(data.Text),
    author: str(data.UserName),
    userId: str(data.UserId) || undefined,
    replies,
  };
}

/**
 * The analyst's reply Moe should answer: the latest reply on one of Moe's comments, written by this user. Replies
 * from co-editors are left to their own browsers. Replies carry a user id only in some editors; without one, the
 * name decides.
 */
export function pendingReply(c: EditorComment, me: { id: string | null; name: string | null }) {
  if (c.author !== MOE_AUTHOR || !c.replies.length) return null;
  const last = c.replies[c.replies.length - 1];
  if (last.author === MOE_AUTHOR || !last.text.trim()) return null;
  const mine = last.userId ? !me.id || last.userId === me.id : !me.name || last.author === me.name;
  if (!mine) return null;
  return { text: last.text.trim(), count: c.replies.length };
}

export type SlideEdit = { find: string; replace: string };

/**
 * What Moe should actually say after trying to make the edits it proposed, and whether the comment may be resolved
 * — decided from the plugin's own `changed` count for each `replaceSlideText` call, never assumed from the model's
 * reply. The plugin only matches a `find` string within a single paragraph; a phrase split across separate text
 * boxes or table cells changes nothing, so `changed` is the only source of truth for "did the slide actually change."
 * Resolving the comment (and saying "Done.") when nothing moved is exactly the bug this exists to prevent: an
 * analyst told a correction landed when the saved file is untouched.
 */
export function describeEditOutcome(
  edits: SlideEdit[],
  changed: number[],
  moeSaid: string
): { reply: string; resolve: boolean } {
  if (!edits.length) return { reply: moeSaid, resolve: false };
  const applied = edits.filter((_, i) => (changed[i] ?? 0) > 0);
  const failed = edits.filter((_, i) => !((changed[i] ?? 0) > 0));
  if (!failed.length) return { reply: moeSaid, resolve: true };

  const describe = (e: SlideEdit) => `"${e.find}" → "${e.replace}"`;
  const list = (es: SlideEdit[]) => es.map((e) => `- ${describe(e)}`).join("\n");

  if (!applied.length) {
    return {
      reply:
        edits.length === 1
          ? `I couldn't make that change automatically — the text I looked for isn't on the slide as a single block (it may be split across separate text boxes). Here's the exact change: ${describe(edits[0]!)}. Could you make it directly?`
          : `I couldn't make these changes automatically — the text isn't on the slide as a single block in each case (it may be split across separate text boxes). Here's what I wanted to change:\n${list(edits)}\nCould you make them directly?`,
      resolve: false,
    };
  }
  return {
    reply: `I made ${applied.length} of ${edits.length} changes. Still needed — the text isn't on the slide as a single block:\n${list(failed)}\nCould you make those directly?`,
    resolve: false,
  };
}
