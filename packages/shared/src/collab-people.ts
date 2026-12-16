/**
 * Collaboration V1 (K3): the people in a workspace, as the API sends them and the web shows them, and the one
 * definition of an email domain the 2-domain limit counts.
 *
 * A public mail address (gmail.com and the others below) counts as its own domain: two gmail people are two domains,
 * because nothing ties them to one company. A company address counts by its domain.
 */

/** Public mail providers: each address at one of these is its own domain for the limit. */
export const PUBLIC_MAIL_DOMAINS: readonly string[] = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "yahoo.co.in",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "rediffmail.com",
  "aol.com",
  "zoho.com",
  "zohomail.in",
  "gmx.com",
  "mail.com",
  "yandex.com",
  "fastmail.com",
  "hey.com",
  "tutanota.com",
];

const PUBLIC = new Set(PUBLIC_MAIL_DOMAINS);

/** Trimmed and lower-cased: the one form an address is stored and compared in. */
export const normalizeEmail = (raw: string): string => raw.trim().toLowerCase();

/** A plain address check: something@something.tld, no spaces. */
export const isEmailAddress = (email: string): boolean =>
  email.length <= 255 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);

/** What the domain limit counts for an address: the address itself at a public provider, else its domain. */
export function emailDomainKey(email: string): string {
  const e = normalizeEmail(email);
  const domain = e.slice(e.lastIndexOf("@") + 1);
  return PUBLIC.has(domain) ? e : domain;
}

/** A role as the screens name it. The database's names are owner / editor / viewer. */
export type CollabRole = "owner" | "edit" | "view";

export const collabRoleOf = (dbRole: string): CollabRole =>
  dbRole === "owner" ? "owner" : dbRole === "viewer" ? "view" : "edit";

export const dbRoleOf = (role: Exclude<CollabRole, "owner">): "editor" | "viewer" =>
  role === "view" ? "viewer" : "editor";

/** One row of People: a member (id = their user id) or an open invite (id = the invite's id). */
export interface CollabPerson {
  kind: "member" | "invite";
  id: string;
  /** The member's name; an invite's address. */
  name: string;
  email: string;
  role: CollabRole;
  /** The pay switch: their Moe asks are paid from the workspace's funding. */
  pays: boolean;
}

/** GET /workspaces/:id/people. Open invites are listed to the owner only. */
export interface WorkspacePeople {
  people: CollabPerson[];
  /** The caller's user id. */
  me: string;
  limits: { people: number; domains: number };
}

/**
 * A refusal or a result line: the copy:collab.LINES entry the web shows, and its placeholders. Every People route
 * answers with one (never a bare code), so the analyst reads the Bench's words.
 */
export interface CollabLineReply {
  line: string;
  vars?: Record<string, string | number>;
}

/** POST /workspaces/:id/people: who was added, and whether the invite email went. */
export interface AddPersonReply extends CollabLineReply {
  person: CollabPerson;
  mailed: boolean;
}

/**
 * The workspace invite link (migration 0144), as the owner sees it: GET / PUT /workspaces/:id/invite-link. `link` is
 * null while it is off.
 */
export interface InviteLink {
  /** The whole link to copy (…/join/<token>). */
  url: string;
  /** The role it grants. Can view unless the owner picks Can edit. */
  role: Exclude<CollabRole, "owner">;
}

export interface InviteLinkReply {
  link: InviteLink | null;
}

/** POST /invite-links/:token/join: the workspace the person is now in (or already was). */
export interface JoinByLinkReply {
  workspaceId: string;
  /** false: they were already here, and their role didn't change. */
  joined: boolean;
}

/** K6 — one line of a workspace's Team thread. */
export interface TeamLine {
  id: string;
  /** The writer's user id. */
  authorId: string;
  /** The writer's name as People shows it (their address when they have no name). */
  authorName: string;
  text: string;
  /** ISO time. */
  createdAt: string;
}

/**
 * GET /workspaces/:id/team[?after=<cursor>]: the thread's lines, oldest first. Without `after`, the latest lines;
 * with it, only those written after. `cursor` is the id of the last line the caller now has (pass it as `after` next
 * time); null while the thread is empty.
 */
export interface TeamThreadReply {
  lines: TeamLine[];
  cursor: string | null;
  /** The longest line the thread takes (setting:collab.team_line_max). */
  maxChars: number;
}

/**
 * GET /workspaces/:id/team/unread, and POST /workspaces/:id/team/read { through: <line id> }: how many lines other
 * people wrote since I last read Team here (at most TEAM_UNREAD_CAP), and when the newest line of all was written.
 */
export interface TeamUnreadReply {
  unread: number;
  /** ISO time of the thread's newest line; null while it is empty. */
  lastAt: string | null;
}

/** The most unread lines counted; the web shows more as "99+". */
export const TEAM_UNREAD_CAP = 100;

/** POST /workspaces/:id/team: the line as stored. */
export interface TeamPostReply {
  sent: TeamLine;
}

/** K6 — "Moe's work here": this month's Moe spend per person from the workspace's funding (owner only). */
export interface WorkspaceSpendReply {
  /** ISO start of the month counted (UTC). */
  since: string;
  people: Array<{ userId: string; asks: number; usd: number }>;
}

/** K7 — what a check-out is on: a simpledoc, or an uploaded Word, Excel or PowerPoint file. */
export type LeaseItemType = "simpledoc" | "file";

/** K7 — one live check-out in a workspace. */
export interface ItemLease {
  itemId: string;
  itemType: LeaseItemType;
  holderId: string;
  /** The holder's name as People shows it. */
  holderName: string;
  /** ISO times. */
  acquiredAt: string;
  expiresAt: string;
  /**
   * Decks S4: Moe holds it for a change to slides it is making for the holder, and this is the editor's line ("Moe is
   * changing slides 2 and 7."). Meanwhile the file is view-only for everyone and there is no Check in.
   */
  moe?: string;
}

/**
 * GET /workspaces/:id/leases: every live check-out in the workspace, and whether check-out applies at all (`team`:
 * more than one member; a workspace of one edits as before, with no lease).
 */
export interface WorkspaceLeasesReply {
  me: string;
  team: boolean;
  /** How long a check-out lasts (setting:collab.lock_hours): the `expired` line's {{hours}}. */
  lockHours: number;
  leases: ItemLease[];
}

/**
 * K7 — POST /documents/:id/lease (check out), /lease/checkin, /lease/release: the lease as it stands after.
 * `version` is the check-in number written, when one was. A refusal (409) carries `line` (copy:collab.LINES) and the
 * lease that stands.
 */
export interface LeaseActionReply {
  lease: ItemLease | null;
  version?: number;
}
