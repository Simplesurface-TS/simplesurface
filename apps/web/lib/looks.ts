/**
 * Looks (S5, the looks engine): how a deck is drawn. A look is a Bench content record (`slides:look/<id>`); the API
 * lists them (`GET /documents/simpleslides/looks`), an offer card carries the ones a new deck may take (`FileOffer.looks`,
 * Moe's pick as `lookSuggested`), and a workspace may name the default for its new decks (`defaultLook`).
 *
 * The shapes here are the shared contract (S1's `apps/api/src/simpleslides/bench/looks.ts`). Until every stream has
 * landed, anything missing is read with a typed fallback: no `looks` on an offer is the one look, Classic; a list read
 * as `{ looks: [{ id, name }] }` (before S1) is read as summaries with no `when`, tags or swatches.
 */

import type { FileOffer, LookSummary } from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";

/** The shared shape (moe/slides-bench.ts): id, name, when, tags, swatches, and the URLs of its pictures (W1-E). */
export type { LookSummary };

export const DEFAULT_LOOK = "classic";

/** The one look every deck could always take: what an offer with no `looks` stands for. */
export const CLASSIC_LOOK: LookSummary = {
  id: DEFAULT_LOOK,
  name: "Classic",
  when: "",
  tags: [],
  swatches: [],
};

/** How many pictures a Style's card shows (apps/api simpleslides/look-pictures.ts LOOK_PICTURES). */
const LOOK_PICTURES = 3;
/** A Style's picture: the API's path for it, nothing else (never another host or a script URL). */
const PICTURE = /^\/documents\/simpleslides\/looks\/[\w%.-]+\/pictures\/[1-9]\?v=[0-9a-f]{1,64}$/;

/** A colour a swatch may be painted with: hex, rgb(a) or hsl(a), nothing else (never a url or an expression). */
const COLOUR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%/-]+\))$/i;

/** One look from what the API said, or null when it is not one. Missing fields are filled; bad swatches dropped. */
export function readLook(raw: unknown): LookSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id || typeof r.name !== "string") return null;
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  // W1-E: the API's own picture paths only, all of them or none (a card shows three or its colour strip).
  const pictures = strings(r.pictures).filter((p) => PICTURE.test(p));
  if (pictures.length !== LOOK_PICTURES) pictures.length = 0;
  return {
    id: r.id,
    name: r.name,
    when: typeof r.when === "string" ? r.when : "",
    tags: strings(r.tags),
    swatches: strings(r.swatches)
      .map((s) => s.trim())
      .filter((s) => COLOUR.test(s))
      .slice(0, 8),
    ...(pictures.length ? { pictures } : {}),
    ...(r.draft === true ? { draft: true } : {}),
  };
}

/** A list of looks as the API gives it: `LookSummary[]`, or `{ looks: [...] }` (the list before S1). Never throws. */
export function readLooks(raw: unknown): LookSummary[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { looks?: unknown }).looks)
      ? (raw as { looks: unknown[] }).looks
      : [];
  const seen = new Set<string>();
  return list.flatMap((l) => {
    const look = readLook(l);
    if (!look || seen.has(look.id)) return [];
    seen.add(look.id);
    return [look];
  });
}

/**
 * Looks S7: the deck's looks with its workspace's own (its templates, "Your templates") among them, in the API's order
 * (slide-maker/theme.ts slideLooks): the default look first, then the workspace's, then the rest. A look in both lists
 * is listed once.
 */
export function withWorkspaceLooks(looks: LookSummary[], own: unknown[]): LookSummary[] {
  if (!own.length) return looks;
  return readLooks([...looks.slice(0, 1), ...own, ...looks.slice(1)]);
}

/**
 * A workspace look just read from a template, listed: a look already listed under its id is replaced where it is (the
 * template read again, 27 Nov rewalk: its name, colours and when line as read now), else it is added as
 * withWorkspaceLooks adds it.
 */
export function withLookListed(looks: LookSummary[], look: LookSummary): LookSummary[] {
  return looks.some((l) => l.id === look.id)
    ? looks.map((l) => (l.id === look.id ? look : l))
    : withWorkspaceLooks(looks, [look]);
}

/** What S4 adds to an offer (read with a fallback until it lands). */
type OfferLookFields = { looks?: unknown; lookSuggested?: unknown };

/** The looks a new deck's card may pick from: the offer's, else the one look (Classic). */
export function offerLooks(offer: FileOffer | null | undefined): LookSummary[] {
  const looks = readLooks((offer as (FileOffer & OfferLookFields) | null | undefined)?.looks);
  return looks.length ? looks : [CLASSIC_LOOK];
}

/** The look Moe suggests for the card (one of its looks), or undefined. */
export function offerLookSuggested(offer: FileOffer | null | undefined): string | undefined {
  const s = (offer as (FileOffer & OfferLookFields) | null | undefined)?.lookSuggested;
  return typeof s === "string" && s ? s : undefined;
}

/** A look's name from a list, else its id made readable ("bold-serif" → "Bold serif"). */
export function lookName(looks: LookSummary[], id: string): string {
  const found = looks.find((l) => l.id === id);
  if (found) return found.name;
  const words = id.replace(/[-_]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : id;
}

/** The order the gallery shows: Moe's pick first, then the current look, then the rest as listed. */
export function orderLooks(
  looks: LookSummary[],
  opts: { current?: string | undefined; suggested?: string | undefined }
): LookSummary[] {
  const rank = (l: LookSummary) => (l.id === opts.suggested ? 0 : l.id === opts.current ? 1 : 2);
  return looks
    .map((l, i) => ({ l, i }))
    .sort((a, b) => rank(a.l) - rank(b.l) || a.i - b.i)
    .map(({ l }) => l);
}

/** The tag every look read from the workspace's own template carries (API workspace-looks.ts YOUR_TEMPLATE_TAG). */
export const YOUR_TEMPLATE_TAG = "your-template";

/** True for a workspace's own look, read from one of its templates (`ws-…`, tagged your-template). */
export const isTemplateLook = (l: Pick<LookSummary, "id" | "tags">): boolean =>
  l.id.startsWith("ws-") && (l.tags ?? []).includes(YOUR_TEMPLATE_TAG);

/** Every tag the looks carry, in the order first met. */
export function lookTags(looks: LookSummary[]): string[] {
  const out: string[] = [];
  for (const l of looks) for (const t of l.tags ?? []) if (!out.includes(t)) out.push(t);
  return out;
}

/** The looks a search and a tag leave: every word of the search in the name, the `when` line or a tag. */
export function filterLooks(
  looks: LookSummary[],
  query: string,
  tag: string | null
): LookSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return looks.filter((l) => {
    if (tag && !(l.tags ?? []).includes(tag)) return false;
    if (!words.length) return true;
    const hay = `${l.name} ${l.when ?? ""} ${(l.tags ?? []).join(" ")}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/* ───────────────────────── a workspace's default look (S4) ───────────────────────── */

/**
 * The workspace's default look for new decks, or null when the API doesn't give one (the field isn't there yet: the
 * control stays hidden) or the workspace can't be read.
 */
export async function apiWorkspaceDefaultLook(workspaceId: string): Promise<string | null> {
  try {
    const r = await apiFetch<{ defaultLook?: unknown } | null>(
      `/workspaces/${encodeURIComponent(workspaceId)}`
    );
    return typeof r?.defaultLook === "string" && r.defaultLook ? r.defaultLook : null;
  } catch {
    return null;
  }
}

/**
 * The workspace's default look as the look gallery shows it: the look (null while none is set) and whether this member
 * may change it. PATCH /workspaces/:id takes `defaultLook` from an editor or the owner only (a viewer is refused), so
 * the gallery offers "Use as workspace default" to them alone; GET /workspaces/:id gives the member's `role`. Null when
 * the API doesn't carry the field or the workspace can't be read: the gallery then says nothing about it.
 */
export type WorkspaceDefaultLookState = { look: string | null; canSet: boolean };

export function canSetWorkspaceDefaultLook(role: unknown): boolean {
  return role === "owner" || role === "editor";
}

export async function apiWorkspaceDefaultLookState(
  workspaceId: string
): Promise<WorkspaceDefaultLookState | null> {
  try {
    const r = await apiFetch<{ defaultLook?: unknown; role?: unknown } | null>(
      `/workspaces/${encodeURIComponent(workspaceId)}`
    );
    if (!r || !("defaultLook" in r)) return null;
    return {
      look: typeof r.defaultLook === "string" && r.defaultLook ? r.defaultLook : null,
      canSet: canSetWorkspaceDefaultLook(r.role),
    };
  } catch {
    return null;
  }
}

export async function apiSetWorkspaceDefaultLook(workspaceId: string, look: string): Promise<void> {
  await apiFetch(`/workspaces/${encodeURIComponent(workspaceId)}`, {
    method: "PATCH",
    body: JSON.stringify({ defaultLook: look }),
  });
}
