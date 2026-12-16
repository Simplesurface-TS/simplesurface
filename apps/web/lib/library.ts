/**
 * The public Library (pilot): what the web reads from the API's /public/library routes, and the reader's funnel events.
 *
 * Server reads (the /library pages, the sitemap) are cached for a minute (`revalidate`), as the API's own
 * Cache-Control says: a publication changes only when an admin republishes or unpublishes it. Browser reads (a deck's
 * pages, a workbook's cells) go straight to the API, like a share link's reader.
 */
import { API_URL, apiFetch } from "@/lib/api";
import type { PublicDeck } from "@/lib/api";

export type LibraryItemRole = "deck" | "workbook" | "report";

export type LibraryItem = {
  id: string;
  role: LibraryItemRole;
  title: string;
  format: string;
  /** A deck's slide titles, in order. */
  outline?: string[];
  /** A workbook's sheet names. */
  sheets?: string[];
};

export type LibraryPublication = {
  slug: string;
  title: string;
  finding: string;
  summary: string;
  topic: string;
  edition: number;
  featured: boolean;
  firstPublishedAt: string;
  publishedAt: string;
  items: LibraryItem[];
};

export type LibrarySource = {
  name: string;
  url?: string;
  host?: string;
  publisher?: string;
  year?: string;
};

export type LibraryFigure = {
  value: string;
  context: string;
  period: string | null;
  sources: LibrarySource[];
};

export type LibraryDeck = PublicDeck & {
  reader: {
    slides: { id: string; title: string; figs: string[] }[];
    figures: Record<string, LibraryFigure>;
  } | null;
};

export type LibraryCell = { t: string; f?: string; b?: true };

export type LibraryWorkbook = {
  title: string;
  sheets: { name: string; rows: (LibraryCell | null)[][]; cut: boolean }[];
};

const ROLE_WORD: Record<LibraryItemRole, string> = {
  deck: "Deck",
  workbook: "Workbook",
  report: "Report",
};

/** What a publication holds, in a few words ("Deck + Workbook"). */
export function itemsLine(items: Pick<LibraryItem, "role">[]): string {
  return items.map((i) => ROLE_WORD[i.role]).join(" + ");
}

/** "UK housing: rents outran pay" → "uk-housing-rents-outran-pay". */
export function slugFrom(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

const REVALIDATE_S = 60;

const enc = encodeURIComponent;

/** One published publication, or null (unknown, unpublished, or the API could not be reached). */
export async function readPublication(slug: string): Promise<LibraryPublication | null> {
  try {
    const res = await fetch(`${API_URL}/public/library/${enc(slug)}`, {
      next: { revalidate: REVALIDATE_S },
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok ? ((await res.json()) as LibraryPublication) : null;
  } catch {
    return null;
  }
}

/** Every published publication, newest first; empty when the API could not be reached. */
export async function readPublications(): Promise<LibraryPublication[]> {
  try {
    const res = await fetch(`${API_URL}/public/library`, {
      next: { revalidate: REVALIDATE_S },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { publications?: LibraryPublication[] };
    return body.publications ?? [];
  } catch {
    return [];
  }
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`) as Error & { status: number };
    err.status = res.status;
    throw err;
  }
  return res.json() as Promise<T>;
}

/** The featured publication (the landing page's preview), browser side; null when there is none. */
export async function fetchFeaturedPublication(): Promise<LibraryPublication | null> {
  return getJson<LibraryPublication>("/public/library/featured").catch(() => null);
}

export function fetchLibraryDeck(slug: string, itemId: string): Promise<LibraryDeck> {
  return getJson(`/public/library/${enc(slug)}/items/${enc(itemId)}/deck`);
}

export function fetchLibraryWorkbook(slug: string, itemId: string): Promise<LibraryWorkbook> {
  return getJson(`/public/library/${enc(slug)}/items/${enc(itemId)}/workbook`);
}

export const libraryDownloadUrl = (slug: string, itemId: string) =>
  `${API_URL}/public/library/${enc(slug)}/items/${enc(itemId)}/download`;

export const libraryCoverUrl = (slug: string, itemId: string) =>
  `${API_URL}/public/library/${enc(slug)}/items/${enc(itemId)}/cover.png`;

export type LibraryCopy = { workspaceId: string; documentId: string };

export function apiCopyLibraryItem(
  slug: string,
  itemId: string,
  body: { visitorId?: string; viaSignup?: boolean },
  authToken?: string
): Promise<LibraryCopy> {
  return apiFetch(`/public/library/${enc(slug)}/items/${enc(itemId)}/copy`, {
    method: "POST",
    token: authToken,
    body: JSON.stringify(body),
  });
}

export function apiMyLibraryCopy(
  slug: string,
  itemId: string,
  authToken?: string
): Promise<LibraryCopy | null> {
  return apiFetch<LibraryCopy>(`/public/library/${enc(slug)}/items/${enc(itemId)}/my-copy`, {
    token: authToken,
  }).catch(() => null);
}

export type LibraryEventType = "view" | "slide_moved" | "source_opened" | "open_clicked";

const VISITOR_KEY = "ss_library_visitor";
let pageVisitor: string | null = null;

/**
 * A random id for this browser, kept in localStorage so a reader's steps count once (never an address, a cookie or a
 * name). Without storage (a private window), one per page load.
 */
export function libraryVisitorId(): string {
  if (pageVisitor) return pageVisitor;
  const fresh = () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "")
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  try {
    const kept = window.localStorage.getItem(VISITOR_KEY);
    if (kept && /^[A-Za-z0-9_-]{8,64}$/.test(kept)) return (pageVisitor = kept);
    const id = fresh();
    window.localStorage.setItem(VISITOR_KEY, id);
    return (pageVisitor = id);
  } catch {
    return (pageVisitor = fresh());
  }
}

/** Record one funnel step. Best effort: a failed post never shows. A view carries where the reader came from. */
export function sendLibraryEvent(
  slug: string,
  type: LibraryEventType,
  extra: { itemId?: string } = {}
): void {
  if (typeof window === "undefined") return;
  const body: Record<string, string> = { type, visitorId: libraryVisitorId() };
  if (extra.itemId) body.itemId = extra.itemId;
  if (type === "view") {
    if (document.referrer) body.referrer = document.referrer.slice(0, 2000);
    const utm = new URLSearchParams(window.location.search).get("utm_source");
    if (utm) body.utmSource = utm.slice(0, 100);
  }
  void fetch(`${API_URL}/public/library/${enc(slug)}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => undefined);
}
