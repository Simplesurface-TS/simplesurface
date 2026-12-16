/**
 * Clerk sign-in-token helper (Sprint 32 pattern) — extracted out of
 * `global-setup.ts` so a second caller (`scripts/auth-local.ts`, the
 * local-verify-harness brief, 2026-08-05) can mint the same kind of
 * ticket without duplicating the Backend API call. `global-setup.ts`'s
 * own behavior is unchanged by this extraction — it now imports these
 * two symbols instead of defining them inline.
 *
 * https://clerk.com/docs/testing/sign-in-tokens
 */

/**
 * Smoke bot's Clerk user_id (public-ish identifier; the ticket-issuance
 * call is the gated bit, authenticated by CLERK_SECRET_KEY). Set it to
 * the id of a dedicated test user in your own Clerk instance.
 */
export const SMOKE_BOT_USER_ID = "user_REPLACE_WITH_E2E_BOT_ID";

/**
 * POST to Clerk Backend API to mint a one-shot sign-in ticket for the
 * given user_id. Bypasses every sign-in challenge (password, factor-two
 * email-code, MFA, new-device verification) when the caller subsequently
 * navigates to `/sign-in?__clerk_ticket=<ticket>`.
 *
 * The ticket is single-use and short-lived (600s here); Clerk enforces
 * both. Throws on failure — callers cannot proceed without a session.
 */
export async function getClerkSignInTicket(userId: string, secretKey: string): Promise<string> {
  const res = await fetch("https://api.clerk.com/v1/sign_in_tokens", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ user_id: userId, expires_in_seconds: 600 }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "<unreadable>");
    throw new Error(`Clerk sign-in-token issuance failed (${res.status}): ${body.slice(0, 500)}`);
  }
  const data = (await res.json()) as { token?: string; status?: string };
  if (!data.token) {
    throw new Error(
      `Clerk sign-in-token response missing 'token' field. Status field: ${data.status ?? "<absent>"}`
    );
  }
  return data.token;
}
