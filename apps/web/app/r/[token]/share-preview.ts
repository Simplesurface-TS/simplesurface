/**
 * What a share link's preview shows (server side only): the shared document's title and format, read from the API's
 * `GET /public/shares/:token/preview`, which counts no view and moves no expiry clock, so a crawler unfurling the
 * link is never a view. Read once per request (React `cache`) by the page's metadata, the page itself and the
 * preview picture.
 */
import { cache } from "react";
import { headers } from "next/headers";
import { API_URL } from "@/lib/api";
import { sharePreviewLimit, visitorAddress } from "@/lib/visitor-limit";

export type SharePreview =
  | { status: "live"; title: string; format: string }
  /** Revoked, never existed, or the document is in the Bin: a 404, for the page and the picture. */
  | { status: "gone" }
  | { status: "expired" }
  /** The API could not be asked (down, busy): the page still renders and finds out itself. */
  | { status: "unknown" };

const DESCRIPTION_MIN = 100;
const DESCRIPTION_MAX = 200;

/** What a share is called in its preview line: "simpledoc", "deck", or the file's extension in capitals. */
function shareKind(title: string, format: string): string {
  if (format === "simpledoc") return "simpledoc";
  if (format === "simpleslides") return "deck";
  const ext =
    /\.([a-z0-9]{1,5})$/i.exec(title.trim())?.[1] ??
    (format === "image" || format === "other" ? "" : format);
  return ext ? ext.toUpperCase() : "file";
}

/**
 * The line a share link's preview carries under its title, built from what the share knows: its title and kind, 100 to
 * 200 characters (LinkedIn warns under 100). Only simpledocs and decks promise that every figure links to its source.
 */
export function shareDescription(rawTitle: string, format: string): string {
  const kind = shareKind(rawTitle, format);
  const article = /^[AEFHILMNORSX]/.test(kind) && kind === kind.toUpperCase() ? "an" : "a";
  const sourced = format === "simpledoc" || format === "simpleslides";
  const tail = ` ${article} ${kind} shared on Simplesurface. ${
    sourced ? "Every figure links to its source. " : ""
  }Open it to read, no account needed.`;
  let title = previewTitle(rawTitle);
  // The colon after the title, and the ellipsis when it is cut, count too.
  const room = DESCRIPTION_MAX - tail.length - 1;
  if (title.length > room) title = `${title.slice(0, Math.max(room - 1, 1)).trimEnd()}…`;
  let text = `${title}:${tail}`;
  // A short title on an uploaded file leaves the line under 100: say how it opens.
  if (text.length < DESCRIPTION_MIN) text += " It opens in your browser, with nothing to install.";
  return text;
}

/** A title as a preview shows it: without a file extension ("Q3 plan.docx" → "Q3 plan"). */
export function previewTitle(title: string): string {
  return (
    title.replace(/\.(docx|pptx|xlsx|pdf|simpleslides)$/i, "").trim() || "Shared on Simplesurface"
  );
}

export const readSharePreview = cache(async (token: string): Promise<SharePreview> => {
  try {
    // Counted per visitor here (lib/visitor-limit.ts): the API sees only this server's address. Over budget, the page
    // renders with the general tags.
    if (!sharePreviewLimit.take(visitorAddress(await headers()))) return { status: "unknown" };
    const res = await fetch(`${API_URL}/public/shares/${encodeURIComponent(token)}/preview`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status === 404) return { status: "gone" };
    if (res.status === 410) return { status: "expired" };
    if (!res.ok) return { status: "unknown" };
    const body = (await res.json()) as { title?: unknown; format?: unknown };
    if (typeof body.title !== "string" || typeof body.format !== "string")
      return { status: "unknown" };
    return { status: "live", title: body.title, format: body.format };
  } catch {
    return { status: "unknown" };
  }
});

/**
 * The origin links in a preview point at: the app's own (NEXT_PUBLIC_APP_URL, set at build in every deployed
 * environment), else the request's host (local dev).
 */
export async function appOrigin(): Promise<string> {
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  if (configured) return configured;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
