/**
 * Consent step for automated sign-ins (e2e staging smoke user, `pnpm
 * auth:local`). Since launch blocker 3 / review M4 the app covers itself
 * with a consent step until the account has a stored consent record
 * (apps/web/components/shell/consent-gate.tsx). Automated users click
 * through that real step once, exactly as a person would; it is then
 * recorded by the real POST /user/account/consent/accept and persists, so
 * later runs see nothing. There is deliberately NO bypass flag: nothing
 * here can switch the step off in any environment.
 *
 * Usage: start watching BEFORE the navigation that lands in the app, then
 * settle after the redirect:
 *   const consent = watchConsentCheck(page);
 *   await page.goto(...); await page.waitForURL(...);
 *   await acceptConsentIfAsked(page, consent);
 */
import type { Page, Response } from "@playwright/test";

const CHECK_PATH = "/user/account/consent";
const ACCEPT_PATH = "/user/account/consent/accept";

const pathOf = (r: Response) => new URL(r.url()).pathname;

/** Resolves with the app's own consent check (GET), or null if none is seen in time. */
export function watchConsentCheck(page: Page, timeoutMs = 30_000): Promise<Response | null> {
  return page
    .waitForResponse((r) => r.request().method() === "GET" && pathOf(r).endsWith(CHECK_PATH), {
      timeout: timeoutMs,
    })
    .catch(() => null);
}

export type ConsentOutcome = "recorded" | "already_recorded" | "not_seen";

/**
 * If the app asked for consent and the answer was "missing", tick the box
 * and Continue, and wait until the real accept call succeeds and the step
 * closes. Throws if recording fails, so a broken consent path fails the
 * setup loudly instead of every spec timing out behind the overlay.
 */
export async function acceptConsentIfAsked(
  page: Page,
  check: Promise<Response | null>
): Promise<ConsentOutcome> {
  const gate = page.getByTestId("consent-gate");
  const res = await check;
  if (res) {
    const body = (await res.json().catch(() => null)) as { accepted?: boolean } | null;
    if (body?.accepted !== false) return "already_recorded";
  } else if (!(await gate.isVisible().catch(() => false))) {
    return "not_seen";
  }

  await gate.waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("consent-tick").check();
  const saved = page.waitForResponse(
    (r) => r.request().method() === "POST" && pathOf(r).endsWith(ACCEPT_PATH),
    { timeout: 15_000 }
  );
  await page.getByTestId("consent-continue").click();
  const r = await saved;
  if (!r.ok()) throw new Error(`consent step: recording failed (HTTP ${r.status()})`);
  await gate.waitFor({ state: "hidden", timeout: 15_000 });
  return "recorded";
}
