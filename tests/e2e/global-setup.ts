/**
 * Sprint 12.6 (D3.1) — Playwright globalSetup.
 *
 * Signs the smoke bot into Clerk once at the start of the test
 * run and persists the resulting session cookies via
 * `storageState`. Individual specs reuse the storageState (set in
 * `playwright.config.ts`) so each test starts already
 * authenticated — no per-spec Clerk UI dance, no rate-limit
 * pressure on the testing instance.
 *
 * Sprint 32 (Clerk Prod cutover, 2026-05-06) — sign-in tokens
 * replace the old email+password+OTP UI dance.
 *
 * Why: Clerk Production enforces an instance-level "new-device
 * email verification" challenge at /sign-in/factor-two on every
 * fresh device — the page reads "You're signing in from a new
 * device. We're asking for verification to keep your account
 * secure." and demands an email code. The e2e bot has no inbox
 * (and the challenge is NOT toggleable via dashboard or Backend
 * API on our plan). The factor-two screen is unreachable to an
 * inbox-less bot, so every CI run stalled until Playwright
 * timeout.
 *
 * Fix per Clerk's documented e2e-in-Production pattern
 * (https://clerk.com/docs/testing/sign-in-tokens):
 *   1. Backend API: POST /v1/sign_in_tokens with the smoke-bot's
 *      user_id → returns a one-shot ticket.
 *   2. Bot navigates to /sign-in?__clerk_ticket=<ticket>; Clerk
 *      auto-creates a session and redirects past /sign-in,
 *      bypassing password, factor-two, MFA, device challenge —
 *      all of it.
 *
 * Inputs:
 *   - CLERK_SECRET_KEY (env var, sourced in CI from Secret Manager
 *     via Cloud Build secretEnv → secret `clerk-secret-key:latest`).
 *   - SMOKE_BOT_USER_ID — from ./lib/clerk-sign-in-token (2026-08-05,
 *     local-verify-harness brief: extracted so scripts/auth-local.ts
 *     can mint the same kind of ticket locally without duplicating
 *     this Backend API call). The Clerk user_id is a public-ish
 *     identifier (not a credential); the ticket-issuance call is
 *     what's authenticated, and that's gated by CLERK_SECRET_KEY.
 *
 * The old `clerk-test-user-email` / `clerk-test-user-password`
 * Secret Manager entries are no longer referenced by globalSetup
 * (workspace-id is still used for the cleanup endpoint). Secrets
 * intentionally NOT deleted — keeping them around in case we
 * want to swap back for a focused diagnostic run.
 *
 * The storageState is written to disk at a deterministic path
 * (`./tests/e2e/.auth/storage.json`) so the e2e:staging script
 * can ignore it via .gitignore. Failure to sign in fails the
 * setup hard — tests can't run without a session.
 */

import { chromium, type FullConfig } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import { SMOKE_BOT_USER_ID, getClerkSignInTicket } from "./lib/clerk-sign-in-token";
import { acceptConsentIfAsked, watchConsentCheck } from "./lib/consent";
import { apiHost, webHost } from "./lib/hosts";

// Both addresses are required (lib/hosts.ts): the old defaults were the LIVE services.
const STAGING_BASE_URL = webHost();
const STAGING_API_BASE_URL = apiHost();
// Sprint 39J — OnlyOffice Document Server endpoint. Used by the
// warm-up step below. The DS sits behind a static-IP GCE VM
// (a dedicated VM), NOT scaled-to-zero Cloud Run, but the
// Tomcat/Java DS still pays a sizeable JIT-compile + first-request
// cost on a fresh GitHub Actions runner that has never touched it
// (no warm TCP/TLS session, cold JIT inline caches for the first
// document conversion). See "Warm staging surfaces" below for the
// full root-cause story.
const STAGING_ONLYOFFICE_URL =
  process.env.STAGING_ONLYOFFICE_URL ?? "https://onlyoffice.example.com";

const CLERK_SECRET_KEY = process.env.CLERK_SECRET_KEY ?? "";
const TEST_WORKSPACE_ID = process.env.CLERK_TEST_USER_WORKSPACE_ID ?? "";
const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN ?? "";

export const STORAGE_STATE_PATH = path.resolve(__dirname, ".auth/storage.json");

/**
 * Sprint 16 D3 #16 (post-debug session): clean accumulated workspace
 * state at globalSetup so per-run state pollution doesn't cause the
 * Sprint 15.5 cumulative-rows-cold-start-flake pattern to recur.
 *
 * Why this matters:
 *
 *   D3 #15 surfaced 4 of 17 e2e tests failing because the staging
 *   workspace had accumulated hundreds of documents from many prior
 *   D3-cycle runs. openWorkspace's 60s timeout (Sprint 15.5 bump)
 *   was insufficient against the bloated workspace; PPTX-format
 *   tests + the panel-reopen test (D2.1) all timed out.
 *
 *   The /internal/test-cleanup endpoint already exists (Sprint 13
 *   B6) — globalSetup just never invoked it. State pollution
 *   compounded across every CI run that had been run since the
 *   smoke workspace was provisioned.
 *
 * Failure mode is non-fatal: if the cleanup call fails (network,
 * 5xx, etc.) globalSetup logs a warning and proceeds. The
 * subsequent sign-in is independent of cleanup; tests will still
 * run, just against polluted state. CI sees the warning + can
 * decide whether to retry.
 */
async function cleanWorkspaceState(): Promise<void> {
  if (!TEST_WORKSPACE_ID || !INTERNAL_API_TOKEN) {
    console.warn(
      "[globalSetup] Skipping workspace cleanup: " +
        "CLERK_TEST_USER_WORKSPACE_ID or INTERNAL_API_TOKEN unset. " +
        "Tests will run against accumulated state. (CI provides both via secretEnv.)"
    );
    return;
  }
  const url = `${STAGING_API_BASE_URL}/internal/test-cleanup/${TEST_WORKSPACE_ID}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-internal-api-token": INTERNAL_API_TOKEN,
      },
      body: JSON.stringify({
        confirmToken: INTERNAL_API_TOKEN,
        confirmWorkspaceId: TEST_WORKSPACE_ID,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "<unreadable>");
      console.warn(
        `[globalSetup] Workspace cleanup returned ${res.status}: ${body.slice(0, 300)}. ` +
          "Tests will run against accumulated state."
      );
      return;
    }
    const result = (await res.json().catch(() => null)) as {
      ok?: boolean;
      cleaned?: { documents?: boolean; moeRuns?: number };
    } | null;
    console.log(
      `[globalSetup] Workspace cleanup OK ` +
        `(documents wiped${result?.cleaned?.moeRuns !== undefined ? `, ${result.cleaned.moeRuns} moe runs wiped` : ""}).`
    );
  } catch (err) {
    console.warn(
      `[globalSetup] Workspace cleanup threw: ${err instanceof Error ? err.message : String(err)}. ` +
        "Tests will run against accumulated state."
    );
  }
}

/**
 * Sprint 39J — pre-flight warm-up for the staging surfaces.
 *
 * Why this matters (root cause of Sprint 13 A1 docx/pptx/xlsx flake):
 *
 *   Pre-Sprint-39F, the e2e matrix ran inside Cloud Build with a
 *   dedicated `warm-services` step (deploy/cloudbuild.yaml around
 *   line 626) that hit /health on api, / on web, and /healthcheck
 *   on the OnlyOffice DS five times before Playwright started. That
 *   step is responsible for the api Cloud SQL pool, the web Next.js
 *   bundle hydration, AND — most importantly — the OnlyOffice
 *   Tomcat/Java DS getting JIT-warm before the first DocsAPI mount.
 *
 *   Sprint 39F (PR #155) moved the e2e matrix off the Cloud Build
 *   auto-deploy pipeline onto the GitHub Actions PR-validation job
 *   (.github/workflows/ci.yml → `e2e`). The migration brought over
 *   the storageState, the secrets, the Playwright image — but NOT
 *   the warm-services step. As a result, every PR-validation run
 *   pays the full cold JIT cost on the first OnlyOffice mount of
 *   each format (docx + pptx + xlsx are separate first-mounts
 *   because each tests' editor instance is destroyed before the
 *   next runs — see onlyoffice-editor.tsx Sprint 13 A1 destroy-
 *   and-remount fix). pptx is the worst offender because the
 *   slide-renderer codepath inside DS pulls in additional JS modules
 *   that aren't loaded during a warm-up curl on `/healthcheck`.
 *
 *   The 90s per-test budget (Sprint 35 hotfix) covers cold first-
 *   conversion comfortably IF a warm-up has fired. Without a warm-
 *   up, pptx in particular has been seen landing in the 80–95s
 *   window on the very first invocation, producing the (flaky)
 *   marker on chromium runs.
 *
 *   Restoring the warm-up here (test-side, where the e2e workflow
 *   actually runs) closes the regression introduced by 39F. We hit
 *   the same three endpoints with the same retry pattern as the old
 *   Cloud Build step, plus we issue ONE extra request to the DS to
 *   trigger asset preloading (the api.js path is what every editor
 *   mount loads first; warming it primes the CDN cache + the DS's
 *   gzip-encoded asset stream). Total wall-clock impact: ~10–25s
 *   one-time, well within the 2-minute budget rule.
 *
 * Failure mode: non-fatal. A warm-up that 5xx's on staging is signal
 * but not a setup blocker — the test step still runs (and surfaces
 * the actual user-facing failure with a Playwright trace).
 */
async function warmStagingSurfaces(): Promise<void> {
  const targets = [
    { name: "api", url: `${STAGING_API_BASE_URL}/health` },
    { name: "web", url: `${STAGING_BASE_URL}/` },
    // /healthcheck on the OnlyOffice DS returns "true"/"false" within
    // a few hundred ms once Tomcat is warm; on a cold container the
    // first hit can take 5–15s. Five attempts with 3s between covers
    // either case.
    { name: "onlyoffice-health", url: `${STAGING_ONLYOFFICE_URL}/healthcheck` },
    // The DocsAPI bootstrap script is what every editor mount fetches
    // first. Pulling it once here primes the gzip-encoded asset
    // pipeline + any CDN edge cache between us and the DS, so the
    // first real test mount doesn't pay the cold-asset cost on top
    // of the cold-conversion cost.
    {
      name: "onlyoffice-api-js",
      url: `${STAGING_ONLYOFFICE_URL}/web-apps/apps/api/documents/api.js`,
    },
  ];

  for (const target of targets) {
    let warmed = false;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const res = await fetch(target.url, {
          method: "GET",
          // 30s per attempt mirrors the Cloud Build step's --max-time.
          signal: AbortSignal.timeout(30_000),
        });
        // Drain the body so the server-side stream + our local socket
        // both close cleanly (otherwise we leave half-open conns that
        // can confuse Cloud Run scaling decisions).
        await res.arrayBuffer().catch(() => undefined);
        if (res.ok) {
          console.log(`[globalSetup] warmed ${target.name} (attempt ${attempt}, ${res.status})`);
          warmed = true;
          break;
        }
        console.warn(
          `[globalSetup] warm ${target.name} attempt ${attempt}: HTTP ${res.status} (retrying)`
        );
      } catch (err) {
        console.warn(
          `[globalSetup] warm ${target.name} attempt ${attempt}: ${err instanceof Error ? err.message : String(err)} (retrying)`
        );
      }
      await new Promise((r) => setTimeout(r, 3_000));
    }
    if (!warmed) {
      console.warn(
        `[globalSetup] warm ${target.name} did not return 2xx in 5 attempts — e2e may flake on first cold ${target.name} hit.`
      );
    }
  }
}

export default async function globalSetup(_config: FullConfig): Promise<void> {
  // Sprint 32 (Clerk Prod cutover) — sign-in tokens replace email+password.
  // CLERK_SECRET_KEY is the only credential we now need at globalSetup
  // time. In CI it flows from Secret Manager (`clerk-secret-key:latest`)
  // via Cloud Build's secretEnv on the e2e-staging step.
  if (!CLERK_SECRET_KEY) {
    throw new Error(
      "Sprint 32 globalSetup: CLERK_SECRET_KEY is required. " +
        "In CI: fetched from Secret Manager by the e2e-staging Cloud Build step (clerk-secret-key:latest). " +
        "Locally: " +
        "  CLERK_SECRET_KEY=$(gcloud secrets versions access latest --secret=clerk-secret-key)"
    );
  }

  // Clean accumulated state before sign-in. Independent of Clerk
  // session — uses INTERNAL_API_TOKEN. See cleanWorkspaceState
  // docstring for context.
  //
  // Sprint 39J — also fire the staging warm-up here. Both calls are
  // network-bound on the same set of hosts; running them in parallel
  // overlaps the wait time. Both are best-effort (warn-and-proceed
  // on failure) so neither one's failure blocks the other.
  await Promise.all([cleanWorkspaceState(), warmStagingSurfaces()]);

  fs.mkdirSync(path.dirname(STORAGE_STATE_PATH), { recursive: true });

  // Sprint 32 (Clerk Prod cutover) — mint a sign-in ticket BEFORE
  // launching the browser. Network failures surface with no Playwright
  // overhead, and we don't burn a browser context if the secret is
  // wrong / Clerk is down.
  const ticket = await getClerkSignInTicket(SMOKE_BOT_USER_ID, CLERK_SECRET_KEY);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    baseURL: STAGING_BASE_URL,
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();

  // Sprint 32 (Clerk Prod cutover) — navigate directly to the ticket
  // URL. Clerk's ClerkJS detects the __clerk_ticket query param,
  // exchanges it for a session server-side, and redirects past
  // /sign-in to the post-auth destination (dashboard or workspace).
  // No password, no factor-two, no email-code, no new-device challenge.
  // Review M4: watch the app's consent check from the first app page.
  const consentCheck = watchConsentCheck(page);
  await page.goto(`/sign-in?__clerk_ticket=${encodeURIComponent(ticket)}`);

  // Wait for redirect off /sign-in. The destination depends on
  // whether the smoke user has a workspace — either /dashboard
  // or /workspace/<id> works for our purposes; the cookie we
  // need is set the moment Clerk completes the auth handshake.
  //
  // On timeout, write a screenshot + HTML dump + browser-console
  // log to ./tests/e2e/playwright-report/ so the Cloud Build
  // artifact upload picks them up. globalSetup failures don't
  // produce Playwright traces (no test context yet) so this is
  // the only way to see what state the page was in at the timeout.
  try {
    await page.waitForURL((url) => !url.pathname.includes("/sign-in"), {
      timeout: 30_000,
    });
  } catch (err) {
    // Cloud Build skips the `artifacts:` upload step on failure, so
    // we can't rely on disk-written screenshots reaching GCS. Dump
    // the diagnostic-relevant bits to STDOUT so they appear in the
    // build log directly.
    console.error("=== globalSetup TIMEOUT diagnostics ===");
    try {
      console.error("URL at timeout:", page.url());
    } catch (e) {
      console.error("page.url() failed:", e);
    }
    try {
      const visibleText = await page.locator("body").innerText({ timeout: 2_000 });
      console.error("=== visible text ===");
      console.error(visibleText);
    } catch (e) {
      console.error("page.locator('body').innerText failed:", e);
    }
    try {
      // Dump the part of the page that contains the form. Strip
      // <style> + <script> + <head> so the diagnostic isn't 80% CSS.
      const html = await page.content();
      const formStart = html.toLowerCase().indexOf("<form");
      if (formStart >= 0) {
        console.error("=== page.content (form region, ~8KB) ===");
        console.error(html.slice(formStart, formStart + 8192));
      } else {
        console.error("=== page.content (last 8KB) ===");
        console.error(html.slice(Math.max(0, html.length - 8192)));
      }
    } catch (e) {
      console.error("page.content failed:", e);
    }
    try {
      // Inputs visible on the page — name + type + role tells us
      // exactly what selector would have matched.
      const inputs = await page.evaluate(() => {
        const found: Array<Record<string, string | null>> = [];
        document.querySelectorAll("input, textarea, [role='textbox']").forEach((el) => {
          const e = el as HTMLElement;
          found.push({
            tag: e.tagName,
            type: e.getAttribute("type"),
            name: e.getAttribute("name"),
            id: e.getAttribute("id"),
            ariaLabel: e.getAttribute("aria-label"),
            placeholder: e.getAttribute("placeholder"),
            inputmode: e.getAttribute("inputmode"),
            role: e.getAttribute("role"),
          });
        });
        return found;
      });
      console.error("=== visible inputs ===");
      console.error(JSON.stringify(inputs, null, 2));
    } catch (e) {
      console.error("page.evaluate(inputs) failed:", e);
    }
    console.error("=== end globalSetup diagnostics ===");
    await browser.close();
    throw err;
  }

  // Review M4: the smoke user clicks through the real consent step once
  // (recorded server-side and persisted), so no spec meets the overlay.
  const consent = await acceptConsentIfAsked(page, consentCheck);
  console.log(`globalSetup: consent ${consent}`);

  await context.storageState({ path: STORAGE_STATE_PATH });
  await browser.close();
}
