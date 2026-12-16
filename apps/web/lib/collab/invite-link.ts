"use client";

/**
 * The workspace invite link (API migration 0144): the owner's three calls, and the join a link's page makes.
 *
 *   GET    /workspaces/:id/invite-link   { link: { url, role } | null }
 *   PUT    /workspaces/:id/invite-link   { role }: on (a new link if it was off), or a new role for the live one
 *   DELETE /workspaces/:id/invite-link   off: the link stops working; turning it on again makes a new one
 *   POST   /invite-links/join  { token }  { workspaceId, joined }, or a refusal with its copy:collab.LINES line
 *
 * The token travels in the body, never a URL the API logs. On the web it is held for this tab only (sessionStorage,
 * PENDING_KEY) between the public /join/<token> page and the signed-in /join page, so it survives Clerk's sign-in or
 * sign-up without riding in a redirect URL, and is dropped as soon as the join has an answer.
 *
 * Every failure is a line (`line`, `vars`), as People's are: the server's when it sent one, else `people_failed`.
 */

import type {
  CollabLineId,
  InviteLink,
  InviteLinkReply,
  JoinByLinkReply,
} from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";
import type { PeopleNotice } from "./people";

type Role = InviteLink["role"];

export type LinkResult =
  | { ok: true; link: InviteLink | null }
  | { ok: false; notice: PeopleNotice };
export type JoinResult = { ok: true; reply: JoinByLinkReply } | { ok: false; notice: PeopleNotice };

/** The server's line, or `people_failed` when it sent none (offline, a 500). */
export function lineOf(err: unknown): PeopleNotice {
  const body = (err as { body?: { line?: unknown; vars?: unknown } } | null)?.body;
  return typeof body?.line === "string"
    ? {
        kind: "bad",
        line: body.line as CollabLineId,
        vars: (body.vars as PeopleNotice["vars"]) ?? undefined,
      }
    : { kind: "bad", line: "people_failed" };
}

const path = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}/invite-link`;

async function call(
  workspaceId: string,
  init?: { method: "PUT" | "DELETE"; role?: Role }
): Promise<LinkResult> {
  try {
    const r = await apiFetch<InviteLinkReply>(path(workspaceId), {
      ...(init ? { method: init.method } : {}),
      ...(init?.role ? { body: JSON.stringify({ role: init.role }) } : {}),
    });
    return { ok: true, link: r?.link ?? null };
  } catch (err) {
    return { ok: false, notice: lineOf(err) };
  }
}

export const readInviteLink = (workspaceId: string) => call(workspaceId);
export const turnOnInviteLink = (workspaceId: string, role: Role) =>
  call(workspaceId, { method: "PUT", role });
export const turnOffInviteLink = (workspaceId: string) => call(workspaceId, { method: "DELETE" });

export async function joinByLink(token: string): Promise<JoinResult> {
  try {
    const reply = await apiFetch<JoinByLinkReply>("/invite-links/join", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    return { ok: true, reply };
  } catch (err) {
    // A 404 is a dead link whatever it says: unknown and turned-off read the same.
    const status = (err as { status?: unknown } | null)?.status;
    if (status === 404) return { ok: false, notice: { kind: "bad", line: "link_dead" } };
    if (status === 429) {
      const ms = (err as { retryAfterMs?: unknown }).retryAfterMs;
      const count = typeof ms === "number" ? Math.max(1, Math.ceil(ms / 1000)) : 60;
      return { ok: false, notice: { kind: "bad", line: "busy", vars: { count } } };
    }
    return { ok: false, notice: lineOf(err) };
  }
}

// ---------------------------------------------------------------------------
// The token between /join/<token> (public) and /join (signed in): this tab only, an hour at most.
// ---------------------------------------------------------------------------

export const PENDING_KEY = "simplesurface.join";
const PENDING_MS = 60 * 60 * 1000;

export function holdPendingJoin(token: string): void {
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ token, at: Date.now() }));
  } catch {
    // Storage refused (private mode, blocked): the /join page says the link no longer works, and opening it again
    // from the message works once signed in.
  }
}

export function pendingJoin(): string | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { token?: unknown; at?: unknown };
    if (typeof v.token !== "string" || typeof v.at !== "number" || Date.now() - v.at > PENDING_MS) {
      sessionStorage.removeItem(PENDING_KEY);
      return null;
    }
    return v.token;
  } catch {
    return null;
  }
}

export function dropPendingJoin(): void {
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // nothing held
  }
}
