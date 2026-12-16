/**
 * A new analyst's own workspace org (launch audit A-N5).
 *
 * The dashboard gives every signed-in user without an org one of their own. The API makes it (POST
 * /user/personal-org) so it is marked personal at the source and the personal pay-as-you-go balance is set up at the
 * same time; the browser then only switches to it with Clerk's `setActive`. Making it in the browser (Clerk's
 * `createOrganization`) left it looking like a company, so a solo analyst read "Your company pays… contact your
 * admin" with no Add funds.
 *
 * Idempotent on the server: a retry returns the same org. If the caller already belongs to a company, the server
 * returns that org instead (kind "company") and the browser makes it active.
 *
 * Failures (review S3): a few spaced-out attempts, then one plain line with a "Try again" button. Never a tight loop,
 * never Clerk's or the API's raw text.
 */
import { apiFetch } from "./api";

interface PersonalOrg {
  /** Clerk's org id, for `setActive({ organization })`. */
  orgId: string;
  name: string;
  /** "company": the caller already belongs to a company; nothing was made. */
  kind?: "personal" | "company";
  created: boolean;
}

/** The banner's line when it fails (never the API's raw key). TODO(copy): Joshua's wording. */
export const PERSONAL_ORG_FAILED_LINE = "Something went wrong on our side. Please try again.";

async function createPersonalOrg(name: string): Promise<PersonalOrg> {
  try {
    return await apiFetch<PersonalOrg>("/user/personal-org", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  } catch {
    throw new Error(PERSONAL_ORG_FAILED_LINE);
  }
}

/** Waits between attempts, in ms: the first attempt runs at once, then one wait per retry. Mutable for tests. */
export const PERSONAL_ORG_RETRY = { delaysMs: [1000, 3000] as number[] };

/** The banner's button. TODO(copy): Joshua's wording. */
export const PERSONAL_ORG_TRY_AGAIN = "Try again";

/**
 * Get the user an org to work in and make it active: ask the API, refresh the user's memberships (the browser has
 * not seen a server-made org yet; best-effort), then `setActive`. Retried a bounded number of times with growing
 * waits; the final failure is always PERSONAL_ORG_FAILED_LINE.
 */
export async function setUpWorkspaceOrg(args: {
  name: string;
  setActive: (params: { organization: string }) => Promise<unknown>;
  reloadUser?: () => Promise<unknown>;
}): Promise<void> {
  const delays = PERSONAL_ORG_RETRY.delaysMs;
  for (let attempt = 0; ; attempt++) {
    try {
      const { orgId } = await createPersonalOrg(args.name);
      await args.reloadUser?.().catch(() => undefined);
      await args.setActive({ organization: orgId });
      return;
    } catch {
      if (attempt >= delays.length) throw new Error(PERSONAL_ORG_FAILED_LINE);
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
}
