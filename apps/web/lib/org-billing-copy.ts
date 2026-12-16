/**
 * The words for a company's shared balance (launch audit A-N5), in one place: Settings → Billing, the Add funds
 * dialog and the chat's refusal lines all read them.
 *
 * Roles: an admin sets the company's balance up and adds funds to it; a member is told which admin to ask and never
 * sees Add funds for the company. A solo analyst never sees any of this: their workspace is personal.
 *
 * Every line here is TODO(copy): Joshua's wording. The API's filing gate words the same refusals server-side
 * (apps/api/src/lib/credits/org-billing.ts `orgRefusalWords`); keep the two in step.
 */

/** The API's refusal code when the company has no shared balance yet. */
export const ORG_BALANCE_NOT_SET_UP = "org_balance_not_set_up";

/** Where an admin sets the company's balance up. */
const ORG_BALANCE_SETUP_HREF = "/settings/billing";

const MAX_ADMIN_NAMES = 3;

/**
 * "Ask Joshua Soans, your company's admin,", "Ask A or B, your company's admins," or, with no name on record,
 * "Ask your company's admin". The caller ends the sentence ("… to set it up.").
 */
export function askAdmins(names: readonly string[] | null | undefined): string {
  const shown = (names ?? []).filter((n) => n.trim().length > 0).slice(0, MAX_ADMIN_NAMES);
  if (shown.length === 0) return "Ask your company's admin";
  if (shown.length === 1) return `Ask ${shown[0]}, your company's admin,`;
  return `Ask ${shown.slice(0, -1).join(", ")} or ${shown[shown.length - 1]}, your company's admins,`;
}

// TODO(copy): Joshua's wording for every line below.

/** Billing, in a company's scope: the caller's own balance, never hidden (review SF-3). TODO(copy). */
export function personalBalanceLine(amount: string): string {
  return `Your personal balance: ${amount} \u2014 used in your personal workspaces.`;
}

/** Billing: the label of the company card shown beside a personal balance. */
export const COMPANY_CARD_LABEL = "Your company";

/** Billing, admin, before the company has a balance: the heading of the set-up step. */
export const ORG_SETUP_TITLE = "Set up your company's balance";

/** Billing, admin: what the set-up step does. */
export const ORG_SETUP_BODY =
  "Your company's research is paid from one shared balance, in US dollars, as you go. Add funds to set it up; everyone in your company can start right away.";

/** Billing, admin: the set-up button. */
export const ORG_SETUP_BUTTON = "Add funds";

/** Billing, member, before the company has a balance. */
export function orgNotSetUpForMember(admins: readonly string[] | null | undefined): string {
  return `Your company pays for your research from a shared balance, and it isn't set up yet. ${askAdmins(admins)} to set it up.`;
}

/** Billing, member, once the company has a balance. */
export function orgBalanceNoteForMember(admins: readonly string[] | null | undefined): string {
  return `Your company pays for your research from this shared balance. ${askAdmins(admins)} to add funds or change your limit.`;
}

/** Billing, admin, once the company has a balance. */
export const ORG_BALANCE_NOTE_FOR_ADMIN =
  "Your company pays for everyone's research from this shared balance. You can add funds to it.";

/** Chat, admin: the run was refused because the company has no balance yet (a link to Billing follows). */
const ORG_NOT_SET_UP_CHAT_ADMIN =
  "Your company's shared balance isn't set up yet. Set it up to start running research.";

/** The link under the admin's chat line. */
const ORG_SETUP_LINK_LABEL = "Set up your company's balance";

/** Chat, member: the run was refused because the company has no balance yet. */
function orgNotSetUpChatForMember(admins: readonly string[] | null | undefined): string {
  return `Your company's shared balance isn't set up yet. ${askAdmins(admins)} to set it up.`;
}

/** Chat, member: the company's balance has run out. */
function orgEmptyChatForMember(admins: readonly string[] | null | undefined): string {
  return `Your company's balance has run out. ${askAdmins(admins)} to add funds.`;
}

/** Chat, admin: the company's balance has run out (a link to Billing follows). */
const ORG_EMPTY_CHAT_ADMIN = "Your company's balance has run out. Add funds to keep going.";

/** The link under the admin's chat line when the company's balance has run out. */
const ORG_ADD_FUNDS_LINK_LABEL = "Add funds to your company's balance";

/** Add funds dialog, company: the title. */
export const ORG_TOPUP_TITLE = "Add funds to your company's balance";

/**
 * The chat's line for a refused run on a company balance, from the API's 402 body; null when the body is not a
 * company refusal (the usual personal-balance words apply).
 */
export function orgRefusalLine(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { error?: unknown; scope?: unknown; role?: unknown; admins?: unknown };
  if (b.scope !== "org") return null;
  const admins = Array.isArray(b.admins)
    ? b.admins.filter((a): a is string => typeof a === "string")
    : [];
  const admin = b.role === "admin";
  if (b.error === ORG_BALANCE_NOT_SET_UP)
    return admin ? ORG_NOT_SET_UP_CHAT_ADMIN : orgNotSetUpChatForMember(admins);
  if (b.error === "out_of_budget")
    return admin ? ORG_EMPTY_CHAT_ADMIN : orgEmptyChatForMember(admins);
  return null;
}

/** The link under a chat line, for an admin's company refusal only. */
export function orgRefusalLink(line: string): { href: string; label: string } | null {
  if (line === ORG_NOT_SET_UP_CHAT_ADMIN)
    return { href: ORG_BALANCE_SETUP_HREF, label: ORG_SETUP_LINK_LABEL };
  if (line === ORG_EMPTY_CHAT_ADMIN)
    return { href: ORG_BALANCE_SETUP_HREF, label: ORG_ADD_FUNDS_LINK_LABEL };
  return null;
}

/** True for the company lines the chat writes itself: already plain, shown as they are. */
export function isOrgChatLine(text: string): boolean {
  return /^your company's (shared balance isn't set up yet|balance has run out)\./i.test(
    text.trim()
  );
}

/**
 * K6 — in a workspace with more than one person, the API's 402 names whose balance is empty in the Bench's words
 * (copy:collab.LINES ws_empty / me_empty, sent filled as `message`). The chat shows it as it is; the lines seen are
 * remembered so the error helpers know them (the words are the Bench's, so they can't be matched by pattern).
 */
const PAY_LINES = new Map<string, "ws_empty" | "me_empty">();

/** The collaboration line of a refused paid request's body, or null when it carries none. */
export function payRefusalLine(body: unknown): string | null {
  const b = (body ?? {}) as { line?: unknown; message?: unknown };
  if ((b.line !== "ws_empty" && b.line !== "me_empty") || typeof b.message !== "string")
    return null;
  const text = b.message.trim();
  if (!text) return null;
  PAY_LINES.set(text, b.line);
  return text;
}

/** Which collaboration line this chat text is (the workspace's balance, or my own), if it is one. */
export function payLineOf(text: string): "ws_empty" | "me_empty" | null {
  return PAY_LINES.get(text.trim()) ?? null;
}

/** A personal balance has run out (any 402 that is not a company refusal). TODO(copy): Joshua's wording. */
const PERSONAL_BALANCE_OUT_LINE = "Your balance has run out. Add funds to keep going.";

/**
 * The plain line for a refused paid request, from an `apiFetch` error (it carries `status` and the parsed `body`):
 * the company line (who to ask, or set it up) or, for any other 402, the personal-balance line. Null when the error
 * is not a billing refusal, so the caller keeps its own words. Never a raw code (review S5).
 */
export function billingRefusalLine(err: unknown): string | null {
  const e = (err ?? {}) as { status?: unknown; body?: unknown };
  const team = payRefusalLine(e.body);
  if (team) return team;
  const company = orgRefusalLine(e.body);
  if (company) return company;
  const code = (e.body as { error?: unknown } | undefined)?.error;
  if (e.status === 402 || code === ORG_BALANCE_NOT_SET_UP || code === "out_of_budget") {
    return code === ORG_BALANCE_NOT_SET_UP
      ? orgNotSetUpChatForMember([])
      : PERSONAL_BALANCE_OUT_LINE;
  }
  return null;
}
