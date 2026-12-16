"use client";

/**
 * simpleslides editing (phase 1): the deck's own routes, and the editor's words.
 *
 *   GET   /documents/:id/simpleslides                   the deck as stored, with the version a change sends back
 *   PATCH /documents/:id/simpleslides                   move / delete / duplicate, words typed by hand, or a
 *                                                       picture placed by hand (Add, Replace, Remove)
 *   POST  /documents/:id/simpleslides/spell             the editing spell ends: its version is cut once
 *   GET   /documents/:id/file/versions                  the versions, newest first
 *   POST  /documents/:id/file/versions/:n/restore       a version back, as a new one
 *   GET   /workspaces/:ws/documents/:id/versions/:n/content   a version's deck, read only (Preview)
 *   GET   /documents/simpleslides/lines                 copy:slides.CHANGE_LINES, the Bench's words
 *   GET   /documents/simpleslides/looks                 the Styles a deck can be drawn in (Style menu, 3.5.12)
 *   GET   /documents/simpleslides/looks/:id/pictures/:n  a Style drawn on a sample slide (the gallery's cards, W1-E)
 *   GET   /documents/:id/simpleslides/boxes?slide=…     a slide's boxes for editing on the slide (null: renderer down)
 *   GET   /documents/:id/simpleslides/figure-choices?slide=…&ref=…  the sourced figures a figure may be swapped for (3.5.13)
 *   GET   /documents/:id/simpleslides/pdf | /pptx       the deck as a file to take away (Download)
 *   POST  /documents/:id/simpleslides/pptx-file         Open as PPTX: the deck as a new .pptx file in the workspace
 *
 * A refusal throws the API's error with its body: `line` (a CHANGE_LINES key, or a check-out key) and `message`.
 */

import { useEffect, useState } from "react";
import {
  readSimpleDeck,
  SLIDES_CHANGE_LINES_DEFAULT,
  type FileVersionRow,
  type SimpleDeck,
  type SimplePictureSource,
  type SimpleSlidesBoxesRead,
  type SimpleSlidesFiguresRead,
  type SimpleSlidesChangeReply,
  type SimpleSlidesFigureOp,
  type SimpleSlidesFigureChoicesRead,
  type SimpleSlidesHideOp,
  type SimpleSlidesLines,
  type SimpleSlidesLookOp,
  type SimpleSlidesPlaceOp,
  type SimpleSlidesOp,
  type SimpleSlidesPptxFileReply,
  type SimpleSlidesWordsPiece,
  type SlidesChangeLineId,
} from "@simplesurface/shared";
import { API_URL, apiFetch, getActiveClerkToken } from "@/lib/api";
import { readLooks, type LookSummary } from "@/lib/looks";
import { fetchAuthedImageUrl } from "@/lib/use-authed-image-url";

const doc = (id: string) => `/documents/${encodeURIComponent(id)}`;

/** The deck as stored and its version, or null when the bytes are not a deck. */
export async function apiReadDeck(
  documentId: string
): Promise<{ version: number; deck: SimpleDeck; max: number | null; pictures: boolean } | null> {
  const r = await apiFetch<{ version: number; deck: unknown; max?: unknown; pictures?: unknown }>(
    `${doc(documentId)}/simpleslides`
  );
  const deck = readSimpleDeck(r?.deck);
  return deck && typeof r.version === "number"
    ? {
        version: r.version,
        deck,
        max: typeof r.max === "number" ? r.max : null,
        pictures: r.pictures === true,
      }
    : null;
}

/** A picture placed by hand on one slide (Add, Replace, Remove), at the version it was chosen on. */
export const apiSlidePicture = (
  documentId: string,
  input: {
    slide: string;
    slot?: string;
    from: SimplePictureSource | null;
    version: number;
  }
): Promise<SimpleSlidesChangeReply> =>
  apiFetch(`${doc(documentId)}/simpleslides`, {
    method: "PATCH",
    body: JSON.stringify({ op: "picture", ...input }),
  });

/**
 * One code-only change: the slides' order or count, a slide hidden or shown, the deck's look (3.5.12), or a part of a
 * slide moved or resized (3.5.13).
 */
export const apiSlidesOp = (
  documentId: string,
  op:
    | Exclude<SimpleSlidesOp, { op: "words" }>
    | SimpleSlidesHideOp
    | SimpleSlidesLookOp
    | SimpleSlidesPlaceOp
): Promise<SimpleSlidesChangeReply> =>
  apiFetch(`${doc(documentId)}/simpleslides`, { method: "PATCH", body: JSON.stringify(op) });

/** Words typed by hand on one slide, at the version they were typed on. */
export const apiSlideWords = (
  documentId: string,
  input: { slide: string; pieces: SimpleSlidesWordsPiece[]; version: number }
): Promise<SimpleSlidesChangeReply> =>
  apiFetch(`${doc(documentId)}/simpleslides`, {
    method: "PATCH",
    body: JSON.stringify({ op: "words", ...input }),
  });

/** The sourced figures a slide's figure `ref` may be swapped for (3.5.13), the same kind first. */
export const apiSlideFigureChoices = (
  documentId: string,
  slide: string,
  ref: string
): Promise<SimpleSlidesFigureChoicesRead> =>
  apiFetch(
    `${doc(documentId)}/simpleslides/figure-choices?slide=${encodeURIComponent(slide)}&ref=${encodeURIComponent(ref)}`
  );

/** One figure swapped by hand for another sourced figure (3.5.13), at the version it was picked on. */
export const apiSlideFigure = (
  documentId: string,
  input: Omit<SimpleSlidesFigureOp, "op">
): Promise<SimpleSlidesChangeReply> =>
  apiFetch(`${doc(documentId)}/simpleslides`, {
    method: "PATCH",
    body: JSON.stringify({ op: "figure", ...input }),
  });

/** A slide's runs, figures and charts where the page draws them, as the server measured the stored page. */
export const apiSlideBoxes = (documentId: string, slide: string): Promise<SimpleSlidesBoxesRead> =>
  apiFetch(`${doc(documentId)}/simpleslides/boxes?slide=${encodeURIComponent(slide)}`);

/** Every figure on the deck's pages, with the passage it comes from (3.5.14), by figure ref. */
export const apiSlideFigures = (documentId: string): Promise<SimpleSlidesFiguresRead> =>
  apiFetch(`${doc(documentId)}/simpleslides/figures`);

/**
 * The looks a deck can be drawn in, the default first (3.5.12; the looks engine's `LookSummary[]`, or the older
 * `{ looks: [{ id, name }] }`, read as summaries); none when they can't be read.
 */
export async function apiSlideLooks(): Promise<LookSummary[]> {
  try {
    return readLooks(await apiFetch<unknown>("/documents/simpleslides/looks"));
  } catch {
    return [];
  }
}

/**
 * W1-E: a Style's pictures as blob URLs, fetched with the user's token (as block-shell.tsx fetches an image block's
 * bytes). One fetch per picture per session, whichever gallery asks; a picture that could not be had is asked for again
 * at the next asking.
 */
const pictureUrls = new Map<string, Promise<string | null>>();
/** The pictures already had, so a card or larger view mounted again shows them at once. */
const pictureHad = new Map<string, string>();

function lookPictureUrl(path: string): Promise<string | null> {
  const known = pictureUrls.get(path);
  if (known) return known;
  const got = fetchAuthedImageUrl(`${API_URL}${path}`, new AbortController().signal).catch(
    () => null
  );
  pictureUrls.set(path, got);
  void got.then((url) => {
    if (url) pictureHad.set(path, url);
    else pictureUrls.delete(path);
  });
  return got;
}

/** Every one of `paths` already had, in order; else null. */
function picturesHad(paths: readonly string[]): string[] | null {
  const urls = paths.map((p) => pictureHad.get(p));
  return urls.every((u) => u) ? (urls as string[]) : null;
}

/**
 * A Style's pictures while `on` (the gallery open): null until all of them are in (the card shows its colour strip
 * meanwhile), "none" when any could not be had (it keeps the strip), else their blob URLs in order. A Style with no
 * pictures is "none" at once.
 */
export function useLookPictures(
  paths: readonly string[] | undefined,
  on: boolean
): string[] | "none" | null {
  const key = paths?.join("\n") ?? "";
  const [got, setGot] = useState<{ key: string; urls: string[] | "none" } | null>(null);
  const had = key ? picturesHad(key.split("\n")) : null;
  const hadAll = had !== null;
  useEffect(() => {
    if (!on || !key || hadAll) return;
    let live = true;
    void Promise.all(key.split("\n").map(lookPictureUrl)).then((urls) => {
      if (!live) return;
      setGot({ key, urls: urls.every((u) => u) ? (urls as string[]) : "none" });
    });
    return () => {
      live = false;
    };
  }, [key, on, hadAll]);
  if (!key) return "none";
  if (had) return had;
  return got?.key === key ? got.urls : null;
}

/** The editing spell ends: its version is cut (once). */
export const apiEndSpell = (documentId: string): Promise<{ n: number | null }> =>
  apiFetch(`${doc(documentId)}/simpleslides/spell`, { method: "POST", body: "{}" });

export const apiFileVersions = (documentId: string): Promise<FileVersionRow[]> =>
  apiFetch(`${doc(documentId)}/file/versions`);

export const apiRestoreFileVersion = (
  documentId: string,
  n: number,
  version?: number,
  /** 3.5.12/3.5.13: an Undo (kept as "Undone" in Versions, with its own line), not a Restore from Versions. */
  undo?: boolean
): Promise<SimpleSlidesChangeReply> =>
  apiFetch(`${doc(documentId)}/file/versions/${n}/restore`, {
    method: "POST",
    body: JSON.stringify({ ...(version != null ? { version } : {}), ...(undo ? { undo } : {}) }),
  });

/** A version's deck, read only. */
export async function apiVersionDeck(
  workspaceId: string,
  documentId: string,
  n: number
): Promise<SimpleDeck | null> {
  const raw = await apiFetch<unknown>(
    `/workspaces/${encodeURIComponent(workspaceId)}/documents/${encodeURIComponent(documentId)}/versions/${n}/content`
  );
  return readSimpleDeck(raw);
}

/** A refusal's key and words, from the API's error (null when it is not one of the deck's). */
export function refusalOf(err: unknown): { line: string; message: string | null; status: number } {
  const e = err as { status?: number; body?: { line?: unknown; message?: unknown } } | null;
  return {
    line: typeof e?.body?.line === "string" ? e.body.line : "failed",
    message: typeof e?.body?.message === "string" ? e.body.message : null,
    status: typeof e?.status === "number" ? e.status : 0,
  };
}

let linesCache: SimpleSlidesLines | null = null;
let linesLoad: Promise<SimpleSlidesLines> | null = null;

/** The lines, fetched once; until they answer (and if they fail), the shared defaults the API starts from. */
function loadLines(): Promise<SimpleSlidesLines> {
  linesLoad ??= apiFetch<Partial<SimpleSlidesLines>>("/documents/simpleslides/lines")
    .then((l) => (linesCache = { ...SLIDES_CHANGE_LINES_DEFAULT, ...l }))
    .catch(() => {
      linesLoad = null;
      return SLIDES_CHANGE_LINES_DEFAULT;
    });
  return linesLoad;
}

export type SlidesT = (id: SlidesChangeLineId, vars?: Record<string, string | number>) => string;

const fill = (t: string, vars: Record<string, string | number> = {}) =>
  t.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (m, n: string) =>
    Object.prototype.hasOwnProperty.call(vars, n) ? String(vars[n]) : m
  );

/** `t(id, vars)`: one of copy:slides.CHANGE_LINES, filled. */
export function useSlidesLines(): SlidesT {
  const [lines, setLines] = useState<SimpleSlidesLines>(linesCache ?? SLIDES_CHANGE_LINES_DEFAULT);
  useEffect(() => {
    let live = true;
    void loadLines().then((l) => live && setLines(l));
    return () => {
      live = false;
    };
  }, []);
  return (id, vars) => fill(lines[id] ?? SLIDES_CHANGE_LINES_DEFAULT[id], vars);
}

/** The formats a deck downloads as. */
export type DeckExport = "pdf" | "pptx";

/** What a download that can't be made says when the server gives no words of its own. */
export const DECK_EXPORT_FAILED: Record<DeckExport, string> = {
  pdf: "The PDF couldn't be made. Try again in a minute.",
  pptx: "The PPTX couldn't be made. Try again in a minute.",
};

const EXPORT_TYPES: Record<DeckExport, string> = {
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/**
 * The deck as a file (Download): its bytes as a Blob of the right type, made from the deck as stored now or from a
 * version it keeps. A refusal or anything that is not the file
 * (a body of the wrong type, an empty body) throws an Error whose message is the line the analyst reads: the server's
 * own when it gave one, else DECK_EXPORT_FAILED. Never a file that would not open.
 */
export async function apiDownloadDeck(
  documentId: string,
  format: DeckExport,
  /** A version the deck keeps (file_versions n), not the deck as it is now: the change card's "Earlier version". */
  version?: number
): Promise<Blob> {
  const failed = new Error(DECK_EXPORT_FAILED[format]);
  let res: Response;
  try {
    const bearer = (await getActiveClerkToken()) ?? "";
    const at = version ? `?version=${encodeURIComponent(String(version))}` : "";
    res = await fetch(`${API_URL}${doc(documentId)}/simpleslides/${format}${at}`, {
      headers: { Authorization: `Bearer ${bearer}` },
    });
  } catch {
    throw failed;
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
    // Only our own refusal's words; a rate limit's ("Rate limit exceeded…") is not one.
    const said =
      res.status === 503 && typeof body?.message === "string" && body.message ? body.message : null;
    throw said ? new Error(said) : failed;
  }
  const type = res.headers.get("content-type") ?? "";
  if (!type.startsWith(EXPORT_TYPES[format])) throw failed;
  const bytes = await res.arrayBuffer().catch(() => null);
  if (!bytes || bytes.byteLength === 0) throw failed;
  return new Blob([bytes], { type: EXPORT_TYPES[format] });
}

/**
 * The name a deck's file is saved as (3.5.11): the deck's name without its own extension, the characters no file system
 * takes made spaces, then the format's. The same name the server's download sends (apps/api simpleslides/export-pdf.ts
 * exportFileName), so a deck saved from its file card, the files list or the editor is named alike.
 */
export function deckFileName(name: string, ext: DeckExport): string {
  const base =
    name
      .replace(/\.(simpleslides|pptx|pdf)$/i, "")
      // eslint-disable-next-line no-control-regex -- control characters are exactly what goes
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120)
      .trim() || "Deck";
  return `${base}.${ext}`;
}

/** The formats a deck downloads as (the documents list's row menu: Download PDF, Download PPTX). */
export const DECK_EXPORTS: { id: DeckExport; label: string; making: string }[] = [
  { id: "pdf", label: "PDF", making: "Making the PDF…" },
  { id: "pptx", label: "PPTX", making: "Making the PPTX…" },
];

/** Make the deck's file and save it through a link, as the browser saves a link the analyst presses. */
export async function saveDeckFile(
  documentId: string,
  title: string,
  format: DeckExport
): Promise<void> {
  const blob = await apiDownloadDeck(documentId, format);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = deckFileName(title, format);
  document.body.appendChild(a);
  a.click();
  a.remove();
  // The browser has the file once the click is handled; the address can go after.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Open as PPTX: the deck converted (one way) into a new .pptx file beside it. Without `fresh`, a PPTX made from this
 * deck before comes back instead (`made: false`) and nothing is made. A failure throws an Error whose message is the
 * line the analyst reads.
 */
export async function apiOpenAsPptx(
  documentId: string,
  fresh = false
): Promise<SimpleSlidesPptxFileReply> {
  try {
    return await apiFetch<SimpleSlidesPptxFileReply>(`${doc(documentId)}/simpleslides/pptx-file`, {
      method: "POST",
      body: JSON.stringify(fresh ? { fresh: true } : {}),
    });
  } catch (err) {
    const m = refusalOf(err);
    throw new Error(m.status === 503 && m.message ? m.message : DECK_EXPORT_FAILED.pptx);
  }
}
