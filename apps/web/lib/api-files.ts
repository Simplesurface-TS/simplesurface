/**
 * Release #73 — the Document Engine's client calls (contract §3). The routes are `apps/api/src/routes/moe/files.ts`;
 * the shapes are `packages/shared/src/validation/moe-lead.ts`.
 *
 * An offer says what a file would be (format, price, balance, at most two questions with answers picked) before
 * anything runs. A job makes the file from a copy of the report, and is charged what it metered, however it ends.
 */
import { API_URL, apiFetch, getActiveClerkToken } from "@/lib/api";
import { benchMarker } from "@/lib/moe-bench-dock";
import type {
  FileCardSave,
  FileFormat,
  FileJob,
  FileJobRequest,
  FileOffer,
  FileOfferRequest,
  FileSignOff,
} from "@simplesurface/shared";
import type { SlideLayout } from "@simplesurface/shared/design";
import { readSimpleDeck, type SimpleDeck } from "@simplesurface/shared";

export type { FileFormat, FileJob, FileJobRequest, FileOffer, FileOfferRequest, FileSignOff };

/** `POST /moe/files/offer`: what a file of this report would be. No format: the engine picks one. */
export function apiCreateFileOffer(body: FileOfferRequest): Promise<FileOffer> {
  return apiFetch<FileOffer>("/moe/files/offer", {
    method: "POST",
    body: JSON.stringify({ ...body, ...benchMarker() }),
  });
}

/** `GET /moe/files/offers/:offerId`: an offer saved on the chat (a `file_offer` segment), read again after a reload. */
export function apiGetFileOffer(offerId: string): Promise<FileOffer> {
  return apiFetch<FileOffer>(`/moe/files/offers/${encodeURIComponent(offerId)}`);
}

export type StartFileJobResult =
  | { ok: true; job: FileJob }
  /** `signOff`: the server wants the analyst's OK on this spend cap (a deck of 40+ slides) before it starts. */
  /** `error`: the server's refusal code, when it sent one (`card_changed`: the change card is read again). */
  | { ok: false; message: string; error?: string; signOff?: FileSignOff };

/** The sign-off a 422 `sign_off_required` carries, when it is well formed. */
function signOffOf(body: unknown): FileSignOff | undefined {
  const s = (body as { signOff?: Partial<FileSignOff> } | null | undefined)?.signOff;
  return s &&
    typeof s.capUsd === "number" &&
    typeof s.estimateUsd === "number" &&
    typeof s.slides === "number"
    ? { capUsd: s.capUsd, estimateUsd: s.estimateUsd, slides: s.slides }
    : undefined;
}

/** What a refusal says when the server sent no words of its own. */
const REFUSED: Record<number, string> = {
  402: "Your balance is too low for this file. Nothing was charged.",
  409: "A file is already being made in this chat. Wait for it to finish, or stop it.",
  422: "The simpledoc is too short for this file yet. Nothing was charged.",
};

/**
 * `POST /moe/files/jobs`: start the file from an offer with the analyst's answers. 402 (balance), 409 (one is
 * running) and 422 (too short) come back as plain words to show under the offer, not as an error.
 */
export async function apiStartFileJob(body: FileJobRequest): Promise<StartFileJobResult> {
  try {
    const job = await apiFetch<FileJob>("/moe/files/jobs", {
      method: "POST",
      body: JSON.stringify({ ...body, ...benchMarker() }),
    });
    return { ok: true, job };
  } catch (err) {
    const { status, body } = (err ?? {}) as {
      status?: number;
      body?: { message?: unknown; error?: unknown };
    };
    if (status && REFUSED[status]) {
      // The server says why in plain words (`message`); our own wording only when it sent none.
      const said = typeof body?.message === "string" ? body.message.trim() : "";
      const signOff =
        status === 422 && body?.error === "sign_off_required" ? signOffOf(body) : undefined;
      return {
        ok: false,
        message: said || REFUSED[status]!,
        ...(typeof body?.error === "string" ? { error: body.error } : {}),
        ...(signOff ? { signOff } : {}),
      };
    }
    throw err;
  }
}

/** `GET /moe/files/jobs/:jobId`: the job as it is now (polled while it runs). */
export function apiGetFileJob(jobId: string, opts?: { signal?: AbortSignal }): Promise<FileJob> {
  // The bench's poll says so (`?bench=1`): it is the poll that may find a job's heartbeat stale.
  const bench = benchMarker().bench ? "?bench=1" : "";
  const path = `/moe/files/jobs/${encodeURIComponent(jobId)}${bench}`;
  // The card's poll gives up a read with no answer (lib/file-jobs-store.ts readJob): the signal drops the request.
  return opts?.signal ? apiFetch<FileJob>(path, { signal: opts.signal }) : apiFetch<FileJob>(path);
}

/** One page of a slides preview: the shared design layout (packages/shared/src/design), drawn by design/render.tsx. */
export type SlidePreviewPage = {
  page: number;
  layout: SlideLayout;
};

/** `GET /moe/files/jobs/:jobId/preview`: the slides' pages, laid out, once the plan is checked (before the file). */
export function apiGetSlidesPreview(jobId: string): Promise<SlidePreviewPage[]> {
  return apiFetch<SlidePreviewPage[]>(`/moe/files/jobs/${encodeURIComponent(jobId)}/preview`);
}

/** `GET /moe/files/jobs/:jobId/pages`: a simpleslides deck's pages so far, as each is finished (null: none yet). */
export async function apiGetSimplePages(jobId: string): Promise<SimpleDeck | null> {
  const raw = await apiFetch<unknown>(`/moe/files/jobs/${encodeURIComponent(jobId)}/pages`);
  return readSimpleDeck(raw);
}

/** `GET /documents/:docId/rendition`: the PDF of a PowerPoint, the Document Server's conversion of the file. */
export async function apiDownloadPdf(documentId: string): Promise<ArrayBuffer> {
  const bearer = (await getActiveClerkToken()) ?? "";
  const res = await fetch(`${API_URL}/documents/${encodeURIComponent(documentId)}/rendition`, {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) throw new Error(`The PDF could not be made (${res.status})`);
  return res.arrayBuffer();
}

/**
 * An earlier version of a Word, Excel or PowerPoint file (file_versions): the change card's "Earlier version" (decks S4).
 */
export async function apiDownloadFileVersion(
  workspaceId: string,
  documentId: string,
  n: number
): Promise<ArrayBuffer> {
  const bearer = (await getActiveClerkToken()) ?? "";
  const res = await fetch(
    `${API_URL}/workspaces/${encodeURIComponent(workspaceId)}/documents/${encodeURIComponent(documentId)}/versions/${n}/content?download=1`,
    { headers: { Authorization: `Bearer ${bearer}` } }
  );
  if (!res.ok) throw new Error(`The earlier version could not be read (${res.status})`);
  return res.arrayBuffer();
}

type SaveFileCardResult =
  | { ok: true; offer: FileOffer }
  /** `error`: the server's refusal code (`card_changed`: someone changed the card since; `card_closed`: it can't change). */
  | { ok: false; message: string; error?: string };

/**
 * `PUT /moe/files/offers/:offerId/card`: a new deck's card as the analyst has left it, saved as they change it (S6), on
 * the version they changed. A 409 comes back as plain words (the card is then read again), not as an error.
 * `keepalive` lets a save sent as the page goes away complete.
 */
export async function apiSaveFileCard(
  offerId: string,
  body: FileCardSave & {
    /** Looks (S5): the look the analyst picked on the card (S4 adds it to the card save; ignored before). */
    look?: string;
  },
  opts: { keepalive?: boolean } = {}
): Promise<SaveFileCardResult> {
  try {
    const offer = await apiFetch<FileOffer>(
      `/moe/files/offers/${encodeURIComponent(offerId)}/card`,
      {
        method: "PUT",
        body: JSON.stringify(body),
        ...(opts.keepalive ? { keepalive: true } : {}),
      }
    );
    return { ok: true, offer };
  } catch (err) {
    const { status, body: said } = (err ?? {}) as {
      status?: number;
      body?: { message?: unknown; error?: unknown };
    };
    if (status === 409 || status === 403 || status === 404) {
      const message = typeof said?.message === "string" ? said.message.trim() : "";
      return {
        ok: false,
        message: message || "Your change to the card wasn't saved.",
        ...(typeof said?.error === "string" ? { error: said.error } : {}),
      };
    }
    throw err;
  }
}

/** `POST /moe/files/offers/:offerId/decline`: "Not now". The offer stays answered after a reload. */
export function apiDeclineFileOffer(offerId: string): Promise<FileOffer> {
  const marker = benchMarker();
  return apiFetch<FileOffer>(`/moe/files/offers/${encodeURIComponent(offerId)}/decline`, {
    method: "POST",
    ...(marker.bench ? { body: JSON.stringify(marker) } : {}),
  });
}

/** `POST /moe/files/jobs/:jobId/stop`: stop it. What it metered up to the stop is charged, and the card says so. */
export function apiStopFileJob(jobId: string): Promise<FileJob> {
  const marker = benchMarker();
  return apiFetch<FileJob>(`/moe/files/jobs/${encodeURIComponent(jobId)}/stop`, {
    method: "POST",
    ...(marker.bench ? { body: JSON.stringify(marker) } : {}),
  });
}

/** Moe's tool that opens an offer in the chat (contract §3). Runs nothing; the offer is shown under Moe's line. */
export const MAKE_FILE_TOOL = "make_file";
/**
 * The live frame (`tool_call:completed`, output `{ openOfferId }`) for an open card of an earlier answer that make_file
 * found again: the answer points to it (api routes/moe/persistence.ts OFFER_POINTER_FRAME).
 */
export const OFFER_POINTER_FRAME = "offer_pointer";
/** The tool-call name a workflow job's Start card rides (the API's routes/moe/workflow-jobs.ts). */
export const WORKFLOW_JOB_TOOL = "workflow_job";

/** The frames that put a file card under an answer: an offer, a pointer to an open card, a workflow's Start card. */
export function isFileCardFrame(event: { name: string }): boolean {
  return (
    event.name === MAKE_FILE_TOOL ||
    event.name === OFFER_POINTER_FRAME ||
    event.name === WORKFLOW_JOB_TOOL
  );
}

/** The offer id in a `make_file` tool result: `{ offerId }`, `{ offer: { offerId } }` or the offer itself. */
export function offerIdFromToolOutput(output: unknown): string | null {
  if (typeof output !== "object" || output === null) return null;
  const o = output as { offerId?: unknown; offer?: { offerId?: unknown } | null };
  if (typeof o.offerId === "string" && o.offerId) return o.offerId;
  if (o.offer && typeof o.offer.offerId === "string" && o.offer.offerId) return o.offer.offerId;
  return null;
}
