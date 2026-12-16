/**
 * Sprint 1B — item F-3 — runtime validation + safe fallback for Moe chat
 * message segments.
 *
 * Segments (`{type:"text"} | {type:"cite"}`) are persisted as `moe_messages.
 * segments` jsonb and re-enter the client on reload (hydration) and, for the
 * live run, are BUILT from `text`/`cite` SSE frames. Neither boundary
 * previously ran any RUNTIME schema check — the client trusted the compile-time
 * `MessageSegment` type. A structurally-corrupt segment (a bare string, a
 * wrong-shaped object, a non-array `segments`) therefore reached the renderer
 * as-is: it could fall through the `type === "text"` check into the cite
 * branch, render a `<CitationMarker>` with garbage props, or surface raw markup
 * as literal text — and because one bad early segment can throw the whole
 * message's render, it "poisons" every later turn in a long session (Recon-1
 * Defect 1, ranked HIGH).
 *
 * This module is the single validation boundary. It structurally validates each
 * segment and SALVAGES anything malformed into a neutral, tag-stripped plain-
 * text segment (never a cite, never raw markup), so a corrupt segment can never
 * poison rendering regardless of which producer introduced it. Every salvage
 * fires telemetry so the specific leak is observable in production even though
 * it could not be reproduced locally (monitored-unreproduced).
 *
 * Hand-rolled structural validation (not a Zod dependency) deliberately: it is
 * equally strict here, adds zero client bundle weight, and — critically — needs
 * no lockfile change, so it can't trip the `--frozen-lockfile` install gate.
 */

import sanitizeHtml from "sanitize-html";
import type { MessageSegment } from "@/components/workspace/moe-prompt";

/**
 * Strip ALL HTML tags (and decode nothing risky) from a string, collapsing it
 * to plain text. Used to neutralize a salvaged segment so leaked chip/markup
 * can never render as rich content or as literal `<...>` noise.
 */
export function stripToPlainText(raw: string): string {
  return sanitizeHtml(raw, { allowedTags: [], allowedAttributes: {} }).trim();
}

/** Structural guard: a well-formed text segment. */
function isTextSegment(x: unknown): x is Extract<MessageSegment, { type: "text" }> {
  return (
    typeof x === "object" &&
    x !== null &&
    (x as { type?: unknown }).type === "text" &&
    typeof (x as { text?: unknown }).text === "string"
  );
}

/** Structural guard: a well-formed cite segment. */
function isCiteSegment(x: unknown): x is Extract<MessageSegment, { type: "cite" }> {
  if (typeof x !== "object" || x === null) return false;
  const c = x as { type?: unknown; toolUseId?: unknown; sourceIds?: unknown; claim?: unknown };
  if (c.type !== "cite") return false;
  if (typeof c.toolUseId !== "string") return false;
  if (!Array.isArray(c.sourceIds) || !c.sourceIds.every((s) => typeof s === "string")) return false;
  if (c.claim !== undefined && typeof c.claim !== "string") return false;
  return true;
}

/** A text segment code wrote under an answer for us (`note`, e.g. the answer check's line): never the analyst's. */
function isCodeNote(x: unknown): boolean {
  return (
    typeof x === "object" &&
    x !== null &&
    (x as { type?: unknown }).type === "text" &&
    Boolean((x as { note?: unknown }).note)
  );
}

/** True iff `x` is a structurally valid Moe message segment. */
export function isValidMessageSegment(x: unknown): x is MessageSegment {
  return isTextSegment(x) || isCiteSegment(x);
}

/**
 * A file the assistant made in this turn (e.g. the .pptx from "Create slides"), saved on the message as a
 * `{ type: "document" }` segment next to the prose that announces it. It is not a text or cite segment: the chat
 * shows it as a card with an Open button, never as text.
 */
export type CreatedDocumentFormat = "pptx" | "docx" | "xlsx" | "simpledoc";
export interface CreatedDocument {
  documentId: string;
  title: string;
  format: CreatedDocumentFormat;
}

/** Structural guard: a well-formed document segment. */
function isDocumentSegment(x: unknown): x is CreatedDocument & { type: "document" } {
  if (typeof x !== "object" || x === null) return false;
  const d = x as { type?: unknown; documentId?: unknown; title?: unknown; format?: unknown };
  return (
    d.type === "document" &&
    typeof d.documentId === "string" &&
    typeof d.title === "string" &&
    (d.format === "pptx" || d.format === "docx" || d.format === "xlsx" || d.format === "simpledoc")
  );
}

/**
 * Takes the file segments out of a saved message's `segments`, before the text/cite validation runs. A saved
 * message carries its file as a segment; left in, it would fail that validation and be salvaged as the
 * segment's own JSON, printed under the prose. A file segment that is malformed is dropped (there is nothing
 * to open), never shown as text.
 */
export function splitDocumentSegments(raw: unknown): {
  rest: unknown;
  documents: CreatedDocument[];
} {
  if (!Array.isArray(raw)) return { rest: raw, documents: [] };
  const documents: CreatedDocument[] = [];
  const rest = raw.filter((item) => {
    if (
      typeof item !== "object" ||
      item === null ||
      (item as { type?: unknown }).type !== "document"
    )
      return true;
    if (isDocumentSegment(item)) {
      documents.push({ documentId: item.documentId, title: item.title, format: item.format });
    }
    return false;
  });
  return { rest, documents };
}

/**
 * A planned /update, saved on the assistant message as `{ type: "update_proposal", proposalId }` next to a line of
 * text ("Update 'Report': 3 changes"). Like a file segment it is not text or a citation: the chat shows it as the
 * proposal card, which reads the proposal itself from the server, so it is the same after a reload.
 */
export function splitUpdateSegments(raw: unknown): { rest: unknown; proposalIds: string[] } {
  if (!Array.isArray(raw)) return { rest: raw, proposalIds: [] };
  const proposalIds: string[] = [];
  const rest = raw.filter((item) => {
    if (
      typeof item !== "object" ||
      item === null ||
      (item as { type?: unknown }).type !== "update_proposal"
    )
      return true;
    const id = (item as { proposalId?: unknown }).proposalId;
    if (typeof id === "string" && id.length > 0) proposalIds.push(id);
    return false;
  });
  return { rest, proposalIds };
}

/**
 * Release #73 — a file Moe offered (`{ type: "file_offer", offerId }`) or is making / made (`{ type: "file_job",
 * jobId }`), saved on the assistant message. Like a proposal, neither is text: the chat reads the offer or the job
 * from the server by id and shows the offer, the running line or the card, the same after a reload. An
 * `offer_pointer` names an open card an earlier answer holds (make_file found the same card): a link to it, not a card.
 */
export function splitFileSegments(raw: unknown): {
  rest: unknown;
  offerIds: string[];
  jobIds: string[];
  /** feat/workflows: workflow jobs (their Start card, then how they ran), read by id. */
  workflowJobIds: string[];
  /** Open cards of earlier answers this answer points to. */
  pointerIds: string[];
} {
  if (!Array.isArray(raw))
    return { rest: raw, offerIds: [], jobIds: [], workflowJobIds: [], pointerIds: [] };
  const offerIds: string[] = [];
  const pointerIds: string[] = [];
  const jobIds: string[] = [];
  const workflowJobIds: string[] = [];
  const rest = raw.filter((item) => {
    if (typeof item !== "object" || item === null) return true;
    const t = (item as { type?: unknown }).type;
    if (t === "file_offer") {
      const id = (item as { offerId?: unknown }).offerId;
      if (typeof id === "string" && id.length > 0) offerIds.push(id);
      return false;
    }
    if (t === "offer_pointer") {
      const id = (item as { offerId?: unknown }).offerId;
      if (typeof id === "string" && id.length > 0) pointerIds.push(id);
      return false;
    }
    if (t === "file_job") {
      const id = (item as { jobId?: unknown }).jobId;
      if (typeof id === "string" && id.length > 0) jobIds.push(id);
      return false;
    }
    if (t === "workflow_job") {
      const id = (item as { jobId?: unknown }).jobId;
      if (typeof id === "string" && id.length > 0) workflowJobIds.push(id);
      return false;
    }
    return true;
  });
  return { rest, offerIds, jobIds, workflowJobIds, pointerIds };
}

/** The tool whose live `tool_call:completed` frame carries a picture Moe drew (its output is the image segment). */
export const GENERATE_IMAGE_TOOL = "generate_image";

/** A picture Moe drew in the turn (`{ type: "image", imageId, alt, widthPx, heightPx, onCanvas? }`). */
export interface ChatImage {
  imageId: string;
  alt: string;
  widthPx: number;
  heightPx: number;
  /** Placed on the canvas too. */
  onCanvas?: boolean;
}

/** A well-formed image segment (or the live `generate_image` tool output) as a ChatImage; null when it is not one. */
export function chatImageOf(x: unknown): ChatImage | null {
  if (typeof x !== "object" || x === null) return null;
  const s = x as Record<string, unknown>;
  if (s.type !== undefined && s.type !== "image") return null;
  const size = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  if (typeof s.imageId !== "string" || !s.imageId) return null;
  const widthPx = size(s.widthPx);
  const heightPx = size(s.heightPx);
  if (widthPx === null || heightPx === null) return null;
  return {
    imageId: s.imageId,
    alt: typeof s.alt === "string" ? s.alt : "",
    widthPx,
    heightPx,
    ...(s.onCanvas === true ? { onCanvas: true } : {}),
  };
}

/**
 * Pictures Moe drew ride the saved answer's segments as `image` segments. Like a file offer they are not text: taken out
 * before the text/cite validation (left in, one would be salvaged as its own JSON under the prose) and shown as
 * thumbnails, the same after a reload. A malformed one is dropped, never shown as text.
 */
export function splitImageSegments(raw: unknown): { rest: unknown; images: ChatImage[] } {
  if (!Array.isArray(raw)) return { rest: raw, images: [] };
  const images: ChatImage[] = [];
  const rest = raw.filter((item) => {
    if (typeof item !== "object" || item === null || (item as { type?: unknown }).type !== "image")
      return true;
    const image = chatImageOf(item);
    if (image && !images.some((i) => i.imageId === image.imageId)) images.push(image);
    return false;
  });
  return { rest, images };
}

/**
 * A heuristic breadcrumb: does a STRUCTURALLY-VALID text segment nonetheless
 * carry citation-chip-shaped HTML as literal text? This never mutates the
 * segment (that would corrupt legitimate prose containing `<`), it only lets
 * `coerceMessageSegments` flag the producer via telemetry — the breadcrumb the
 * owner needs to localize the specific leak the repro would otherwise reveal.
 */
function looksLikeLeakedChipHtml(text: string): boolean {
  // A tag that wraps a `[N]`-style citation marker, e.g. `<button ...>[1]</button>`
  // or `<sup>[2]</sup>` — the visible "raw chip HTML" shape. Deliberately narrow
  // so ordinary prose with `<`/`>` or code fences never trips it.
  return /<(?:button|sup|a|span)\b[^>]*>\s*\[\d+/i.test(text);
}

export interface SegmentValidationResult {
  segments: MessageSegment[];
  /** Count of structurally-invalid segments that were salvaged to plain text. */
  salvaged: number;
  /** Count of valid text segments that carried leaked-chip-HTML (flag only). */
  suspiciousChipHtml: number;
}

/**
 * Telemetry sink for a validation anomaly. Best-effort + never throws.
 *
 * Sprint 2 / Item J — the original #607 sink was a dead pipe: it called
 * `globalThis.Sentry?.captureMessage`, but the Next Sentry SDK never assigns
 * `globalThis.Sentry` and no DSN is configured in the deploy, so it was always
 * `undefined`. This now POSTs a COUNTS-ONLY payload (no segment text) to the
 * `/api/moe-segment-anomaly` server beacon, which logs to Cloud Logging — the
 * one observability sink actually live in prod — so the raw-chip-HTML producer
 * is finally aggregatable. The console.warn stays for local dev.
 *
 * sendBeacon-only (CPO ruling on #725, 2026-07-18) — this used to carry a
 * keepalive-fetch fallback for browsers without `navigator.sendBeacon`. #725
 * found that exact fallback shape, on a sibling reporter
 * (model-list-anomaly.ts), firing a real unmocked `fetch()` on every render
 * under a blanket-mocked test — jsdom has no `sendBeacon`, so the fallback
 * branch always won there, intermittently starving a sibling test's
 * `waitFor` in the same worker. This reporter carries the identical latent
 * hazard; dropped here pre-emptively rather than waiting to hit the same
 * flake. Tradeoff: a lost beacon in the rare sendBeacon-failure case is
 * acceptable; `sendBeacon` has shipped in every evergreen browser since
 * ~2015. A flaky suite is not acceptable.
 */
export function reportSegmentAnomaly(
  context: string,
  detail: { salvaged: number; suspiciousChipHtml: number }
): void {
  // eslint-disable-next-line no-console
  console.warn(`[moe] message-segment validation anomaly (${context})`, detail);
  try {
    if (typeof window === "undefined") return;
    const body = JSON.stringify({
      context,
      salvaged: detail.salvaged,
      suspiciousChipHtml: detail.suspiciousChipHtml,
    });
    const nav = window.navigator as Navigator & {
      sendBeacon?: (url: string, data?: BodyInit) => boolean;
    };
    if (typeof nav.sendBeacon === "function") {
      nav.sendBeacon("/api/moe-segment-anomaly", body);
    }
  } catch {
    /* telemetry is best-effort — never let it break rendering */
  }
}

/**
 * Validate + salvage a raw `segments` value from ANY boundary (hydration jsonb
 * or a client-built array). Returns a guaranteed-well-formed `MessageSegment[]`:
 *   - a non-array input → `[]`;
 *   - each structurally-valid segment passes through unchanged;
 *   - each malformed segment is salvaged to a tag-stripped plain-text segment
 *     (so it renders as safe text, never a broken cite or raw markup);
 *   - valid text segments carrying leaked chip-HTML are flagged (not mutated).
 * Fires telemetry once per call when anything was salvaged or flagged. Pure
 * except for the best-effort telemetry side effect; `reportSegmentAnomaly` is
 * separately exported so callers/tests can opt out.
 */
export function coerceMessageSegments(
  raw: unknown,
  context = "unknown",
  report: typeof reportSegmentAnomaly | null = reportSegmentAnomaly
): SegmentValidationResult {
  if (!Array.isArray(raw)) {
    // A non-array `segments` is itself an anomaly — but a message with no
    // renderable segments is a benign empty bubble, so only report when the
    // value was truthy-but-wrong (e.g. a stray object/string).
    if (raw != null) report?.(context, { salvaged: 1, suspiciousChipHtml: 0 });
    return { segments: [], salvaged: raw != null ? 1 : 0, suspiciousChipHtml: 0 };
  }

  let salvaged = 0;
  let suspiciousChipHtml = 0;
  const segments: MessageSegment[] = [];

  for (const item of raw) {
    // A note code wrote under an answer (the answer check's "Not done: …", stored before 11 Nov) is ours, never the
    // analyst's: it is not shown, copied, placed or filed from here.
    if (isCodeNote(item)) continue;
    if (isValidMessageSegment(item)) {
      if (item.type === "text" && looksLikeLeakedChipHtml(item.text)) {
        suspiciousChipHtml += 1;
      }
      segments.push(item);
      continue;
    }
    // Malformed — salvage into neutral plain text. Prefer an existing string
    // `.text`, else stringify, then strip any markup so nothing leaks.
    salvaged += 1;
    const rawText =
      typeof item === "string"
        ? item
        : typeof (item as { text?: unknown })?.text === "string"
          ? (item as { text: string }).text
          : JSON.stringify(item ?? null);
    const text = stripToPlainText(rawText);
    if (text.length > 0) segments.push({ type: "text", text });
  }

  if ((salvaged > 0 || suspiciousChipHtml > 0) && report) {
    report(context, { salvaged, suspiciousChipHtml });
  }
  return { segments, salvaged, suspiciousChipHtml };
}
